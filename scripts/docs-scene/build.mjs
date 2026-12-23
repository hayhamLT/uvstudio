#!/usr/bin/env node
// Builds the sample stage that the docs screenshots are taken with. Run by
// `npm run docs:shots`, or alone with `npm run docs:scene`; writes to out/:
//
//   stage.glb — an LED stage in a hall: six named screens with UVs of their own,
//               and the deck, trusses, chairs … as reference geometry.
//   stage.psd — its pixel map: one layer per screen, named like the screen.
//
// Everything is made here from numbers, so there is nothing to download and
// nobody else's artwork in it. The two files are neither committed nor shipped:
// out/ is gitignored, and only the dev-only `?shot` loader (src/app/App.tsx)
// reads them.

import { mkdirSync, writeFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'
import { writePsdUint8Array } from 'ag-psd'
import { lavaSheet, paintLava } from './lava.mjs'

const { PI, sin, cos, hypot } = Math

// ---- the LED screens ------------------------------------------------------------
// Built from 0.5 m panels of 96 px (5.2 mm between pixels); each panel is one quad.
// u, v run 0..1 across and down a screen's picture; metres, y up, audience at +z.
const PANEL_M = 0.5
const PANEL_PX = 96

const wallTop = 4.8
const wallZ = -7
const WING = { from: 5.3, turn: (40 * PI) / 180 } // where a wing starts, how far it bends in
WING.r = 3 / WING.turn
const wing = (side, along, v) => {
  const a = WING.turn * along
  return [side * (WING.from + WING.r * sin(a)), wallTop - 5 * v, wallZ + WING.r * (1 - cos(a))]
}

const deckTop = -0.6
const RUNWAY = { back: -2, front: 2.5 } // straight sides, then a round tip
RUNWAY.r = (16 - 2 * (RUNWAY.front - RUNWAY.back)) / PI
/** A point on the edge of the runway, `s` metres along it: up its left side, round the tip, back down. */
const runwayEdge = (s, out = 0) => {
  const side = RUNWAY.front - RUNWAY.back
  const r = RUNWAY.r + out
  if (s < side) return [-r, RUNWAY.back + s]
  if (s > 16 - side) return [r, RUNWAY.back + 16 - s]
  const a = (s - side) / RUNWAY.r
  return [-r * cos(a), RUNWAY.front + r * sin(a)]
}

// One sheet of lava runs behind the three walls; the strips and the floor have their own.
const WALLS = lavaSheet({
  width: 16.6, height: 5, seed: 25, goo: 7.5, pool: 0.4, roof: 0.34, wave: 0.24,
  sizes: [[6, 0.8, 1.2], [9, 0.4, 0.66], [10, 0.2, 0.33]],
})
const HEADER = lavaSheet({
  width: 10, height: 1, seed: 5, goo: 22, pool: 0.08, roof: 0.08, wave: 0.05,
  sizes: [[8, 0.2, 0.3], [12, 0.1, 0.17], [14, 0.05, 0.08]],
})
const FASCIA = lavaSheet({
  width: 16, height: 0.5, seed: 8, goo: 34, pool: 0.05, roof: 0.03, wave: 0.03,
  sizes: [[18, 0.11, 0.17], [22, 0.06, 0.1], [20, 0.03, 0.05]],
})
const FLOOR = lavaSheet({
  width: 8, height: 4, seed: 12, goo: 8, pool: -9, roof: -9, wave: 0,
  sizes: [[5, 0.6, 0.95], [8, 0.3, 0.5], [9, 0.14, 0.24]],
})

const SCREENS = [
  {
    name: 'FLOOR_SCREEN', metres: [8, 4], at: [864, 1440], sheet: FLOOR,
    surface: (u, v) => [2 - 4 * v, deckTop + 0.02, -5.5 + 8 * u],
    // seen from above: warm next to the wall, cooler towards the tip
    lava: (u, v) => [8 * u, 4 * v, 0.92 - 0.9 * u],
  },
  {
    name: 'CENTER_SCREEN', metres: [10, 5], at: [672, 288], sheet: WALLS,
    surface: (u, v) => [-5 + 10 * u, wallTop - 5 * v, wallZ],
    lava: (u, v) => [3.3 + 10 * u, 5 * v],
  },
  {
    name: 'LEFT_SCREEN', metres: [3, 5], at: [48, 288], sheet: WALLS,
    surface: (u, v) => wing(-1, 1 - u, v),
    lava: (u, v) => [3 * u, 5 * v],
  },
  {
    name: 'RIGHT_SCREEN', metres: [3, 5], at: [2640, 288], sheet: WALLS,
    surface: (u, v) => wing(1, u, v),
    lava: (u, v) => [13.6 + 3 * u, 5 * v],
  },
  {
    name: 'HEADER_SCREEN', metres: [10, 1], at: [672, 48], sheet: HEADER,
    surface: (u, v) => [-5 + 10 * u, 6.05 - v, wallZ + 0.2],
    lava: (u, v) => [10 * u, v, 0.5 * v],
  },
  {
    name: 'FASCIA_SCREEN', metres: [16, 0.5], at: [96, 1296], sheet: FASCIA,
    surface: (u, v) => {
      const [x, z] = runwayEdge(16 * u, 0.03)
      return [x, deckTop - 0.12 - 0.5 * v, z]
    },
    lava: (u, v) => [16 * u, 0.5 * v, 0.1 + 0.8 * v],
  },
]
const MAP = { width: 3264, height: 2256 }

// ---- meshes: a list of points and triangles ---------------------------------------
const mesh = () => ({ positions: [], indices: [] })
const add = (m, points, triangles) => {
  const first = m.positions.length / 3
  for (const p of points) m.positions.push(...p)
  for (const i of triangles) m.indices.push(first + i)
}
const QUADS = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0]
/** A box between two corners. */
const box = (m, [x0, y0, z0], [x1, y1, z1]) =>
  add(m, [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], QUADS)

