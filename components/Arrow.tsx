import { ArrowLeft, ArrowRight, ArrowUpRight } from 'lucide-react'

const ICONS = { out: ArrowUpRight, next: ArrowRight, back: ArrowLeft }

/** Inline arrow for links: `out` leaves the site, `next` and `back` stay on it. */
export default function Arrow({ to, className = '' }: { to: keyof typeof ICONS; className?: string }) {
  const Icon = ICONS[to]
  return <Icon aria-hidden="true" strokeWidth={1.75} className={`inline h-[1.05em] w-[1.05em] align-[-0.16em] ${className}`} />
}
