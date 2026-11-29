# B-RAG

B-RAG answers questions about your own documents inside the browser. You add PDF, DOCX, TXT, Markdown or HTML files; the tool splits them into passages, embeds each passage, finds the passages that match your question and asks a small language model to answer from those passages only, citing each one by ID. Every citation opens the passage it points to.

## How documents are prepared

`prep.js` holds this step, and `node tests/prep.test.mjs` checks it.

- **PDF.** Lines are rebuilt from pdf.js text positions. Running headers, footers and page numbers that repeat across pages are dropped, including the date, title and URL a browser prints on saved web pages. Words hyphenated across a line break are rejoined, and paragraphs come from the vertical gaps between lines. Lines set in a larger font become section headings, and a paragraph can continue across a page break.
- **Word, HTML, text and Markdown.** Paragraphs, headings, list items and table cells are kept apart instead of being run together. Short unpunctuated lines that open a paragraph count as headings.
- **Passages.** Passages are about 1,000 characters by default. They end on sentence boundaries (`Intl.Segmenter`, so this works in any language), start afresh at each heading and repeat the last sentence or two of the previous passage. A passage longer than the embedding model's 512-token window is split again rather than silently cut off.
- **What gets embedded.** Each passage is embedded with its document name and section heading in front, so a passage that never names its subject can still be found.
- **Duplicates.** A file whose contents are already in the library is skipped.

## How passages are found

Each question is scored against every passage in two ways: embedding similarity and BM25 keyword matching. The two rankings are merged by reciprocal rank fusion. Keyword matching catches exact names, numbers, plates and case codes, which small embedding models often blur.

A passage is given to the model only if it passes a relevance test. Either its similarity reaches the threshold (0.80 for multilingual-e5-small, adjustable under More options), or it contains most of the question's distinctive words, weighted by how rare they are in the library. Words found in more than half the passages don't count as distinctive, and a question needs at least two distinctive words for this second route. If no passage passes, the model is not asked and the tool says that nothing relevant was found.

Libraries indexed before this version still work; files added again get the new preparation.

## What happens to your files

Files are read in the browser and never uploaded. Passages and their embeddings are stored in this browser's IndexedDB (database `lmp_rag_db`), unencrypted, until you choose "Delete all local data" on the Check screen. The page contacts two servers: jsDelivr, for the code libraries, and Hugging Face, for the model files. The browser caches both after the first download.

## Models

| Role | Model | Licence | Download | Revision |
|---|---|---|---|---|
| Embeddings (default) | `Xenova/multilingual-e5-small`, about 100 languages | MIT | 118 MB (q8) | `761b726` |
| Embeddings (alternative) | `Xenova/e5-small-v2`, English | MIT | 34 MB | `02af799` |
| Embeddings (alternative) | `Xenova/all-MiniLM-L6-v2`, English, fastest | Apache 2.0 | 23 MB | `751bff3` |
| Answers (default) | `onnx-community/granite-4.0-1b-ONNX-web` (IBM Granite 4.0 1B instruct, 12 languages) | Apache 2.0 | 1.78 GB (q4, on WebGPU or WASM) | `d65b1a4` |
| Answers (optional) | Chrome's built-in model (Gemini Nano) through the Prompt API | Chrome's terms | Managed by Chrome | Not visible to the page |

Libraries: transformers.js 4.3.2, pdf.js 4.10.38 and mammoth 1.8.0, all from jsDelivr with exact versions. Model revisions are pinned in `app.js`. The e5 models get the `query: ` and `passage: ` prefixes they were trained with.

The q4f16 file of this revision is smaller (1.25 GB) but produces only exclamation marks on WebGPU, so the tool uses q4.

Chrome's built-in model is offered only when `LanguageModel` reports it as available, and only as a faster alternative. The page cannot tell which version of the model Chrome runs, and every answer says which model wrote it.

## Limits

- Small models can be wrong even when they cite a source. Open each cited passage before relying on it.
- Scanned PDFs have no text layer. Their pages are reported on the Check screen; run OCR first. Tables are read cell by cell, so questions that depend on a table's layout are answered poorly.
- Embedding runs on the main thread, and every search scans every passage. That is fine for a few thousand passages and slow beyond that.
- Without WebGPU, Granite runs on the processor through WASM and takes much longer to answer.

## Run locally

Serve the repository root, because the page loads `../shared/toolkit.css`:

```bash
cd "apps production v1"
python3 -m http.server 8000
# open http://localhost:8000/b-rag/
```
