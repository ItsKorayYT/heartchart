# Heartchart Script language reference

## Grammar

```text
program     = ("indicator" | "strategy") "(" arguments ")" NEWLINE statement*
statement   = IDENT "=" expression NEWLINE
            | "fn" IDENT "(" [ IDENT ("," IDENT)* ] ")" "=" expression NEWLINE
            | effect-call NEWLINE
            | "if" expression NEWLINE INDENT statement+ DEDENT
              [ "else" NEWLINE INDENT statement+ DEDENT ]
expression  = conditional expression over infix, prefix, and postfix operators
atom        = NUMBER | STRING | "true" | "false" | "na" | IDENT
            | "(" expression ")" | value-call
postfix     = "." IDENT | "[" expression "]"
value-call  = [ IDENT "." ] IDENT "(" [ arguments ] ")"
arguments   = argument ("," argument)* [ "," ]
argument    = [ IDENT "=" ] expression
```

Use spaces for indentation. Nested blocks align to an existing indentation level. The editor inserts four spaces for a new branch. Parentheses and brackets allow line continuations. `//` starts a comment outside strings. Strings use double quotes and JSON escapes. Numbers support decimals and scientific notation. Colors are string literals with six or eight hex digits and a leading `#`.

Highest precedence first:

| Operators | Meaning |
| --- | --- |
| `.field` and `[offset]` | Record selection and history |
| `^` | Exponentiation, right-associative |
| `-x`, `+x`, `!x`, `not x` | Prefix operators |
| `*`, `/`, `%` | Multiplication, division, remainder |
| `+`, `-` | Addition and subtraction |
| `<`, `<=`, `>`, `>=` | Numeric comparisons |
| `==`, `!=` | Equality |
| `and`, `&&` | Logical conjunction |
| `or`, `\|\|` | Logical disjunction |
| `test ? yes : no` | Conditional expression |

## Types and scope

A value has a type and is either scalar or a series. Scalars include literals, metadata, and most inputs. Market samples, indicators and expressions derived from them are series. Numeric values use floating-point arithmetic. Booleans, strings, colors and numbers have no implicit numeric or truth conversions. Structured results expose only their declared fields. Plot titles and settings such as lookbacks, plot colors, and widths require scalar arguments. Declaration values and history offsets require literals or aliases to literals.

Ordinary bindings are immutable, evaluated in source order and scoped to the enclosing block. Persistent bindings use `var` and `:=`. See [persistent state and collections](script-state-and-drawings.md). A branch-local name is unavailable outside that branch. A top-level function has a single expression body and captures earlier bindings and functions. Its argument and result types are inferred at each call. Function parameters are local to the function. Recursion, loops, forward references, and effect calls in a value expression are prohibited. Function expansion is bounded. A helper that is never called generates no executable instructions.

```hcs
indicator("Deviation")
fn deviation(source, average) = source - average
plot(deviation(close, ta.sma(close, 20)), "Deviation")
```

Positional arguments precede named arguments. Each named argument can be provided once. The compiler validates argument names, arity and types. Runtime validation checks values that depend on configurable inputs.

## Time and missing data

`close[0]` is the current close, and `close[1]` is the previous candle in the supplied sequence. History indexing accepts a nonnegative integer literal up to 50,000 and returns `na` before the beginning of the sequence. Missing, invalid and not-yet-warmed samples are `na`. Arithmetic and comparisons propagate missing values. `isna(value)` detects them and `nz(value, replacement)` replaces them explicitly.

For three-valued logic, `false and na` is false and `true or na` is true. Other uncertain logical results are missing. An `if` or `else` effect executes only when the branch test is definitively true or false respectively. A conditional expression with a missing test returns `na`. Expressions in branches keep their own complete time series, so conditional output does not affect the warmup of a referenced moving average.

All history, signals and rolling windows are causal. `bar_index` starts at zero at the beginning of supplied history. It can change when the chart loads earlier history. The same source, settings, ordered market series and confirmation boundary produce the same outputs.

## Declarations and inputs

`indicator(title, overlay=false)` uses a separate panel by default. `strategy(title, initial_capital=10000, overlay=true, size=10, size_mode="percentEquity", stop_loss=0, take_profit=0, fee_bps=na, slippage_bps=na, leverage=1)` configures a simulated strategy. Size modes are `percentEquity`, `fixedNotional`, and `fixedQty`. Stop loss and take profit are percentages of entry price, with zero disabling each. Leverage is applied only where permitted by the market and simulator.

Declare inputs as top-level assignments:

| Function | Example |
| --- | --- |
| `input.int` | `input.int(14, "Period", min=1, max=500)` |
| `input.float` | `input.float(1.5, "Multiplier", min=0.1)` |
| `input.bool` | `input.bool(true, "Show signals")` |
| `input.color` | `input.color("#a78bfa", "Line color")` |
| `input.source` | `input.source(close, "Source")` |
| `input.select` | `input.select("Fast", "Mode", options="Fast\|Slow")` |

Each input accepts a `description` string. Options in `input.select` are distinct strings separated by a vertical bar.
