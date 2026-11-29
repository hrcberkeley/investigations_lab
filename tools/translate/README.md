# Translate

Translate pasted text, PDFs and Word documents in the browser. The text is never uploaded: a translation model runs inside the page, in a web worker. Part of the Investigations Lab toolkit.

## How it works

1. **Bring in.** Paste text, drop a PDF or `.docx` file, or try one of the two samples. PDFs are read with pdf.js and Word files with mammoth, both in the browser. Scanned PDFs have no text layer and cannot be read; run OCR on them first.
2. **Check.** The tool reports the length of the text and its script, and sets the source language from the script where it can (Arabic, Cyrillic, Devanagari and so on). Latin script is shared by many languages, so the source language has to be set by hand. The model starts loading on this screen. When either language has little training data, a note says that the translation needs checking with a speaker.
3. **Translation.** Source and translation sit side by side. The source can be edited and translated again.

Text is split into paragraphs and sentences before translation. NLLB translates one sentence at a time; TranslateGemma translates groups of sentences of up to about 600 tokens. A part that fails twice is left in the output, marked "untranslated".

## Models

| Model | Languages | Download | Runs on | Licence |
|---|---|---|---|---|
| `Xenova/nllb-200-distilled-600M` (default) | about 200 | about 912 MB (8-bit) | WASM, any current browser | CC-BY-NC-4.0, non-commercial use only |
| `onnx-community/translategemma-text-4b-it-ONNX` | 56 language variants | about 3.1 GB (4-bit) | WebGPU only | Gemma Terms of Use |

The model is chosen under "More options" on the check screen. Both are downloaded once from Hugging Face and kept in the browser's cache.

Machine translation drops clauses, reverses negation and gets names and numbers wrong, more often for languages with little training data. Do not rely on it for evidence without a human translator.

## Privacy

- Text and documents stay in the browser.
- The page contacts jsDelivr (transformers.js 4.3.2, pdf.js 6.2.108, mammoth 1.12.1, all pinned exactly) and Hugging Face (model weights).
- Translation history is **off** by default. When the user turns it on, translations are stored unencrypted in the browser's `localStorage` (key `hrc_translate_history`, last 50). Turning it off, or "Clear history", deletes them. The chosen model is also remembered.

## Files

- `index.html`: the three screens. Styles come from `../shared/toolkit.css` plus `styles.css`.
- `app.js`: file reading, script detection, screens and history.
- `worker.js`: loads the model with transformers.js and translates in parts.
- `languages.json`, `gemma-languages.json`: language codes for each model.

## Run locally

The worker is an ES module, so the page must be served over HTTP. From the repository root:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000/translate/.

## Known limits

- The low-resource note uses a rough split: NLLB languages outside about 40 well-resourced ones, and about a dozen TranslateGemma languages, count as low-resource.
- Multi-column PDFs come out in pdf.js reading order, which may mix the columns.
- Language detection only looks at the script, not the language.

## Licence

The code in this folder is MIT-licensed. The models keep their own licences, listed above.
