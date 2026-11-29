import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

env.allowLocalModels = false;
env.useBrowserCache = true;

// NLLB runs on WASM (q8) so it works in any browser; Gemma needs WebGPU.
const MODELS = {
    nllb: { name: 'Xenova/nllb-200-distilled-600M', task: 'translation', opts: { device: 'wasm', dtype: 'q8' } },
    gemma: { name: 'onnx-community/translategemma-text-4b-it-ONNX', task: 'text-generation', opts: { device: 'webgpu', dtype: 'q4' } },
};

let translator = null;
let activeModel = null;
let currentAbortId = null;

// Per-chunk input token budget. Gemma's generation is capped at max_new_tokens
// below, so its chunks stay small enough that translated output (which can run
// longer than the source) won't get truncated. NLLB has no such output cap.
const MAX_TOKENS = { nllb: 1500, gemma: 600 };
const MAX_RETRIES = 2;

/* ─── Token estimation ─── */
function estimateTokens(text) {
    const cjk = (text.match(/[\u3000-\u9fff\uf900-\ufaff]/g) || []).length;
    return Math.ceil(cjk / 1.5 + (text.length - cjk) / 5);
}

/* ─── Sentence splitting (Intl.Segmenter with regex fallback) ─── */
function splitSentences(text) {
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
        try {
            const seg = new Intl.Segmenter(undefined, { granularity: 'sentence' });
            return [...seg.segment(text)].map(s => s.segment);
        } catch (_) { /* fallback */ }
    }
    return text.match(/[^.!?]*(?:(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|vs|etc|approx)\.[^.!?]*)*[.!?]+(?:\s+|$)|[^.!?]+$/gi) || [text];
}

/* ─── Build token-aware chunks from paragraphs ───
   Each chunk is an array of whole sentences (never a pre-joined string) so the
   caller can choose how to feed them to the model — see translateWithRetry. */
function buildChunks(text, maxTokens) {
    // Only a blank line counts as a paragraph break. A lone newline is usually just
    // a line-wrap artifact (common in PDF-extracted or copy-pasted text) — otherwise
    // each wrapped line becomes its own "chunk", and translation models reliably
    // hallucinate when fed a sentence fragment.
    const paragraphs = text.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+/);
    const chunks = [];

    for (const rawPara of paragraphs) {
        // A lone newline is just a line-wrap artifact — collapse to a space. (Tried
        // rejoining hyphenated wraps like "under-\nstanding" too, but there's no
        // reliable way to tell that apart from a real compound word split across
        // lines, e.g. "well-\nknown" — got "wellknown" out of a real test. Leaving
        // the hyphen alone is the safe default: worst case is a stray space, not a
        // corrupted word.)
        const para = rawPara.replace(/\s*\n\s*/g, ' ').trim();
        if (!para) continue;

        const sentences = splitSentences(para).map(s => s.trim()).filter(Boolean);
        let bucket = [];
        let bucketTokens = 0;

        for (const s of sentences) {
            const t = estimateTokens(s);
            if (bucket.length && bucketTokens + t > maxTokens) {
                chunks.push(bucket);
                bucket = [];
                bucketTokens = 0;
            }
            bucket.push(s);
            bucketTokens += t;
        }
        if (bucket.length) chunks.push(bucket);
        chunks.push('\n'); // paragraph boundary marker
    }
    if (chunks.at(-1) === '\n') chunks.pop();
    return chunks;
}

/* ─── Translate one chunk (array of sentences) with retry ─── */
async function translateWithRetry(sentences, src, tgt, model) {
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        try {
            if (model === 'gemma') {
                // LLMs handle multi-sentence context well (and can use it for better
                // pronoun/reference resolution), so send the whole chunk as one message.
                const text = sentences.join(' ');
                const messages = [{
                    role: 'user',
                    content: [{ type: 'text', source_lang_code: src, target_lang_code: tgt, text }],
                }];
                const out = await translator(messages, { max_new_tokens: 1024 });
                return { ok: true, text: out[0].generated_text.pop().content };
            }
            // NLLB was trained on single sentences, so translate them one at a time.
            // Not batched: in transformers.js 4.3.2 a batch lets the shorter outputs run
            // on past their end token and invent text.
            const out = [];
            for (const s of sentences) {
                const [r] = await translator(s, { src_lang: src, tgt_lang: tgt, num_beams: 1 });
                out.push(r.translation_text);
            }
            return { ok: true, text: out.join(' ') };
        } catch (err) {
            if (attempt === MAX_RETRIES) return { ok: false, error: err.message, original: sentences.join(' ') };
            await new Promise(r => setTimeout(r, 200));
        }
    }
}

/* ─── Message handler ─── */
self.addEventListener('message', async (event) => {
    const msg = event.data;

    if (msg.type === 'load') {
        const model = msg.data?.model === 'gemma' ? 'gemma' : 'nllb';
        try {
            if (model === activeModel && translator) { self.postMessage({ status: 'ready' }); return; }

            if (model === 'gemma' && !navigator.gpu) {
                self.postMessage({ status: 'error', data: 'TranslateGemma needs WebGPU, which this browser does not offer. Use NLLB-200 instead.' });
                return;
            }

            self.postMessage({ status: 'loading', data: 'Loading the model' });

            if (translator?.dispose) { try { await translator.dispose(); } catch (_) { } }
            translator = null;
            activeModel = null;

            const { name, task, opts } = MODELS[model];
            const init = () => pipeline(task, name, {
                ...opts,
                progress_callback: (e) => {
                    if (e.status === 'progress_total') self.postMessage({ status: 'progress', data: { loaded: e.loaded, total: e.total } });
                },
            });
            try {
                translator = await init();
            } catch (err) {
                // A half-written cache entry is the usual cause; clear it and try once more.
                console.warn('Load failed, clearing cache and retrying', err);
                try { await caches.delete('transformers-cache'); } catch (_) { }
                translator = await init();
            }

            activeModel = model;
            self.postMessage({ status: 'ready' });
        } catch (err) { self.postMessage({ status: 'error', data: err.message }); }

    } else if (msg.type === 'translate') {
        const model = msg.data?.model === 'gemma' ? 'gemma' : 'nllb';
        if (!translator || model !== activeModel) { self.postMessage({ status: 'error', data: 'Model not loaded' }); return; }

        const abortId = msg.abortId || Date.now();
        currentAbortId = abortId;

        try {
            const { text, src_lang, tgt_lang } = msg.data;
            const chunks = buildChunks(text, MAX_TOKENS[model]);
            const translatable = chunks.filter(c => c !== '\n');
            const total = translatable.length;
            let done = 0;

            for (const chunk of chunks) {
                if (currentAbortId !== abortId) { self.postMessage({ status: 'aborted' }); return; }

                if (chunk === '\n') { self.postMessage({ status: 'partial', data: '\n\n' }); continue; }

                done++;
                self.postMessage({ status: 'chunk_progress', data: { current: done, total } });

                const res = await translateWithRetry(chunk, src_lang, tgt_lang, model);
                if (currentAbortId !== abortId) { self.postMessage({ status: 'aborted' }); return; }

                if (res.ok) {
                    self.postMessage({ status: 'partial', data: res.text + ' ' });
                } else {
                    self.postMessage({ status: 'chunk_error', data: { chunk: done, total, error: res.error, original: res.original } });
                    self.postMessage({ status: 'partial', data: `[untranslated: ${res.original}] ` });
                }
            }
            self.postMessage({ status: 'complete', data: '' });
        } catch (err) { self.postMessage({ status: 'error', data: err.message }); }

    } else if (msg.type === 'abort') {
        currentAbortId = null;

    }
});
