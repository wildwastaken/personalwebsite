'use client'

import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { Line2 } from 'three/examples/jsm/lines/Line2.js'
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import type { Hike } from '@/lib/hikes'
import hikeModels from '@/lib/generated/hike-models.json'

// Baked by scripts/build-hike-models.cjs. Positions are on a disc of radius 1, x east and z south.
interface Model {
  file: string
  grid: number
  relief: number
  heading: number
  goal: number[]
  trail: number[][]
}

const models = hikeModels as Record<string, Model>
const RINGS = 150
const SEGMENTS = 360
const BASE = -0.07
const FOV = 26
const TILT = { start: 0.6, min: 0.2, max: 1.25 } // radians above the horizon
const MAX_ZOOM = 3

const radians = THREE.MathUtils.degToRad
const clamp = THREE.MathUtils.clamp

type Assets = { heights: Uint16Array; photo: HTMLImageElement }
const cache = new Map<string, Promise<Assets>>()

function loadAssets(model: Model) {
  let assets = cache.get(model.file)
  if (!assets) {
    const photo = new Image()
    photo.src = `/hike-models/${model.file}.jpg`
    assets = Promise.all([
      fetch(`/hike-models/${model.file}.bin`).then(res => {
        if (!res.ok) throw new Error(`Terrain ${res.status}`)
        return res.arrayBuffer()
      }),
      photo.decode(),
    ]).then(([buffer]) => ({ heights: new Uint16Array(buffer), photo }))
    // Let a failed download be tried again.
    assets.catch(() => cache.delete(model.file))
    cache.set(model.file, assets)
  }
  return assets
}

