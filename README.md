my personal website

# Photo assets

Add gallery photos to `public/images/gallery`, then run `npm run photos:prepare` to refresh their responsive WebP sizes and catalog. This also runs automatically before development and production builds. Generated files have content-hashed URLs and can be cached for a year. Exact backup copies are excluded from the gallery; source photos and the original downloads in `raw` are preserved.

# Hike models

Each hike on the Expeditions page has a 3D terrain model, baked ahead of time into `public/hike-models`. After adding a hike to `lib/hikes.ts`:

1. To draw its trail, add its landmarks to `scripts/build-hike-routes.cjs` and run it. It traces OpenStreetMap trails into `lib/generated/hike-routes.json`. Hikes without a trail still get a marker.
2. Run `node scripts/build-hike-models.cjs` to bake the terrain and satellite imagery. Every hike needs this step.

With `NEXT_PUBLIC_MAPBOX_TOKEN` set, a sharper Mapbox photo replaces the baked one once it loads. Without it, the baked one stays. Its photo of Machu Picchu has cliffs in black shadow, so `fillShadows` in `components/HikeModel.tsx` fills those with nearby color and forest texture.
