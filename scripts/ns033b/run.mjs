// Deliberately separate from NeuroStudio. No automatic retries or new planning.
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import sharp from 'sharp'
import { applyParams, boosterOff, ComfyClient, graphImageSize, loadWorkflow, MODELS } from '../../src/comfy.ts'
import { groups, conditions, verify, plannedSeeds } from './matrix.mjs'

const mode = process.argv[2]
assert.ok(['check', 'run'].includes(mode))
const dir = 'output/ns033b/'
const out = dir + 'reveal/'
const read = f => fs.readFileSync(f, 'utf8')
const json = f => JSON.parse(read(f))
const sha = data => createHash('sha256').update(data).digest('hex')
const save = (f, data) => fs.writeFileSync(out + f, Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2), { flag: 'wx' })

const trace = () => read(dir + 'runtime/trace.jsonl').trim().split('\n').map(s => JSON.parse(s))
const client = new ComfyClient('http://127.0.0.1:8254', fetch, 45000)
const graph = await loadWorkflow('workflows/anima-crimson-oath.api.json')
const sampler = graph['90:76'].inputs
assert.deepEqual(graphImageSize(graph), [1440, 2176])
assert.ok(boosterOff(graph))
assert.deepEqual([graph['90:79'].inputs.value, graph['90:86'].inputs.value,
  sampler.sampler_name, sampler.scheduler, sampler.denoise], [35, 4, 'er_sde', 'simple', 1])
const apply = 'AnimaLLLiteApply_sdscripts'
const adapter = 'anima_3dpose_6200.safetensors'
const info = await client.objectInfo()
const queue = await client.queue()
assert.equal(queue.queue_running.length + queue.queue_pending.length, 0)
assert.ok(info[apply].input.required.lllite_name[0].includes(adapter))
assert.equal(sha(fs.readFileSync('output/ns033a/controlnet/' + adapter)),
  '97542346a658d23ca65368b568aa9aaf2486ccda8942612983aaffdc986cd495')
const negative = graph['90:75'].inputs.text.replace(/,crossed hips,crossed legs, one leg forward, tilted head$/, '')
assert.notEqual(negative, graph['90:75'].inputs.text)
if (!fs.existsSync(out + 'key.json')) {
  assert.equal(mode, 'check')
  save('key.json', { groups: groups(), negative })
}
const plan = json(out + 'key.json')
assert.equal(plan.negative, negative)
assert.deepEqual(plan.groups.map(g => [g.pose, g.seed]),
  plannedSeeds.map(g => [g.pose, g.seed]))
const jobs = []
for (const { id, pose, seed, jobs: group } of plan.groups) {
  assert.match(id, /^P[123]-\d+$/)
  assert.equal(id, pose + '-' + seed)
  const positive = read(out + 'poses/' + pose + '/positive.txt')
  assert.ok(positive.trim().length > 0)
  const bytes = fs.readFileSync(out + 'poses/' + pose + '/mesh.png')
  const meta = await sharp(bytes).metadata()
  assert.deepEqual([meta.width, meta.height, meta.channels], [1440, 2176, 3])
  const image = pose + '.png'
  const input = dir + 'runtime/input/' + image
  if (!fs.existsSync(input)) fs.writeFileSync(input, bytes, { flag: 'wx' })
  assert.equal(sha(fs.readFileSync(input)), sha(bytes))
  for (const [method, strength, end] of conditions) {
    const job = group.find(x => x.method === method)
    const { name } = job
    assert.equal(name, id + '-' + 'KLMN'[group.indexOf(job)])
    assert.deepEqual([job.strength, job.end], [strength, end])
    const g = applyParams(graph, { unet: MODELS['crimson-oath-v03'], seed, positive, negative, filenamePrefix: 'pilot/' + name })
    if (strength) {
      const ks = g['90:76'].inputs
      g.control = { class_type: 'LoadImage', inputs: { image } }
      g.pose = { class_type: apply, inputs: { strength, start_percent: 0, end_percent: end,
        preserve_wrapper: true, lllite_name: adapter, image: ['control', 0], model: ks.model } }
      ks.model = ['pose', 0]
    }
    for (const node of Object.values(g)) assert.ok(info[node.class_type], node.class_type)
    jobs.push({ ...job, inputHash: strength ? sha(bytes) : null, g })
  }
}
assert.equal(new Set(jobs.map(j => j.name)).size, 24)
const manifest = jobs.map(({ g, name, inputHash }) => [name, sha(JSON.stringify(g)), inputHash])
if (mode === 'check') {
  if (!fs.existsSync(out + 'manifest.json')) save('manifest.json', manifest)
  assert.deepEqual(json(out + 'manifest.json'), manifest)
  console.log('Validated 24 graphs, 3 RGB controls and required node types')
  process.exit(0)
}
assert.deepEqual(json(out + 'manifest.json'), manifest)
const clientId = randomUUID()
for (const [i, job] of jobs.entries()) {
  const { name, method, inputHash, g } = job
  const path = name + '/'
  fs.mkdirSync(out + name)
  save(path + 'workflow.json', g)
  const lines = trace().length
  const samples = []
  const monitor = spawn('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits', '-lms', '250'], { windowsHide: true })
  let buffer = ''
  monitor.stdout.on('data', data => {
    const rows = (buffer + data).split(/\r?\n/)
    buffer = rows.pop()
    for (const row of rows) if (/^\d+$/.test(row.trim())) samples.push([Date.now(), Number(row)])
  })
  try {
    const start = Date.now()
    const id = await client.submit(g, clientId)
    save(path + 'submitted.json', { id, start })
    const { images, history } = await client.waitForImages(id, 1200000)
    assert.equal(images.length, 1)
    const png = await client.download(images[0])
    const end = Date.now()
    save(path + 'original.png', png)
    save(path + 'history.json', history)
    assert.deepEqual(history.prompt[2], g)
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1440, 2176])
    const times = Object.fromEntries(history.status.messages.map(([k, v]) => [k, v.timestamp]))
    const result = { name, method, inputHash, start, end, ms: end - start,
      executionMs: times.execution_success - times.execution_start,
      sha256: sha(png), trace: trace().slice(lines), peakMiB: Math.max(...samples.map(s => s[1])), samples }
    save(path + 'result.json', result)
    assert.ok(samples.length > 0)
    verify(result, job)
    console.log(i + 1, 'of 24 verified')
  } finally {
    monitor.kill()
  }
}
