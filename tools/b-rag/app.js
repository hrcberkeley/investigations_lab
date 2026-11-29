// B-RAG: question answering over the user's own documents, entirely in the browser.
// Parsing: pdf.js and mammoth. Embeddings and the answer model: transformers.js.
// Storage: IndexedDB in this browser. Nothing the user adds is uploaded.

import { textBlocks, pdfBlocks, chunkBlocks, contextual, buildLex, lexScores, fuse } from './prep.js';

const TJS_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';
const PDFJS_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38';
// The browser build: jsDelivr's +esm bundle of mammoth fails on load inside bluebird.
const MAMMOTH_URL = 'https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js';

// Revisions are pinned so the same files are downloaded every time.
// minScore: cosine similarity below which no passage counts as relevant (calibrated per model).
const EMBEDDERS = {
  'Xenova/multilingual-e5-small': { rev: '761b726dd34fb83930e26aab4e9ac3899aa1fa78', e5: true, minScore: 0.8, label: 'multilingual-e5-small', multi: true },
  'Xenova/e5-small-v2': { rev: '02af79985278377e65c724a76275707cb0333c70', e5: true, minScore: 0.78, label: 'e5-small-v2', multi: false },
  'Xenova/all-MiniLM-L6-v2': { rev: '751bff37182d3f1213fa05d7196b954e230abad9', e5: false, minScore: 0.3, label: 'all-MiniLM-L6-v2', multi: false },
};
const DEFAULT_EMBEDDER = 'Xenova/multilingual-e5-small';
const GRANITE = { id: 'onnx-community/granite-4.0-1b-ONNX-web', rev: 'd65b1a480bfab70bc828208d7903cf9de4bdfaa1', name: 'Granite 4.0 1B' };
// Chrome's Prompt API asks pages to declare languages; it supports en, es, ja, de, fr.
const LM_OPTS = { expectedInputs: [{ type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] };
const DECLINE = 'The documents do not answer this question.';

const $ = (s) => document.querySelector(s);
const el = (tag, props, ...kids) => {
  const n = Object.assign(document.createElement(tag), props || {});
  n.append(...kids.flat().filter((k) => k != null && k !== false));
  return n;
};
const fN = (n) => n.toLocaleString('en');
const pl = (n, one, many) => `${fN(n)} ${n === 1 ? one : many}`;
function clampNum(v, min, max, fallback) {
  const n = Number(v);
  return v !== '' && Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}
let tjsPromise = null;
const tjs = () => (tjsPromise ||= import(TJS_URL));

// ---------- IndexedDB ----------
const DB_NAME = 'lmp_rag_db';
let dbP = null;
function openDB() {
  return (dbP ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks', { keyPath: 'id' }).createIndex('docId', 'docId');
      if (!db.objectStoreNames.contains('docs')) db.createObjectStore('docs', { keyPath: 'docId' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}
async function tx(stores, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    const out = fn(t);
    t.oncomplete = () => resolve(out?.result ?? out);
    t.onerror = () => reject(t.error);
  });
}
const dbGetAll = (s) => tx(s, 'readonly', (t) => t.objectStore(s).getAll());
const dbClearAll = () => tx(['chunks', 'docs'], 'readwrite', (t) => { t.objectStore('chunks').clear(); t.objectStore('docs').clear(); });
const dbDeleteDoc = (docId) => tx(['chunks', 'docs'], 'readwrite', (t) => {
  t.objectStore('chunks').index('docId').openCursor(IDBKeyRange.only(docId)).onsuccess = (e) => {
    const c = e.target.result; if (c) { c.delete(); c.continue(); }
  };
  t.objectStore('docs').delete(docId);
});

// ---------- state ----------
const S = {
  docs: [],            // rows of the docs store
  chunks: null,        // cached rows of the chunks store, loaded on first search
  sessionFiles: [],    // File objects added in this session, for re-indexing
  sessionIds: new Set(),
  lastRun: [],         // per-file results of the most recent indexing run
  embedder: null, embedderId: null,
  gen: null, genInfo: null,
  stop: null, busy: false,
};
const usable = () => S.docs.filter((d) => d.embedModel);
const libModel = () => usable()[0]?.embedModel || null;

async function refresh() {
  S.docs = (await dbGetAll('docs')).sort((a, b) => (a.docNum || 0) - (b.docNum || 0));
  S.chunks = null;
  const has = S.docs.length > 0;
  for (const b of document.querySelectorAll('#nav [data-go]')) if (b.dataset.go !== 'scr-import') b.disabled = !has;
  const u = usable(), nChunks = u.reduce((s, d) => s + d.numChunks, 0);
  $('#saved').hidden = !has;
  $('#saved-n').textContent = `${pl(S.docs.length, 'document', 'documents')} and ${pl(nChunks, 'passage', 'passages')}`;
  const m = libModel();
  $('#lib-sum').textContent = u.length
    ? `${pl(u.length, 'document', 'documents')} and ${pl(nChunks, 'passage', 'passages')}, embedded with ${EMBEDDERS[m]?.label || m}.`
    : 'No searchable documents yet.';
  const canChange = S.docs.every((d) => S.sessionIds.has(d.docId));
  if (m && !canChange) els.embedModel.value = m;
  els.embedModel.disabled = !canChange;
  $('#embed-hint').textContent = canChange
    ? 'Every document in one library must use the same embedding model. The multilingual model is the default because the English-only ones retrieve poorly in other languages.'
    : `This library was embedded with ${EMBEDDERS[m]?.label || m}. To use another model, delete all local data and add the files again.`;
  if (!els.minScore.value || els.minScore.dataset.auto) {
    els.minScore.value = (EMBEDDERS[m || els.embedModel.value]?.minScore ?? 0.8).toFixed(2);
    els.minScore.dataset.auto = '1';
  }
  renderReview();
}

// ---------- screens ----------
function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
  for (const b of document.querySelectorAll('#nav [data-go]')) b.classList.toggle('on', b.dataset.go === id);
  document.body.dataset.screen = id;
  if (id === 'scr-ask') $('#question').focus();
}

// ---------- parsing ----------
// HTML (and DOCX, which mammoth turns into HTML) to text that keeps paragraphs,
// headings as "# " lines and table cells apart, for textBlocks in prep.js.
const BLOCK = 'p,div,section,article,li,ul,ol,dl,dt,dd,blockquote,pre,figure,figcaption,caption,table,tr,header,footer,aside,main';
function htmlToText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const body = doc.body;
  if (!body) return '';
  body.querySelectorAll('script,style,noscript,template,svg,nav').forEach((n) => n.remove());
  body.querySelectorAll('br').forEach((n) => n.replaceWith('\n'));
  const flat = (n) => n.textContent.replace(/\s+/g, ' ').trim();
  body.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((n) => n.replaceWith(`\n\n${'#'.repeat(+n.tagName[1])} ${flat(n)}\n\n`));
  // Word documents often mark headings only by setting a short paragraph in bold.
  body.querySelectorAll('p').forEach((n) => {
    const b = n.children.length === 1 && n.firstElementChild.matches('strong,b') ? n.firstElementChild : null;
    if (b && flat(b) === flat(n) && flat(n).length <= 100 && !/[.:;,]$/.test(flat(n))) n.replaceWith(`\n\n### ${flat(n)}\n\n`);
  });
  body.querySelectorAll('tr').forEach((n) => n.replaceWith(`\n\n${[...n.children].map(flat).join(' | ')}\n\n`));
  body.querySelectorAll(BLOCK).forEach((n) => { n.before('\n\n'); n.append('\n\n'); });
  return body.textContent;
}