const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const unit = (a) => a.map((c) => c / (hypot(...a) || 1))
/** Two directions square to the line from a to b. */
const aside = (a, b) => {
  const along = unit(minus(b, a))
  const one = unit(cross(along, Math.abs(along[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]))
  return [one, unit(cross(along, one))]
}
/** A bar from a to b with `sides` faces, `ra` thick at one end and `rb` at the other. */
const bar = (m, a, b, ra, rb = ra, sides = 4) => {
  const [p, q] = aside(a, b)
  const ring = (c, r) =>
    Array.from({ length: sides }, (_, k) => {
      const t = ((k + 0.5) / sides) * 2 * PI
      return c.map((v, i) => v + r * (cos(t) * p[i] + sin(t) * q[i]))
    })
  const tris = []
  for (let k = 0; k < sides; k++) {
    const n = (k + 1) % sides
    tris.push(k, n, sides + n, k, sides + n, sides + k)
    if (k > 1) tris.push(0, k, k - 1, sides, sides + k - 1, sides + k)
  }
  add(m, [...ring(a, ra), ...ring(b, rb)], tris)
}
/** A box truss from a to b: four chords, laced on all sides. */
const truss = (m, a, b, size = 0.4) => {
  const [p, q] = aside(a, b)
  const length = hypot(...minus(b, a))
  const bays = Math.max(1, Math.round(length / 0.8))
  const node = (t, i, j) => a.map((v, c) => v + (b[c] - v) * t + (size / 2) * (i * p[c] + j * q[c]))
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
  corners.forEach(([i, j], k) => {
    const [i2, j2] = corners[(k + 1) % 4]
    bar(m, node(0, i, j), node(1, i, j), 0.035)
    for (let n = 0; n <= bays; n++) {
      bar(m, node(n / bays, i, j), node(n / bays, i2, j2), 0.018, 0.018, 3)
      if (n < bays) bar(m, n % 2 ? node(n / bays, i2, j2) : node(n / bays, i, j), n % 2 ? node((n + 1) / bays, i, j) : node((n + 1) / bays, i2, j2), 0.018, 0.018, 3)
    }
  })
}

// ---- the hall and the rig: reference geometry ---------------------------------------
const GROUND = -1.6
const reference = {}
const part = (name, build) => build((reference[name] = mesh()))

part('Hall_Floor', (m) => box(m, [-10.25, GROUND - 0.15, -10.25], [10.25, GROUND - 0.02, 10]))
part('Hall_Walls', (m) => {
  const top = 6.6
  box(m, [-10.25, GROUND, -10.25], [10.25, top, -10])
  for (const side of [-1, 1]) {
    const wall = (z0, z1, y0, y1) => box(m, [side * 10, y0, z0], [side * 10.25, y1, z1])
    // two tall doors in each side wall
    for (const [z0, z1] of [[-10, -4.5], [-1.5, 3], [6, 10]]) wall(z0, z1, GROUND, top)
    for (const [z0, z1] of [[-4.5, -1.5], [3, 6]]) wall(z0, z1, 2.6, top)
  }
})
part('Stage_Deck', (m) => box(m, [-8.6, GROUND, -8.2], [8.6, deckTop, RUNWAY.back]))
part('Stage_Runway', (m) => {
  const edge = Array.from({ length: 41 }, (_, i) => runwayEdge((16 * i) / 40))
  const n = edge.length
  const tris = []
  for (let i = 0; i < n - 1; i++) tris.push(i, i + 1, n + i + 1, i, n + i + 1, n + i)
  for (let i = 1; i < n - 1; i++) tris.push(n, n + i, n + i + 1)
  add(m, [...edge.map(([x, z]) => [x, GROUND, z]), ...edge.map(([x, z]) => [x, deckTop, z])], tris)
})
part('Stage_Stairs', (m) => {
  // open steps between two side plates, at the front of the deck
  for (const side of [-1, 1]) {
    const x = side * 5.2
    for (let i = 1; i <= 5; i++) box(m, [x - 0.8, deckTop - 0.18 * i, RUNWAY.back + 0.3 * (i - 1)], [x + 0.8, deckTop - 0.18 * i + 0.04, RUNWAY.back + 0.3 * i])
    for (const s of [-0.8, 0.8]) bar(m, [x + s, deckTop - 0.08, RUNWAY.back], [x + s, GROUND + 0.02, RUNWAY.back + 1.55], 0.05)
  }
})
const RIG_Y = 6.35
const POSTS = [-8.9, 8.9]
part('Truss_Front', (m) => truss(m, [-9.4, RIG_Y, RUNWAY.back], [9.4, RIG_Y, RUNWAY.back]))
part('Truss_Back', (m) => {
  truss(m, [-9.4, RIG_Y, wallZ + 0.2], [9.4, RIG_Y, wallZ + 0.2])
  for (const x of POSTS) truss(m, [x, RIG_Y, wallZ + 0.4], [x, RIG_Y, RUNWAY.back - 0.2])
})
part('Truss_Towers', (m) => {
  for (const x of POSTS)
    for (const z of [wallZ + 0.2, RUNWAY.back]) {
      truss(m, [x, GROUND, z], [x, RIG_Y - 0.2, z])
      box(m, [x - 0.5, GROUND, z - 0.5], [x + 0.5, GROUND + 0.08, z + 0.5])
    }
})
part('Moving_Lights', (m) => {
  for (let i = 0; i < 13; i++) {
    const x = -7.8 + 1.3 * i
    const [y, z] = [RIG_Y - 0.24, RUNWAY.back]
    box(m, [x - 0.17, y - 0.14, z - 0.14], [x + 0.17, y, z + 0.14])
    for (const s of [-1, 1]) box(m, [x + s * 0.17 - 0.02, y - 0.5, z - 0.05], [x + s * 0.17 + 0.02, y - 0.14, z + 0.05])
    // the heads lean towards the runway
    const lean = -x * 0.045
    bar(m, [x - lean * 0.5, y - 0.32, z - 0.08], [x + lean, y - 0.72, z + 0.1], 0.1, 0.14, 10)
  }
})
for (const [name, x] of [['PA_Left', -7.3], ['PA_Right', 7.3]])
  part(name, (m) => {
    // a line array: a hung column of boxes that curves down towards the front rows
    let [y, z, tilt] = [RIG_Y - 0.5, RUNWAY.back + 0.9, 0]
    for (const s of [-0.4, 0.4]) bar(m, [x + s, RIG_Y, z - 0.1], [x + s, y, z], 0.015)
    for (let i = 0; i < 9; i++) {
      const down = [0, -cos(tilt) * 0.3, -sin(tilt) * 0.3]
      const back = [0, sin(tilt) * 0.55, -cos(tilt) * 0.55]
      const at = (sx, d, b) => [x + sx, y + down[1] * d + back[1] * b, z + down[2] * d + back[2] * b]
      add(m, [at(-0.55, 0.94, 1), at(0.55, 0.94, 1), at(0.55, 0, 1), at(-0.55, 0, 1), at(-0.62, 0.94, 0), at(0.62, 0.94, 0), at(0.62, 0, 0), at(-0.62, 0, 0)], QUADS)
      y += down[1]
      z += down[2]
      tilt += 0.02 + 0.012 * i
    }
  })
part('Audience_Chairs', (m) => {
  for (const side of [-1, 1])
    for (let row = 0; row < 8; row++)
      for (let seat = 0; seat < 9; seat++) {
        const [x, z] = [side * (3.7 + 0.62 * seat), 0.7 + 1.0 * row]
        box(m, [x - 0.23, GROUND + 0.43, z - 0.22], [x + 0.23, GROUND + 0.47, z + 0.22])
        box(m, [x - 0.23, GROUND + 0.55, z + 0.2], [x + 0.23, GROUND + 0.92, z + 0.23])
        for (const s of [-0.21, 0.21]) {
          bar(m, [x + s, GROUND, z - 0.2], [x + s, GROUND + 0.43, z - 0.2], 0.015, 0.015, 3)
          bar(m, [x + s, GROUND, z + 0.22], [x + s, GROUND + 0.92, z + 0.22], 0.015, 0.015, 3)
        }
      }
})
part('FOH_Desk', (m) => {
  box(m, [-2.4, GROUND, 7.4], [2.4, GROUND + 0.2, 9.6])
  box(m, [-1.9, GROUND + 0.9, 7.8], [1.9, GROUND + 0.96, 8.6])
  for (const x of [-1.8, 1.8]) box(m, [x - 0.04, GROUND + 0.2, 7.9], [x + 0.04, GROUND + 0.9, 8.5])
  for (const x of [-1.2, 0, 1.2]) box(m, [x - 0.45, GROUND + 0.96, 7.95], [x + 0.45, GROUND + 1.08, 8.5])
})
// ---- stage.glb ------------------------------------------------------------------------
/** A small flat PNG: a screen counts as "textured" (and keeps its own UVs) once it has one. */
function plainPng([r, g, b], size = 4) {
  const chunk = (type, body) => {
    const head = Buffer.alloc(4)
    head.writeUInt32BE(body.length)
    const data = Buffer.concat([Buffer.from(type), body])
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc32(data))
    return Buffer.concat([head, data, sum])
  }
  const ihdr = Buffer.from([0, 0, 0, size, 0, 0, 0, size, 8, 2, 0, 0, 0])
  const row = [0, ...Array.from({ length: size }, () => [r, g, b]).flat()]
  const pixels = Buffer.from(Array.from({ length: size }, () => row).flat())
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function screenMesh({ metres: [w, h], surface }) {
  const [cols, rows] = [w / PANEL_M, h / PANEL_M]
  const m = { ...mesh(), uvs: [] }
  for (let j = 0; j <= rows; j++)
    for (let i = 0; i <= cols; i++) {
      m.positions.push(...surface(i / cols, j / rows))
      m.uvs.push(i / cols, j / rows)
    }
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const a = j * (cols + 1) + i
      const b = a + cols + 1
      m.indices.push(a, b, b + 1, a, b + 1, a + 1)
    }
  return m
}

