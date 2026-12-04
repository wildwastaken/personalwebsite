'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Map, { FullscreenControl, Layer, Marker, NavigationControl, Source, type MapRef } from '@vis.gl/react-mapbox'
import type { Hike } from '@/lib/hikes'
import hikeRoutes from '@/lib/generated/hike-routes.json'
import { Pause, Play, RotateCcw, RotateCw } from 'lucide-react'
import 'mapbox-gl/dist/mapbox-gl.css'

/** What the map should frame: one hike, a region's hikes, or the whole globe. */
export interface MapDestination {
  hikes: Hike[]
  world?: boolean
  requestId: number
}

interface ExpeditionMapProps {
  hikes: Hike[]
  selectedHike: Hike | null
  destination: MapDestination
  onSelect: (hike: Hike) => void
}

type LngLat = [number, number]

const VIEW_BUTTON = 'grid h-11 place-items-center px-3 transition-colors hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white'
const DEGREES_PER_SECOND = 12

const MAPBOX_TOKEN = process.env.NEXT_PUBLIC_MAPBOX_TOKEN
const MAP_STYLE = 'mapbox://styles/mapbox/satellite-streets-v12'
const TERRAIN_URL = 'mapbox://mapbox.mapbox-terrain-dem-v1'
const WORLD = { longitude: -55, latitude: 25, zoom: 1.8 }
const TRAIL = '#FFC247'
const routes = hikeRoutes as unknown as Record<string, LngLat[]>

const routeFeatures = (hikes: Hike[]) => ({
  type: 'FeatureCollection' as const,
  features: hikes.filter(hike => routes[hike.num]).map(hike => ({
    type: 'Feature' as const,
    properties: {},
    geometry: { type: 'LineString' as const, coordinates: routes[hike.num] },
  })),
})

function boundsOf(hikes: Hike[]): [LngLat, LngLat] {
  const points = hikes.flatMap(hike => [[hike.lng, hike.lat] as LngLat, ...(routes[hike.num] ?? [])])
  const lngs = points.map(p => p[0])
  const lats = points.map(p => p[1])
  return [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]]
}

function frame(map: MapRef, { hikes, world }: MapDestination, duration: number) {
  const narrow = map.getContainer().clientWidth < 640
  if (world) {
    map.flyTo({ center: [WORLD.longitude, WORLD.latitude], zoom: narrow ? 0.9 : WORLD.zoom, pitch: 0, bearing: 0, duration })
    return
  }
  // Leave room for the controls and, in a region, the marker names. Tilting pushes the near end down, so pad the bottom more.
  const single = hikes.length === 1
  const side = single ? 72 : 130
  map.fitBounds(boundsOf(hikes), {
    padding: narrow ? { top: 48, right: single ? 52 : 76, bottom: 64, left: single ? 36 : 76 } : { top: 56, right: side, bottom: 88, left: side },
    maxZoom: single ? 15.5 : 13,
    pitch: single ? 50 : 30,
    bearing: 0,
    duration,
  })
}