// Returns {blocks, pages, emptyPages}; pages is null for formats without pages.
async function extractBlocks(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf')) {
    const pdfjs = await import(`${PDFJS_URL}/+esm`);
    pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS_URL}/build/pdf.worker.min.mjs`;
    const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
    const pages = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      pages.push({ page: p, items: content.items.filter((it) => 'str' in it).map((it) => ({ str: it.str, y: it.transform[5], h: it.height || Math.hypot(it.transform[2], it.transform[3]), eol: it.hasEOL })) });
      page.cleanup();
    }
    await pdf.destroy();
    const blocks = pdfBlocks(pages);
    const withText = new Set(blocks.map((b) => b.page));
    return { blocks, pages: pages.length, emptyPages: pages.map((p) => p.page).filter((p) => !withText.has(p)) };
  }
  if (name.endsWith('.docx')) {
    const r = await (await loadMammoth()).convertToHtml({ arrayBuffer: await file.arrayBuffer() });
    return { blocks: textBlocks(htmlToText(r.value || ''), { guess: false }), pages: null, emptyPages: [] };
  }
  if (/\.html?$/.test(name)) return { blocks: textBlocks(htmlToText(await file.text()), { guess: false }), pages: null, emptyPages: [] };
  if (/\.(txt|md|markdown)$/.test(name)) return { blocks: textBlocks(await file.text()), pages: null, emptyPages: [] };
  throw new Error('This file type is not supported. Use PDF, DOCX, TXT, Markdown or HTML.');
}

let mammothP = null;
const loadMammoth = () => (mammothP ||= new Promise((resolve, reject) => {
  const s = Object.assign(document.createElement('script'), { src: MAMMOTH_URL, onload: () => resolve(window.mammoth) });
  s.onerror = () => { mammothP = null; reject(new Error('The Word document reader could not be downloaded from jsDelivr.')); };
  document.head.append(s);
}));

async function fileHash(file) {
  const d = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// The embedding models read at most 512 tokens and silently drop the rest, which
// a passage in a script with many tokens per character can exceed. Split those.
function fitTokens(part, docName, max = 500) {
  let n = 0;
  try { n = S.embedder.tokenizer.encode(contextual(part, docName)).length; } catch { return [part]; }
  if (n <= max || part.text.length <= 200) return [part];
  return chunkBlocks([{ text: part.text, page: part.page, heading: false }], { size: Math.floor(part.text.length * (max - 40) / n), overlap: 0 })
    .flatMap((p) => fitTokens({ ...p, page: part.page, pageEnd: part.pageEnd, section: part.section }, docName, max));
}

// ---------- embeddings ----------
async function ensureEmbedder(model) {
  if (S.embedder && S.embedderId === model) return;
  setStatus(`Loading the embedding model ${EMBEDDERS[model].label}.`);
  const { pipeline } = await tjs();
  // ponytail: embeddings run on WASM on the main thread; move to a worker if large libraries freeze the page.
  S.embedder = await pipeline('feature-extraction', model, { revision: EMBEDDERS[model].rev, device: 'wasm', dtype: 'q8' });
  S.embedderId = model;
}
async function embed(texts, kind, model) {
  await ensureEmbedder(model);
  const prefix = EMBEDDERS[model].e5 ? (kind === 'query' ? 'query: ' : 'passage: ') : '';
  const out = await S.embedder(texts.map((t) => prefix + t), { pooling: 'mean', normalize: true });
  return out.tolist().map((v) => new Float32Array(v));
}

// ---------- indexing ----------
async function indexFiles(files) {
  if (S.busy || !files.length) return;
  const model = libModel() || els.embedModel.value;
  const size = clampNum(els.chunkSize.value, 200, 4000, 1000);
  const overlap = clampNum(els.chunkOverlap.value, 0, 2000, 150);
  S.busy = true;
  const msg = $('#imp-msg'), prog = $('#imp-prog');
  msg.hidden = false; msg.classList.remove('err'); prog.hidden = false;
  const bar = (p) => { prog.firstElementChild.style.width = `${Math.round(p * 100)}%`; };
  setStatus = (t) => { msg.textContent = t; };
  S.lastRun = [];
  let docNum = Math.max(0, ...S.docs.map((d) => d.docNum || 0));
  try {
    await ensureEmbedder(model);
    for (const [fi, file] of files.entries()) {
      const r = { name: file.name, pages: 0, empty: [], chunks: 0, error: null };
      S.lastRun.push(r);
      try {
        setStatus(`Reading ${file.name} (${fi + 1} of ${files.length}).`);
        const hash = await fileHash(file);
        const same = S.docs.find((d) => d.hash === hash);
        if (same) { r.dup = same.docName; continue; }
        const ex = await extractBlocks(file);
        r.isPdf = ex.pages != null;
        r.pages = ex.pages || 0;
        r.empty = ex.emptyPages;
        const parts = chunkBlocks(ex.blocks, { size, overlap }).flatMap((p) => fitTokens(p, file.name));
        if (!parts.length) throw new Error(r.isPdf
          ? 'No text could be read. It is probably a scanned PDF without a text layer, which needs OCR before this tool can use it.'
          : 'The file contains no text.');
        const num = ++docNum, docId = `doc_${Date.now().toString(36)}_${num}`, rows = [];
        for (let i = 0; i < parts.length; i += 8) {
          setStatus(`Embedding ${file.name}: passage ${Math.min(i + 8, parts.length)} of ${parts.length}.`);
          bar((fi + i / parts.length) / files.length);
          const vecs = await embed(parts.slice(i, i + 8).map((p) => contextual(p, file.name)), 'passage', model);
          vecs.forEach((v, j) => {
            const k = i + j, p = parts[k];
            rows.push({ id: `${docId}:${k}`, docId, docName: file.name, cid: `D${num}-C${k + 1}`, page: p.page, pageEnd: p.pageEnd, section: p.section, text: p.text, embedding: v.buffer });
          });
        }
        // Passages and the document row are written together, so a failed write leaves neither.
        const doc = { docId, docNum: num, docName: file.name, hash, numChunks: rows.length, pages: r.isPdf ? r.pages : null, emptyPages: r.empty, embedModel: model, chunkSize: size, overlap, prep: 2, addedAt: Date.now() };
        await tx(['chunks', 'docs'], 'readwrite', (t) => { rows.forEach((row) => t.objectStore('chunks').put(row)); t.objectStore('docs').put(doc); });
        S.docs.push(doc);
        S.sessionIds.add(docId);
        r.chunks = rows.length; r.docId = docId;
      } catch (err) {
        r.error = err?.message || String(err);
      }
    }
    msg.hidden = true;
    await refresh();
    show('scr-review');
  } catch (err) {
    console.error(err);
    msg.classList.add('err');
    setStatus(`Indexing stopped: ${err?.message || err}. Check your connection, because the embedding model downloads from Hugging Face the first time.`);
  } finally {
    S.busy = false; prog.hidden = true; bar(0);
    setStatus = setAskStatus;
  }
}

function addFiles(list) {
  const files = [...list];
  if (!files.length) return;
  if (S.busy) {
    const msg = $('#imp-msg');
    msg.hidden = false; msg.classList.add('err');
    msg.textContent = 'The tool is busy with another task. Add these files again when it has finished.';
    return;
  }
  S.sessionFiles.push(...files);
  indexFiles(files);
}

// ---------- check screen ----------
function ck(state, text) {
  return el('li', { className: `ck ${state}` },
    el('span', { className: 'ic', ariaHidden: 'true', textContent: state === 'ok' ? '✓' : state === 'warn' ? '!' : '✕' }),
    el('span', null, el('span', { className: 'sr', textContent: state === 'ok' ? 'Done: ' : state === 'warn' ? 'Check: ' : 'Problem: ' }), text));
}
function renderReview() {
  const u = usable(), legacy = S.docs.length - u.length;
  const nChunks = u.reduce((s, d) => s + d.numChunks, 0);
  const pdfPages = u.reduce((s, d) => s + (d.pages || 0), 0), other = u.filter((d) => d.pages == null).length;
  $('#rev-h').textContent = u.length
    ? `${pl(u.length, 'document is', 'documents are')} ready to search, in ${pl(nChunks, 'passage', 'passages')}`
    : 'No document could be read yet';
  const items = [];
  const failed = S.lastRun.filter((r) => r.error);
  const dups = S.lastRun.filter((r) => r.dup);
  const okRun = S.lastRun.filter((r) => !r.error && !r.dup);
  if (okRun.length) items.push(ck('ok', `${pl(okRun.length, 'file was', 'files were')} just read: ${okRun.map((r) => `${r.name} (${r.isPdf ? pl(r.pages, 'page', 'pages') + ', ' : ''}${pl(r.chunks, 'passage', 'passages')})`).join('; ')}.`));
  if (u.length) items.push(ck('ok', `The library holds ${pl(u.length, 'document', 'documents')}${pdfPages ? `, with ${pl(pdfPages, 'PDF page', 'PDF pages')}` : ''}${other ? ` and ${pl(other, 'file without pages', 'files without pages')}` : ''}.`));
  for (const r of okRun.filter((r) => r.empty.length)) {
    items.push(ck('warn', `${r.name}: ${fN(r.empty.length)} of ${pl(r.pages, 'page', 'pages')} had no text and ${r.empty.length === 1 ? 'was' : 'were'} skipped (${r.empty.length > 12 ? 'including ' : ''}page ${r.empty.slice(0, 12).join(', ')}). Scanned pages need OCR first.`));
  }
  for (const r of failed) items.push(ck('bad', `${r.name} could not be used. ${r.error}`));
  for (const r of dups) items.push(ck('warn', `${r.name} was skipped because the same file is already in the library${r.dup !== r.name ? ` as ${r.dup}` : ''}.`));
  if (legacy) items.push(ck('bad', `${pl(legacy, 'document was', 'documents were')} indexed by an earlier version of this tool and cannot be searched. Delete ${legacy === 1 ? 'it' : 'them'} below and add the file${legacy === 1 ? '' : 's'} again.`));
  const m = libModel();
  if (m) items.push(ck(EMBEDDERS[m]?.multi ? 'ok' : 'warn', EMBEDDERS[m]?.multi
    ? `Passages are embedded with ${EMBEDDERS[m].label}, which matches questions and passages across about 100 languages.`
    : `Passages are embedded with ${EMBEDDERS[m]?.label || m}, which only works well in English.`));
  $('#rev-checks').replaceChildren(...items);
  $('#to-ask').disabled = !u.length;
  $('#rebuild').disabled = !S.sessionFiles.length;

  $('#doc-list').replaceChildren(...S.docs.map((d) => {
    const list = el('ol', { hidden: true });
    const toggle = el('button', { type: 'button', className: 'btn sm', textContent: 'Show passages' });
    toggle.onclick = async () => {
      if (list.hidden && !list.childElementCount) {
        const rows = (await tx('chunks', 'readonly', (t) => t.objectStore('chunks').index('docId').getAll(d.docId))).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
        list.append(...rows.map((c) => {
          const b = el('button', { type: 'button', className: 'lnk', textContent: c.text.slice(0, 140).replace(/\s+/g, ' ') });
          b.onclick = () => openPassage(c);
          return el('li', null, el('span', { className: 'cid', textContent: c.cid }), b);
        }));
      }
      list.hidden = !list.hidden;
      toggle.textContent = list.hidden ? 'Show passages' : 'Hide passages';
    };
    const del = el('button', { type: 'button', className: 'btn sm ghost', textContent: 'Delete' });
    del.onclick = async () => {
      if (!confirm(`Delete ${d.docName} and its passages from this browser?`)) return;
      await dbDeleteDoc(d.docId); S.sessionIds.delete(d.docId); await refresh();
    };
    const meta = d.embedModel
      ? `${d.pages != null ? pl(d.pages, 'page', 'pages') + ', ' : ''}${pl(d.numChunks, 'passage', 'passages')}, added ${new Date(d.addedAt).toLocaleDateString()}`
      : 'Indexed by an earlier version; cannot be searched';
    return el('div', { className: 'doc' },
      el('div', { className: 'doc-h' }, el('b', { textContent: d.docName }), el('span', { className: 'hint', textContent: meta }), el('span', { className: 'sp' }), toggle, del),
      list);
  }));
}

// ---------- retrieval ----------
// Every passage, scored by embedding similarity (score) and by keywords (bm25,
// cover), ranked by the fusion of both, with `relevant` set by fuse().
async function retrieve(question, minScore) {
  const model = libModel();
  const ids = new Set(usable().map((d) => d.docId));
  if (!S.chunks) {
    S.chunks = (await dbGetAll('chunks')).filter((c) => ids.has(c.docId)).map((c) => ({ ...c, vec: new Float32Array(c.embedding) }));
    S.lex = buildLex(S.chunks.map((c) => contextual(c, c.docName)));
  }
  const [q] = await embed([question], 'query', model);
  const lex = lexScores(S.lex, question);
  // ponytail: brute-force scan, fine below roughly 20k passages.
  return fuse(S.chunks.map((c, n) => {
    let s = 0;
    for (let i = 0; i < q.length; i++) s += q[i] * c.vec[i];
    return { ...c, score: s, ...lex[n] };
  }), { minScore });
}
const where = (p, name = true) => [name ? p.docName : null, p.page != null ? (p.pageEnd && p.pageEnd !== p.page ? `pages ${p.page}–${p.pageEnd}` : `page ${p.page}`) : null, p.section ? `“${p.section}”` : null].filter(Boolean).join(', ');

// ---------- answer models ----------
async function chromeAvailable() {
  try {
    if (!('LanguageModel' in self)) return false;
    return (await LanguageModel.availability(LM_OPTS)) !== 'unavailable';
  } catch { return false; }
}

function progressTracker(label) {
  const files = new Map(), prog = $('#ask-prog');
  prog.hidden = false;
  return (e) => {
    if (e.status !== 'progress' || !e.total) return;
    files.set(e.file, [e.loaded, e.total]);
    let l = 0, t = 0;
    for (const [a, b] of files.values()) { l += a; t += b; }
    prog.firstElementChild.style.width = `${Math.round((l / t) * 100)}%`;
    setStatus(`Downloading ${label}: ${(l / 1e9).toFixed(2)} of ${(t / 1e9).toFixed(2)} GB. This happens once; the browser keeps a copy.`);
  };
}

async function loadGranite() {
  const want = els.device.value;
  if (S.gen && S.genInfo.want === want) return;
  const { pipeline } = await tjs();
  // q4 everywhere: the q4f16 export of this revision outputs only "!" on WebGPU (fp16 overflow), tested 2026-11-29.
  const dtype = 'q4';
  let device = 'wasm';
  if (want === 'auto' && navigator.gpu && await navigator.gpu.requestAdapter().catch(() => null)) device = 'webgpu';
  setStatus(`Loading ${GRANITE.name}.`);
  S.gen = await pipeline('text-generation', GRANITE.id, { revision: GRANITE.rev, device, dtype, progress_callback: progressTracker(GRANITE.name) });
  S.genInfo = { want, device, dtype };
  $('#ask-prog').hidden = true;
}

const SYSTEM = [
  "You answer questions using only the passages from the user's documents that are given to you.",
  'Write your answer in full sentences. End each sentence that uses a passage with that passage ID in square brackets, for example: The meeting took place on 4 May [D1-C3].',
  'Use only IDs that appear in the passages.',
  `If the passages do not contain the answer, reply with exactly this sentence and nothing else: ${DECLINE}`,
  'Answer in the language of the question, briefly, and do not add facts that are not in the passages.',
].join('\n');
// One worked example. Without it Granite 1B answered correctly but almost never cited (tested 2026-11-29).
const SHOT = [
  { role: 'user', content: userPrompt('When did the board meet, and was the budget approved?', [
    { cid: 'D7-C2', docName: 'minutes.pdf', page: 3, section: 'Attendance', text: 'The board met on 4 May 2021 in Accra. Nine members attended.' },
    { cid: 'D7-C5', docName: 'minutes.pdf', page: 6, pageEnd: 7, section: 'Decisions', text: 'The budget was approved by a vote of seven to two.' },
  ]) },
  { role: 'assistant', content: 'The board met on 4 May 2021 in Accra [D7-C2]. The budget was approved by seven votes to two [D7-C5].' },
];
function userPrompt(question, passages) {
  const src = passages.map((p) => `[${p.cid}] (${where(p)})\n${p.text}`).join('\n\n');
  // The reminder sits last because small models follow the end of the prompt best.
  return `Passages:\n\n${src}\n\nQuestion: ${question}\n\nAnswer from the passages. End every sentence with the ID of the passage it comes from, in square brackets.`;
}

async function generate(engine, question, passages, onText) {
  const user = userPrompt(question, passages);
  if (engine === 'chrome') {
    const ctrl = new AbortController();
    S.stop = () => ctrl.abort();
    const session = await LanguageModel.create({
      ...LM_OPTS,
      initialPrompts: [{ role: 'system', content: SYSTEM }, ...SHOT],
      monitor(m) {
        m.addEventListener('downloadprogress', (e) => {
          $('#ask-prog').hidden = false;
          $('#ask-prog').firstElementChild.style.width = `${Math.round(e.loaded * 100)}%`;
          setStatus(`Chrome is downloading its built-in model: ${Math.round(e.loaded * 100)}%.`);
        });
      },
    });
    $('#ask-prog').hidden = true;
    let out = '';
    try {
      for await (const piece of session.promptStreaming(user, { signal: ctrl.signal })) { out += piece; onText(out); }
    } finally { session.destroy?.(); }
    return "Answered by Chrome's built-in model (Gemini Nano) through the Prompt API. Chrome chooses and updates this model, so its exact version is not known.";
  }
  await loadGranite();
  const { TextStreamer, InterruptableStoppingCriteria } = await tjs();
  const stopping = new InterruptableStoppingCriteria();
  S.stop = () => stopping.interrupt();
  let out = '';
  const streamer = new TextStreamer(S.gen.tokenizer, { skip_prompt: true, skip_special_tokens: true, callback_function: (t) => { out += t; onText(out); } });
  setStatus(`Writing the answer with ${GRANITE.name}.`);
  await S.gen([{ role: 'system', content: SYSTEM }, ...SHOT, { role: 'user', content: user }], { max_new_tokens: 400, do_sample: false, streamer, stopping_criteria: stopping });
  const { device, dtype } = S.genInfo;
  return `Answered by ${GRANITE.name} (${GRANITE.id}, revision ${GRANITE.rev.slice(0, 7)}, ${dtype} on ${device === 'webgpu' ? 'WebGPU' : 'WASM'}), run in this page.`;
}

// ---------- ask ----------
let setAskStatus = (t) => { $('#status').textContent = t; };
let setStatus = setAskStatus;

function renderAnswer(text, passages) {
  const valid = new Map(passages.map((p) => [p.cid, p]));
  const nodes = [], used = new Set(), bad = [];
  let last = 0;
  for (const m of text.matchAll(/\[([^\[\]\n]{1,80})\]/g)) {
    const ids = m[1].match(/D\d+\s*-\s*C\d+/g);
    if (!ids) continue;
    nodes.push(text.slice(last, m.index));
    ids.map((id) => id.replace(/\s/g, '')).forEach((id, i) => {
      if (i) nodes.push(' ');
      const p = valid.get(id);
      if (p) {
        used.add(id);
        nodes.push(el('button', { type: 'button', className: 'cite', textContent: id, title: `Open passage ${id} from ${p.docName}`, onclick: () => openPassage(p) }));
      } else {
        bad.push(id);
        nodes.push(el('span', { className: 'bad-cite', textContent: id, title: 'This ID is not one of the passages given to the model' }));
      }
    });
    last = m.index + m[0].length;
  }
  nodes.push(text.slice(last));
  $('#answer').replaceChildren(...nodes);
  return { used, bad };
}

function renderSources(passages, used, note) {
  $('#sources-card').hidden = !passages.length;
  $('#sources-sub').textContent = note;
  $('#sources').replaceChildren(...passages.map((p) => el('li', null,
    el('button', { type: 'button', className: `src${used?.has(p.cid) ? ' cited' : ''}`, onclick: () => openPassage(p) },
      el('span', { className: 'src-h' }, el('span', { className: 'cid', textContent: p.cid }),
        el('span', { textContent: where(p) }),
        el('span', { textContent: `similarity ${p.score.toFixed(3)}${p.cover ? `, ${Math.round(p.cover * 100)}% of keywords` : ''}` }),
        used?.has(p.cid) ? el('span', { textContent: 'cited' }) : null),
      el('span', { className: 'src-t', textContent: p.text })))));
}

async function ask(ev) {
  ev?.preventDefault();
  const q = $('#question').value.trim();
  if (!q) { setStatus('Write a question first.'); return; }
  if (S.busy) return;
  S.busy = true;
  $('#askBtn').disabled = true; $('#stopBtn').disabled = false;
  $('#answer-card').hidden = true; $('#answered').textContent = '';
  $('#answer-card .answer-warn')?.remove();
  const engine = document.querySelector('input[name=engine]:checked').value;
  const k = clampNum(els.topK.value, 1, 20, 5);
  const min = clampNum(els.minScore.value, 0, 1, EMBEDDERS[libModel()]?.minScore ?? 0.8);
  try {
    setStatus('Searching your documents.');
    const ranked = await retrieve(q, min);
    const relevant = ranked.filter((p) => p.relevant).slice(0, k);
    $('#answer-card').hidden = false;
    if (!relevant.length) {
      const closest = [...ranked].sort((a, b) => b.score - a.score).slice(0, k);
      $('#answer').replaceChildren(el('span', { className: 'none', textContent: `No relevant passage was found in your documents, so the model was not asked. The closest passage has a similarity of ${(closest[0]?.score ?? 0).toFixed(3)}, below the threshold of ${min.toFixed(2)}, and none contains most of the distinctive words of the question. Try other words, or add the documents that would answer it.` }));
      renderSources(closest, null, 'None of these passages passed the relevance test. They are the closest matches.');
      setStatus('');
      return;
    }
    const test = `a similarity of at least ${min.toFixed(2)} or most of the question's distinctive words`;
    renderSources(relevant, null, `${pl(relevant.length, 'passage', 'passages')} with ${test} ${relevant.length === 1 ? 'was' : 'were'} given to the model.`);
    $('#answer').textContent = '';
    setStatus('Preparing the answer model.');
    let text = '';
    const who = await generate(engine, q, relevant, (t) => { text = t; renderAnswer(t, relevant); });
    const { used, bad } = renderAnswer(text.trim(), relevant);
    renderSources(relevant, used, `${pl(relevant.length, 'passage', 'passages')} with ${test} ${relevant.length === 1 ? 'was' : 'were'} given to the model. Cited ones are marked.`);
    $('#answered').textContent = `${who} It was given ${pl(relevant.length, 'passage', 'passages')}.`;
    const declined = /\b(documents|passages) do not (answer|contain)/i.test(text);
    const warn = !used.size && !declined
      ? 'This answer cites no passage, so nothing in it is shown to come from your documents.'
      : bad.length ? `${pl(bad.length, 'citation points', 'citations point')} to passages the model was not given, struck through above. Treat those parts as invented.` : '';
    if (warn) $('#answered').before(el('p', { className: 'note answer-warn', textContent: warn }));
    setStatus(S.stopped ? 'Stopped.' : '');
  } catch (err) {
    console.error(err);
    if (S.stopped) setStatus('Stopped.');
    else setStatus(`The answer failed: ${err?.message || err}`);
  } finally {
    S.busy = false; S.stop = null; S.stopped = false;
    $('#askBtn').disabled = false; $('#stopBtn').disabled = true; $('#ask-prog').hidden = true;
  }
}

