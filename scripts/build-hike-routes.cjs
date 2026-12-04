// Traces each hike along OpenStreetMap trails and writes lib/generated/hike-routes.json.
// Run by hand after adding a hike: node scripts/build-hike-routes.cjs
// `via` points are [lat, lng] landmarks in walking order; the line between them is the
// shortest path along mapped trails. These are the trails walked, not recorded GPS tracks.
const fs = require('fs')
const path = require('path')

const PATHS = 'path|footway|track|steps|bridleway|pedestrian|service|unclassified'
const LINCOLN_WOODS = [44.0637, -71.5880]
const GALEHEAD_HUT = [44.1879, -71.5688]
const BONDS = [[44.1406, -71.5409], [44.1529, -71.5312], [44.1681, -71.5340], [44.1876, -71.5548]]

const ROUTES = {
  // Main gate, the citadel, then Huayna Picchu.
  'STA-01': { box: [-13.170, -72.552, -13.150, -72.536], via: [[-13.16577, -72.54328], [-13.1631, -72.545], [-13.1567, -72.5460]] },
  // Soraypampa to the pass.
  'STA-02': { box: [-13.41, -72.61, -13.32, -72.54], via: [[-13.3884, -72.5740], [-13.3494, -72.5630]] },
  // Soraypampa to the lake.
  'STA-03': { box: [-13.41, -72.61, -13.32, -72.54], via: [[-13.3884, -72.5740], [-13.3808, -72.5863]] },
  // Lakeshore, Mirror Lake, Lake Agnes, Little Beehive.
  'STA-05': { box: [51.405, -116.26, 51.425, -116.205], via: [[51.4167, -116.2170], [51.4165, -116.2383], [51.4207, -116.2386]] },
  // Top of the falls, along the river.
  'STA-06': { box: [63.525, -19.53, 63.60, -19.44], via: [[63.5290, -19.5130], [63.5417, -19.5001]] },
  'STA-07': { box: [63.76, -18.19, 63.79, -18.16], via: [[63.7712, -18.1714], [63.7750, -18.1747]] },
  // Along the Brúará, past Hlauptungufoss and Miðfoss.
  'STA-08': { box: [64.235, -20.55, 64.27, -20.48], via: [[64.2430, -20.5230], [64.2534, -20.5169], [64.2579, -20.5152], [64.2642, -20.5159]] },
  // Flume, Liberty, Little Haystack, Lincoln, Lafayette, Garfield, Galehead, South Twin, Guyot, Bond, Bondcliff.
  'STA-09': {
    box: [44.05, -71.70, 44.21, -71.49],
    via: [LINCOLN_WOODS, [44.1088, -71.6279], [44.1158, -71.6422], [44.1404, -71.6458], [44.1488, -71.6446], [44.1607, -71.6444], [44.1872, -71.6107], GALEHEAD_HUT, ...[...BONDS].reverse(), LINCOLN_WOODS],
  },
  // The way in: Bondcliff, Bond, Guyot, South Twin, Galehead Hut.
  'STA-10': { box: [44.05, -71.70, 44.21, -71.49], via: [LINCOLN_WOODS, ...BONDS, GALEHEAD_HUT] },
}

const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter']

async function fetchWays(box) {
  const query = `[out:json][timeout:60];way["highway"~"^(${PATHS})$"](${box.join(',')});out geom;`
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const res = await fetch(ENDPOINTS[attempt % ENDPOINTS.length], {
        method: 'POST',
        headers: { 'User-Agent': 'hike-map-builder/1.0', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ data: query }),
      })
      if (res.ok) return (await res.json()).elements
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 6000))
  }
  throw new Error('Overpass is not answering; try again later')
}

const metres = (a, b) => Math.hypot((a[0] - b[0]) * 111320, (a[1] - b[1]) * 111320 * Math.cos((a[0] * Math.PI) / 180))

