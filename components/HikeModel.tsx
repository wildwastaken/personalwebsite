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
  box: number[]
  parts: number
  relief: number
  heading: number
  goal: number[]
  trail: number[][]
}

const models = hikeModels as Record<string, Model>
const RINGS = 220
const SEGMENTS = 480
const BASE = -0.07
const FOV = 26
const TILT = { start: 0.6, min: 0.2, max: 1.25 } // radians above the horizon
const MAX_ZOOM = { plain: 3, sharp: 6 }
const REACH = 0.8 // how far from the center the view can slide

export interface Place {
  label: string
  count: number
  lat: number
  lng: number
}

/** What the viewer needs from either a hike's terrain or the globe. */
interface Subject {
  group: THREE.Group
  outline: number[][] // [radius, height] points that must stay in frame
  lines: LineMaterial[]
  dots: THREE.Sprite[]
  heading: number
  tilt: { start: number; min: number; max: number }
  /** Terrain only. The globe turns instead of sliding. */
  heightAt?: (x: number, z: number) => number
  ground?: THREE.MeshBasicMaterial
}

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

const MAPBOX_TOKEN = process.env.NEXT_PUBLIC_MAPBOX_TOKEN

/** A much sharper photo than the baked one, from Mapbox. Resolves to null without a token. */
async function loadSharpPhoto({ box: [west, south, east, north], parts }: Model) {
  if (!MAPBOX_TOKEN) return null
  // Mapbox maps stretch with latitude, so split the box where Mapbox would.
  const toY = (lat: number) => Math.asinh(Math.tan(radians(lat)))
  const toLat = (y: number) => THREE.MathUtils.radToDeg(Math.atan(Math.sinh(y)))
  const top = toY(north), tall = top - toY(south), wide = east - west
  const tiles = await Promise.all(Array.from({ length: parts * parts }, async (_, i) => {
    const col = i % parts, row = Math.floor(i / parts)
    const bounds = [west + wide * col / parts, toLat(top - tall * (row + 1) / parts), west + wide * (col + 1) / parts, toLat(top - tall * row / parts)]
    const image = new Image()
    image.crossOrigin = 'anonymous'
    // Credited under the model instead of on the photo, whose corners are cut off.
    image.src = `https://api.mapbox.com/styles/v1/mapbox/satellite-v9/static/[${bounds.map(v => v.toFixed(6)).join(',')}]/1280x1280@2x?attribution=false&logo=false&access_token=${MAPBOX_TOKEN}`
    await image.decode()
    return image
  }))
  if (parts === 1) return tiles[0]
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 4096
  const size = canvas.width / parts
  const ctx = canvas.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  tiles.forEach((tile, i) => ctx.drawImage(tile, i % parts * size, Math.floor(i / parts) * size, size, size))
  return canvas
}

function makePhotoTexture(photo: HTMLImageElement | HTMLCanvasElement) {
  const texture = new THREE.Texture(photo)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 8
  texture.needsUpdate = true
  return texture
}

/**
 * Mapbox's photo of Machu Picchu has whole cliffs in black shadow, with nothing in them to bring up.
 * Fill them with the color and forest of the land around them, shaded by the shape of the terrain.
 */
