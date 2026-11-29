# Kiln

Kiln searches satellite imagery by resemblance rather than by keyword. You draw an area on a map, check how much data it will download, and load precomputed embeddings for it. You can then click one place to find others that look like it, compare two periods to see where the land changed, or label a few examples and let Kiln score every chip against that concept. All analysis runs in the browser.

## How it works

Kiln uses embeddings from Clay v1.5, an open Earth-observation model from LGND AI. Clay turns each 1.28 km square of Sentinel-2 imagery (a "chip") into 256 numbers that describe what the ground looks like. Places that look alike have similar numbers, so comparing vectors is enough to rank places, measure change or fit a small classifier. No model runs in the browser.

The embeddings are public Parquet files on Source Cooperative (`data.source.coop/clay/lgnd-embeddings/`), laid out on the MajorTOM grid as monthly composites. Kiln never downloads a whole file. It reads the file footers, works out which row groups (about 126 MB each) overlap the drawn area, shows the size, and fetches only those row groups with HTTP range requests after you press Load.

## The three tasks

- **Similar places.** Click a loaded chip to make it the reference, and every other loaded chip is ranked by cosine similarity to it. The list and the map show the closest matches. Under "More options" you can follow the reference chip across every available period.
- **Change.** Pick a before and an after period for the same area. Kiln loads both and shades each chip by the cosine distance between them. After a run you can click a changed chip and find others that changed in the same way. Kiln defaults to the same month in an earlier year, because comparing different months mostly shows the seasons.
- **Concept.** Label chips that show something (for example a solar farm) and chips that do not, then train. Kiln fits a logistic regression in a Web Worker and scores every loaded chip. Under "More options" you can hide the areas you labelled in, which gives a fairer test.

Results export as GeoJSON or CSV, and a session (area, periods, reference, settings) saves to JSON. A session file does not contain the downloaded data, so opening it downloads the data again.

## What Kiln contacts

Your work is never uploaded. Four public services are contacted, and each can see something about what you look at:

| Service | Why | What it can see |
|---|---|---|
| Source Cooperative (`data.source.coop`) | Embedding files: bucket listings and byte-range reads | The area and period you load |
| Element 84 Earth Search (`earth-search.aws.element84.com`) | Scene details and a preview image when you inspect a chip | Which scene you inspect, and so roughly where |
| OpenStreetMap Nominatim (`nominatim.openstreetmap.org`) | Place-name search | Any place name you type |
| Esri (`server.arcgisonline.com`, `services.arcgisonline.com`) | Satellite basemap and labels | The part of the map you view |

The first screen of the app says this in one paragraph, and the About page lists it in full. Esri World Imagery has its own terms of use, which should be checked before any public deployment.

## Reading the scores

Treat similarity as a ranking within one set of results rather than as an absolute measure.

| Score | What it usually means |
|---|---|
| 0.92 to 1.00 | Nearly the same kind of surface, and a strong match worth checking first |
| 0.80 to 0.91 | The same broad land cover, with visible differences |
| 0.65 to 0.79 | Related but distinct |
| Below 0.65 | Probably unrelated, or a coincidental match |

For change, the score is cosine distance, so a higher score means more change.

## Limits

- A chip is 1.28 km across. A single building, a small camp or a narrow burn scar is usually too small to stand out.
- Coverage is patchy. The Americas and the Pacific are well covered, other regions may have no data yet, and the available months vary by place (back to 2017 in well-covered areas). Areas without data say so before anything is downloaded.
- Change between different months mostly shows the seasons, and clouds or haze can look like change.
- Loads are large: one row group is about 126 MB, and checking a chip across every period can run to many gigabytes. The size is always shown first.

Check every result against imagery before relying on it.

## Source and build

This folder is build output. The source is a Vite and TypeScript project (package name `tessera`) that lives outside this repo at `~/Documents/GISOddity`, using MapLibre GL and hyparquet. Its `vite.config.ts` sets `base: '/kiln/'` for another deployment, so do not change it. Build for the toolkit with a relative base instead:

```bash
cd ~/Documents/GISOddity
npx tsc -b
npx vite build --base=./ --outDir /some/scratch/dir
# then replace everything in Kiln/ except this README with the scratch dir contents
```

The relative base means the page, the three Web Workers (decode, similarity, probe), `manifest.json` and the self-hosted fonts all resolve from whatever folder Kiln is served from. The styles copy the tokens and components of `shared/toolkit.css` into `src/kiln.css`, because a Vite build cannot link the shared file directly; keep the two in step. The fonts are copies of `shared/fonts/` in the source project's `public/fonts/`.

To run it, serve the toolkit root over HTTP (range requests do not work from `file://`) and open `/Kiln/index.html`. No special headers are needed.

## Acknowledgements

Clay foundation model and embeddings by the Clay Foundation and LGND AI; data hosted by Source Cooperative on the MajorTOM grid; MapLibre GL JS; hyparquet; Esri World Imagery; OpenStreetMap Nominatim; Element 84 Earth Search.

Made by Guillen Torres. Comments are welcome at info@osinv.org.
