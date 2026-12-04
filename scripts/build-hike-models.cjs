// Bakes the 3D terrain model for each hike: node scripts/build-hike-models.cjs
// Run by hand after adding a hike (and after build-hike-routes.cjs, if it has a trail).
// Writes public/hike-models/hike-N.{jpg,bin} and lib/generated/hike-models.json.
//   imagery:   Sentinel-2 cloudless 2016 by EOX, CC BY 4.0 (later years are non-commercial only)
//   elevation: Terrain Tiles on AWS (Mapzen / Tilezen)
//   globe:     NASA Blue Marble, public domain. `--globe` bakes only this one.
const fs = require('fs')
const path = require('path')
const sharp = require('sharp')
const ts = require('typescript')

const root = path.join(__dirname, '..')
const routes = require('../lib/generated/hike-routes.json')
const mod = { exports: {} }
new Function('module', 'exports', ts.transpileModule(fs.readFileSync(path.join(root, 'lib/hikes.ts'), 'utf8'), { compilerOptions: { module: 'commonjs' } }).outputText)(mod, mod.exports)
const { hikes } = mod.exports

const GRID = 449      // elevation samples per side
const IMAGE = 1536    // texture pixels per side
const MIN_RADIUS = 1700 // meters; the imagery is 10 m per pixel, so closer than this turns to mush

// The elevation data has false towers in the gorge east of Skógafoss.
const SPIKY = new Set(['STA-06'])

const rad = d => d * Math.PI / 180
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

async function get(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`${res.status} ${url}`)
      return Buffer.from(await res.arrayBuffer())
    } catch (error) {
      if (attempt === 4) throw error
      await new Promise(done => setTimeout(done, attempt * 1500))
    }
  }
}