function fillShadows(ground: THREE.MeshBasicMaterial) {
  ground.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSlope;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSlope = normal;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vSlope;
        float brightness(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        {
          vec2 texel = vMapUv * vec2(textureSize(map, 0));
          float level = 0.5 * log2(max(dot(dFdx(texel), dFdx(texel)), dot(dFdy(texel), dFdy(texel))));
          float around = sqrt(brightness(textureLod(map, vMapUv, max(level, 3.0)).rgb));
          float here = sqrt(brightness(diffuseColor.rgb));
          float shade = max(1.0 - smoothstep(0.05, 0.19, around), 0.7 - 0.7 * smoothstep(0.03, 0.15, here));
          vec3 land = textureLod(map, vMapUv, 8.0).rgb;
          land *= 0.036 / max(brightness(land), 0.001);
          float relief = clamp(0.5 + 0.95 * dot(normalize(vSlope), normalize(vec3(0.65, 0.4, 0.65))), 0.25, 1.4);
          // Treetops, mirrored from a sunlit forest in the same photo.
          vec2 forest = vec2(0.2, 0.7) + 0.17 * abs(fract(vMapUv / 0.34) * 2.0 - 1.0);
          float trees = brightness(textureLod(map, forest, max(level, 0.0)).rgb) / brightness(textureLod(map, forest, 5.0).rgb);
          diffuseColor.rgb += land * relief * clamp(trees, 0.3, 2.0) * shade;
        }`)
  }
  ground.needsUpdate = true
}

function buildTerrain(model: Model, { heights, photo }: Assets): Subject {
  const { grid, relief } = model
  const heightAt = (x: number, z: number) => {
    const gx = clamp((x + 1) / 2 * (grid - 1), 0, grid - 1.001)
    const gz = clamp((z + 1) / 2 * (grid - 1), 0, grid - 1.001)
    const i = Math.floor(gx), j = Math.floor(gz), u = gx - i, v = gz - j, p = j * grid + i
    return ((heights[p] * (1 - u) + heights[p + 1] * u) * (1 - v) + (heights[p + grid] * (1 - u) + heights[p + grid + 1] * u) * v) / 65535 * relief
  }

  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], index: number[] = []
  const cell = 2 / (grid - 1), slope = new THREE.Vector3()
  for (let r = 0; r <= RINGS; r++) {
    for (let s = 0; s <= SEGMENTS; s++) {
      const a = s / SEGMENTS * Math.PI * 2
      const x = Math.sin(a) * r / RINGS, z = Math.cos(a) * r / RINGS
      positions.push(x, heightAt(x, z), z)
      slope.set(heightAt(x - cell, z) - heightAt(x + cell, z), 2 * cell, heightAt(x, z - cell) - heightAt(x, z + cell)).normalize()
      normals.push(slope.x, slope.y, slope.z)
      uvs.push((x + 1) / 2, (1 - z) / 2)
      if (r < RINGS && s < SEGMENTS) {
        const p = r * (SEGMENTS + 1) + s, q = p + SEGMENTS + 1
        index.push(p, q, q + 1, p, q + 1, p + 1)
      }
    }
  }
  const surface = new THREE.BufferGeometry()
  surface.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  surface.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  surface.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  surface.setIndex(index)
  const ground = new THREE.MeshBasicMaterial({ map: makePhotoTexture(photo), polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4 })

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
    new THREE.Mesh(surface, ground),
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

  const goal = makeDot()
  goal.position.set(model.goal[0], heightAt(model.goal[0], model.goal[1]) + 0.008, model.goal[1])
  group.add(goal)

  const outline = [[1, BASE]]
  for (let ring = RINGS; ring > 0; ring -= 20) {
    let top = 0
    for (let k = 0; k <= SEGMENTS; k++) top = Math.max(top, positions[(ring * (SEGMENTS + 1) + k) * 3 + 1])
    outline.push([ring / RINGS, top])
  }

  return { group, outline, lines, dots: [goal], heading: radians(model.heading), tilt: TILT, heightAt, ground }
}

function makeDot() {
  const dot = document.createElement('canvas')
  dot.width = dot.height = 64
  const ctx = dot.getContext('2d')!
  ctx.beginPath(); ctx.arc(32, 32, 30, 0, Math.PI * 2); ctx.fillStyle = '#100F0F'; ctx.fill()
  ctx.beginPath(); ctx.arc(32, 32, 22, 0, Math.PI * 2); ctx.fillStyle = '#FFC247'; ctx.fill()
  const texture = new THREE.CanvasTexture(dot)
  texture.colorSpace = THREE.SRGBColorSpace
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, sizeAttenuation: false, depthTest: false }))
  sprite.renderOrder = 4
  return sprite
}

let globePhoto: Promise<HTMLImageElement> | null = null
function loadGlobe() {
  if (!globePhoto) {
    const photo = new Image()
    photo.src = '/hike-models/earth.jpg'
    globePhoto = photo.decode().then(() => photo)
    globePhoto.catch(() => { globePhoto = null })
  }
  return globePhoto
}

// Longitude is the heading and latitude the tilt, so looking at a place means using its coordinates.
function buildGlobe(photo: HTMLImageElement, places: Place[]): Subject {
  const group = new THREE.Group()
  group.add(new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64).rotateY(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: makePhotoTexture(photo) })))
  const dots = places.map(({ lat, lng }) => {
    const dot = makeDot()
    const a = radians(lat), b = radians(lng)
    dot.position.set(Math.cos(a) * Math.sin(b), Math.sin(a), Math.cos(a) * Math.cos(b))
    group.add(dot)
    return dot
  })
  const outline = Array.from({ length: 13 }, (_, i) => radians(i * 15 - 90)).map(a => [Math.cos(a), Math.sin(a)])
  return { group, outline, lines: [], dots, heading: radians(-65), tilt: { start: radians(28), min: -1.2, max: 1.2 } }
}

function disposeOf(subject: Subject) {
  subject.group.traverse(object => {
    const { geometry, material } = object as THREE.Mesh
    // Sprites share one built-in geometry.
    if (!(object instanceof THREE.Sprite)) geometry?.dispose()
    if (material) {
      (material as THREE.MeshBasicMaterial).map?.dispose();
      (material as THREE.Material).dispose()
    }
  })
}

/**
 * Owns the canvas: one subject at a time, drawn only when something moves.
 * `labels` holds one element per dot on the globe, kept in place as it turns.
 */
function createViewer(box: HTMLElement, labels: HTMLElement, onTurn: () => void, onMoved: (moved: boolean) => void) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  const canvas = renderer.domElement
  canvas.style.cssText = 'display:block;position:absolute;inset:0'
  box.appendChild(canvas)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 40)

  let subject: Subject | null = null
  let heading = 0, tilt = TILT.start, zoom = 1
  let panX = 0, panZ = 0
  let maxZoom = MAX_ZOOM.plain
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
      for (const [radius, y] of subject?.outline ?? []) {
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

  const point = new THREE.Vector3()
  const placeLabels = () => {
    if (!subject || subject.heightAt) return
    subject.dots.forEach((dot, i) => {
      // A dot is on the near side when the camera is above its horizon.
      const near = dot.position.dot(camera.position) > 1.02
      dot.visible = near
      const label = labels.children[i] as HTMLElement | undefined
      if (!label) return
      point.copy(dot.position).project(camera)
      label.style.visibility = near ? 'visible' : 'hidden'
      label.style.transform = `translate(${(point.x + 1) / 2 * box.clientWidth}px, ${(1 - point.y) / 2 * box.clientHeight}px) translate(-50%, -14px)`
    })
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
    // Up close, look at the ground itself rather than the middle of the model.
    const ground = subject?.heightAt?.(panX, panZ) ?? framed.middle
    const y = framed.middle + (ground - framed.middle) * (1 - 1 / zoom)
    camera.position.set(panX + Math.sin(heading) * Math.cos(tilt) * distance, y + Math.sin(tilt) * distance, panZ + Math.cos(heading) * Math.cos(tilt) * distance)
    camera.lookAt(panX, y, panZ)
    camera.updateMatrixWorld()
    placeLabels()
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
    subject?.lines.forEach(line => line.resolution.set(width, height))
    subject?.dots.forEach(dot => dot.scale.setScalar(18 / height * 2 * Math.tan(radians(FOV / 2))))
    // Same frame, or the canvas would flash empty.
    cancelAnimationFrame(queued)
    draw(performance.now())
  }

  const limitTilt = (value: number) => {
    const { min, max } = subject?.tilt ?? TILT
    return clamp(value, min, max)
  }

  // Zooming out also drifts back to the center, so the model ends up where it started.
  const setZoom = (value: number) => {
    const before = zoom
    zoom = clamp(value, 1, maxZoom)
    if (zoom < before) {
      panX *= (zoom - 1) / (before - 1)
      panZ *= (zoom - 1) / (before - 1)
    }
    onMoved(zoom > 1 || Math.hypot(panX, panZ) > 0.01)
    invalidate()
  }

  // Spins and tilts by screen pixels. Returns false when only a tilt was asked for and it's at its limit.
  const rotate = (dx: number, dy: number) => {
    intro = null
    spin = 0
    const before = tilt
    heading += dx / box.clientWidth * Math.PI / (subject?.heightAt ? 1 : zoom)
    tilt = limitTilt(tilt - dy * 0.005)
    if (Math.abs(dx) < 0.5 && tilt === before) return false
    onTurn()
    invalidate()
    return true
  }

  // Slides across the terrain by screen pixels. The globe has nowhere to slide, so it turns.
  const slide = (dx: number, dy: number) => {
    if (!subject?.heightAt) {
      rotate(dx, dy)
      return
    }
    intro = null
    spin = 0
    const scale = framed.distance / zoom * 2 * Math.tan(radians(FOV / 2)) / box.clientHeight
    const right = dx * scale, toward = dy * scale / Math.max(Math.sin(tilt), 0.4)
    panX += Math.cos(heading) * right + Math.sin(heading) * toward
    panZ += -Math.sin(heading) * right + Math.cos(heading) * toward
    const off = Math.hypot(panX, panZ)
    if (off > REACH) {
      panX *= REACH / off
      panZ *= REACH / off
    }
    onMoved(true)
    invalidate()
  }

  let drag: { id: number; x: number; y: number; time: number } | null = null
  const down = (event: PointerEvent) => {
    if (!event.isPrimary || event.button > 0) return
    engaged = true
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp }
    spin = 0
    intro = null
    box.setPointerCapture(event.pointerId)
  }
  const move = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y
    if (!dx && !dy) return
    if (event.shiftKey) {
      slide(-dx, -dy)
      drag = { id: drag.id, x: event.clientX, y: event.clientY, time: event.timeStamp }
      return
    }
    // Once across the model is half a turn.
    const turn = -dx / box.clientWidth * Math.PI / (subject?.heightAt ? 1 : zoom)
    heading += turn
    spin = 0.6 * spin + 0.4 * turn / Math.max(event.timeStamp - drag.time, 4)
    // On touch, up and down scrolls the page.
    if (event.pointerType !== 'touch') tilt = limitTilt(tilt + dy * 0.005)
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
    tilt = limitTilt(tilt + by[1] * 0.1)
    onTurn()
    invalidate()
  }

  // Two fingers on a trackpad arrive as wheel events, and a pinch as ctrl+wheel. A swipe turns the
  // model if it starts sideways or the model was just used; otherwise it is someone scrolling past.
  let engaged = false, swipe: 'model' | 'page' = 'page', lastWheel = -Infinity
  const wheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault()
      engaged = true
      const before = zoom
      setZoom(zoom * Math.exp(-clamp(event.deltaY, -40, 40) * 0.01))
      if (zoom > before && subject?.heightAt) {
        // Keep the spot under the cursor where it is.
        const rect = box.getBoundingClientRect(), pull = zoom / before - 1
        slide((event.clientX - rect.left - rect.width / 2) * pull, (event.clientY - rect.top - rect.height / 2) * pull)
      }
      return
    }
    const { deltaX, deltaY } = event
    const starting = event.timeStamp - lastWheel > 180
    lastWheel = event.timeStamp
    if (starting) {
      const notched = event.deltaMode !== 0 || (!deltaX && Math.abs(deltaY) >= 100) // a mouse wheel
      const sideways = Math.abs(deltaX) > Math.abs(deltaY)
      swipe = !notched && (engaged || sideways) ? 'model' : 'page'
    }
    if (swipe === 'page') return
    // Once it can't tilt further, a new up or down swipe goes back to scrolling the page.
    if (!rotate(deltaX, deltaY) && starting) {
      swipe = 'page'
      return
    }
    engaged = true
    event.preventDefault()
  }
  const leave = () => { engaged = false }

  // Two fingers on a touchscreen move and pinch at once. One finger spins, or scrolls the page.
  let fingers: { x: number; y: number; apart: number } | null = null
  const measure = ([a, b]: Touch[]) => ({
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
    apart: Math.max(Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), 20),
  })
  const touch = (event: TouchEvent) => {
    if (event.touches.length !== 2) {
      fingers = null
      return
    }
    if (event.cancelable) event.preventDefault()
    drag = null
    const now = measure(Array.from(event.touches))
    if (fingers && event.type === 'touchmove') {
      setZoom(zoom * now.apart / fingers.apart)
      slide(fingers.x - now.x, fingers.y - now.y)
    }
    fingers = now
  }

  box.addEventListener('pointerdown', down)
  box.addEventListener('pointermove', move)
  box.addEventListener('pointerup', up)
  box.addEventListener('pointercancel', up)
  box.addEventListener('keydown', key)
  box.addEventListener('wheel', wheel, { passive: false })
  box.addEventListener('pointerleave', leave)
  box.addEventListener('touchstart', touch, { passive: false })
  box.addEventListener('touchmove', touch, { passive: false })
  box.addEventListener('touchend', touch, { passive: false })
  box.addEventListener('touchcancel', touch, { passive: false })
  canvas.addEventListener('webglcontextrestored', invalidate)
  const observer = new ResizeObserver(resize)
  observer.observe(box)

  const reset = (animate: boolean) => {
    if (!subject) return
    const to = subject.heading
    tilt = subject.tilt.start
    zoom = 1
    panX = panZ = 0
    spin = 0
    intro = animate ? { from: to - 0.9, to, start: performance.now() } : null
    heading = animate ? to - 0.9 : to
    onMoved(false)
    resize()
  }

  return {
    show(next: Subject) {
      if (subject) {
        scene.remove(subject.group)
        disposeOf(subject)
      }
      subject = next
      scene.add(subject.group)
      maxZoom = MAX_ZOOM.plain
      framed = { tilt: NaN, aspect: NaN, distance: 8, middle: 0 }
      // A short turn on arrival shows that it's a 3D model.
      reset(!window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    },
    reset: () => reset(false),
    sharpen(photo: HTMLImageElement | HTMLCanvasElement, shadowed: boolean) {
      if (!subject?.ground) return
      subject.ground.map?.dispose()
      subject.ground.map = makePhotoTexture(photo)
      if (shadowed) fillShadows(subject.ground)
      maxZoom = MAX_ZOOM.sharp
      invalidate()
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
      box.removeEventListener('pointerleave', leave)
      box.removeEventListener('touchstart', touch)
      box.removeEventListener('touchmove', touch)
      box.removeEventListener('touchend', touch)
      box.removeEventListener('touchcancel', touch)
      if (subject) disposeOf(subject)
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    },
  }
}

interface HikeModelProps {
  /** The hike to show, or null for the globe. */
  hike: Hike | null
  /** Loaded ahead, so the next arrow feels instant. */
  next: Hike
  places: Place[]
  onPlace: (place: Place) => void
}

export default function HikeModel({ hike, next, places, onPlace }: HikeModelProps) {
  const boxRef = useRef<HTMLDivElement>(null)
  const labelsRef = useRef<HTMLDivElement>(null)
  const viewer = useRef<ReturnType<typeof createViewer> | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [turned, setTurned] = useState(false)
  const [moved, setMoved] = useState(false)
  const [onGlobe, setOnGlobe] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    try {
      viewer.current = createViewer(boxRef.current!, labelsRef.current!, () => setTurned(true), setMoved)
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
    // What was there stays up until the new one is ready.
    const subject = hike
      ? loadAssets(models[hike.num]).then(assets => () => buildTerrain(models[hike.num], assets))
      : loadGlobe().then(photo => () => buildGlobe(photo, places))
    subject.then(build => {
      if (!current || !viewer.current) return
      viewer.current.show(build())
      setOnGlobe(!hike)
      setStatus('ready')
      loadAssets(models[next.num]).catch(() => {})
      // Without the sharp photo the baked one just stays.
      if (hike) loadSharpPhoto(models[hike.num]).then(photo => { if (current && photo) viewer.current?.sharpen(photo, hike.num === 'STA-01') }).catch(() => {})
    }).catch(() => { if (current) setStatus('error') })
    return () => { current = false }
  }, [hike, next, places, attempt])

  return (
    <div className="relative h-full bg-[#F2F0E5] dark:bg-[#1C1B1A]">
      <div
        ref={boxRef}
        tabIndex={status === 'ready' ? 0 : -1}
        role="img"
        aria-label={`${hike ? `3D terrain model of ${hike.name}` : 'Globe showing where the hikes are'}. Drag or use the arrow keys to turn it.`}
        className={`absolute inset-0 touch-pan-y select-none cursor-grab active:cursor-grabbing transition-opacity duration-300 ${status === 'ready' ? '' : 'opacity-0'}`}
      />
      <div ref={labelsRef} className={`pointer-events-none absolute inset-0 overflow-hidden ${status === 'ready' && onGlobe ? '' : 'hidden'}`}>
        {places.map(place => (
          <button key={place.label} type="button" onClick={() => onPlace(place)} className="group pointer-events-auto absolute left-0 top-0 whitespace-nowrap pt-7 text-sm font-medium text-white">
            <span className="block rounded-md bg-[#100F0F]/80 px-2.5 py-1.5 group-hover:bg-[#100F0F]">{place.label}{place.count > 1 && <span className="text-white/75"> · {place.count} hikes</span>}</span>
          </button>
        ))}
      </div>
      {status === 'loading' && <p className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-[#6F6E69] dark:text-[#878580]">Loading the terrain…</p>}
      {status === 'ready' && <p aria-hidden="true" className={`pointer-events-none absolute inset-x-0 bottom-3 text-center text-sm text-[#6F6E69] dark:text-[#878580] transition-opacity duration-500 ${turned || moved ? 'opacity-0' : ''}`}>Drag<span className="[@media(pointer:coarse)]:hidden"> or swipe with two fingers</span> to spin</p>}
      {status === 'ready' && moved && <button type="button" onClick={() => viewer.current?.reset()} className="absolute bottom-2.5 left-1/2 -translate-x-1/2 rounded-full bg-[#100F0F]/80 px-4 py-2 text-sm font-medium text-white hover:bg-[#100F0F]">Reset view</button>}
      {status === 'error' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="text-lg font-semibold">The 3D view couldn&apos;t load.</p>
          <p className="text-sm text-[#6F6E69] dark:text-[#878580]">The details and photos still work.</p>
          <button type="button" onClick={() => { setStatus('loading'); setAttempt(value => value + 1) }} className="text-sm rounded-full border border-[#C8C6BA] dark:border-[#575653] px-4 py-1.5 hover:bg-[#E6E4D9]/50 dark:hover:bg-[#282726]">Try again</button>
        </div>
      )}
    </div>
  )
}