function writeGlb(objects) {
  const views = []
  const accessors = []
  const bin = []
  let size = 0
  const view = (bytes, target) => {
    views.push({ buffer: 0, byteOffset: size, byteLength: bytes.length, ...(target ? { target } : {}) })
    const padded = Buffer.concat([bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)])
    bin.push(padded)
    size += padded.length
    return views.length - 1
  }
  const bytesOf = (typed) => Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength)
  const vectors = (list, width) => {
    const pick = (f) => Array.from({ length: width }, (_, c) => list.reduce((best, v, i) => (i % width === c ? f(best, v) : best), f === Math.min ? Infinity : -Infinity))
    const typed = new Float32Array(list)
    accessors.push({
      bufferView: view(bytesOf(typed), 34962), componentType: 5126, count: list.length / width, type: `VEC${width}`,
      ...(width === 3 ? { min: pick(Math.min).map(Math.fround), max: pick(Math.max).map(Math.fround) } : {}),
    })
    return accessors.length - 1
  }
  const indexList = (list) => {
    accessors.push({ bufferView: view(bytesOf(new Uint16Array(list)), 34963), componentType: 5123, count: list.length, type: 'SCALAR' })
    return accessors.length - 1
  }
  const meshes = objects.map(({ name, mesh: m }) => {
    if (m.positions.length / 3 > 65535) throw new Error(`${name} has too many points for 16-bit indices`)
    return {
      name,
      primitives: [{
        attributes: { POSITION: vectors(m.positions, 3), ...(m.uvs ? { TEXCOORD_0: vectors(m.uvs, 2) } : {}) },
        indices: indexList(m.indices),
        material: m.uvs ? 1 : 0,
      }],
    }
  })
  const image = view(plainPng([14, 24, 48]))
  const pbr = { metallicFactor: 0, roughnessFactor: 0.9 }
  const json = Buffer.from(JSON.stringify({
    asset: { version: '2.0', generator: 'UV Studio docs scene' },
    scene: 0,
    scenes: [{ name: 'Stage', nodes: objects.map((_, i) => i) }],
    nodes: objects.map(({ name }, i) => ({ name, mesh: i })),
    meshes,
    materials: [
      { name: 'Reference', doubleSided: true, pbrMetallicRoughness: { ...pbr, baseColorFactor: [0.2, 0.2, 0.2, 1] } },
      { name: 'LED', doubleSided: true, pbrMetallicRoughness: { ...pbr, baseColorTexture: { index: 0 } } },
    ],
    textures: [{ source: 0 }],
    images: [{ name: 'LED', mimeType: 'image/png', bufferView: image }],
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: size }],
  }))
  const text = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)])
  const word = (...values) => Buffer.from(new Uint32Array(values).buffer)
  return Buffer.concat([
    word(0x46546c67, 2, 12 + 8 + text.length + 8 + size),
    word(text.length, 0x4e4f534a), text,
    word(size, 0x004e4942), ...bin,
  ])
}

