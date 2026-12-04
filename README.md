my personal website

# Photo assets

Add gallery photos to `public/images/gallery`, then run `npm run photos:prepare` to refresh their responsive WebP sizes and catalog. This also runs automatically before development and production builds. Generated files have content-hashed URLs and can be cached for a year. Exact backup copies are excluded from the gallery; source photos and the original downloads in `raw` are preserved.

# Hike map

The map needs `NEXT_PUBLIC_MAPBOX_TOKEN`. To draw a trail for a new hike, add its landmarks to `scripts/build-hike-routes.cjs` and run it; it traces OpenStreetMap trails into `lib/generated/hike-routes.json`. Hikes without a trail still get a marker.
