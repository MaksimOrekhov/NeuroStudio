import test from 'node:test'
import assert from 'node:assert/strict'
import { groups, verify, conditions } from './matrix.mjs'

test('two seeds per pose, neutral IDs, complete four-condition blocks', () => {
  const plan = groups()
  assert.equal(plan.length, 6)
  assert.equal(new Set(plan.map(g => g.seed)).size, 6)
  assert.equal(new Set(plan.flatMap(g => g.jobs.map(j => j.name))).size, 24)
  for (const pose of ['P1', 'P2', 'P3']) {
    assert.equal(plan.filter(g => g.pose === pose).length, 2)
  }
  for (const g of plan) {
    assert.deepEqual(g.jobs.map(j => j.name), [...'KLMN'].map(k => g.id + '-' + k))
    assert.deepEqual(g.jobs.map(j => [j.method, j.strength, j.end]).sort(), [...conditions].sort())
  }
})

test('the trace distinguishes full, attenuated, gated and unconditioned sampling', () => {
  const trace = { kind: 'KSampler', ms: 1 }
  const result = { trace: [trace] }
  verify(result, { strength: 0 })
  const early = { strength: 0.7, end: 0.75 }
  Object.assign(trace, {
    path: 'sd-scripts', tokens: 90 * 136, residual: 0.01,
    calls: Array.from({ length: 35 }, (_, i) => [1 - i / 36, i <= 18 ? 0.7 : null])
  })
  verify(result, early)
  assert.throws(() => verify(result, { strength: 0 }))
  assert.throws(() => verify(result, { strength: 0.7, end: 1 }))
  trace.calls[18][1] = null
  assert.throws(() => verify(result, early))
  trace.calls = trace.calls.map(([sigma]) => [sigma, 1])
  verify(result, { strength: 1, end: 1 })
  assert.throws(() => verify(result, early))
  assert.throws(() => verify(result, { strength: 0.7, end: 1 }))
  trace.residual = 0
  assert.throws(() => verify(result, { strength: 1, end: 1 }))
})