function openPassage(p) {
  $('#pg-t').textContent = `${p.cid}, ${p.docName}`;
  $('#pg-meta').textContent = [where(p, false) || null, p.score != null ? `similarity ${p.score.toFixed(3)}` : null].filter(Boolean).join(', ');
  $('#pg-text').textContent = p.text;
  $('#passage').showModal();
}

// ---------- wiring ----------
const els = {
  chunkSize: $('#chunkSize'), chunkOverlap: $('#chunkOverlap'), embedModel: $('#embedModel'),
  topK: $('#topK'), minScore: $('#minScore'), device: $('#device'),
};
els.minScore.addEventListener('input', () => delete els.minScore.dataset.auto);
els.embedModel.addEventListener('change', () => { if (els.minScore.dataset.auto) { els.minScore.value = ''; } refresh(); });

$('#pick').onclick = () => $('#file').click();
$('#file').onchange = (e) => { addFiles(e.target.files); e.target.value = ''; };
$('#sample').onclick = async () => {
  const r = await fetch('./samples/field-report.txt');
  addFiles([new File([await r.text()], 'field-report.txt', { type: 'text/plain' })]);
};
$('#saved-open').onclick = () => show(usable().length ? 'scr-ask' : 'scr-review');
$('#brand').onclick = () => show('scr-import');
for (const b of document.querySelectorAll('#nav [data-go]')) b.onclick = () => show(b.dataset.go);
$('#to-ask').onclick = () => show('scr-ask');
$('#lib-check').onclick = () => show('scr-review');
$('#add-more').onclick = () => show('scr-import');
$('#rebuild').onclick = async () => {
  for (const id of S.sessionIds) await dbDeleteDoc(id);
  S.sessionIds.clear();
  await refresh();
  show('scr-import');
  indexFiles(S.sessionFiles);
};
$('#wipe').onclick = async () => {
  if (!confirm('Delete every document, passage and embedding this tool has stored in this browser? This cannot be undone. Downloaded models stay in the browser cache.')) return;
  await dbClearAll(); S.sessionIds.clear(); S.sessionFiles = []; S.lastRun = [];
  await refresh(); show('scr-import');
};
$('#ask-form').addEventListener('submit', ask);
$('#question').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) ask(e); });
$('#stopBtn').onclick = () => { S.stopped = true; S.stop?.(); };
$('#copyBtn').onclick = async () => {
  const t = `${$('#answer').textContent}\n\n${$('#answered').textContent}`;
  try { await navigator.clipboard.writeText(t); setStatus('The answer was copied.'); } catch { setStatus('Copying was blocked by the browser.'); }
};
$('#pg-close').onclick = () => $('#passage').close();
$('#passage').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
for (const r of document.querySelectorAll('input[name=engine]')) {
  r.addEventListener('change', () => document.querySelectorAll('#engines .mode').forEach((m) => m.classList.toggle('on', m.contains(document.querySelector('input[name=engine]:checked')))));
}

// Drag and drop anywhere on the page.
let dragDepth = 0;
addEventListener('dragenter', (e) => { if (e.dataTransfer?.types?.includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
  if (e.dataTransfer?.files?.length) { show('scr-import'); addFiles(e.dataTransfer.files); }
});

els.embedModel.value = DEFAULT_EMBEDDER;
refresh().catch((e) => console.error(e));
chromeAvailable().then((ok) => { $('#eng-chrome').hidden = !ok; });