function buildTerrain(model: Model, { heights, photo }: Assets) {
  const { grid, relief } = model
  const heightAt = (x: number, z: number) => {
    const gx = clamp((x + 1) / 2 * (grid - 1), 0, grid - 1.001)
    const gz = clamp((z + 1) / 2 * (grid - 1), 0, grid - 1.001)
    const i = Math.floor(gx), j = Math.floor(gz), u = gx - i, v = gz - j, p = j * grid + i
    return ((heights[p] * (1 - u) + heights[p + 1] * u) * (1 - v) + (heights[p + grid] * (1 - u) + heights[p + grid + 1] * u) * v) / 65535 * relief
  }

  const positions: number[] = [], uvs: number[] = [], index: number[] = []
  for (let r = 0; r <= RINGS; r++) {
    for (let s = 0; s <= SEGMENTS; s++) {
      const a = s / SEGMENTS * Math.PI * 2
      const x = Math.sin(a) * r / RINGS, z = Math.cos(a) * r / RINGS
      positions.push(x, heightAt(x, z), z)
      uvs.push((x + 1) / 2, (1 - z) / 2)
      if (r < RINGS && s < SEGMENTS) {
        const p = r * (SEGMENTS + 1) + s, q = p + SEGMENTS + 1
        index.push(p, q, q + 1, p, q + 1, p + 1)
      }
    }
  }
  const surface = new THREE.BufferGeometry()
  surface.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  surface.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  surface.setIndex(index)
  const texture = new THREE.Texture(photo)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 8
  texture.needsUpdate = true

  // The cut edge, darker toward the bottom.
  const wall: number[] = [], colors: number[] = [], wallIndex: number[] = []
  const top = new THREE.Color('#6F6353'), bottom = new THREE.Color('#3B342C')
  for (let s = 0; s <= SEGMENTS; s++) {
    const a = s / SEGMENTS * Math.PI * 2, x = Math.sin(a), z = Math.cos(a)
    wall.push(x, heightAt(x, z), z, x, BASE, z)
    colors.push(...top.toArray(), ...bottom.toArray())
    if (s < SEGMENTS) wallIndex.push(s * 2, s * 2 + 1, s * 2 + 3, s * 2, s * 2 + 3, s * 2 + 2)
  }
  const edge = new THREE.BufferGeometry()
  edge.setAttribute('position', new THREE.Float32BufferAttribute(wall, 3))
  edge.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  edge.setIndex(wallIndex)

  const group = new THREE.Group()
  group.add(
    new THREE.Mesh(surface, new THREE.MeshBasicMaterial({ map: texture, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4 })),
    new THREE.Mesh(edge, new THREE.MeshBasicMaterial({ vertexColors: true })),
  )

  const lines: LineMaterial[] = []
  if (model.trail.length) {
    // Extra points between the trail's corners, so the line follows the ground.
    const points: number[] = []
    model.trail.forEach(([x, z], i) => {
      const [px, pz] = model.trail[Math.max(0, i - 1)]
      const steps = i ? Math.max(1, Math.ceil(Math.hypot(x - px, z - pz) / 0.008)) : 1
      for (let k = 1; k <= steps; k++) {
        const a = px + (x - px) * k / steps, b = pz + (z - pz) * k / steps
        points.push(a, heightAt(a, b) + 0.006, b)
      }
    })
    const geometry = new LineGeometry()
    geometry.setPositions(points)
    const add = (color: string, linewidth: number, order: number, extra = {}) => {
      const material = new LineMaterial({ color, linewidth, ...extra })
      const line = new Line2(geometry, material)
      line.renderOrder = order
      lines.push(material)
      group.add(line)
    }
    // Behind a mountain the trail shows through faintly, so it never just disappears.
    add('#FFC247', 2, 1, { transparent: true, opacity: 0.45, depthTest: false, depthWrite: false })
    add('#100F0F', 7, 2, { transparent: true, opacity: 0.6, depthWrite: false })
    add('#FFC247', 4, 3, { transparent: true, depthWrite: false })
  }

  const dot = document.createElement('canvas')
  dot.width = dot.height = 64
  const ctx = dot.getContext('2d')!
  ctx.beginPath(); ctx.arc(32, 32, 30, 0, Math.PI * 2); ctx.fillStyle = '#100F0F'; ctx.fill()
  ctx.beginPath(); ctx.arc(32, 32, 22, 0, Math.PI * 2); ctx.fillStyle = '#FFC247'; ctx.fill()
  const dotTexture = new THREE.CanvasTexture(dot)
  dotTexture.colorSpace = THREE.SRGBColorSpace
  const goal = new THREE.Sprite(new THREE.SpriteMaterial({ map: dotTexture, sizeAttenuation: false, depthTest: false }))
  goal.position.set(model.goal[0], heightAt(model.goal[0], model.goal[1]) + 0.008, model.goal[1])
  goal.renderOrder = 4
  group.add(goal)

  const outline = [[1, BASE]]
  for (let ring = RINGS; ring > 0; ring -= 15) {
    let top = 0
    for (let k = 0; k <= SEGMENTS; k++) top = Math.max(top, positions[(ring * (SEGMENTS + 1) + k) * 3 + 1])
    outline.push([ring / RINGS, top])
  }

  return {
    group, lines, goal, outline,
    dispose() {
      group.traverse(object => {
        const { geometry, material } = object as THREE.Mesh
        geometry?.dispose()
        if (material) {
          const { map } = material as THREE.MeshBasicMaterial
          map?.dispose();
          (material as THREE.Material).dispose()
        }
      })
    },
  }
}

