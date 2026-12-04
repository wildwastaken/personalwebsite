'use client'

import { Suspense, useCallback, useEffect, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import dynamic from 'next/dynamic'
import { useSearchParams } from 'next/navigation'
import GalleryImage from '@/components/GalleryImage'
import PhotoViewer from '@/components/PhotoViewer'
import { hikes, type Hike } from '@/lib/hikes'

const HikeModel = dynamic(() => import('@/components/HikeModel'), {
  ssr: false,
  loading: () => <div className="h-full grid place-items-center bg-[#F2F0E5] dark:bg-[#1C1B1A] text-sm text-[#6F6E69] dark:text-[#878580]">Loading the terrain…</div>,
})

const REGIONS = [
  { country: 'Peru', label: 'Peru' },
  { country: 'USA', label: 'White Mountains' },
  { country: 'Canada', label: 'Canada' },
  { country: 'Iceland', label: 'Iceland' },
]

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

// "Dec 25, 2025" or "July 31 – Aug 2, 2024" -> pieces for the date column and a sort key.
function parseHikeDate(date: string) {
  const year = date.match(/(\d{4})\s*$/)?.[1] || ''
  const parts = date.replace(/,?\s*\d{4}\s*$/, '').split(/\s*[–-]\s*/)
  const short = (part: string) => {
    const [month, day] = part.trim().split(/\s+/)
    return { month: month.slice(0, 3), day: day || month }
  }
  const start = short(parts[0])
  const end = parts[1] ? short(parts[1]) : null
  const label = end
    ? end.month === end.day ? `${start.month} ${start.day}–${end.day}` : `${start.month} ${start.day} – ${end.month} ${end.day}`
    : `${start.month} ${start.day}`
  const sortKey = Number(year) * 10000 + (MONTHS.indexOf(start.month.toLowerCase()) + 1) * 100 + Number(start.day)
  return { label, year, sortKey }
}

const groups = REGIONS.map(region => ({
  ...region,
  hikes: hikes.filter(hike => hike.country === region.country).sort((a, b) => parseHikeDate(b.date).sortKey - parseHikeDate(a.date).sortKey),
}))

// The order of the list, which the previous and next buttons follow.
const ordered = groups.flatMap(group => group.hikes)

// Only this small child waits for URL parameters; the hikes render immediately.
function TripFromLink({ onSelect }: { onSelect: (hike: Hike) => void }) {
  const trip = useSearchParams().get('trip')
  useEffect(() => {
    const hike = hikes.find(hike => hike.num === trip)
    if (hike) onSelect(hike)
  }, [trip, onSelect])
  return null
}

const ROW = 'block w-full rounded-md px-2.5 py-1.5 text-left text-sm leading-snug transition-colors'
const ROW_ON = 'bg-[#E6E4D9] font-medium text-[#100F0F] dark:bg-[#343B34] dark:text-[#E6E4D9]'
const ROW_OFF = 'hover:bg-[#F2F0E5] dark:hover:bg-[#282726]'
const STEP = 'grid h-11 w-11 place-items-center rounded-full border border-[#C8C6BA] dark:border-[#575653] transition-colors hover:bg-[#F2F0E5] dark:hover:bg-[#282726]'

export default function Hikes() {
  const [selectedHike, setSelectedHike] = useState<Hike>(ordered[0])
  const [photosOpen, setPhotosOpen] = useState(false)
  const [photoIndex, setPhotoIndex] = useState(0)
  const neighbor = (by: number) => ordered[(ordered.indexOf(selectedHike) + by + ordered.length) % ordered.length]

  const closePhotos = useCallback(() => setPhotosOpen(false), [])
  const openPhotos = (index: number) => {
    setPhotoIndex(index)
    setPhotosOpen(true)
  }

  const photos = selectedHike.photos ?? []
  const date = parseHikeDate(selectedHike.date)

  return (
    <div className="w-full space-y-8">
      <Suspense fallback={null}><TripFromLink onSelect={setSelectedHike} /></Suspense>
      <div className="border-b border-[#E6E4D9] dark:border-[#282726] pb-4 space-y-2">
        <h1 className="text-3xl font-bold tracking-tight">Expeditions</h1>
        <p className="text-sm leading-relaxed text-[#6F6E69] dark:text-[#878580]">Some favorite hikes. Pick one to see its trail and photos.</p>
      </div>

      <div className="space-y-3">
        <div className="rounded-lg overflow-hidden border border-[#E6E4D9] dark:border-[#282726]">
          <div className="sm:grid sm:grid-cols-[216px_minmax(0,1fr)]">
            {/* Phones get the system menu; a list beside the model needs the width. */}
            <div className="relative sm:hidden">
              <select aria-label="Choose a hike" value={selectedHike.num} onChange={event => setSelectedHike(hikes.find(hike => hike.num === event.target.value)!)} className="h-12 w-full appearance-none bg-transparent pl-4 pr-10 text-base font-medium dark:[color-scheme:dark]">
                {groups.map(group => (
                  <optgroup key={group.country} label={group.label}>
                    {group.hikes.map(hike => <option key={hike.num} value={hike.num}>{hike.name}</option>)}
                  </optgroup>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-4 top-4 h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </div>

            <nav aria-label="Hikes" className="hidden sm:block space-y-2.5 border-r border-[#E6E4D9] dark:border-[#282726] p-2">
              {groups.map(group => (
                <div key={group.country}>
                  <h2 className="px-2.5 py-1.5 text-sm leading-snug text-[#6F6E69] dark:text-[#878580]">{group.label}</h2>
                  <ul>
                    {group.hikes.map(hike => (
                      <li key={hike.num}>
                        <button type="button" aria-pressed={selectedHike === hike} onClick={() => setSelectedHike(hike)} className={`${ROW} ${selectedHike === hike ? ROW_ON : ROW_OFF}`}>{hike.name}</button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </nav>

            <div className="h-[360px] sm:h-auto sm:min-h-[540px]">
              <HikeModel hike={selectedHike} next={neighbor(1)} />
            </div>
          </div>

          <section aria-label="Selected hike" className="space-y-4 border-t border-[#E6E4D9] dark:border-[#282726] p-4 sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 space-y-1" aria-live="polite">
                <h2 className="text-xl sm:text-2xl font-semibold tracking-tight">{selectedHike.name}</h2>
                <p className="text-sm text-[#6F6E69] dark:text-[#878580]">
                  {[`${date.label}, ${date.year}`, selectedHike.location, selectedHike.distance, selectedHike.elevation].filter(Boolean).map(part => part!.replace(/(\d) /g, '$1\u00a0')).join(' · ')}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <button type="button" aria-label="Previous hike" title="Previous hike" onClick={() => setSelectedHike(neighbor(-1))} className={STEP}><ChevronLeft className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" /></button>
                <button type="button" aria-label="Next hike" title="Next hike" onClick={() => setSelectedHike(neighbor(1))} className={STEP}><ChevronRight className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" /></button>
              </div>
            </div>
            <p className="text-base leading-relaxed text-[#282726] dark:text-[#D4D2C9] max-w-prose">{selectedHike.description}</p>
            {!!photos.length && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {photos.map((photo, index) => (
                  <button key={photo.src} type="button" aria-label={`Open photo: ${photo.caption}`} onClick={() => openPhotos(index)} className="group relative aspect-[4/3] rounded-sm overflow-hidden bg-[#F2F0E5] dark:bg-[#282726] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                    <GalleryImage src={photo.src} alt={photo.caption} sizes="(max-width: 639px) calc((100vw - 74px) / 2), 190px" className="object-cover group-hover:scale-105 transition-transform duration-300" />
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
        <p className="text-xs text-[#6F6E69] dark:text-[#878580]">Trail lines follow <a href="https://www.openstreetmap.org/copyright" className="underline underline-offset-2">OpenStreetMap</a>, not my own GPS tracks. Imagery: <a href="https://s2maps.eu" className="underline underline-offset-2">Sentinel-2 cloudless</a> by <a href="https://eox.at" className="underline underline-offset-2">EOX</a>, <a href="https://creativecommons.org/licenses/by/4.0/" className="underline underline-offset-2">CC BY 4.0</a>, contains modified Copernicus Sentinel data 2016, recolored and shaded. Elevation: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" className="underline underline-offset-2">Terrain Tiles</a>. Heights are exaggerated on the flatter hikes.</p>
      </div>

      {photosOpen && photos.length > 0 && (
        <PhotoViewer title={selectedHike.name} photos={photos.map(photo => ({ src: photo.src, alt: photo.caption, detail: `${selectedHike.location}, ${selectedHike.country}` }))} index={photoIndex} onIndexChange={setPhotoIndex} onClose={closePhotos} />
      )}
    </div>
  )
}
