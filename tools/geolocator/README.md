# Geolocator

Geolocator is a map and photo workbench for checking where an image was taken. The map
sits on the left and the photo on the right, and six tools in the top bar each answer one
question about a candidate place. It is part of the HRI Lab toolkit and is a static page:
no backend, no build step, no framework.

## What it does

The page opens in the **Map** mode, where clicking the map only moves it and the side panel
introduces the tools. Place search sits at the top left of the map, with the background
switch (street map, Esri satellite, Google satellite) under it. The side panel can
be hidden with the button next to the logo; it opens again by itself when a tool needs its
settings or results.

- **Places** lists every feature OpenStreetMap has tagged within a radius of a point, by
  kind, through the public Overpass API.
- **Street level** opens Google Street View at the point you click, inside the map panel,
  through the Google Maps Embed API with your own key (kept in the browser; Google does not
  charge for this API). Without a key it links to the same point in Google Maps. It also
  lists open Panoramax photos taken within about 150 m, asking api.panoramax.xyz,
  panoramax.openstreetmap.fr and panoramax.ign.fr together. Mapillary is searched too if you
  enter your own client token under More options.
- **Draw** lets the drawing toolbar work on the map as well as on the photo; a label next to
  the tools says where they draw.
- **Sun** computes the sun's bearing and height for a place, date and local time with
  SunCalc, draws the sun and shadow directions on the map, and lists the times on a date
  (or across a year) when shadows point along a measured bearing. A rough sun height can be
  estimated from two arrows drawn on the photo and used to narrow the search.
- **Line of sight** gives the distance and bearing between an observer and a target, draws
  the terrain profile between them from an open elevation model, says whether the terrain
  blocks the view at a chosen eye and target height (with the Earth's curve and normal
  refraction), and opens a 3D view with MapLibre GL: Mapterhorn terrain at true scale
  (exaggeration 1.0), OpenFreeMap buildings extruded from OpenStreetMap heights or levels,
  and the same street or satellite background as the 2D map. No token is needed.
- **Road angles** finds junctions where roads meet at a chosen angle inside an area you draw.

Photos can be overlaid, scaled, rotated and annotated. Projects (photos, drawings, notes,
map position) are saved to and opened from a single JSON file.

## What the page contacts

Photos, drawings and notes never leave the browser unless you save a project file.
The map does fetch data, and each request reveals the area being viewed:

| Server | Why |
| --- | --- |
| `tile.openstreetmap.org` | Street map tiles |
| `server.arcgisonline.com` (Esri) and `basemaps.cartocdn.com` (CARTO) | Satellite imagery and its labels |
| `mt0`–`mt3.google.com` (Google) | Google satellite imagery, only when you choose that background. This is Google's unofficial tile endpoint rather than the Maps API, so it may stop working without notice |
| `nominatim.openstreetmap.org` | The place search box |
| `overpass-api.de`, `overpass.private.coffee`, `overpass.kumi.systems` | Places and Road angles, tried in that order, each with its own 20 s limit |
| `api.panoramax.xyz`, `panoramax.openstreetmap.fr`, `panoramax.ign.fr` and the Panoramax instance holding each photo | Street level |
| `www.google.com` (Maps Embed API) | Street View in the map panel, only with your key and only when you open it |
| `tiles.mapterhorn.com` | Elevation tiles for the Line of sight profile and 3D view |
| `tiles.openfreemap.org` | Building shapes and heights in the 3D view |
| `graph.mapillary.com` | Only with your Mapillary token |

The Content-Security-Policy in `index.html` allows exactly these connections (the 3D view
fetches the map tiles through `connect-src`, the 2D map loads them as images). Images may
load from any HTTPS host because Panoramax photos are spread over federated servers. The
shaded relief layer comes from Esri (`server.arcgisonline.com`). The Mapillary token is stored in `localStorage` for this origin only; see `docs/security-notes.md`.

## Known limits

- Public Overpass servers are often busy. When all three fail, the status line names
  each server and what went wrong.
- Panoramax coverage is good in parts of Europe and patchy elsewhere.
- The time zone offset in Sun mode is guessed from longitude; it must be checked,
  including daylight saving time.
- The sun height from photo arrows assumes a side-on view from far away and is wrong for
  steep or oblique views.
- Road angles can count a bend inside one road as a junction.
- Map erase, cut and rotate are hidden because Undo and project files do not track them.
- The terrain profile and 3D terrain use Mapterhorn at zoom 12, about 20 m per pixel, even
  where Mapterhorn has finer data (parts of Europe). Small ridges are smoothed, and buildings
  and trees are not reliably in the model, so "visible" means only that bare terrain does
  not block the view. The profile follows a straight line in latitude and longitude, which
  drifts from the great circle on lines of hundreds of kilometres.
- 3D buildings exist only where OpenStreetMap has mapped them; without a height or level
  count they are drawn with a default height chosen by OpenFreeMap's tiles.
- The sightline in the 3D view is draped on the ground; the eye-level check is the profile.

## Run

Serve the repository root with any plain static server and open `/geolocator/`. Do not use
a live-reload server, which reloads the page on every file change.

```bash
python3 -m http.server 8000    # then open http://localhost:8000/geolocator/
```

The page links `../shared/toolkit.css`, so it must be served from inside the toolkit.

## Checks

```bash
npm run check   # syntax check of every script, static guards, project save/load and sun tests
npm run test:ui # drives the page in Chromium (Playwright dev dependency): drag, resize, zoom limits, save/load
```

`scripts/test-interactions.mjs` (`npm run test:ui`, after `npm install`) starts its own static
server, stubs every external request, and checks that photos, notes and drawings keep their place
while they are dragged, resized and rotated, at the minimum and maximum map zoom, across the
antimeridian, through panel and window resizes, and through a save and load. It fails on any
console error. It is kept out of `npm run check` so that one stays fast and dependency-free.

`scripts/test-project-roundtrip.js` builds a project with every shape type, including
dashed map shapes and shapes panned past 180 degrees, and validates it.
`scripts/test-sun.js` checks the sun math against known values, and
`scripts/test-los.js` checks the line-of-sight verdict. `check-project.js` also fails if
Mapbox is referenced anywhere in the page, its scripts or its docs.

## Layout

```
index.html                 markup and inline handlers
assets/css/styles.css      layout only; tokens and components come from ../shared/toolkit.css
assets/js/                 classic scripts; drawing-tools.js is the largest
assets/vendor/             self-hosted libraries (Leaflet, Geoman, Konva, Turf, SunCalc, MapLibre GL)
docs/                      deployment and security notes
docs/dev/                  older audit tracker and agent notes, not part of the deployed page
scripts/                   development checks (not deployed)
```

Report problems at https://github.com/kolenyo2099/geolocator.
