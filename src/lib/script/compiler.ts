import {
  constants,
  inputSignatures,
  isColor,
  marketKinds,
  metadata,
  signatures,
  sources,
  validInput,
  type Input,
  type InputKind,
  type Kind,
  type Signature,
} from './builtins'
import { parseMarketKey } from '../exchanges/identity'
import { isInterval, durationMs, type Interval } from '../market'
import { arrayFunctions, arrayType, isCollectionKind, mutations } from './collections'
import { requestSignature } from './builtins'
import { fail, limits, parse, type Expr, type Literal, type Location, type Statement } from './syntax'

export const runtimeVersion = '1.1.0'
export const maxScriptRequests = 8
export interface MarketRequest {
  market?: string
  timeframe?: Interval
}
export interface RequestProgram extends MarketRequest {
  root: number
  dependencies: number[]
}
type Type = Kind | Readonly<Record<string, Kind>>
export type Operation =
  | { op: 'literal'; value: Literal }
  | { op: 'market' | 'metadata' | 'input'; name: string }
  | { op: 'history'; base: number; distance: number }
  | { op: 'field'; base: number; name: string }
  | { op: 'call'; name: string; args: number[] }
  | { op: 'request'; id: number }
  | { op: 'cell'; id: number; initial: number; guard?: number }
  | { op: 'array'; name: string; args: number[]; guard?: number }
export interface Instruction {
  operation: Operation
  type: Type
  series: boolean
  at: Location
}
export interface Effect {
  id: string
  name: string
  args: number[]
  guard?: number
  at: Location
}
export interface CompiledScript {
  title: string
  kind: 'indicator' | 'strategy'
  overlay: boolean
  strategy?: {
    capital: number
    size: number
    sizeMode: 'percentEquity' | 'fixedNotional' | 'fixedQty'
    stopLoss: number
    takeProfit: number
    feeBps?: number
    slippageBps?: number
    leverage: number
    reversal: 'flat' | 'reverse'
  }
  inputs: Input[]
  alertNames: string[]
  instructions: Instruction[]
  effects: Effect[]
  requests: RequestProgram[]
  required?: number[]
  cells: number[]
  stateful?: number[]
  variables: Record<string, number>
  debugRequired?: number[]
}

function dependencies(instructions: Instruction[], roots: number[]) {
  const found = new Set<number>()
  function visit(id: number) {
    if (found.has(id)) return
    found.add(id)
    const node = instructions[id].operation
    if (node.op === 'field' || node.op === 'history') visit(node.base)
    if (node.op === 'call' || node.op === 'array') node.args.forEach(visit)
    if (node.op === 'cell') visit(node.initial)
    if ((node.op === 'cell' || node.op === 'array') && node.guard !== undefined) visit(node.guard)
  }
  roots.forEach(visit)
  return [...found].sort((a, b) => a - b)
}