/** Owns the canvas: one terrain at a time, turned by dragging, drawn only when something moves. */
function createViewer(box: HTMLElement, onTurn: () => void) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  const canvas = renderer.domElement
  canvas.style.cssText = 'display:block;position:absolute;inset:0'
  box.appendChild(canvas)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 40)

  let terrain: ReturnType<typeof buildTerrain> | null = null
  let outline: number[][] = [[1, BASE]] // [radius, highest point at that radius]
  let heading = 0, tilt = TILT.start, zoom = 1
  let spin = 0 // radians per ms left over after letting go
  let intro: { from: number; to: number; start: number } | null = null
  let queued = 0, last = 0

  // Centers the model and backs off just enough that it fits at every heading.
  let framed = { tilt: NaN, aspect: NaN, distance: 8, middle: 0 }
  const frameModel = () => {
    const half = Math.tan(radians(FOV / 2)), sin = Math.sin(tilt), cos = Math.cos(tilt)
    let { distance, middle } = framed
    for (let pass = 0; pass < 8; pass++) {
      let left = 0, low = Infinity, high = -Infinity
      for (const [radius, y] of outline) {
        for (let a = 0; a <= 180; a += 15) {
          const x = Math.sin(radians(a)) * radius, z = Math.cos(radians(a)) * radius
          const depth = distance - z * cos - (y - middle) * sin
          left = Math.max(left, x / depth / half / camera.aspect)
          const up = ((y - middle) * cos - z * sin) / depth / half
          low = Math.min(low, up)
          high = Math.max(high, up)
        }
      }
      // The bottom keeps room for the hint.
      distance *= Math.max(left / 0.94, (high - low) / 1.74)
      middle += ((high + low) / 2 - 0.05) * half * distance / Math.max(cos, 0.3) * 0.8
    }
    framed = { tilt, aspect: camera.aspect, distance, middle }
  }

  const draw = (now: number) => {
    queued = 0
    const elapsed = last ? Math.min(now - last, 50) : 16
    let moving = false
    if (intro) {
      const t = clamp((now - intro.start) / 1600, 0, 1)
      heading = intro.from + (intro.to - intro.from) * (1 - (1 - t) ** 4)
      if (t < 1) moving = true
      else intro = null
    } else if (spin && !drag) {
      heading += spin * elapsed
      spin *= Math.exp(-elapsed / 260)
      if (Math.abs(spin) > 0.00002) moving = true
      else spin = 0
    }

    if (framed.tilt !== tilt || framed.aspect !== camera.aspect) frameModel()
    const distance = framed.distance / zoom
    camera.position.set(Math.sin(heading) * Math.cos(tilt) * distance, framed.middle + Math.sin(tilt) * distance, Math.cos(heading) * Math.cos(tilt) * distance)
    camera.lookAt(0, framed.middle, 0)
    renderer.render(scene, camera)
    last = moving ? now : 0
    if (moving) invalidate()
  }
  const invalidate = () => { if (!queued) queued = requestAnimationFrame(draw) }

  const resize = () => {
    const { clientWidth: width, clientHeight: height } = box
    if (!width || !height) return
    renderer.setSize(width, height)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    terrain?.lines.forEach(line => line.resolution.set(width, height))
    terrain?.goal.scale.setScalar(18 / height * 2 * Math.tan(radians(FOV / 2)))
    // Same frame, or the canvas would flash empty.
    cancelAnimationFrame(queued)
    draw(performance.now())
  }

  let drag: { id: number; x: number; y: number; time: number } | null = null
  const down = (event: PointerEvent) => {
    if (!event.isPrimary || event.button > 0) return
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp }
    spin = 0
    intro = null
    box.setPointerCapture(event.pointerId)
  }
  const move = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y
    if (!dx && !dy) return
    // Once across the model is half a turn.
    const turn = -dx / box.clientWidth * Math.PI
    heading += turn
    spin = 0.6 * spin + 0.4 * turn / Math.max(event.timeStamp - drag.time, 4)
    // On touch, up and down scrolls the page.
    if (event.pointerType !== 'touch') tilt = clamp(tilt + dy * 0.005, TILT.min, TILT.max)
    drag = { id: drag.id, x: event.clientX, y: event.clientY, time: event.timeStamp }
    if (Math.abs(dx) > 1) onTurn()
    invalidate()
  }
  const up = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return
    if (event.timeStamp - drag.time > 60 || event.type === 'pointercancel') spin = 0
    drag = null
    invalidate()
  }
  const key = (event: KeyboardEvent) => {
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key]
    if (!by) return
    event.preventDefault()
    intro = null
    heading += by[0] * 0.2
    tilt = clamp(tilt + by[1] * 0.1, TILT.min, TILT.max)
    onTurn()
    invalidate()
  }
  // A trackpad pinch arrives as ctrl+wheel. Plain scrolling is left to the page.
  const wheel = (event: WheelEvent) => {
    if (!event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    zoom = clamp(zoom * Math.exp(-clamp(event.deltaY, -40, 40) * 0.01), 1, MAX_ZOOM)
    invalidate()
  }
  box.addEventListener('pointerdown', down)
  box.addEventListener('pointermove', move)
  box.addEventListener('pointerup', up)
  box.addEventListener('pointercancel', up)
  box.addEventListener('keydown', key)
  box.addEventListener('wheel', wheel, { passive: false })
  canvas.addEventListener('webglcontextrestored', invalidate)
  const observer = new ResizeObserver(resize)
  observer.observe(box)

  return {
    show(model: Model, assets: Assets) {
      if (terrain) {
        scene.remove(terrain.group)
        terrain.dispose()
      }
      terrain = buildTerrain(model, assets)
      scene.add(terrain.group)
      outline = terrain.outline
      framed = { tilt: NaN, aspect: NaN, distance: 8, middle: 0 }
      const to = radians(model.heading)
      tilt = TILT.start
      zoom = 1
      spin = 0
      // A short turn on arrival shows that it's a 3D model.
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      intro = still ? null : { from: to - 0.9, to, start: performance.now() }
      heading = still ? to : to - 0.9
      resize()
    },
    destroy() {
      cancelAnimationFrame(queued)
      observer.disconnect()
      box.removeEventListener('pointerdown', down)
      box.removeEventListener('pointermove', move)
      box.removeEventListener('pointerup', up)
      box.removeEventListener('pointercancel', up)
      box.removeEventListener('keydown', key)
      box.removeEventListener('wheel', wheel)
      terrain?.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    },
  }
}