// ---- stage.psd ------------------------------------------------------------------------
function writePsd() {
  const pixels = MAP.width * MAP.height * 4
  const all = { ...MAP, data: new Uint8ClampedArray(pixels) }
  for (let i = 0; i < pixels; i += 4) all.data.set([5, 7, 12, 255], i)
  const background = { ...MAP, data: all.data.slice() }
  const layers = SCREENS.map(({ name, metres, at: [left, top], sheet, lava }) => {
    const [w, h] = metres.map((m) => (m / PANEL_M) * PANEL_PX)
    const imageData = paintLava(sheet, w, h, lava)
    for (let y = 0; y < h; y++)
      all.data.set(imageData.data.subarray(y * w * 4, (y + 1) * w * 4), ((top + y) * MAP.width + left) * 4)
    return { name, left, top, imageData }
  })
  const psd = { ...MAP, imageData: all, children: [{ name: 'Background', left: 0, top: 0, imageData: background }, ...layers] }
  return writePsdUint8Array(psd, { compress: true })
}

// Listed as a real scene lists them: the screens in between everything else.
const ORDER = [
  'Hall_Floor', 'Hall_Walls', 'Stage_Deck', 'FLOOR_SCREEN', 'CENTER_SCREEN', 'LEFT_SCREEN', 'RIGHT_SCREEN',
  'Truss_Back', 'HEADER_SCREEN', 'FASCIA_SCREEN', 'Stage_Runway', 'Stage_Stairs', 'Truss_Front', 'Truss_Towers',
  'Moving_Lights', 'PA_Left', 'PA_Right', 'Audience_Chairs', 'FOH_Desk',
]
const objects = ORDER.map((name) => {
  const screen = SCREENS.find((s) => s.name === name)
  return { name, mesh: screen ? screenMesh(screen) : reference[name] }
})
const OUT = new URL('out/', import.meta.url)
mkdirSync(OUT, { recursive: true })
for (const [file, bytes] of [['stage.glb', writeGlb(objects)], ['stage.psd', writePsd()]]) {
  writeFileSync(new URL(file, OUT), bytes)
  console.log(`  ✓ docs-scene/out/${file}  ${Math.round(bytes.length / 1024)} KB`)
}
