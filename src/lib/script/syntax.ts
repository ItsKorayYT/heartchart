export const limits = {
  source: 32_768,
  tokens: 4_096,
  depth: 48,
  nodes: 400,
  bars: 50_000,
  period: 5_000,
  work: 35_000_000,
  samples: 6_000_000,
  milliseconds: 8_000,
} as const

export interface Location {
  offset: number
  line: number
  column: number
}
export interface Diagnostic extends Location {
  message: string
}
export class ScriptError extends Error {
  constructor(readonly diagnostic: Diagnostic) {
    super(diagnostic.message)
  }
}

export function fail(at: Location, message: string): never {
  const { offset, line, column } = at
  throw new ScriptError({ offset, line, column, message })
}

type TokenKind = 'word' | 'number' | 'string' | 'operator' | 'line' | 'indent' | 'dedent' | 'end'
export interface Token extends Location {
  kind: TokenKind
  text: string
}

export function tokenize(source: string): Token[] {
  const start = { offset: 0, line: 1, column: 1 }
  if (source.length > limits.source) fail(start, 'Source exceeds 32,768 characters.')
  const lines = source.split('\n')
  const tokens: Token[] = []
  const indents = [0]
  const brackets: string[] = []
  const emit = (kind: TokenKind, text: string, at: Location) => {
    if (tokens.length >= limits.tokens) fail(at, 'Too many tokens.')
    tokens.push({ ...at, kind, text })
  }
  let offset = 0
  for (const [index, raw] of lines.entries()) {
    const row = raw.replace(/\r$/, '')
    const location = (column: number) => ({
      line: index + 1,
      column: column + 1,
      offset: offset + column,
    })
    const leading = row.match(/^[ \t]*/)![0]
    let i = leading.length
    if (i < row.length && !row.startsWith('//', i)) {
      if (leading.includes('\t')) fail(location(0), 'Indent with spaces.')
      if (brackets.length === 0) {
        if (i > indents.at(-1)!) {
          indents.push(i)
          emit('indent', '', location(i))
        }
        while (i < indents.at(-1)!) {
          indents.pop()
          emit('dedent', '', location(i))
        }
        if (i !== indents.at(-1)) fail(location(i), 'Indentation does not match an enclosing block.')
      }
      while (i < row.length && !row.startsWith('//', i)) {
        const at = location(i)
        const char = row[i]
        if (char === ' ' || char === '\t') {
          i++
          continue
        }
        const rest = row.slice(i)
        const number = rest.match(/^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/)?.[0]
        const word = rest.match(/^[A-Za-z_][A-Za-z_0-9]*/)?.[0]
        const string = rest.match(/^"(?:[^"\\]|\\.)*"/)?.[0]
        const operator = rest.match(/^(?::=|==|!=|>=|<=|&&|\|\||[()[\].,+*/%^<>=!?:-])/)?.[0]
        if (number) {
          emit('number', number, at)
          i += number.length
        } else if (word) {
          emit('word', word, at)
          i += word.length
        } else if (string) {
          emit('string', string, at)
          i += string.length
        } else if (operator) {
          if (operator === '(' || operator === '[') brackets.push(operator)
          if (operator === ')' || operator === ']') {
            if (brackets.pop() !== (operator === ')' ? '(' : '[')) fail(at, 'Mismatched delimiter.')
          }
          if (brackets.length > limits.depth) fail(at, 'Expression nesting is too deep.')
          emit('operator', operator, at)
          i += operator.length
        } else
          fail(
            at,
            char === '"' ? 'Unterminated string.' : 'Unexpected character ' + JSON.stringify(char) + '.',
          )
      }
      if (!brackets.length) emit('line', '', location(row.length))
    }
    offset += raw.length + 1
  }
  const end = { offset: source.length, line: lines.length, column: lines.at(-1)!.length + 1 }
  if (brackets.length) fail(end, 'Expected a closing delimiter.')
  while (indents.length > 1) {
    indents.pop()
    emit('dedent', '', end)
  }
  emit('end', '', end)
  return tokens
}

