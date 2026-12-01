# Geolocator

Geolocator is a map and photo workbench for checking where an image was taken. The map
sits on the left and the photo on the right, and six tools in the top bar each answer one
question about a candidate place. It is part of the HRI Lab toolkit and is a static page:
no backend, no build step, no framework.

## What it does

The page opens in the **Map** mode, where clicking the map only moves it and the side panel
introduces the tools. Place search sits at the top left of the map, with the background
switch under it: Map or Satellite (OpenStreetMap or Esri), and a Google button that swaps in Google's map or satellite tiles. The side panel can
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
- **Draw** turns the map into a canvas for the drawing toolbar: shapes, lines, arrows, freehand
  strokes, text and notes. Everything on the map is pinned to its place on the ground, stays
  visible in the other modes, and is selected, moved, resized, restyled, duplicated and deleted
  the same way as on the photo. A label next to the tools says where they draw.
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

Photos can be overlaid, scaled, rotated (with the handle above a selected photo), locked in
place, pasted from the clipboard and annotated. The work (photos, drawings, notes, map position)
is kept in the browser's IndexedDB as you go and comes back when the page is opened again;
New project clears it. Projects are also saved to and opened from a single JSON file.

**Stitch photos** (in the Layers panel) joins two to six overlapping photos taken from one spot
while turning the camera into a cylindrical panorama, entirely in the browser. OpenCV.js
(vendored, loaded in a worker only when you stitch) finds AKAZE points and drops mismatches
with RANSAC; the tool then fits the camera's turn and one shared field of view between
neighbouring photos, so the panorama's width is bearing at a stated number of degrees per
pixel. Seams are hard cuts with no blending. Before the panorama is added, a review shows how
many points matched and how closely each pair lines up, and a record (sources with SHA-256,
every matched point, the fitted rotations and settings) can be downloaded. It needs photos
that overlap by about a third. Where a pair shares too little detail to match on its own
(sky, haze, blur), Edit points shows both photos side by side: click a feature in one, then
the same feature in the other, with each point coloured by how well it agrees with the fit.
Four points by hand are enough to line a pair up; the record says which points were found
and which were placed by hand. When every pair relies on hand-placed points, the field of
view and degrees per pixel are only roughly known, and the review says so. Parallax from moving the camera, zoom changes
and lens distortion all show up as a worse fit.

**Report** (top bar) builds a printable geolocation report. The Match tool marks one feature
everywhere it appears: every pin gets the number shown next to the tools (one per photo, one on
the map; marking again moves it) until Next feature or M moves on, and clicking a pin returns
to its feature. Add map to report and Add photo view to report keep the current
view, with its drawings, as a figure; the map figure is drawn again from the tiles (so it works
when the map is turned) with a north arrow, scale bar and attribution, and the photo figure
records each file's SHA-256. With a photo selected, or a drawing or pin on it, the photo button
names that photo and adds only it with its own marks, so each viewpoint is its own figure;
Shift-click more photos, on the canvas or in the Layers list, to put several in one figure;
selected text or drawings beside the photos are taken in too, and with nothing selected the
figure holds everything in the panel. The report page lists the figures, a key of the matched features
with their coordinates, the camera position (a map pin renamed C), and editable fields for the
claim, conclusion, confidence, methodology, limits and author; Draft from this project writes a
first methodology from the figures, photos and pins. It prints through the browser (A4 landscape)
and is saved with the project. A map figure shows what the map shows, so one added in Line of
sight, Sun or Places carries that check: the sightline with the terrain profile and verdict,
the sun and shadow lines with the matching times, or the place pins with their counts. An open
Panoramax photo can be added with its credit and link. The Line of sight points and the Sun
settings are saved with the project; their results are computed again, and the elevation
server is contacted again only when Line of sight is opened. Sticky notes, Google Street View
and the 3D view are not in figures.

## What the page contacts

Photos, drawings and notes never leave the browser unless you save a project file.
The map does fetch data, and each request reveals the area being viewed:

| Server | Why |
| --- | --- |
| `tile.openstreetmap.org` | Street map tiles |
| `server.arcgisonline.com` (Esri) and `basemaps.cartocdn.com` (CARTO) | Satellite imagery and its labels |
| `mt0`–`mt3.google.com` (Google) | Google's road map or satellite imagery, only when you choose one of those backgrounds. This is Google's unofficial tile endpoint rather than the Maps API, so it may stop working without notice |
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
- Map drawings are screen shapes pinned to lat/lng points, not Leaflet layers, so they are not
  exported as GeoJSON. Shapes saved as Leaflet layers by older project files still open.
- Text on the map keeps its size on screen at every zoom; text on a photo scales with the photo.
- The copy kept in the browser is per browser and per site address, and is lost if the
  browser's site data is cleared. Save a project file for anything that matters.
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