export default function HikeModel({ hike, next }: { hike: Hike; next?: Hike }) {
  const boxRef = useRef<HTMLDivElement>(null)
  const viewer = useRef<ReturnType<typeof createViewer> | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [turned, setTurned] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    try {
      viewer.current = createViewer(boxRef.current!, () => setTurned(true))
    } catch {
      setStatus('error') // no WebGL
    }
    return () => {
      viewer.current?.destroy()
      viewer.current = null
    }
  }, [attempt])

  useEffect(() => {
    if (!viewer.current) return
    let current = true
    const model = models[hike.num]
    // The last hike stays up until the new one is ready.
    loadAssets(model).then(assets => {
      if (!current || !viewer.current) return
      viewer.current.show(model, assets)
      setStatus('ready')
      if (next) loadAssets(models[next.num]).catch(() => {})
    }).catch(() => { if (current) setStatus('error') })
    return () => { current = false }
  }, [hike, next, attempt])

  return (
    <div className="relative h-full bg-[#F2F0E5] dark:bg-[#1C1B1A]">
      <div
        ref={boxRef}
        tabIndex={status === 'ready' ? 0 : -1}
        role="img"
        aria-label={`3D terrain model of ${hike.name}. Drag or use the arrow keys to turn it.`}
        className={`absolute inset-0 touch-pan-y select-none cursor-grab active:cursor-grabbing transition-opacity duration-300 ${status === 'ready' ? '' : 'opacity-0'}`}
      />
      {status === 'loading' && <p className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-[#6F6E69] dark:text-[#878580]">Loading the terrain…</p>}
      {status === 'ready' && <p aria-hidden="true" className={`pointer-events-none absolute inset-x-0 bottom-3 text-center text-sm text-[#6F6E69] dark:text-[#878580] transition-opacity duration-500 ${turned ? 'opacity-0' : ''}`}>Drag to look around</p>}
      {status === 'error' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="text-lg font-semibold">The terrain couldn&apos;t load.</p>
          <p className="text-sm text-[#6F6E69] dark:text-[#878580]">The details and photos still work.</p>
          <button type="button" onClick={() => { setStatus('loading'); setAttempt(value => value + 1) }} className="text-sm rounded-full border border-[#C8C6BA] dark:border-[#575653] px-4 py-1.5 hover:bg-[#E6E4D9]/50 dark:hover:bg-[#282726]">Try again</button>
        </div>
      )}
    </div>
  )
}
