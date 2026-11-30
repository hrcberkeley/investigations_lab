# Investigations Lab Kit

Worksheets and open tools from ten years (2016–2026) of the [Human Rights Center Investigations Lab](https://humanrights.berkeley.edu/investigations-lab/) at UC Berkeley, for anyone starting a lab, running one, or teaching and studying this work.

The kit follows the stages of an investigation (Frame, Find, Preserve, Verify, Analyze, Protect), and each stage brings together the worksheets we use to teach the method and the tools we've built to make the work easier.

## Run it

It's a static site with no build step. Serve the folder over HTTP (the page reads `content.json`, which browsers won't load from `file://`):

```sh
python3 -m http.server 8765
```

Then open http://localhost:8765. Any static host works too, GitHub Pages included.

## What's here

| Path | What it is |
| --- | --- |
| `index.html`, `style.css`, `app.js` | The homepage. `app.js` renders everything from `content.json` and runs the hero. |
| `content.json` | The single list of stages, worksheets, tools and investigations. |
| `sheets/` | The worksheets, as Word documents and as web pages built from them. After changing a `.docx` or a worksheet entry, run `python3 sheets/build.py` (needs [pandoc](https://pandoc.org)). |
| `tools/` | The browser tools. Each folder is self-contained and opens on its own. `tools/index.html` (with `app.js`, `style.css` and `images/`) is the toolkit portal, a single page listing every browser tool; it is copied from the toolkit repository by its `deploy/sync-to-kit.sh`. |

The Chrome extensions and desktop apps (Sidekick, Canary, Save to Sheets, HRC Archiver) live in their own repositories. The page links to them.

## Adding something

Add an entry to `content.json` and reload the page. Nothing else needs to change.

- **Stage:** `id`, `name`, `line` (one sentence) and `protocol` (the matching part of the Berkeley Protocol, shown on the stage).
- **Worksheet:** `id`, `stage`, `title`, `version`, `summary`, and `file` (`sheets/<id>.docx`). Optionally `tools` (ids of the tools that go with it, linked both ways) and `step` (its place in the suggested starting path). Then run `python3 sheets/build.py` to make its page.
- **Tool:** `id`, `stage`, `kind` (`browser`, `extension` or `desktop`), `name`, `summary`, and at least one of `launch` (path under `tools/`), `store` (a Chrome Web Store URL) and `source` (a repository URL). Optionally `image` (a screenshot, usually `images/tools/<id>.jpg`, 16:10) and `needs` (what it downloads or requires).
- **Investigation:** `title`, `url` and `year`.
- **Reading:** `title`, `by`, `url`, `note`, and `year` when it has one. Readings are listed under Books and academic resources, after the Berkeley Protocol.

`stage` is one of the `id`s in `stages`.

## Models

The browser tools run their machine-learning models on your own device. The files you load into them never leave your machine. Small models are included here. Larger ones download from Hugging Face the first time you use them, then come from the browser's cache:

- **Jepa! Jepa!** loads SigLIP 2 base (about 95 MB, plus about 320 MB for search by description).
- **Censorama** bundles YOLO11n and YOLO11s; its YOLO26 and RF-DETR options load from Hugging Face, pinned by commit.
- **AutoBolt**, **Translate**, **Transcribe**, **B-RAG**, **EmbedScape** and **Schuim Surfer** fetch their models from Hugging Face.

## A note on the tools

These are prototypes. They work, but treat them as demonstrations of what current technology makes possible, and check what they produce.