export function compile(source: string): CompiledScript {
  const statements = parse(source)
  const start = statements[0]?.at ?? { line: 1, column: 1, offset: 0 }
  const instructions: Instruction[] = []
  const effects: Effect[] = []
  const inputs: Input[] = []
  const alertNames: string[] = []
  const interned = new Map<string, number>()
  const requests: RequestProgram[] = []
  const cells: number[] = []
  const scopeMask = new WeakMap<Scope, number>()
  const requestIds = new Map<string, number>()
  function emit(operation: Operation, type: Type, series: boolean, at: Location) {
    const key = JSON.stringify(operation)
    const existing = interned.get(key)
    if (existing !== undefined) return existing
    if (instructions.length >= limits.nodes * 2)
      fail(at, 'Script exceeds the compiled complexity limit.')
    const index = instructions.push({ operation, type, series, at }) - 1
    interned.set(key, index)
    return index
  }
  const literal = (value: Literal, at: Location) =>
    emit(
      { op: 'literal', value },
      value === undefined ? 'missing' : isColor(value) ? 'color' : (typeof value as Kind),
      false,
      at,
    )
  const actual = (id: number) => instructions[id].type
  const hasSeries = (args: number[]) => args.some((id) => instructions[id].series)
  const call = (name: string, args: number[], type: Type, at: Location, series = hasSeries(args)) =>
    emit({ op: 'call', name, args }, type, series, at)
  function verify(id: number, desired: string, at: Location, label: string) {
    const type = actual(id)
    if (
      (desired === 'any' && typeof type === 'string') ||
      type === desired ||
      type === 'missing' ||
      (desired === 'string' && type === 'color')
    )
      return
    fail(
      at,
      label + ' expects ' + desired + ', got ' + (typeof type === 'string' ? type : 'a record') + '.',
    )
  }
  function compatible(left: Type, right: Type, at: Location): Kind {
    if (typeof left !== 'string' || typeof right !== 'string')
      fail(at, 'Select a field from the result first.')
    if (left === right || right === 'missing') return left
    if (left === 'missing') return right
    if ([left, right].every((kind) => kind === 'color' || kind === 'string')) return 'string'
    fail(at, 'Incompatible types ' + left + ' and ' + right + '.')
  }
  function constant(id: number, at: Location): Literal {
    const operation = instructions[id].operation
    if (operation.op === 'literal') return operation.value
    if (operation.op === 'call' && ['u-', 'u+'].includes(operation.name)) {
      const value = constant(operation.args[0], at)
      if (typeof value === 'number') return operation.name === 'u-' ? -value : value
    }
    fail(at, 'A literal value is required here.')
  }
  function argsFor(expr: Extract<Expr, { kind: 'call' }>, signature: Signature, scope: Scope) {
    const slots: (number | undefined)[] = Array(signature.parameters.length).fill(undefined)
    let named = false
    for (const [index, arg] of expr.args.entries()) {
      if (!arg.name && named) fail(arg.at, 'Put positional arguments before named arguments.')
      named ||= !!arg.name
      const slot = arg.name ? signature.parameters.findIndex((p) => p.name === arg.name) : index
      const parameter = signature.parameters[slot]
      if (!parameter)
        fail(arg.at, arg.name ? 'Unknown argument ' + arg.name + '.' : 'Too many arguments.')
      if (slots[slot] !== undefined) fail(arg.at, 'Duplicate argument ' + parameter.name + '.')
      if (parameter.type === 'source') {
        if (
          arg.value.kind !== 'name' ||
          !sources.some((source) => arg.value.kind === 'name' && source === arg.value.name)
        )
          fail(arg.at, 'Choose a built-in price source.')
        slots[slot] = literal(arg.value.name, arg.at)
      } else {
        const value = expression(arg.value, scope)
        verify(value, parameter.type, arg.at, parameter.name)
        if (parameter.scalar && instructions[value].series)
          fail(arg.at, parameter.name + ' must be scalar.')
        slots[slot] = value
      }
    }
    return slots.map((value, i) => {
      if (value !== undefined) return value
      const parameter = signature.parameters[i]
      if (!Object.hasOwn(parameter, 'default')) fail(expr.at, 'Missing argument ' + parameter.name + '.')
      return literal(parameter.default, expr.at)
    })
  }
  type Scope = Map<string, number>
  interface Helper {
    parameters: string[]
    body: Expr
    bindings: Scope
    helpers: Map<string, Helper>
  }
  const helpers = new Map<string, Helper>()
  const captured = new WeakMap<Scope, Map<string, Helper>>()
  function translateRequest(expr: Extract<Expr, { kind: 'call' }>, scope: Scope) {
    const args = argsFor(expr, requestSignature, scope)
    const market = constant(args[0], expr.at)
    const frame = constant(args[1], expr.at)
    const raw = typeof frame === 'string' && frame !== '1M' ? frame.toLowerCase() : frame
    if (market !== '' && (typeof market !== 'string' || !parseMarketKey(market)))
      fail(expr.at, 'Use symbol.current or an exchange-qualified Heartchart market key.')
    if (raw !== '' && (!isInterval(raw) || durationMs(raw) > 366 * 86400000))
      fail(expr.at, 'Use timeframe.current or a timeframe from one minute to one year.')
    const root = args[2]
    const request = { market: market || undefined, timeframe: raw || undefined, root } as RequestProgram
    const key = JSON.stringify(request)
    let id = requestIds.get(key)
    if (id === undefined) {
      if (requests.length >= maxScriptRequests)
        fail(expr.at, 'A script can request at most eight expressions.')
      request.dependencies = dependencies(instructions, [root])
      if (
        request.dependencies.some((index) =>
          ['request', 'cell', 'array'].includes(instructions[index].operation.op),
        )
      )
        fail(expr.at, 'A requested expression cannot use another market request or persistent state.')
      id = requests.push(request) - 1
      requestIds.set(key, id)
    }
    return emit({ op: 'request', id }, actual(root), true, expr.at)
  }
  let expansionDepth = 0,
    expressionCount = 0
  function expression(expr: Expr, scope: Scope): number {
    const at = expr.at
    if (++expressionCount > limits.nodes * 8) fail(at, 'Script exceeded its function expansion budget.')
    switch (expr.kind) {
      case 'literal':
        return literal(expr.value, at)
      case 'name': {
        const binding = scope.get(expr.name)
        if (binding !== undefined) return binding
        const type = marketKinds.get(expr.name)
        if (type) return emit({ op: 'market', name: expr.name }, type, true, at)
        if (metadata.has(expr.name))
          return emit({ op: 'metadata', name: expr.name }, 'string', false, at)
        fail(at, 'Unknown name ' + expr.name + '.')
      }
      case 'field': {
        if (expr.base.kind === 'name') {
          const name = expr.base.name + '.' + expr.name
          if (['market.quote', 'market.tick_size', 'market.quantity_precision'].includes(name))
            return emit(
              { op: 'metadata', name: name.slice(7) },
              name === 'market.quote' ? 'string' : 'number',
              false,
              at,
            )
          if (name === 'bar.first')
            return call(
              '==',
              [emit({ op: 'market', name: 'bar_index' }, 'number', true, at), literal(0, at)],
              'boolean',
              at,
            )
          if (name === 'bar.confirmed')
            return emit({ op: 'market', name: 'confirmed' }, 'boolean', true, at)
          if (constants.has(name)) return literal(constants.get(name), at)
        }
        const base = expression(expr.base, scope)
        const type = actual(base)
        if (typeof type === 'string' || !Object.hasOwn(type, expr.name))
          fail(at, 'Unknown result field ' + expr.name + '.')
        return emit(
          { op: 'field', base, name: expr.name },
          type[expr.name],
          instructions[base].series,
          at,
        )
      }
      case 'history': {
        const base = expression(expr.base, scope)
        verify(base, 'any', at, 'History')
        if (isCollectionKind(actual(base)))
          fail(at, 'History of an array is unavailable. Index an element with array.get.')
        if (!instructions[base].series) fail(at, 'History requires a series.')
        const distance = constant(expression(expr.offset, scope), at)
        if (
          typeof distance !== 'number' ||
          !Number.isSafeInteger(distance) ||
          distance < 0 ||
          distance > limits.bars
        )
          fail(at, 'History offset must be an integer from 0 to 50,000.')
        return emit({ op: 'history', base, distance }, actual(base), true, at)
      }
      case 'unary': {
        const value = expression(expr.value, scope)
        const type = ['-', '+'].includes(expr.op) ? 'number' : 'boolean'
        verify(value, type, at, expr.op)
        return call('u' + expr.op, [value], type, at)
      }
      case 'binary': {
        const left = expression(expr.left, scope),
          right = expression(expr.right, scope)
        const logical = ['and', 'or', '&&', '||'].includes(expr.op)
        const equality = expr.op === '==' || expr.op === '!='
        const comparison = ['<', '<=', '>', '>='].includes(expr.op)
        if (equality && [left, right].some((id) => isCollectionKind(actual(id))))
          fail(at, 'Compare array elements rather than array references.')
        if (equality) compatible(actual(left), actual(right), at)
        else for (const id of [left, right]) verify(id, logical ? 'boolean' : 'number', at, expr.op)
        return call(expr.op, [left, right], logical || comparison || equality ? 'boolean' : 'number', at)
      }
      case 'choice': {
        const test = expression(expr.test, scope)
        verify(test, 'boolean', at, 'Conditional')
        const yes = expression(expr.yes, scope),
          no = expression(expr.no, scope)
        return call('?:', [test, yes, no], compatible(actual(yes), actual(no), at), at)
      }
      case 'call': {
        if (expr.name === 'request.security') return translateRequest(expr, scope)
        if (expr.name.startsWith('array.')) {
          const name = expr.name.slice(6),
            signature = arrayFunctions.get(name)
          if (!signature) fail(at, 'Unknown array function ' + name + '.')
          const args = argsFor(expr, { ...signature, returns: 'missing' }, scope)
          const type = arrayType(
            name,
            args.map((id) => actual(id) as Kind),
            (message) => fail(at, message),
          )
          return emit(
            { op: 'array', name, args, guard: scopeMask.get(scope) },
            type,
            args.length > 0,
            at,
          )
        }
        const helper = (captured.get(scope) ?? helpers).get(expr.name)
        if (helper) {
          const args = argsFor(
            expr,
            { returns: 'missing', parameters: helper.parameters.map((name) => ({ name, type: 'any' })) },
            scope,
          )
          const bindings = new Map(helper.bindings)
          for (const [i, name] of helper.parameters.entries()) bindings.set(name, args[i])
          captured.set(bindings, helper.helpers)
          const mask = scopeMask.get(scope)
          if (mask !== undefined) scopeMask.set(bindings, mask)
          if (++expansionDepth > 24) fail(at, 'Function expansion is too deep.')
          try {
            return expression(helper.body, bindings)
          } finally {
            expansionDepth--
          }
        }
        const signature = signatures.get(expr.name)
        if (!signature || signature.effect) fail(at, 'Unknown value function ' + expr.name + '.')
        const args = argsFor(expr, signature, scope)
        const result =
          signature.returns === 'same'
            ? compatible(actual(args[0]), actual(args[1]), at)
            : signature.returns
        return call(expr.name, args, result, at, signature.series || hasSeries(args))
      }
    }
  }

  const header = statements.shift()
  if (
    header?.kind !== 'effect' ||
    header.value.kind !== 'call' ||
    (header.value.name !== 'indicator' && header.value.name !== 'strategy')
  ) {
    fail(start, 'Start with indicator("Name") or strategy("Name").')
  }
  const kind = header.value.name
  const options = argsFor(header.value, signatures.get(kind)!, new Map()).map((arg) =>
    constant(arg, start),
  )
  const title = options[0]
  if (typeof title !== 'string' || !title.trim()) fail(start, 'Script title cannot be empty.')
  const overlay = options[kind === 'strategy' ? 2 : 1]
  if (typeof overlay !== 'boolean') fail(start, 'Overlay requires true or false.')
  const program: CompiledScript = {
    kind,
    title,
    overlay,
    inputs,
    alertNames,
    instructions,
    effects,
    requests,
    cells,
    variables: {},
  }
  if (kind === 'strategy') {
    const [, capital, , size, sizeMode, stopLoss, takeProfit, feeBps, slippageBps, leverage, reversal] =
      options
    if (
      typeof capital !== 'number' ||
      capital <= 0 ||
      typeof size !== 'number' ||
      size <= 0 ||
      (sizeMode !== 'percentEquity' && sizeMode !== 'fixedNotional' && sizeMode !== 'fixedQty') ||
      (sizeMode === 'percentEquity' && size > 100) ||
      typeof stopLoss !== 'number' ||
      stopLoss < 0 ||
      stopLoss >= 100 ||
      typeof takeProfit !== 'number' ||
      takeProfit < 0 ||
      takeProfit >= 100 ||
      (feeBps !== undefined && (typeof feeBps !== 'number' || feeBps < 0 || feeBps > 10_000)) ||
      (slippageBps !== undefined &&
        (typeof slippageBps !== 'number' || slippageBps < 0 || slippageBps >= 10_000)) ||
      typeof leverage !== 'number' ||
      leverage < 1 ||
      leverage > 100 ||
      (reversal !== 'flat' && reversal !== 'reverse')
    )
      fail(start, 'Invalid strategy capital, sizing, risk, fees, slippage or leverage.')
    program.strategy = {
      capital,
      size,
      sizeMode,
      stopLoss,
      takeProfit,
      feeBps,
      slippageBps,
      leverage,
      reversal,
    }
  }
  function declareInput(expr: Extract<Expr, { kind: 'call' }>, name: string, scope: Scope) {
    const kind = expr.name.slice('input.'.length) as InputKind
    const signature = inputSignatures.get(kind)
    if (!signature) fail(expr.at, 'Unknown input type ' + kind + '.')
    const [value, title, third, fourth, fifth] = argsFor(expr, signature, scope).map((arg) =>
      constant(arg, expr.at),
    )
    const numeric = kind === 'int' || kind === 'float'
    const options =
      kind === 'select' && typeof third === 'string'
        ? third.split('|').map((item) => item.trim())
        : undefined
    if (
      options &&
      (options.length < 2 ||
        options.length > 40 ||
        options.some((option) => !option) ||
        new Set(options).size !== options.length)
    )
      fail(expr.at, 'Provide 2 to 40 distinct options separated by |.')
    const input: Input = {
      id: name,
      kind,
      default: value as Input['default'],
      title: String(title || name),
      description: String((numeric ? fifth : kind === 'select' ? fourth : third) ?? ''),
      options,
      min: numeric ? (third as number | undefined) : undefined,
      max: numeric ? (fourth as number | undefined) : undefined,
    }
    if (!validInput(input, value)) fail(expr.at, 'Input default or range is invalid.')
    inputs.push(input)
    return emit({ op: 'input', name }, signature.returns as Kind, !!signature.series, expr.at)
  }
  const entryIds = new Set<string>(),
    closeIds = new Map<string, Location>()
  type Variable = { id: number; type: Kind }
  function block(
    statements: Statement[],
    scope: Scope,
    variables = new Map<string, Variable>(),
    guard?: number,
  ) {
    if (guard !== undefined) scopeMask.set(scope, guard)
    const update = (name: string, expressionId: number, at: Location) => {
      const variable = variables.get(name)
      if (!variable) fail(at, 'Only a persistent variable can be reassigned.')
      verify(expressionId, variable.type, at, name)
      const assigned =
        guard === undefined
          ? expressionId
          : call('?:', [guard, expressionId, scope.get(name)!], variable.type, at)
      cells[variable.id] = assigned
      scope.set(name, assigned)
    }
    for (const stmt of statements) {
      if (stmt.kind === 'update') {
        update(stmt.name, expression(stmt.value, scope), stmt.at)
        continue
      }
      if (stmt.kind === 'let' || stmt.kind === 'function' || stmt.kind === 'state') {
        if (
          scope.has(stmt.name) ||
          helpers.has(stmt.name) ||
          marketKinds.has(stmt.name) ||
          metadata.has(stmt.name) ||
          signatures.has(stmt.name) ||
          ['input', 'ta', 'math', 'color', 'direction'].includes(stmt.name)
        )
          fail(stmt.at, 'Name ' + stmt.name + ' is already defined or reserved.')
        if (stmt.kind === 'function') {
          if (guard !== undefined) fail(stmt.at, 'Declare functions at the top level.')
          helpers.set(stmt.name, {
            parameters: stmt.parameters,
            body: stmt.body,
            bindings: new Map(scope),
            helpers: new Map(helpers),
          })
          continue
        }
        const initializer = stmt.value
        if (stmt.kind === 'state') {
          const initial = expression(initializer, scope)
          const annotations = new Map<string, Kind>([
            ['float', 'number'],
            ['int', 'number'],
            ['bool', 'boolean'],
            ['string', 'string'],
            ['color', 'color'],
          ])
          const type = stmt.annotation ? annotations.get(stmt.annotation) : actual(initial)
          if (!type || typeof type !== 'string' || type === 'missing' || instructions[initial].series)
            fail(stmt.at, 'A persistent variable requires a typed scalar initializer.')
          verify(initial, type, stmt.at, stmt.name)
          const id = cells.length
          const reader = emit({ op: 'cell', id, initial, guard }, type, true, stmt.at)
          cells.push(reader)
          variables.set(stmt.name, { id, type })
          scope.set(stmt.name, reader)
          continue
        }
        const isInput = initializer.kind === 'call' && initializer.name.startsWith('input.')
        if (isInput && guard !== undefined) fail(stmt.at, 'Declare inputs at the top level.')
        const value = isInput
          ? declareInput(initializer, stmt.name, scope)
          : expression(initializer, scope)
        scope.set(stmt.name, value)
        continue
      }
      if (stmt.kind === 'if') {
        const test = expression(stmt.test, scope)
        verify(test, 'boolean', stmt.at, 'If')
        const yes = call('if-true', [test], 'boolean', stmt.at)
        const no = call('if-false', [test], 'boolean', stmt.at)
        const mask = (branch: number) =>
          guard === undefined ? branch : call('and', [guard, branch], 'boolean', stmt.at)
        const branch = (statements: Statement[], guard: number) => {
          const child = new Map(scope)
          block(statements, child, new Map(variables), guard)
          for (const name of variables.keys()) scope.set(name, child.get(name)!)
        }
        branch(stmt.yes, mask(yes))
        if (stmt.no.length) branch(stmt.no, mask(no))
        continue
      }
      const expr = stmt.value
      if (expr.kind !== 'call') fail(stmt.at, 'Expected a plot, alert or strategy statement.')
      if (expr.name.startsWith('array.') && mutations.has(expr.name.slice(6))) {
        const first = expr.args.find((arg, i) => arg.name === 'items' || (i === 0 && !arg.name))?.value
        if (first?.kind !== 'name') fail(expr.at, 'An array mutation needs a named persistent array.')
        update(first.name, expression(expr, scope), expr.at)
        continue
      }
      const signature = signatures.get(expr.name)
      if (!signature?.effect || expr.name === 'indicator' || expr.name === 'strategy')
        fail(expr.at, 'Unknown statement ' + expr.name + '.')
      const args = argsFor(expr, signature, scope)
      if (expr.name === 'alertcondition') {
        const name = constant(args[1], expr.at)
        if (typeof name !== 'string' || !name.trim() || alertNames.includes(name))
          fail(expr.at, 'Alert titles must be nonempty and unique.')
        alertNames.push(name)
      }
      if (expr.name.startsWith('strategy.')) {
        if (kind !== 'strategy') fail(expr.at, 'Strategy orders require a strategy declaration.')
        const id = constant(args[0], expr.at)
        if (typeof id !== 'string' || !id.trim()) fail(expr.at, 'Order ID must be a nonempty string.')
        if (expr.name === 'strategy.entry') {
          const direction = constant(args[1], expr.at)
          if (direction !== 'long' && direction !== 'short')
            fail(expr.at, 'Expected direction.long or direction.short.')
          entryIds.add(id)
        } else {
          const side = constant(args[1], expr.at)
          if (side !== undefined && side !== 'long' && side !== 'short')
            fail(expr.at, 'Close side must be direction.long or direction.short.')
          closeIds.set(id, expr.at)
        }
      }
      effects.push({ id: String(effects.length), name: expr.name, args, guard, at: expr.at })
    }
  }
  const globalScope = new Map<string, number>()
  block(statements, globalScope)
  program.variables = Object.fromEntries(globalScope)
  if (entryIds.size > 1) fail(start, 'A strategy uses one position ID.')
  for (const [id, at] of closeIds)
    if (!entryIds.has(id)) fail(at, 'No entry uses position ID ' + id + '.')
  if (requests.length || effects.some((effect) => effect.name === 'debug.log')) {
    const roots = effects
      .filter((effect) => effect.name !== 'debug.log')
      .flatMap((effect) => (effect.guard === undefined ? effect.args : [...effect.args, effect.guard]))
    program.required = dependencies(instructions, [
      ...roots,
      ...cells,
      ...instructions.flatMap(({ operation }, index) => (operation.op === 'cell' ? [index] : [])),
    ])
    program.debugRequired = dependencies(instructions, [
      ...program.required,
      ...globalScope.values(),
      ...effects
        .filter((effect) => effect.name === 'debug.log')
        .flatMap((effect) =>
          effect.guard === undefined ? effect.args : [...effect.args, effect.guard],
        ),
    ])
  }
  const stateful = new Set<number>()
  for (const [i, { operation, at }] of instructions.entries()) {
    const dependent =
      operation.op === 'cell' ||
      operation.op === 'array' ||
      ((operation.op === 'history' || operation.op === 'field') && stateful.has(operation.base)) ||
      (operation.op === 'call' && operation.args.some((id) => stateful.has(id)))
    if (!dependent) continue
    if (operation.op === 'call' && operation.name.startsWith('ta.'))
      fail(at, 'Apply TA before combining it with persistent state.')
    stateful.add(i)
  }
  if (stateful.size) program.stateful = [...stateful]
  return program
}
