// Deliberately separate from NeuroStudio. No automatic retries or new planning.
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import sharp from 'sharp'
import { applyDepth, applyParams, boosterOff, ComfyClient, graphImageSize, loadWorkflow, MODELS } from '../../src/comfy.ts'

const mode = process.argv[2]
assert.ok(['check', 'smoke', 'rest'].includes(mode))
const root = 'output/ns-033/'
const dir = 'output/ns033a/'
const out = dir + 'reveal/'
const read = f => fs.readFileSync(f, 'utf8')
const json = f => JSON.parse(read(f))
const sha = data => createHash('sha256').update(data).digest('hex')
const save = (f, data) => fs.writeFileSync(out + f, Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2), { flag: 'wx' })
const plan = json(root + 'key.json')
const trace = () => read(dir + 'runtime/trace.jsonl').trim().split('\n').map(s => JSON.parse(s))
const client = new ComfyClient('http://127.0.0.1:8253', fetch, 45000)
const graph = await loadWorkflow('workflows/anima-crimson-oath.api.json')
const sampler = graph['90:76'].inputs
assert.deepEqual(graphImageSize(graph), [1440, 2176])
assert.ok(boosterOff(graph))
assert.deepEqual([graph['90:79'].inputs.value, graph['90:86'].inputs.value,
  sampler.sampler_name, sampler.scheduler, sampler.denoise], [35, 4, 'er_sde', 'simple', 1])
const methods = ['text', 'depth-1', 'anima_3dpose_6200', 'anima_3dpose_outline_7000']
const apply = 'AnimaLLLiteApply_sdscripts'
const depth = 'anima-lllite-depth-1.safetensors'
const info = await client.objectInfo()
const queue = await client.queue()
assert.equal(queue.queue_running.length + queue.queue_pending.length, 0)
assert.ok(info.ModelPatchLoader.input.required.name[0].includes(depth))
assert.ok(info.AnimaLLLiteApply && info.LoadImage)
for (const name of methods.slice(2)) assert.ok(info[apply].input.required.lllite_name[0].includes(name + '.safetensors'))
assert.equal(plan.version, 2)
assert.equal(plan.model, 'crimson-oath-v03')
assert.equal(plan.groups.length, 6)
assert.equal(new Set(plan.groups.map(g => g.seed)).size, 6)
const jobs = []
for (const group of plan.groups) {
  const { pose, seed } = group
  assert.ok(/^ND-P(26|33|38)$/.test(pose))
  assert.equal(plan.groups.filter(g => g.pose === pose).length, 2)
  assert.equal(group.positive, pose + '/positive.txt')
  assert.equal(group.negative, pose + '/negative.txt')
  const positive = read(root + group.positive)
  const negative = read(root + group.negative)
  assert.equal(negative, graph['90:75'].inputs.text)
  assert.ok(positive.includes('adult woman'))
  assert.deepEqual(group.jobs.map(j => j.method).sort(), [...methods].sort())
  for (const [index, method] of methods.entries()) {
    const job = group.jobs.find(j => j.method === method)
    const name = job.image.slice(0, -4)
    assert.match(name, /^ND-P\d\d-\d+-[ABCD]$/)
    let g = applyParams(graph, { unet: MODELS[plan.model], seed, positive, negative, filenamePrefix: 'pilot/' + name })
    let inputHash = null
    if (index) {
      const file = ['','depth.png','mesh.png','outline.png'][index]
      assert.equal(job.control, pose + '/' + file)
      const bytes = fs.readFileSync(root + job.control)
      inputHash = sha(bytes)
      assert.equal(inputHash, sha(fs.readFileSync(dir + 'references/' + job.control)))
      const stats = await sharp(bytes).metadata()
      assert.deepEqual([stats.width, stats.height, stats.channels], [1440, 2176, 3])
      const image = pose + '-' + file
      const input = dir + 'runtime/input/' + image
      if (!fs.existsSync(input)) fs.writeFileSync(input, bytes, { flag: 'wx' })
      assert.equal(sha(fs.readFileSync(input)), inputHash)
      const settings = { strength: index === 3 ? 2 : 1, start_percent: 0, end_percent: 1 }
      if (index === 1) {
        g = applyDepth(g, { image, adapter: depth, strength: 1, startPercent: 0, endPercent: 1 })
      } else {
        const ks = g['90:76'].inputs
        g.control = { class_type: 'LoadImage', inputs: { image } }
        g.pose = { class_type: apply, inputs: { ...settings, preserve_wrapper: true,
          lllite_name: method + '.safetensors', image: ['control', 0], model: ks.model } }
        ks.model = ['pose', 0]
      }
    }
    for (const node of Object.values(g)) assert.ok(info[node.class_type], node.class_type)
    jobs.push({ name, method, inputHash, g, index })
  }
}
assert.equal(new Set(jobs.map(j => j.name)).size, 24)
console.log('Validated 24 graphs, 9 controls and required node types')
if (mode === 'check') process.exit(0)

function verify(result, index) {
  const ks = result.trace.find(t => t.kind === 'KSampler')
  assert.ok(ks && ks.ms > 0)
  if (index) {
    assert.equal(ks.path, index === 1 ? 'core' : 'sd-scripts')
    assert.ok(ks.residual > 0 && Number.isFinite(ks.residual))
    assert.equal(ks.tokens, 90 * 136)
  } else assert.equal(ks.path, undefined)
}

const clientId = randomUUID()
for (const [i, job] of jobs.entries()) {
  const { name, method, inputHash, g, index } = job
  if (i >= 4 && mode === 'smoke') break
  const path = name + '/'
  if (i < 4 && mode === 'rest') {
    verify(json(out + path + 'result.json'), index)
    assert.deepEqual(json(out + path + 'workflow.json'), g)
    continue
  }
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
    verify(result, index)
    console.log(i + 1, 'of 24 verified')
  } finally {
    monitor.kill()
  }
}
