// Local review only. Never copy a result directory or a ComfyUI filename into the blind set.
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import sharp from 'sharp'

const root = 'output/ns033a/'
const blind = root + 'blind/'
const plan = JSON.parse(fs.readFileSync('output/ns-033/key.json', 'utf8'))
const hash = x => createHash('sha256').update(x).digest('hex')
const rgb = async x => hash(await sharp(x).raw().toBuffer())
for (const part of ['sheets', 'poses', 'images']) fs.mkdirSync(blind + part, { recursive: true })
fs.copyFileSync('output/ns-033/review.csv', blind + 'review.csv')

async function plain(src, dst) {
  const x = fs.readFileSync(src)
  const chunks = [x.subarray(0, 8)]
  let i = 8
  while (i < x.length) {
    const n = x.readUInt32BE(i) + 12
    const type = x.toString('ascii', i + 4, i + 8)
    if (['IHDR', 'IDAT', 'IEND'].includes(type)) chunks.push(x.subarray(i, i + n))
    else assert.match(type, /^[a-z]/)
    i += n
  }
  assert.equal(i, x.length)
  const y = Buffer.concat(chunks)
  const m = await sharp(y).metadata()
  assert.deepEqual([m.width, m.height, m.channels], [1440, 2176, 3])
  assert.equal(await rgb(x), await rgb(y))
  fs.writeFileSync(dst, y)
}

for (const group of plan.groups) {
  const { id, pose, jobs } = group
  if (!jobs.every(j => fs.existsSync(root + 'reveal/' + j.image.slice(0, -4) + '/result.json'))) continue
  const ref = blind + 'poses/' + pose + '.png'
  await plain(root + 'references/' + pose + '/depth.png', ref)
  const sources = [ref]
  for (const [i, job] of jobs.entries()) {
    assert.equal(job.image, id + '-' + 'ABCD'[i] + '.png')
    const dst = blind + 'images/' + job.image
    await plain(root + 'reveal/' + job.image.slice(0, -4) + '/original.png', dst)
    sources.push(dst)
  }
  const w = 900, h = 1360, gap = 24, width = 5 * w + 7 * gap, height = h + 200
  const layers = []
  const text = (x, y, label, size, anchor = 'start') =>
    '<text x="' + x + '" y="' + y + '" fill="#ededed" font-family="Segoe UI, Arial" text-anchor="' + anchor + '" font-size="' + size + '">' + label + '</text>'
  let svg = text(gap, 73, 'NS-033A     /     ' + pose + '     /     ' + group.seed, 48)
  for (const [i, src] of sources.entries()) {
    const left = gap + i * (w + gap) + (i > 0 ? gap : 0)
    const input = await sharp(src).resize(w, h, { fit: 'contain' }).png().toBuffer()
    layers.push({ input, left, top: 108 })
    svg += text(left + w / 2, height - 31, i ? 'ABCD'[i - 1] : 'Эталон', 48, 'middle')
  }
  layers.push({ input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">' + svg + '</svg>'), left: 0, top: 0 })
  const file = blind + 'sheets/' + id + '.jpg'
  await sharp({ create: { width, height, channels: 3, background: '#17191b' } })
    .composite(layers).jpeg({ quality: 96, chromaSubsampling: '4:4:4' }).toFile(file)
  console.log(id, 'pixels verified')
}
