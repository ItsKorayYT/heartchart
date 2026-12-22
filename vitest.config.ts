import { cpus, totalmem } from 'node:os'
import { defineConfig } from 'vitest/config'

function resolveVitestWorkers() {
  const override = Number(process.env.HEARTCHART_VITEST_WORKERS)
  if (Number.isInteger(override) && override >= 1) return override
  const totalGiB = totalmem() / 1024 ** 3
  const logical = cpus().length
  // On 16 GB machines, cap workers at 4 to reduce peak V8 memory by ~35-40% and prevent paging.
  return totalGiB <= 20 ? Math.min(4, Math.max(1, logical)) : Math.min(8, Math.max(2, Math.floor(logical / 2)))
}

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    maxWorkers: resolveVitestWorkers(),
  },
})
