// NS-033 offline experiment planner. No GPU, network, or production workflow changes.
// Run from repository root with node scripts/ns033-pilot.mjs. Keep key.json private
// until review.csv is complete. Use the same positive and negative on both seeds per pose.
import { randomInt } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const out = 'output/ns-033'
const cases = [
  ['ND-P26', 280105, 280205, 'Дальняя рука на талии'],
  ['ND-P33', 280102, 280202, 'Две стопы и правильная опора'],
  ['ND-P38', 280103, 280203, 'Направление тела и голова на ладони']
]
const methods = [
  ['text', null],
  ['depth-1', 'depth.png'],
  ['anima_3dpose_6200', 'mesh.png'],
  ['anima_3dpose_outline_7000', 'outline.png']
]
const groups = []
const review = ['group,image,focus,pose,torso,head,arms,hands,legs,joints,balance,no_extra_limbs,proportions,style,face_clothing,publish,notes']
for (const [pose, first, second, focus] of cases) {
  for (const seed of [first, second]) {
    const id = pose + '-' + seed
    const order = [...methods]
    for (let i = order.length - 1; i > 0; i--) {
      const j = randomInt(i + 1)
      const temp = order[i]
      order[i] = order[j]
      order[j] = temp
    }
    const jobs = order.map(([method, map], i) => {
      const image = id + '-' + 'ABCD'[i] + '.png'
      review.push([id, image, focus, ...Array(14).fill('')].join(','))
      return { image, method, control: map && pose + '/' + map }
    })
    groups.push({ id, pose, seed, positive: pose + '/positive.txt', negative: pose + '/negative.txt', jobs })
  }
}

// Reserve a new directory exclusively so a rerun never replaces the review key.
await mkdir('output', { recursive: true })
await mkdir(out)
const plan = { version: 2, model: 'crimson-oath-v03', groups }
await writeFile(join(out, 'key.json'), JSON.stringify(plan, null, 2) + '\n', { flag: 'wx' })
await writeFile(join(out, 'review.csv'), '\uFEFF' + review.join('\r\n') + '\r\n', { flag: 'wx' })
console.log('NS-033: 6 groups, 24 planned images. No jobs submitted. See ' + out)