function buildGraph(ways) {
  const nodes = new Map()
  const at = (g) => {
    const key = `${g.lat},${g.lon}`
    if (!nodes.has(key)) nodes.set(key, { point: [g.lat, g.lon], edges: [] })
    return key
  }
  for (const way of ways) {
    for (let i = 1; i < way.geometry.length; i++) {
      const a = at(way.geometry[i - 1])
      const b = at(way.geometry[i])
      const d = metres(nodes.get(a).point, nodes.get(b).point)
      nodes.get(a).edges.push([b, d])
      nodes.get(b).edges.push([a, d])
    }
  }
  return nodes
}

function nearest(nodes, point) {
  let best = null
  let bestDistance = Infinity
  for (const [key, node] of nodes) {
    const d = metres(node.point, point)
    if (d < bestDistance) [best, bestDistance] = [key, d]
  }
  return { key: best, offset: bestDistance }
}

function shortestPath(nodes, from, to) {
  const cost = new Map([[from, 0]])
  const previous = new Map()
  const open = new Set([from])
  while (open.size) {
    let current = null
    for (const key of open) if (current === null || cost.get(key) < cost.get(current)) current = key
    if (current === to) break
    open.delete(current)
    for (const [next, d] of nodes.get(current).edges) {
      const total = cost.get(current) + d
      if (total < (cost.get(next) ?? Infinity)) {
        cost.set(next, total)
        previous.set(next, current)
        open.add(next)
      }
    }
  }
  if (!cost.has(to)) return null
  const keys = [to]
  while (keys[0] !== from) keys.unshift(previous.get(keys[0]))
  return { points: keys.map(key => nodes.get(key).point), length: cost.get(to) }
}

// Douglas-Peucker, so a 30-mile loop stays a few kilobytes.
function simplify(points, tolerance) {
  if (points.length < 3) return points
  const [a, b] = [points[0], points[points.length - 1]]
  const scale = Math.cos((a[0] * Math.PI) / 180)
  const xy = p => [(p[1] - a[1]) * 111320 * scale, (p[0] - a[0]) * 111320]
  const [bx, by] = xy(b)
  const span = bx * bx + by * by
  let worst = 0
  let index = 0
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = xy(points[i])
    const t = span ? Math.max(0, Math.min(1, (x * bx + y * by) / span)) : 0
    const d = Math.hypot(x - t * bx, y - t * by)
    if (d > worst) [worst, index] = [d, i]
  }
  if (worst <= tolerance) return [a, b]
  return [...simplify(points.slice(0, index + 1), tolerance).slice(0, -1), ...simplify(points.slice(index), tolerance)]
}

async function main() {
  const output = {}
  const cache = new Map()
  for (const [num, { box, via }] of Object.entries(ROUTES)) {
    const key = box.join()
    if (!cache.has(key)) cache.set(key, buildGraph(await fetchWays(box)))
    const nodes = cache.get(key)
    const stops = via.map(point => nearest(nodes, point))
    let line = []
    let length = 0
    for (let i = 1; i < stops.length; i++) {
      const leg = shortestPath(nodes, stops[i - 1].key, stops[i].key)
      if (!leg) throw new Error(`${num}: no trail between stops ${i - 1} and ${i}`)
      line = line.concat(simplify(leg.points, 4).slice(i === 1 ? 0 : 1))
      length += leg.length
    }
    output[num] = line.map(([lat, lng]) => [Number(lng.toFixed(5)), Number(lat.toFixed(5))])
    console.log(num, `${(length / 1609.34).toFixed(1)} mi`, `${line.length} points`, 'snap (m):', stops.map(s => Math.round(s.offset)).join(' '))
  }
  const file = path.join(__dirname, '..', 'lib', 'generated', 'hike-routes.json')
  fs.writeFileSync(file, JSON.stringify(output) + '\n')
  console.log('wrote', path.relative(process.cwd(), file), `${(fs.statSync(file).size / 1024).toFixed(0)} KB`)
}

main().catch(error => { console.error(error.message); process.exit(1) })
