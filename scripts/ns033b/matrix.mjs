import { randomInt } from 'node:crypto'
import assert from 'node:assert/strict'

export const conditions = [
  ['text', 0, 1],
  ['full', 1, 1],
  ['soft', 0.7, 1],
  ['early', 0.7, 0.75],
]

export const plannedSeeds = [[280105, 280205], [280102, 280202], [280103, 280203]]
  .flatMap((seeds, i) => seeds.map(seed => ({ pose: 'P' + (i + 1), seed })))

export function groups() {
  return plannedSeeds.map(({ pose, seed }) => {
    const id = pose + '-' + seed
    const order = [...conditions]
    for (let j = order.length - 1; j > 0; j--) {
      const k = randomInt(j + 1)
      ;[order[j], order[k]] = [order[k], order[j]]
    }
    return { id, pose, seed, jobs: order.map(([method, strength, end], idx) => ({
      name: id + '-' + 'KLMN'[idx], method, strength, end
    })) }
  })
}

export function verify(result, job) {
  const ks = result.trace.find(t => t.kind === 'KSampler')
  assert.ok(ks?.ms > 0)
  if (job.strength === 0) {
    assert.equal(ks.path, undefined)
    assert.equal(ks.calls, undefined)
    return
  }
  assert.equal(ks.path, 'sd-scripts')
  assert.ok(ks.residual > 0 && Number.isFinite(ks.residual))
  assert.equal(ks.tokens, 90 * 136)
  assert.equal(ks.calls.length, 35)
  assert.equal(ks.calls[0][1], job.strength)
  assert.equal(ks.calls.at(-1)[1], job.end === 1 ? job.strength : null)
  for (const [sigma, value] of ks.calls) {
    assert.ok(Number.isFinite(sigma))
    // Anima shift=3, percent_to_sigma(p) = 3(1-p)/(1+2(1-p)).
    const threshold = 3 * (1 - job.end) / (1 + 2 * (1 - job.end))
    assert.equal(value, sigma >= threshold && sigma <= 1 ? job.strength : null)
  }
}