export default function ExpeditionMap({ hikes, selectedHike, destination, onSelect }: ExpeditionMapProps) {
  const mapRef = useRef<MapRef>(null)
  const lastFlight = useRef<MapDestination | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [attempt, setAttempt] = useState(0)
  const [circling, setCircling] = useState(false)
  const circleFrame = useRef(0)
  const allRoutes = useMemo(() => routeFeatures(hikes), [hikes])
  // Up close, markers on other continents would be projected over the terrain, so leave them out.
  const country = destination.world ? null : destination.hikes[0]?.country
  const markers = country ? hikes.filter(hike => hike.country === country) : hikes
  // With a whole region in view there is room to name every hike.
  const labelAll = !selectedHike && !destination.world
  const activeRoute = useMemo(() => routeFeatures(selectedHike ? [selectedHike] : []), [selectedHike])
  // Open on the first destination so the map doesn't start on a globe and then move.
  const [initialView] = useState(() => destination.world ? WORLD : { bounds: boundsOf(destination.hikes), fitBoundsOptions: { padding: 40, maxZoom: 15 } })

  useEffect(() => {
    if (status !== 'loading') return
    // Browsers pause maps in background tabs, so only count time the page is on screen.
    let waited = 0
    const timer = window.setInterval(() => {
      if (document.hidden) return
      waited += 1
      if (waited >= 15) setStatus(current => current === 'loading' ? 'error' : current)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [status, attempt])

  useEffect(() => {
    if (status !== 'ready' || !mapRef.current || lastFlight.current?.requestId === destination.requestId) return
    // One more turn of the circle would cancel the flight, so stop it first.
    cancelAnimationFrame(circleFrame.current)
    setCircling(false)
    const from = lastFlight.current
    // Quick hops between neighbors, a longer flight across the globe, none on first load.
    const nearby = from?.hikes[0]?.country === destination.hikes[0]?.country
    frame(mapRef.current, destination, !from ? 0 : nearby ? 1400 : 2600)
    lastFlight.current = destination
  }, [status, destination])

  useEffect(() => {
    const map = mapRef.current
    if (!circling || !map) return
    let last = performance.now()
    circleFrame.current = requestAnimationFrame(function turn(now) {
      // Cap the step so the view doesn't jump after the tab was in the background.
      map.setBearing(map.getBearing() + Math.min(now - last, 100) / 1000 * DEGREES_PER_SECOND)
      last = now
      circleFrame.current = requestAnimationFrame(turn)
    })
    // Grabbing the map hands control back.
    const stop = () => setCircling(false)
    const canvas = map.getCanvasContainer()
    canvas.addEventListener('pointerdown', stop)
    return () => {
      cancelAnimationFrame(circleFrame.current)
      canvas.removeEventListener('pointerdown', stop)
    }
  }, [circling])

  const turn = (degrees: number) => {
    const map = mapRef.current
    if (!map) return
    setCircling(false)
    map.easeTo({ bearing: map.getBearing() + degrees, duration: 900 })
  }

  const toggleCircling = () => {
    mapRef.current?.stop()
    setCircling(value => !value)
  }

  const retry = () => {
    setCircling(false)
    lastFlight.current = null
    setAttempt(value => value + 1)
    setStatus('loading')
  }

  return (
    <div className="relative h-full bg-[#F2F0E5] dark:bg-[#1C1B1A]">
      {status !== 'error' && (
        <Map
          key={attempt}
          ref={mapRef}
          initialViewState={initialView}
          projection={{ name: 'globe' }}
          // Not onLoad: that waits for every satellite and terrain tile, which can outlast the timeout.
          onStyleData={() => setStatus(current => current === 'loading' ? 'ready' : current)}
          onError={() => setStatus(current => current === 'loading' ? 'error' : current)}
          mapStyle={MAP_STYLE}
          mapboxAccessToken={MAPBOX_TOKEN}
          terrain={{ source: 'terrain', exaggeration: 1.2 }}
          maxPitch={75}
          // Plain scrolling and one-finger swipes move the page; pinch or Cmd/Ctrl+scroll zooms the map.
          cooperativeGestures
        >
          <Source id="terrain" type="raster-dem" url={TERRAIN_URL} tileSize={512} maxzoom={14} />
          <Source id="routes" type="geojson" data={allRoutes}>
            <Layer id="routes-line" type="line" layout={{ 'line-cap': 'round', 'line-join': 'round' }} paint={{ 'line-color': '#FFFFFF', 'line-width': 2, 'line-opacity': 0.65 }} />
          </Source>
          <Source id="active-route" type="geojson" data={activeRoute}>
            <Layer id="active-route-casing" type="line" layout={{ 'line-cap': 'round', 'line-join': 'round' }} paint={{ 'line-color': '#100F0F', 'line-width': 8, 'line-opacity': 0.55 }} />
            <Layer id="active-route-line" type="line" layout={{ 'line-cap': 'round', 'line-join': 'round' }} paint={{ 'line-color': TRAIL, 'line-width': 4 }} />
          </Source>
          <NavigationControl position="top-right" visualizePitch />
          <FullscreenControl position="top-right" />
          {!destination.world && (
            <div role="group" aria-label="Look from another side" className="absolute left-2.5 top-2.5 z-10 flex overflow-hidden rounded-full bg-[#100F0F]/80 font-sans text-sm font-medium text-white">
              <button type="button" aria-label="Turn left" title="Turn left" onClick={() => turn(-45)} className={VIEW_BUTTON}><RotateCcw className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /></button>
              <button type="button" onClick={toggleCircling} className={`${VIEW_BUTTON} grid-flow-col gap-1.5`}>
                {circling ? <Pause className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> : <Play className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />}
                {circling ? 'Stop' : 'Circle'}
              </button>
              <button type="button" aria-label="Turn right" title="Turn right" onClick={() => turn(45)} className={VIEW_BUTTON}><RotateCw className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /></button>
            </div>
          )}
          {markers.map(hike => {
            const active = selectedHike?.num === hike.num
            return (
              <Marker key={hike.num} longitude={hike.lng} latitude={hike.lat} anchor="center" style={{ zIndex: active ? 1 : 0 }}>
                <button type="button" aria-label={`Show ${hike.name} on the map`} aria-pressed={active} onClick={event => { event.stopPropagation(); onSelect(hike) }} className="group relative grid h-9 w-9 place-items-center rounded-full">
                  <span className={`block rounded-full border-2 shadow-md transition-transform group-hover:scale-125 ${active ? 'h-4 w-4 border-[#100F0F] bg-[#FFC247]' : 'h-3 w-3 border-[#100F0F]/70 bg-white'}`} />
                  <span className={`pointer-events-none absolute left-1/2 top-full -mt-1 -translate-x-1/2 whitespace-nowrap rounded bg-[#100F0F]/80 px-2 py-0.5 font-sans text-xs font-medium text-white ${active || labelAll ? '' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'}`}>{hike.name}</span>
                </button>
              </Marker>
            )
          })}
        </Map>
      )}
      {status === 'loading' && <div className="absolute inset-0 z-10 grid place-items-center bg-[#F2F0E5] dark:bg-[#1C1B1A] text-sm text-[#6F6E69] dark:text-[#878580]">Opening the map…</div>}
      {status === 'error' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="text-lg font-semibold">The map couldn&apos;t load.</p>
          <p className="text-sm text-[#6F6E69] dark:text-[#878580]">You can still browse the hikes and photos.</p>
          <button type="button" onClick={retry} className="text-sm rounded-full border border-[#C8C6BA] dark:border-[#575653] px-4 py-1.5 hover:bg-[#E6E4D9]/50 dark:hover:bg-[#282726]">Try again</button>
        </div>
      )}
    </div>
  )
}
