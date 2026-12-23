// The show graphics on the sample stage's screens: a still of a lava lamp.
// Blobs of wax leave a warm pool, climb and cool on the way up, and run into
// each other where they meet. Plain maths on pixels, so it runs in Node.

/** Seeded random numbers (mulberry32): the same seed always paints the same lava. */
const seeded = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v))
const mix = (a, b, t) => a + (b - a) * t
const smoothstep = (a, b, v) => {
  const t = clamp((v - a) / (b - a))
  return t * t * (3 - 2 * t)
}

// Colours are mixed as the square root of their light: no muddy middles, no
// bands at the dark end.
const rootOf = (hex) =>
  [1, 3, 5].map((i) => {
    const s = parseInt(hex.slice(i, i + 2), 16) / 255
    return Math.sqrt(s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4)
  })
const byteOf = (root) => {
  const c = root * root
  return Math.round(255 * clamp(c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055))
}

/** The liquid from the top of the lamp to its foot, and the wax from cool to hot. */
const LIQUID = ['#060a18', '#0c1530', '#1d1536'].map(rootOf)
const WAX = ['#2a6cc0', '#2f63b8', '#4c52a2', '#8d587c', '#bd7a60'].map(rootOf)
const ramp = (stops, t, out) => {
  const at = clamp(t) * (stops.length - 1)
  const i = Math.min(stops.length - 2, Math.floor(at))
  for (let c = 0; c < 3; c++) out[c] = mix(stops[i][c], stops[i + 1][c], at - i)
  return out
}

/**
 * One sheet of lava, `width` x `height` metres, y down from its top.
 *   sizes — [count, smallest radius, largest radius] per kind of blob, in metres
 *   goo   — how soon two blobs run into one (per metre; lower is sooner)
 *   pool / roof — how deep the wax lies at the foot and hangs from the top
 */
export function lavaSheet({ width, height, sizes, goo, pool, roof, wave, seed }) {
  const random = seeded(seed)
  const between = (a, b) => a + random() * (b - a)
  const blobs = sizes.flatMap(([count, small, large], kind) =>
    Array.from({ length: count }, (_, i) => {
      const r = between(small, large)
      const x = width * ((i + 0.5) / count) + between(-0.32, 0.32) * (width / count)
      const y = between(0.12, 0.9) * height
      // smaller ones more often hang behind the focus
      const focus = kind === 0 || random() > 0.34 * kind ? 1 : 0
      const lobes = Array.from({ length: focus && kind < 2 ? 3 : 0 }, (_, k) => {
        const angle = (k * Math.PI * 2) / 3 + between(-0.5, 0.5)
        const far = r * between(0.42, 0.8)
        return { x: x + Math.cos(angle) * far, y: y + Math.sin(angle) * far * 0.9, r: r * between(0.42, 0.72) }
      })
      return { focus, tone: between(-0.16, 0.16), discs: [{ x, y, r: lobes.length ? r * 0.8 : r * 1.15 }, ...lobes] }
    }),
  )
  const swell = (x) => 0.58 * Math.sin(x + 0.6) + 0.42 * Math.sin(x * 2.3 + 1.7)
  return { width, height, goo, pool, roof, wave, blobs, swell }
}

/** Paints the part of a sheet that `place(u, v)` picks (0..1 across and down the
 *  picture → [x, y] in metres, and optionally the heat there) as RGBA pixels. */
export function paintLava(sheet, w, h, place) {
  const { goo, blobs, swell } = sheet
  const data = new Uint8ClampedArray(w * h * 4)
  const liquid = [0, 0, 0]
  const wax = [0, 0, 0]
  const [x0, y0] = place(0, 0)
  const [x1, y1] = place(1 / w, 1 / h)
  const px = Math.hypot(x1 - x0, y1 - y0) * 0.6 // half the width of an edge
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const [x, y, given] = place((i + 0.5) / w, (j + 0.5) / h)
      const heat = given ?? clamp(y / sheet.height)
      const foot = Math.exp((y - sheet.height + sheet.pool + sheet.wave * swell(x * 0.9)) * goo)
      const top = Math.exp((sheet.roof + sheet.wave * swell(x * 0.7 + 9) - y) * goo)
      let sum = foot + top
      let tone = foot * 0.1 - top * 0.1
      let clear = 1
      let softTone = 0
      let softSum = 1e-6
      for (const blob of blobs) {
        let near = 0
        for (const d of blob.discs) {
          const q = Math.hypot(x - d.x, y - d.y) / d.r
          if (blob.focus) near += (1 - q) * d.r * goo > -9 ? Math.exp((1 - q) * d.r * goo) : 0
          else near = 1 - smoothstep(0.35, 1.3, q)
        }
        if (blob.focus) {
          sum += near
          tone += near * blob.tone
        } else {
          clear *= 1 - near * 0.62
          softTone += near * blob.tone
          softSum += near
        }
      }
      const d = -Math.log(Math.max(sum, 1e-9)) / goo // metres to the nearest edge, below 0 inside
      ramp(LIQUID, heat, liquid)
      ramp(WAX, heat + softTone / softSum - 0.06, wax)
      for (let c = 0; c < 3; c++) liquid[c] = mix(liquid[c], mix(liquid[c], wax[c], 0.55), 1 - clear)
      ramp(WAX, heat + tone / sum, wax)
      const glow = 0.24 * Math.exp(-Math.max(d, 0) * 8) // the liquid takes some of the wax's light
      const inside = 1 - smoothstep(-px, px, d)
      const at = (j * w + i) * 4
      for (let c = 0; c < 3; c++) data[at + c] = byteOf(mix(mix(liquid[c], wax[c], glow), wax[c], inside))
      data[at + 3] = 255
    }
  }
  return { width: w, height: h, data }
}
