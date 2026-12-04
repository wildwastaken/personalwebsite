const assert = require('node:assert/strict')
const React = require('react')
const fs = require('node:fs')
const path = require('node:path')
const models = require('../../lib/generated/hike-models.json')
const {load, find, harness} = require('./react-harness.cjs')
const root = path.join(__dirname, '../..')
const data = load('lib/hikes.ts')

const Home = load('app/page.tsx', {
  react: {...React, useState: initial => [initial, () => {}], useEffect: () => {}},
  'next/image': 'image', 'next/link': 'link', '@/components/PixelScape': 'landscape', '@/components/Arrow': 'arrow', '@/lib/photoAssets': {getPhotoSources: src => ({src})},
}).default
const home = Home()
const cards = ['STA-02', 'STA-09'].map(id => find(home, node => node.props?.href === `/hikes?trip=${id}`))
assert.ok(cards.every(Boolean), 'Both recent-trip cards retain destination links')

for (const hike of data.hikes) {
  const model = models[hike.num]
  assert.ok(model, `${hike.name} has a baked terrain model`)
  const samples = fs.statSync(path.join(root, `public/hike-models/${model.file}.bin`)).size / 2
  assert.equal(samples, model.grid ** 2, `${hike.name} has a complete height grid`)
  assert.ok(fs.existsSync(path.join(root, `public/hike-models/${model.file}.jpg`)))
}

for (const card of cards) {
  const h = harness()
  let query = new URL(card.props.href, 'http://localhost').searchParams
  const Hikes = load('app/hikes/page.tsx', {
    react: h.hooks, 'next/dynamic': () => 'hike-model',
    'next/navigation': {useSearchParams: () => query},
    'lucide-react': {ChevronDown: 'icon', ChevronLeft: 'icon', ChevronRight: 'icon'}, '@/lib/hikes': data, '@/components/GalleryImage': 'photo', '@/components/PhotoViewer': 'viewer',
  }, {process: {env: {}}}).default
  const render = () => h.render(Hikes)
  const shown = () => find(render(), node => node.type === 'hike-model').props.hike.num
  const button = label => find(render(), node => node.type === 'button' && node.props['aria-label']?.startsWith(label))
  const link = find(render(), node => typeof node.type === 'function' && node.props.onSelect)
  h.render(link.type, link.props)
  assert.equal(shown(), query.get('trip'), 'A trip link opens that hike')

  const seen = new Set()
  for (let i = 0; i < data.hikes.length; i++) { seen.add(shown()); button('Next hike').props.onClick() }
  assert.equal(seen.size, data.hikes.length, 'Next visits every hike')
  assert.equal(shown(), query.get('trip'), 'and comes back around')
  button('Previous hike').props.onClick()
  button('Next hike').props.onClick()
  assert.equal(shown(), query.get('trip'), 'Previous undoes next')

  button('Open photo:').props.onClick()
  const viewer = find(render(), node => node.type === 'viewer')
  assert.ok(viewer && viewer.props.photos.length)
  viewer.props.onClose()
  assert.ok(!find(render(), node => node.type === 'viewer'), 'The photo viewer closes')
}
console.log('Expeditions: terrain models, trip links, previous/next, and photos passed.')
