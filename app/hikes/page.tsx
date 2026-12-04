'use client'

import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import dynamic from 'next/dynamic'
import { useSearchParams } from 'next/navigation'
import GalleryImage from '@/components/GalleryImage'
import PhotoViewer from '@/components/PhotoViewer'
import { hikes, type Hike } from '@/lib/hikes'
import type { MapDestination } from '@/components/ExpeditionMap'

const ExpeditionMap = dynamic(() => import('@/components/ExpeditionMap'), {
  ssr: false,
  loading: () => <div className="h-full grid place-items-center bg-[#F2F0E5] dark:bg-[#1C1B1A] text-sm text-[#6F6E69] dark:text-[#878580]">Opening the map…</div>,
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
  const [selectedHike, setSelectedHike] = useState<Hike | null>(ordered[0])
  const [destination, setDestination] = useState<MapDestination>({ hikes: [ordered[0]], requestId: 0 })
  const [photosOpen, setPhotosOpen] = useState(false)
  const [photoIndex, setPhotoIndex] = useState(0)
  const requestId = useRef(0)

  const selectHike = useCallback((hike: Hike) => {
    setSelectedHike(hike)
    setDestination({ hikes: [hike], requestId: ++requestId.current })
  }, [])

  // A country's hikes, or the whole globe when there is no country.
  const selectRegion = (country?: string) => {
    setSelectedHike(null)
    setDestination({ hikes: country ? hikes.filter(hike => hike.country === country) : [], world: !country, requestId: ++requestId.current })
  }

  const region = selectedHike || destination.world ? null : destination.hikes[0].country
  const regionHikes = region ? ordered.filter(hike => hike.country === region) : ordered
  const step = (by: number) => {
    if (!selectedHike) return selectHike(by > 0 ? regionHikes[0] : regionHikes[regionHikes.length - 1])
    selectHike(ordered[(ordered.indexOf(selectedHike) + by + ordered.length) % ordered.length])
  }

  const closePhotos = useCallback(() => setPhotosOpen(false), [])
  const openPhotos = (index: number) => {
    setPhotoIndex(index)
    setPhotosOpen(true)
  }

  const pickFromMenu = (value: string) => {
    const hike = hikes.find(hike => hike.num === value)
    if (hike) selectHike(hike)
    else selectRegion(value === 'all' ? undefined : value)
  }

  const photos = selectedHike?.photos ?? []
  const date = selectedHike && parseHikeDate(selectedHike.date)

  return (
    <div className="w-full space-y-8">
      <Suspense fallback={null}><TripFromLink onSelect={selectHike} /></Suspense>
      <div className="border-b border-[#E6E4D9] dark:border-[#282726] pb-4 space-y-2">
        <h1 className="text-3xl font-bold tracking-tight">Expeditions</h1>
        <p className="text-sm leading-relaxed text-[#6F6E69] dark:text-[#878580]">Some favorite hikes. Pick one to see its trail and photos.</p>
      </div>

      <div className="space-y-3">
        <div className="rounded-lg overflow-hidden border border-[#E6E4D9] dark:border-[#282726]">
          <div className="sm:grid sm:grid-cols-[216px_minmax(0,1fr)]">
            {/* Phones get the system menu; a list beside the map needs the width. */}
            <div className="relative sm:hidden">
              <select aria-label="Choose a hike" value={selectedHike?.num ?? region ?? 'all'} onChange={event => pickFromMenu(event.target.value)} className="h-12 w-full appearance-none bg-transparent pl-4 pr-10 text-base font-medium dark:[color-scheme:dark]">
                <option value="all">All places</option>
                {groups.map(group => (
                  <optgroup key={group.country} label={group.label}>
                    <option value={group.country}>All of {group.country === 'USA' ? 'the ' : ''}{group.label}</option>
                    {group.hikes.map(hike => <option key={hike.num} value={hike.num}>{hike.name}</option>)}
                  </optgroup>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-4 top-4 h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </div>

            <nav aria-label="Hikes" className="hidden sm:block space-y-2.5 border-r border-[#E6E4D9] dark:border-[#282726] p-2">
              <button type="button" aria-pressed={!!destination.world} onClick={() => selectRegion()} className={`${ROW} ${destination.world ? ROW_ON : ROW_OFF}`}>All places</button>
              {groups.map(group => (
                <div key={group.country}>
                  <button type="button" aria-pressed={region === group.country} title={`Show every hike in ${group.label}`} onClick={() => selectRegion(group.country)} className={`${ROW} ${region === group.country ? ROW_ON : `${ROW_OFF} text-[#6F6E69] dark:text-[#878580]`}`}>{group.label}</button>
                  <ul>
                    {group.hikes.map(hike => (
                      <li key={hike.num}>
                        <button type="button" aria-pressed={selectedHike === hike} onClick={() => selectHike(hike)} className={`${ROW} pl-5 ${selectedHike === hike ? ROW_ON : ROW_OFF}`}>{hike.name}</button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </nav>

            <div className="h-[360px] sm:h-auto sm:min-h-[540px]">
              <ExpeditionMap hikes={hikes} selectedHike={selectedHike} destination={destination} onSelect={selectHike} />
            </div>
          </div>

          <section aria-label="Selected hike" className="space-y-4 border-t border-[#E6E4D9] dark:border-[#282726] p-4 sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 space-y-1" aria-live="polite">
                <h2 className="text-xl sm:text-2xl font-semibold tracking-tight">{selectedHike?.name ?? (region ? groups.find(group => group.country === region)!.label : 'All places')}</h2>
                <p className="text-sm text-[#6F6E69] dark:text-[#878580]">
                  {selectedHike && date
                    ? [`${date.label}, ${date.year}`, selectedHike.location, selectedHike.distance, selectedHike.elevation].filter(Boolean).map(part => part!.replace(/(\d) /g, '$1\u00a0')).join(' · ')
                    : `${regionHikes.length} ${regionHikes.length === 1 ? 'hike' : 'hikes'}`}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <button type="button" aria-label="Previous hike" title="Previous hike" onClick={() => step(-1)} className={STEP}><ChevronLeft className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" /></button>
                <button type="button" aria-label="Next hike" title="Next hike" onClick={() => step(1)} className={STEP}><ChevronRight className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" /></button>
              </div>
            </div>
            {selectedHike ? (
              <>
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
              </>
            ) : (
              <ul className="grid grid-cols-2 sm:grid-cols-4 gap-x-2 gap-y-4">
                {regionHikes.map(hike => (
                  <li key={hike.num}>
                    <button type="button" onClick={() => selectHike(hike)} className="group block w-full space-y-1.5 text-left text-sm leading-snug">
                      <span className="relative block aspect-[4/3] overflow-hidden rounded-sm bg-[#F2F0E5] dark:bg-[#282726]">
                        {hike.coverImage && <GalleryImage src={hike.coverImage} alt="" sizes="(max-width: 639px) calc((100vw - 74px) / 2), 190px" className="object-cover group-hover:scale-105 transition-transform duration-300" />}
                      </span>
                      <span className="block group-hover:underline underline-offset-4">{hike.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        <p className="text-xs text-[#6F6E69] dark:text-[#878580]">Trail lines follow OpenStreetMap, not my own GPS tracks.</p>
      </div>

      {photosOpen && selectedHike && photos.length > 0 && (
        <PhotoViewer title={selectedHike.name} photos={photos.map(photo => ({ src: photo.src, alt: photo.caption, detail: `${selectedHike.location}, ${selectedHike.country}` }))} index={photoIndex} onIndexChange={setPhotoIndex} onClose={closePhotos} />
      )}
    </div>
  )
}
