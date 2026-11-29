# QueryForge

QueryForge builds precise Google searches for investigators. You describe what you are looking for in plain questions (terms that must all appear, interchangeable terms, an exact phrase, a period), and it assembles the Google query, explains it in plain words, and can limit it to a list of sites: your own list, or the news outlets, universities or government sites of one country.

Two features make a search defensible in a methodology note:

- **Date sweep.** A long period is split into windows of days, weeks or months, and the query runs once per window. A long site list is also split into passes, because Google reads only the first 32 words of a query. Progress is tracked per pass and per window, and the sweep reports complete only when every pass has run in every window.
- **Search ledger.** Every query you save or run is recorded, by project, in a hash-chained ledger in this browser. It can be verified and exported as JSONL or CSV.

## Running it

It is one static file, `index.html`, plus `data/`. Serve the folder over HTTP (opening the file directly blocks the local data fetches), for example from the repository root:

    python3 -m http.server 8000

and open `http://localhost:8000/QueryForge/`. It links `../shared/toolkit.css` for the toolkit look.

## What leaves the browser

Terms, projects, the ledger and work in progress (kept in `localStorage` and IndexedDB) never leave the browser. QueryForge contacts other servers only on request:

- **query.wikidata.org**, when you choose the Wikidata database: the kind of source and the country, never your search terms.
- **raw.githubusercontent.com**, when you choose the official registries: the Hipo world universities list and the CISA US .gov domain list.
- **The link you paste**, when you load your own published sheet.
- **google.com**, when you open a query, because that is where the search runs.

## Data and its limits

- `data/mediacloud-*`: Media Cloud outlets by country, the default database. Rebuild with `build-mediacloud.sh`, which copies the output of a separate pipeline (`../mediacloud_explorer`, not in this repository).
- `data/gdelt-*`: GDELT's 2015 to 2021 outlet list. Countries are inferred from coverage, the list covers English-language outlets only, and some domains are dead (`check-gdelt-sources.py` lists them). Rebuild with `build-gdelt.sh`.
- The country table inside `index.html` is generated from Wikidata by `build-countries.sh`.

Google dates pages from its own index, so window edges are approximate; check the date on the page before relying on it. A source list is only as complete as its database, and the coverage note under the list says which kind of evidence each source rests on.

## Storage compatibility

Projects and the ledger live in the IndexedDB database `query-forge-search-ledger`, the same one the old `query-forge-v4.html` used, so existing projects and entries load unchanged. Work in progress is saved under `qf-session`; a session left by the old v5 page (`qf-session-v5`) is picked up once.
