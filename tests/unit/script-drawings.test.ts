import { expect, it } from 'vitest'
import { compile } from '../../src/lib/script/compiler'
import { execute } from '../../src/lib/script/runtime'

const bars = Array.from({ length: 4 }, (_, i) => ({
  timestamp: Date.UTC(2025, 0, 1, i),
  close: i + 10,
  open: i + 10,
  high: i + 11,
  low: i + 9,
}))
it('replaces drawings by ID and reconstructs chronological visibility and deletion', () => {
  const script = compile(
    'indicator("objects", true)\ndraw.line("L", 0, low, bar_index, high, extend="right")\nif bar_index == 1\n    draw.visible("L", false)\n    draw.marker("mark", bar_index, low)\nif bar_index == 2\n    draw.delete("mark")\n    draw.visible("L", true)\n    draw.cell("dashboard", 0, 0, "Active")',
  )
  expect(execute(script, bars.slice(0, 2)).drawings).toMatchObject([
    { id: 'L', coordinates: [0, 10, 1, 12], visible: false },
    { id: 'mark', visible: true },
  ])
  expect(execute(script, bars).drawings).toMatchObject([
    { id: 'L', coordinates: [0, 12, 3, 14], visible: true, extend: 'right' },
    { id: 'dashboard', kind: 'cell', text: 'Active' },
  ])
  expect(() => execute(compile('indicator("bad")\ndraw.level("@@", close)'), bars)).toThrow('Drawing ID')
  const many = compile(
    'indicator("many")\n' +
      Array.from({ length: 65 }, (_, i) => 'draw.level("id-' + i + '", close)').join('\n'),
  )
  expect(() => execute(many, bars)).toThrow('64 drawing objects')
})
