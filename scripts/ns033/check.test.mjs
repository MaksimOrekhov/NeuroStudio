// node --test scripts/ns033/check.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('one prompt pair per pose, independent four-way groups and a private key', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'ns033-plan-'))
  t.after(() => rm(cwd, { force: true, recursive: true }))
  const planner = fileURLToPath(new URL('../ns033-pilot.mjs', import.meta.url))
  const run = () => spawnSync(process.execPath, [planner], { cwd, encoding: 'utf8' })
  const read = name => readFile(join(cwd, 'output/ns-033', name), 'utf8')
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  const key = await read('key.json')
  const { groups, version } = JSON.parse(key)
  assert.equal(version, 2)
  assert.equal(groups.length, 6)
  assert.equal(new Set(groups.map(g => g.seed)).size, 6)
  const images = new Set()
  for (const pose of ['ND-P26', 'ND-P33', 'ND-P38']) {
    const pair = groups.filter(g => g.pose === pose)
    assert.equal(pair.length, 2)
    for (const g of pair) {
      assert.equal(g.positive, pose + '/positive.txt')
      assert.equal(g.negative, pose + '/negative.txt')
      assert.equal(g.id, pose + '-' + g.seed)
      assert.deepEqual(g.jobs.map(j => j.method).sort(),
        ['anima_3dpose_6200', 'anima_3dpose_outline_7000', 'depth-1', 'text'])
      for (const [i, job] of g.jobs.entries()) {
        assert.equal(job.image, g.id + '-' + 'ABCD'[i] + '.png')
        const input = { 'depth-1': 'depth', anima_3dpose_6200: 'mesh', anima_3dpose_outline_7000: 'outline' }[job.method]
        assert.equal(job.control, input ? pose + '/' + input + '.png' : null)
        images.add(job.image)
      }
    }
  }
  assert.equal(images.size, 24)
  const csv = await read('review.csv')
  assert.doesNotMatch(csv, /text|mesh|outline|depth|6200|7000/i)
  const [header, ...rows] = csv.trim().split('\r\n')
  assert.equal(rows.length, 24)
  for (const row of rows) {
    assert.equal(row.split(',').length, header.split(',').length)
    assert.ok(images.delete(row.split(',')[1]))
  }
  assert.notEqual(run().status, 0)
  assert.equal(await read('key.json'), key)
})
