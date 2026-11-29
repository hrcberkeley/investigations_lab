# Investigations Lab Event Data Explorer

A single-page tool from the UC Berkeley Human Rights Investigations Lab for exploring conflict and human-rights event data. You load a spreadsheet of events, check how its columns were read, and then filter the events across a map, a heat map, a timeline, rankings and a table. You can fix or add events in a sheet, save the work as a project, and turn a selection into a map timeline that can be embedded in an article as one self-contained HTML file.

## Input formats

- UCDP GED, as the event-level CSV download or a `gedevents` API export
- ACLED, event-level exports and weekly aggregate exports
- GDELT event exports, with or without a header row
- GTD (Global Terrorism Database) and AWSD (Aid Worker Security Database) exports
- HXL-tagged CSVs from HDX
- Any other CSV or TSV with a date and coordinates, where you choose the columns
- Project files (`.json`) saved from the explorer, and maps or map timelines exported from it (`.html`)

## Where data goes, and what the page contacts

Files you load are read in your browser and never uploaded. Projects are kept in the browser's IndexedDB and preferences in localStorage, and you can download a project as a JSON file.

The page loads its code (`vendor/`) and fonts (`fonts/`) from its own folder, and its outline basemap is built in. The only outside server it contacts is Esri's, and only if you choose one of the Esri basemaps: the map tiles then come from `server.arcgisonline.com`, which sees which area you are viewing. An exported graphic that uses an Esri basemap makes every reader's browser contact Esri too; one that uses the outline map contacts nothing.

An exported graphic contains every event it shows. Check the redistribution terms of your data source before publishing one; ACLED's terms, for example, restrict redistribution.

## Sample data

The built-in sample is a UCDP GED export of 1,031 events in DR Congo in 2025, and the sample map timeline uses its 15 deadliest events. UCDP data is licensed under CC BY 4.0 (https://ucdp.uu.se/downloads/). UCDP asks users of GED to cite:

- Shawn Davies, Therése Pettersson and Magnus Öberg (2026), Organized violence 1989–2025, and violent political protests, Journal of Peace Research. https://doi.org/10.1093/jopres/xjag046
- Ralph Sundberg and Erik Melander (2013), Introducing the UCDP Georeferenced Event Dataset, Journal of Peace Research 50(4).

## Bundled code and fonts

Leaflet 1.9.4 (BSD 2-Clause), Leaflet.heat 0.2.0 (BSD 2-Clause), Papa Parse 5.4.1 (MIT) and topojson-client 3.1.0 (ISC) are in `vendor/` with their licence files. Archivo and IBM Plex Mono are in `fonts/` under the SIL Open Font License 1.1.

## How to run

There is no build step. Serve the folder with any static web server and open `index.html`, for example:

```
python3 -m http.server 8765 --bind 127.0.0.1
```

Then open http://127.0.0.1:8765/. Exporting a self-contained graphic needs the page served over HTTP, because it reads the Leaflet code and fonts from the folder.