export type Literal = number | boolean | string | undefined
export type Expr =
  | { kind: 'literal'; value: Literal; at: Location }
  | { kind: 'name'; name: string; at: Location }
  | { kind: 'field'; base: Expr; name: string; at: Location }
  | { kind: 'call'; name: string; args: Argument[]; at: Location }
  | { kind: 'history'; base: Expr; offset: Expr; at: Location }
  | { kind: 'unary'; op: string; value: Expr; at: Location }
  | { kind: 'binary'; op: string; left: Expr; right: Expr; at: Location }
  | { kind: 'choice'; test: Expr; yes: Expr; no: Expr; at: Location }
export type Argument = { name?: string; value: Expr; at: Location }
export type Statement =
  | { kind: 'let'; name: string; value: Expr; at: Location }
  | { kind: 'state'; name: string; annotation?: string; value: Expr; at: Location }
  | { kind: 'update'; name: string; value: Expr; at: Location }
  | { kind: 'function'; name: string; parameters: string[]; body: Expr; at: Location }
  | { kind: 'effect'; value: Expr; at: Location }
  | { kind: 'if'; test: Expr; yes: Statement[]; no: Statement[]; at: Location }

const precedence = new Map([
  ['or', 1],
  ['||', 1],
  ['and', 2],
  ['&&', 2],
  ['==', 3],
  ['!=', 3],
  ['<', 4],
  ['<=', 4],
  ['>', 4],
  ['>=', 4],
  ['+', 5],
  ['-', 5],
  ['*', 6],
  ['/', 6],
  ['%', 6],
  ['^', 7],
])
const reserved = new Set(['if', 'else', 'fn', 'true', 'false', 'na', 'and', 'or', 'not'])

