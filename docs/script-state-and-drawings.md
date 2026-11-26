# Persistent state, collections and drawings

## State

Declare a persistent binding with `var name = initializer`. A scalar initializer may use literals and scalar inputs. Use an explicit type for missing initial values, such as `var float highest = na`. An explicit `:=` assignment updates the nearest visible persistent binding. `float` and `int` use the existing numeric storage. `bool`, `string` and `color` are also supported.

A block-local slot initializes when that block first executes and remains local. A script advances state once per supplied bar in chronological order. Provisional reevaluation starts from the original historical data, so repeated candle updates do not double-count state. Guard operations with `bar.confirmed` when state should only change on a confirmed candle. Replay restart, instance removal, and each research run start fresh state.

Expression helpers can take values and arrays from persistent bindings. Function-local state and mutable TA inputs are reserved for a future extension. Compute an indicator from the raw series before combining it with a persistent value. Loops and recursive functions are outside this release.

## Arrays

Create an array with `array.new_float()`, `array.new_bool()`, or `array.new_string()`. Index with `array.get(items, index)` using zero-based offsets. `array.set`, `push`, `pop`, `shift`, `unshift`, `insert`, `remove`, `clear` and `sort` can update a named persistent array as statements. As expressions, they produce a modified copy. `array.copy` produces an independent copy, and assignments preserve value semantics.

`array.size` returns length and `array.index_of` returns the first match or −1. Numeric arrays support `min`, `max`, `sum`, `avg`, `median`, and population `stdev`. Statistics skip missing items and return missing for an empty sample. A read outside the array returns missing. An invalid indexed write raises a diagnostic.

Collections allow up to 256 primitive elements. Arrays of arrays, array history references, and script-managed allocation outside the runtime budget are prohibited. The tested **Array Rolling Statistics** example shows how to bound a rolling sample.

## Drawings

| Function | Operation |
| --- | --- |
| `draw.line(id, x1, y1, x2, y2, color, width, extend, opacity)` | Create or update a line. Extension accepts `none`, `right`, or `both`. |
| `draw.level(id, y, color, width, opacity)` | Horizontal level across the pane |
| `draw.box(id, x1, y1, x2, y2, color, opacity)` | Filled box |
| `draw.label(id, x, y, text, color, opacity)` | Text at a bar and price |
| `draw.marker(id, x, y, color, opacity)` | Marker at a bar and price |
| `draw.background(id, from, to, color, opacity)` | Highlight a range of bar indices |
| `draw.cell(id, row, column, text, color)` | Screen-anchored table cell |
| `draw.visible(id, visible)` | Set visibility for an ID or table |
| `draw.delete(id)` | Remove an ID or table |

Pass the applicable optional styles. The editor’s Reference section lists defaults. Coordinates are relative to the raw loaded bars. A missing coordinate or an out-of-range bar coordinate suppresses creation. The x domain is 0 through 50,000. Table rows and columns are 0 through 11.

A stable ID updates an existing object. Each script instance has 64 object or cell slots, and each ID is 1–64 letters, digits, spaces, dots, dashes or underscores. The script canvas owns these objects. Visibility, disposal and ownership follow the script indicator’s `hcs:` ID. The renderer does not use manual drawing-book storage.

See the tested **Supply and Demand Zones**, **Recent Fair Value Gap**, and **Momentum Dashboard** examples.