// Returns elevation(lng, lat) in meters, interpolated between tile pixels.
async function elevationFor([west, south, east, north], radius, lat, spiky) {
  const z = clamp(Math.ceil(Math.log2(156543 * Math.cos(rad(lat)) / (2 * radius / 900))), 9, 14)
  const n = 2 ** z * 256
  const px = lng => (lng + 180) / 360 * n
  const py = l => (1 - Math.asinh(Math.tan(rad(l))) / Math.PI) / 2 * n
  const x0 = Math.floor((px(west) - 2) / 256), x1 = Math.floor((px(east) + 2) / 256)
  const y0 = Math.floor((py(north) - 2) / 256), y1 = Math.floor((py(south) + 2) / 256)
  const w = (x1 - x0 + 1) * 256, h = (y1 - y0 + 1) * 256
  const data = new Float32Array(w * h)
  const jobs = []
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) jobs.push((async () => {
    const tile = await sharp(await get(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`)).removeAlpha().raw().toBuffer()
    for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
      const p = (j * 256 + i) * 3
      data[((y - y0) * 256 + j) * w + (x - x0) * 256 + i] = tile[p] * 256 + tile[p + 1] + tile[p + 2] / 256 - 32768
    }
  })())
  await Promise.all(jobs)
  if (spiky) removeSpikes(data, w, h)
  return (lng, l) => bilinear(data, w, h, px(lng) - x0 * 256 - 0.5, py(l) - y0 * 256 - 0.5)
}

// Replaces anything far above or below the typical height around it.
function removeSpikes(data, w, h) {
  const src = data.slice(), reach = 24, step = 6
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const near = []
    for (let b = -reach; b <= reach; b += step) for (let a = -reach; a <= reach; a += step) near.push(src[clamp(j + b, 0, h - 1) * w + clamp(i + a, 0, w - 1)])
    const typical = near.sort((a, b) => a - b)[near.length >> 1]
    if (Math.abs(src[j * w + i] - typical) > 30) data[j * w + i] = typical
  }
}

function bilinear(data, w, h, x, y) {
  x = clamp(x, 0, w - 1.001); y = clamp(y, 0, h - 1.001)
  const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, p = j * w + i
  return (data[p] * (1 - u) + data[p + 1] * u) * (1 - v) + (data[p + w] * (1 - u) + data[p + w + 1] * u) * v
}

function sampleGrid(size, fn) {
  const out = new Float32Array(size * size)
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) out[j * size + i] = fn(i / (size - 1) * 2 - 1, j / (size - 1) * 2 - 1)
  return out
}

// Light 3x3 blur, so coarse elevation data doesn't show as little steps.
function blur(data, size, passes) {
  for (let p = 0; p < passes; p++) {
    const src = data.slice()
    for (let j = 1; j < size - 1; j++) for (let i = 1; i < size - 1; i++) {
      const k = j * size + i
      data[k] = (src[k] * 4 + (src[k - 1] + src[k + 1] + src[k - size] + src[k + size]) * 2 + src[k - size - 1] + src[k - size + 1] + src[k + size - 1] + src[k + size + 1]) / 16
    }
  }
  return data
}

// The compass direction to look from: the trail in view, and the low side of the model in front.
function bestHeading(height, points, scale, relief) {
  const tilt = rad(30) // camera height above the horizon
  let best = { score: -Infinity, heading: 0 }
  for (let deg = 0; deg < 360; deg += 15) {
    const dx = Math.sin(rad(deg)), dz = Math.cos(rad(deg)) // heading 0 looks from the south
    let seen = 0
    for (const [x, z] of points) {
      const y = height(x, z) * scale + 0.01
      let clear = true
      for (let t = 0.03; clear && t < 1.6; t += 0.015) {
        const a = x + dx * t, b = z + dz * t
        if (a * a + b * b > 1) break
        if (height(a, b) * scale > y + t * Math.tan(tilt)) clear = false
      }
      if (clear) seen++
    }
    let front = 0
    for (let a = -60; a <= 60; a += 5) front += height(Math.sin(rad(deg + a)), Math.cos(rad(deg + a))) / relief / 25
    const score = seen / points.length - 0.9 * front + 0.08 * Math.cos(rad(deg)) // ties go to north-up
    if (score > best.score) best = { score, heading: deg, seen: seen / points.length }
  }
  return best
}

async function build(hike, index) {
  const trail = routes[hike.num] ?? []
  const all = [[hike.lng, hike.lat], ...trail]
  const lngs = all.map(p => p[0]), lats = all.map(p => p[1])
  const center = [(Math.min(...lngs) + Math.max(...lngs)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2]
  const mLat = 111132, mLng = 111320 * Math.cos(rad(center[1]))
  const reach = Math.max(...all.map(([x, y]) => Math.hypot((x - center[0]) * mLng, (y - center[1]) * mLat)))
  const radius = Math.max(MIN_RADIUS, reach * 1.3)
  const dLng = radius / mLng, dLat = radius / mLat
  const box = [center[0] - dLng, center[1] - dLat, center[0] + dLng, center[1] + dLat]
  const elevation = await elevationFor(box, radius, center[1], SPIKY.has(hike.num))
  const at = (x, z) => elevation(center[0] + x * dLng, center[1] - z * dLat)

  const grid = blur(sampleGrid(GRID, at), GRID, 1)
  let min = Infinity, max = -Infinity
  for (const v of grid) { min = Math.min(min, v); max = Math.max(max, v) }
  const exaggeration = clamp(0.24 / ((max - min) / (2 * radius)), 1, 2.2)

  const wms = `https://tiles.maps.eox.at/wms?service=WMS&version=1.1.1&request=GetMap&layers=s2cloudless&styles=&srs=EPSG:4326&format=image/jpeg&width=${IMAGE}&height=${IMAGE}&bbox=${box.join(',')}`
  const photo = await sharp(await get(wms)).removeAlpha().raw().toBuffer()

  // Even out exposure between places, then add relief shading for the detail the photo lacks.
  // Haze lifts the blue channel most, so each channel gets its own black point.
  const percentile = (c, q) => {
    const values = []
    for (let p = c; p < photo.length; p += 3 * 37) values.push(photo[p])
    return values.sort((a, b) => a - b)[Math.floor(values.length * q)]
  }
  const low = [0, 1, 2].map(c => percentile(c, 0.01) * 0.92)
  const mid = [0, 1, 2].map(c => (percentile(c, 0.5) - low[c]) / (255 - low[c]))
  const gamma = clamp(Math.log(0.45) / Math.log(clamp(0.3 * mid[0] + 0.59 * mid[1] + 0.11 * mid[2], 0.02, 0.9)), 0.5, 1)
  const fine = blur(sampleGrid(IMAGE, at), IMAGE, 2)
  const step = 2 * radius / (IMAGE - 1) / exaggeration
  const light = [-0.5, 0.75, -0.43]
  for (let j = 0; j < IMAGE; j++) for (let i = 0; i < IMAGE; i++) {
    const k = j * IMAGE + i
    const gx = (fine[j * IMAGE + Math.min(i + 1, IMAGE - 1)] - fine[j * IMAGE + Math.max(i - 1, 0)]) / (2 * step)
    const gz = (fine[Math.min(j + 1, IMAGE - 1) * IMAGE + i] - fine[Math.max(j - 1, 0) * IMAGE + i]) / (2 * step)
    const lit = (-gx * light[0] + light[1] - gz * light[2]) / Math.hypot(gx, 1, gz)
    const shade = clamp(1 + (lit - light[1]) * 0.75, 0.55, 1.35)
    const rgb = low.map((l, c) => clamp((photo[k * 3 + c] - l) / (255 - l), 0, 1) ** gamma)
    // The mosaic renders forest as emerald; pull greens toward olive, but leave turquoise lakes alone.
    const lake = clamp((rgb[2] / (rgb[0] + 0.02) - 1.5) * 2, 0, 1) * clamp((rgb[2] - 0.25) * 6, 0, 1)
    const green = Math.max(0, rgb[1] - rgb[0]) * (1 - lake)
    rgb[0] += green * 0.55
    rgb[1] -= green * 0.12
    // Deep shade is neutral, not violet.
    const cap = Math.max(rgb[0], rgb[1]) * 0.95
    if (rgb[2] > cap) rgb[2] += (cap - rgb[2]) * (1 - lake) * clamp((0.6 - rgb[1]) * 4, 0, 1)
    for (let c = 0; c < 3; c++) photo[k * 3 + c] = clamp(rgb[c] * shade, 0, 1) * 255
  }
  const name = `hike-${index + 1}`
  const out = path.join(root, 'public/hike-models')
  const jpg = await sharp(photo, { raw: { width: IMAGE, height: IMAGE, channels: 3 } }).jpeg({ quality: 80, mozjpeg: true }).toFile(path.join(out, `${name}.jpg`))
  const packed = new Uint16Array(grid.length)
  grid.forEach((v, i) => { packed[i] = Math.round((v - min) / (max - min) * 65535) })
  fs.writeFileSync(path.join(out, `${name}.bin`), Buffer.from(packed.buffer))

  const local = ([lng, lat]) => [(lng - center[0]) / dLng, (center[1] - lat) / dLat]
  const height = (x, z) => bilinear(grid, GRID, GRID, (x + 1) / 2 * (GRID - 1), (z + 1) / 2 * (GRID - 1)) - min
  const view = bestHeading(height, (trail.length ? trail : all).map(local), exaggeration / radius, max - min)
  const r4 = v => Math.round(v * 1e4) / 1e4
  console.log(hike.name, `| radius ${(radius / 1000).toFixed(1)} km, relief ${Math.round(max - min)} m x${exaggeration.toFixed(2)}, from ${view.heading}°, ${Math.round(view.seen * 100)}% of trail visible, ${Math.round(jpg.size / 1024)} KB`)
  return [hike.num, {
    file: name, grid: GRID,
    box: box.map(v => Math.round(v * 1e6) / 1e6), // west, south, east, north
    parts: radius > 5000 ? 2 : 1, // wide areas need more than one sharp photo per side
    relief: r4((max - min) * exaggeration / radius), // height of the model; its radius is 1
    heading: view.heading,
    goal: local([hike.lng, hike.lat]).map(r4),
    trail: trail.map(p => local(p).map(r4)),
  }]
}

async function buildGlobe() {
  const url = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=BlueMarble_ShadedRelief_Bathymetry&STYLES=&SRS=EPSG:4326&BBOX=-180,-90,180,90&WIDTH=4096&HEIGHT=2048&FORMAT=image/jpeg'
  const { size } = await sharp(await get(url)).jpeg({ quality: 76, mozjpeg: true }).toFile(path.join(root, 'public/hike-models/earth.jpg'))
  console.log(`Globe | ${Math.round(size / 1024)} KB`)
}

;(async () => {
  fs.mkdirSync(path.join(root, 'public/hike-models'), { recursive: true })
  await buildGlobe()
  if (process.argv.includes('--globe')) return
  const models = {}
  for (const [index, hike] of hikes.entries()) {
    const [num, model] = await build(hike, index)
    models[num] = model
  }
  fs.writeFileSync(path.join(root, 'lib/generated/hike-models.json'), JSON.stringify(models))
})()
