# EmbedScape

EmbedScape places a collection of texts on a two-dimensional map so that texts about the same thing sit close together, and lets you search the collection by meaning. It is meant for triage: finding the groups in a few hundred or a few thousand posts, testimonies, headlines or document passages, and finding texts that say the same thing in other words or other languages. For images and video, use Jepa! Jepa! (`../jepajepa/`).

## What it reads

- **Spreadsheets:** CSV, TSV or Excel (`.xlsx`, `.xls`) with a header row and one text per row. Only the first sheet of an Excel file is read. The tool guesses the text column (the one with the longest text), a name column and a link column, and you can change them on the Check screen.
- **Social media exports:** NDJSON from Zeeschuimer. For Twitter/X, TikTok and Instagram it picks out the post text, account, counts, hashtags and date.
- **Documents:** plain text (`.txt`, `.md`) and PDF. Text files are split at blank lines (or at line breaks when there are none), PDFs page by page, and anything longer than about 1,200 characters is split again at sentence ends. Scanned PDFs have no text layer and are left out.
- **Saved maps:** the `.json` file the tool saves, which reopens without embedding again. Sessions saved by the old CLIP version cannot be reopened.

The Check screen shows how many rows were read, how many have no text (those are left off the map), texts long enough to be cut off, exact duplicates, and a rough language mix (writing system, plus a common-word vote for English, Spanish, French, Portuguese, German and Italian).

## How it works

1. Each text is embedded by [multilingual E5 small](https://huggingface.co/intfloat/multilingual-e5-small) (`Xenova/multilingual-e5-small`, pinned to commit `761b726`, MIT licence, 384 dimensions, about 100 languages), quantised to 8 bits and run on the CPU with transformers.js 4.3.2 in a web worker. Texts get the `query: ` prefix the model card recommends for clustering and similarity. The model reads 512 tokens, roughly the first 400 words; the rest of a longer text has no effect.
2. k-means (k-means++ start, fixed seed) groups the vectors into clusters, numbered from largest to smallest. Each cluster shows the text nearest its centre as an example.
3. UMAP (umap-js 1.4.0, 15 neighbours, fixed seed) lays the vectors out in two dimensions, and deck.gl 9.4.1 draws them.
4. Search embeds the query the same way and ranks every text by cosine similarity. The closest N (20 by default) are listed and highlighted. "Find similar texts" in a text's detail window does the same with that text.

Tags are added to a selection (shift-click on the map, or "Select these matches" after a search), can colour the map and filter it, and are saved with the map.

## Privacy and network

Files are read in the browser and never uploaded. The tool contacts jsDelivr for program code (PapaParse 5.4.1, umap-js 1.4.0, deck.gl 9.4.1, transformers.js 4.3.2, and pdf.js 6.2.108 when a PDF is opened), Hugging Face for the model (about 135 MB, once, then cached by the browser), and cdn.sheetjs.com for SheetJS 0.20.3 when an Excel file is opened. A saved map contains the full texts, so handle it like the source material.

## Limits

- UMAP keeps near neighbours together but distances between clusters mean little, and k-means will always find the number of clusters you ask for. Treat a cluster as something to read, not as a finding.
- Texts in the same language as a search tend to score slightly higher than translations of the same idea, and the result list always fills up, even when nothing in the collection is about the search. Compare scores within one search, not across searches.
- Tested in Chrome with a synthetic set of 208 short sentences in English, Spanish, French and Arabic on four topics (`sample-multilingual.csv`): with six clusters, every cluster held a single topic with all four languages mixed in, and with four clusters elections and football merged. Embedding ran at about 40 short texts per second after the model loaded. It has not been tested on large collections. Embedding, k-means and UMAP all slow down as the collection grows, and UMAP runs on the page itself, so expect the page to feel slow while a map of many thousands of texts is laid out.

## Files

`index.html` (three screens), `app.js` (reading, checks, clustering, map, search, tags, save), `worker.js` (the model), `style.css` (layout specific to this tool; everything else comes from `../shared/toolkit.css`), `sample-multilingual.csv` (the sample).
