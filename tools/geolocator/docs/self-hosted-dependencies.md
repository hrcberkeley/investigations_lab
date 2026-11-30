# Self-hosted front-end bundles

The application no longer pulls critical JavaScript and CSS bundles from CDNs. The following assets are vendored under `assets/vendor/` so the drawing tools and supporting map features continue working even when external CDNs are blocked.

| Library | Local path | Upstream download URL |
| --- | --- | --- |
| Leaflet 1.9.4 (CSS/JS) | `assets/vendor/leaflet/leaflet.css`, `assets/vendor/leaflet/leaflet.js` | https://unpkg.com/leaflet@1.9.4/dist/ |
| Leaflet marker & control icons | Embedded as base64 data URIs in `assets/vendor/leaflet/leaflet.css`, `assets/vendor/leaflet/leaflet.js`, and `assets/js/icons.js` | https://unpkg.com/leaflet@1.9.4/dist/images/ |
| Leaflet Rotate 0.2.8 | `assets/vendor/leaflet-rotate/leaflet-rotate-src.js` | https://unpkg.com/leaflet-rotate@0.2.8/dist/ |
| Leaflet Geoman Free 2.14.2 | `assets/vendor/leaflet-geoman/leaflet-geoman.css`, `assets/vendor/leaflet-geoman/leaflet-geoman.min.js` | https://unpkg.com/@geoman-io/leaflet-geoman-free@2.14.2/dist/ |
| Turf.js 6.x | `assets/vendor/turf/turf.min.js` | https://unpkg.com/@turf/turf@6/ |
| Leaflet Control Geocoder | `assets/vendor/leaflet-control-geocoder/Control.Geocoder.css`, `assets/vendor/leaflet-control-geocoder/Control.Geocoder.js` | https://unpkg.com/leaflet-control-geocoder/dist/ |
| Leaflet MarkerCluster 1.5.3 | `assets/vendor/leaflet-markercluster/*` | https://unpkg.com/leaflet.markercluster@1.5.3/dist/ |
| MapLibre GL JS 6.17.0 (BSD-3-Clause) | `assets/vendor/maplibre-gl/maplibre-gl.mjs`, `maplibre-gl-worker.mjs`, `maplibre-gl.css`, `LICENSE.txt` | https://cdn.jsdelivr.net/npm/maplibre-gl@6.17.0/dist/ |
| Konva 9.x | `assets/vendor/konva/konva.min.js` | https://unpkg.com/konva@9/ |
| OpenCV.js 4.10.0 (Apache-2.0), SHA-256 `e9aa9515…ea724` | `assets/vendor/opencv/opencv.js`, `LICENSE` | https://docs.opencv.org/4.10.0/opencv.js |
| SunCalc 1.9.0 (BSD-2-Clause) | `assets/vendor/suncalc/suncalc.js`, `LICENSE` | https://unpkg.com/suncalc@1.9.0/suncalc.js |

MapLibre GL is an ES module, imported from its local copy only when the 3D view opens; it starts its worker from `maplibre-gl-worker.mjs` in the same folder. OpenCV.js (10 MB, WebAssembly embedded) is loaded only by `assets/js/stitch-worker.js`, when someone stitches photos. No script is loaded from a third-party server.

## Open data used by Line of sight

| Data | Server | Notes |
| --- | --- | --- |
| Terrain (terrain-RGB, terrarium encoding, 512 px WebP) | `https://tiles.mapterhorn.com/{z}/{x}/{y}.webp` | Keyless, CORS open. Used at zoom 12 for the 3D terrain and the profile. Attribution: Mapterhorn. Fallback if it goes away: AWS Terrain Tiles, `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png` (same encoding, 256 px). |
| Buildings (OpenMapTiles schema, `building` layer, `render_height`) | `https://tiles.openfreemap.org/planet` | Keyless, CORS open. Attribution: OpenFreeMap, OpenStreetMap contributors. |
| Shaded relief on the 2D map | `server.arcgisonline.com` World_Hillshade | Keyless, the same host as the satellite imagery. |

## Marker artwork

Leaflet's default blue marker, its retina/high-DPI variant, the drop shadow sprite, and the layers control icons are stored inline as base64-encoded data URIs so no binary PNGs need to be tracked in the repository. The custom colored pins used by places and line-of-sight modes live in `assets/js/icons.js`, which exposes helpers to create fully self-hosted `L.icon` instances without requesting external assets.
