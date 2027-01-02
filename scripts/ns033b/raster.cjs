// Orthographic CPU rasterizer for reference.py. Native float32 xyz and normals
// for each vertex followed by uint32 triangle indices. Output is packed RGB8.
const fs = require('node:fs')
const [count, width, height] = process.argv.slice(2).map(Number)
const bytes = fs.readFileSync(0)
const v = new Float32Array(bytes.buffer, bytes.byteOffset, count * 6)
const f = new Uint32Array(bytes.buffer, bytes.byteOffset + 24 * count, (bytes.byteLength - 24 * count) / 4)
const depth = new Float32Array(width * height).fill(-Infinity)
const rgb = Buffer.alloc(width * height * 3)

for (let i = 0; i < f.length; i += 3) {
  const a = f[i] * 6, b = f[i + 1] * 6, c = f[i + 2] * 6
  const x = v[a], y = v[a + 1]
  const u = v[b] - x, h = v[b + 1] - y, r = v[c] - x, s = v[c + 1] - y
  const det = u * s - r * h
  if (Math.abs(det) < 1e-8) continue
  const x1 = Math.max(0, Math.ceil(x + Math.min(0, u, r)))
  const x2 = Math.min(width - 1, x + Math.max(0, u, r))
  const y1 = Math.max(0, Math.ceil(y + Math.min(0, h, s)))
  const y2 = Math.min(height - 1, y + Math.max(0, h, s))
  for (let row = y1; row <= y2; row++) {
    for (let col = x1; col <= x2; col++) {
      // Interpolate depth and vertex normals using barycentric coordinates.
      const t = ((col - x) * s - (row - y) * r) / det
      const p = ((row - y) * u - (col - x) * h) / det
      const q = 1 - t - p
      if (Math.min(t, p, q) < -1e-6) continue
      const k = col + row * width
      const z = q * v[a + 2] + t * v[b + 2] + p * v[c + 2]
      if (z <= depth[k]) continue
      depth[k] = z
      let nx = q * v[a + 3] + t * v[b + 3] + p * v[c + 3]
      let ny = q * v[a + 4] + t * v[b + 4] + p * v[c + 4]
      let nz = q * v[a + 5] + t * v[b + 5] + p * v[c + 5]
      const norm = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz)
      nx *= norm
      ny *= norm
      nz *= norm

      const key = Math.max(0, -0.42 * nx + 0.74 * ny + 0.524 * nz)
      const shine = 96 * Math.max(0, -0.24 * nx + 0.424 * ny + 0.873 * nz) ** 38
      const rim = Math.max(0, 0.925 * nx + 0.27 * ny - 0.265 * nz) ** 2
      const light = 0.3 + 0.77 * key + 0.065 * ny
      rgb[3 * k] = Math.min(255, 230 * light + shine + 94 * rim)
      rgb[3 * k + 1] = Math.min(255, 195 * light + shine + 123 * rim)
      rgb[3 * k + 2] = Math.min(255, 132 * light + shine + 185 * rim)
    }
  }
}
process.stdout.write(rgb)