export function parse(source: string): Statement[] {
  const tokens = tokenize(source)
  let index = 0
  let nodes = 0
  const peek = () => tokens[index]
  const take = () => tokens[index++]
  const match = (word: string) => peek().text === word
  const expect = (word: string) => {
    if (!match(word)) fail(peek(), 'Expected ' + JSON.stringify(word) + '.')
    return take()
  }
  const kind = (value: TokenKind, message: string) => {
    if (peek().kind !== value) fail(peek(), message)
    return take()
  }
  const node = <T extends Expr | Statement>(value: T): T => {
    if (++nodes > limits.nodes) fail(value.at, 'Script exceeds the syntax complexity limit.')
    return value
  }
  function depthAt(depth: number) {
    if (depth > limits.depth) fail(peek(), 'Expression or block nesting is too deep.')
  }
  function expression(depth: number, min = 0): Expr {
    depthAt(depth)
    const at = peek()
    let result: Expr
    if (['-', '+', '!', 'not'].includes(at.text)) {
      take()
      result = node({ kind: 'unary', op: at.text, value: expression(depth + 1, 7), at })
    } else if (match('(')) {
      take()
      result = expression(depth + 1)
      expect(')')
    } else if (
      at.kind === 'number' ||
      at.kind === 'string' ||
      ['true', 'false', 'na'].includes(at.text)
    ) {
      take()
      let value: Literal
      if (at.kind === 'number') {
        value = Number(at.text)
        if (!Number.isFinite(value)) fail(at, 'Number must be finite.')
      } else if (at.kind === 'string') {
        try {
          value = JSON.parse(at.text) as string
        } catch {
          fail(at, 'Invalid string escape.')
        }
        if (value.length > 512) fail(at, 'String exceeds 512 characters.')
      } else if (at.text !== 'na') value = at.text === 'true'
      result = node({ kind: 'literal', value, at })
    } else {
      if (at.kind !== 'word' || reserved.has(at.text)) fail(at, 'Expected an expression.')
      take()
      const member = match('.') && tokens[index + 2]?.text === '('
      const name = member
        ? (take(), at.text + '.' + kind('word', 'Expected a function name.').text)
        : at.text
      if (match('(')) {
        take()
        const args: Argument[] = []
        while (!match(')')) {
          const argument = peek()
          let name: string | undefined
          if (argument.kind === 'word' && tokens[index + 1]?.text === '=') {
            name = take().text
            take()
          }
          args.push({ name, value: expression(depth + 1), at: argument })
          if (!match(',')) break
          take()
        }
        expect(')')
        result = node({ kind: 'call', name, args, at })
      } else result = node({ kind: 'name', name, at })
    }
    while (match('.') || match('[')) {
      const suffix = take()
      if (suffix.text === '.') {
        result = node({
          kind: 'field',
          base: result,
          name: kind('word', 'Expected a field name.').text,
          at: suffix,
        })
      } else {
        result = node({ kind: 'history', base: result, offset: expression(depth + 1), at: suffix })
        expect(']')
      }
    }
    for (;;) {
      const op = peek()
      const rank = precedence.get(op.text)
      if (rank === undefined || rank < min) break
      take()
      result = node({
        kind: 'binary',
        op: op.text,
        left: result,
        right: expression(depth + 1, rank + (op.text === '^' ? 0 : 1)),
        at: op,
      })
    }
    if (min === 0 && match('?')) {
      const at = take()
      const yes = expression(depth + 1)
      expect(':')
      result = node({ kind: 'choice', test: result, yes, no: expression(depth + 1), at })
    }
    return result
  }
  function block(depth: number): Statement[] {
    depthAt(depth)
    const statements: Statement[] = []
    while (!['end', 'dedent'].includes(peek().kind)) {
      const at = peek()
      if (match('if')) {
        take()
        const test = expression(0)
        kind('line', 'Expected a new line after if.')
        kind('indent', 'Expected an indented block.')
        const yes = block(depth + 1)
        kind('dedent', 'Expected the end of the block.')
        let no: Statement[] = []
        if (match('else')) {
          take()
          kind('line', 'Expected a new line after else.')
          kind('indent', 'Expected an indented block.')
          no = block(depth + 1)
          kind('dedent', 'Expected the end of the block.')
        }
        statements.push(node({ kind: 'if', test, yes, no, at }))
        continue
      }
      if (match('var') && tokens[index + 1]?.kind === 'word') {
        take()
        const first = kind('word', 'Expected a persistent variable name.')
        const annotation = peek().kind === 'word' ? first.text : undefined
        const name = annotation ? take() : first
        if (reserved.has(name.text)) fail(name, 'Reserved variable name.')
        expect('=')
        statements.push(node({ kind: 'state', name: name.text, annotation, value: expression(0), at }))
      } else if (at.kind === 'word' && tokens[index + 1]?.text === ':=') {
        take()
        take()
        statements.push(node({ kind: 'update', name: at.text, value: expression(0), at }))
      } else if (match('fn')) {
        take()
        const name = kind('word', 'Expected a function name.')
        if (reserved.has(name.text)) fail(name, 'Reserved function name.')
        expect('(')
        const parameters: string[] = []
        while (!match(')')) {
          const parameter = kind('word', 'Expected a parameter name.')
          if (reserved.has(parameter.text) || parameters.includes(parameter.text))
            fail(parameter, 'Invalid or duplicate parameter.')
          parameters.push(parameter.text)
          if (!match(',')) break
          take()
        }
        expect(')')
        expect('=')
        statements.push(node({ kind: 'function', name: name.text, parameters, body: expression(0), at }))
      } else if (at.kind === 'word' && !reserved.has(at.text) && tokens[index + 1]?.text === '=') {
        take()
        take()
        statements.push(node({ kind: 'let', name: at.text, value: expression(0), at }))
      } else statements.push(node({ kind: 'effect', value: expression(0), at }))
      kind('line', 'Expected the end of the statement.')
    }
    return statements
  }
  return block(0)
}
