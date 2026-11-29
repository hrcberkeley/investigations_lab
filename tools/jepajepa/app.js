// Image and video search. One collection of pictures and video frames, saved in this
// browser (OPFS), looked at three ways: groups of look-alikes, search by an example
// image, and search by a typed description. Everything runs in the page.
// The same file the tool used to bundle, loaded from jsDelivr at a pinned version:
// a bundled copy tripped GitHub's secret scanner on a random identifier in the minified code.
import * as T from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';

// SigLIP 2 base (Apache-2.0, google/siglip2-base-patch16-224), ONNX export pinned by commit.
const MODEL = { id: 'onnx-community/siglip2-base-patch16-224-ONNX', revision: 'ba1f3b0843f24bc5417d38e19c37b287d719b2f4', dim: 768, label: 'SigLIP 2 base' };
// Grounding DINO tiny (Apache-2.0), used only to check description results for boxes.
const DETECTOR = { id: 'onnx-community/grounding-dino-tiny-ONNX', revision: 'ff690b0a8050566c290287545bd059350f3e9096', threshold: 0.3 };
const DIM = MODEL.dim, THUMB = 256, VIEW_MAX = 1280;

T.env.allowLocalModels = false;
T.env.useBrowserCache = true;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = (n) => n.toLocaleString('en-US');
const plural = (n, one, many = one + 's') => `${nf(n)} ${n === 1 ? one : many}`;
const fmtT = (s) => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
const mb = (b) => b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))} KB` : `${(b / 1e6).toFixed(b < 1e8 ? 1 : 0)} MB`;
const tick = () => new Promise(r => setTimeout(r, 0));

// ---------------------------------------------------------------- collection state
let items = [];                      // {id,name,kind:'image'|'frame',src,t,key,w,h,to,tl,vm}
let emb = new Int8Array(0);          // n*DIM, each vector scaled to int8
let norms = new Float32Array(0);     // norm of each int8 vector
let thumbs = new Uint8Array(0), thumbsUsed = 0;
let nextId = 0, k = 0;
let groups = null, xy = null, mapSampled = false; // derived; null when stale
let dir = null, viewsDir = null;
let gen = 0;                         // bumped whenever the collection or grouping changes
function stale() { groups = xy = null; gen++; map.pts = []; }

function grow(arr, need, Ctor) {
  if (need <= arr.length) return arr;
  const out = new Ctor(Math.max(need, arr.length * 2, 1024));
  out.set(arr); return out;
}
function addVector(vec) {
  let max = 0; for (const x of vec) max = Math.max(max, Math.abs(x));
  const n = items.length, s = max ? 127 / max : 0;
  emb = grow(emb, (n + 1) * DIM, Int8Array); norms = grow(norms, n + 1, Float32Array);
  let nn = 0;
  for (let d = 0; d < DIM; d++) { const q = Math.round(vec[d] * s); emb[n * DIM + d] = q; nn += q * q; }
  norms[n] = Math.sqrt(nn) || 1;
}
function addThumb(bytes) {
  thumbs = grow(thumbs, thumbsUsed + bytes.length, Uint8Array);
  thumbs.set(bytes, thumbsUsed); const off = thumbsUsed; thumbsUsed += bytes.length; return off;
}
const unit = (i) => { const v = new Float32Array(DIM), nrm = norms[i]; for (let d = 0; d < DIM; d++) v[d] = emb[i * DIM + d] / nrm; return v; };

// Exhaustive cosine ranking of every item. ~40 ms per 50,000 items; no approximate index,
// so nothing is skipped.
function rank(q) {
  const n = items.length, sims = new Float32Array(n);
  let qn = 0; for (const x of q) qn += x * x; qn = Math.sqrt(qn) || 1;
  for (let i = 0; i < n; i++) { let s = 0; const o = i * DIM; for (let d = 0; d < DIM; d++) s += q[d] * emb[o + d]; sims[i] = s / (qn * norms[i]); }
  return Array.from(sims.keys()).sort((a, b) => sims[b] - sims[a]).map(i => ({ i, s: sims[i] }));
}

// ---------------------------------------------------------------- thumbnails
const urlCache = new Map();
function thumbUrl(it) {
  let u = urlCache.get(it.id);
  if (u) return u;
  u = URL.createObjectURL(new Blob([thumbs.subarray(it.to, it.to + it.tl)], { type: 'image/jpeg' }));
  urlCache.set(it.id, u);
  if (urlCache.size > 3000) { const [id, old] = urlCache.entries().next().value; URL.revokeObjectURL(old); urlCache.delete(id); }
  return u;
}
const toBytes = (canvas, q) => new Promise((res, rej) => canvas.toBlob(b => b ? b.arrayBuffer().then(a => res(new Uint8Array(a)), rej) : rej(new Error('Could not encode the picture')), 'image/jpeg', q));
function scaled(src, w, h, max) {
  const s = Math.min(1, max / Math.max(w, h)), c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s));
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); return c;
}

// ---------------------------------------------------------------- storage (OPFS)
const FILES = ['emb.bin', 'norms.bin', 'thumbs.bin'];
async function writeFile(d, name, data) { const w = await (await d.getFileHandle(name, { create: true })).createWritable(); await w.write(data); await w.close(); }
async function readFile(d, name) { return (await (await d.getFileHandle(name)).getFile()).arrayBuffer(); }

async function save() {
  if (!dir) return;
  const n = items.length;
  await writeFile(dir, 'emb.bin', emb.slice(0, n * DIM));
  await writeFile(dir, 'norms.bin', norms.slice(0, n));
  await writeFile(dir, 'thumbs.bin', thumbs.slice(0, thumbsUsed));
  // meta.json is written last: it is the commit marker that load() trusts.
  await writeFile(dir, 'meta.json', JSON.stringify({ schema: 1, model: MODEL.id, revision: MODEL.revision, dim: DIM, n, nextId, k, items, groups: groups && Array.from(groups), xy: xy && Array.from(xy, v => Math.round(v * 1000) / 1000), mapSampled }));
}

async function load() {
  try {
    const root = await navigator.storage.getDirectory();
    dir = await root.getDirectoryHandle('jepajepa-v2', { create: true });
    viewsDir = await dir.getDirectoryHandle('views', { create: true });
    try { await root.getFileHandle('version.json'); $('#old-note').hidden = false; } catch { }
    let meta; try { meta = JSON.parse(new TextDecoder().decode(await readFile(dir, 'meta.json'))); } catch { return; }
    if (meta.model !== MODEL.id || meta.dim !== DIM) return;
    const [e, nr, th] = await Promise.all(FILES.map(f => readFile(dir, f)));
    if (e.byteLength !== meta.n * DIM || nr.byteLength !== meta.n * 4) throw new Error('The saved collection is incomplete.');
    emb = new Int8Array(e); norms = new Float32Array(nr); thumbs = new Uint8Array(th); thumbsUsed = thumbs.length;
    items = meta.items; nextId = meta.nextId; k = meta.k || 0;
    groups = meta.groups && Int32Array.from(meta.groups); xy = meta.xy && Float32Array.from(meta.xy, v => v ?? NaN); mapSampled = !!meta.mapSampled;
    if (groups && groups.length !== items.length) groups = xy = null;
  } catch (err) {
    dir = null;
    msg('This browser does not let the tool save a collection (' + err.message + '). You can still look at files, but they will be gone when you close the tab.');
  }
}

async function saveView(id, blob) { if (viewsDir) try { await writeFile(viewsDir, id + '.bin', blob); return true; } catch { } return false; }
async function viewBlob(it) {
  if (it.vm && viewsDir) try { return new Blob([await readFile(viewsDir, it.id + '.bin')], { type: it.vm }); } catch { }
  return new Blob([thumbs.subarray(it.to, it.to + it.tl)], { type: 'image/jpeg' });
}

// ---------------------------------------------------------------- models
let device = null, vis = null, txt = null, det = null;
async function pickDevice() {
  if (device) return device;
  try { device = (navigator.gpu && await navigator.gpu.requestAdapter()) ? 'webgpu' : 'wasm'; } catch { device = 'wasm'; }
  return device;
}
function progressCb(label, size) {
  const files = {};
  return (p) => {
    if (p.status !== 'progress' || !p.total) return;
    files[p.file] = [p.loaded, p.total];
    let l = 0; for (const [a] of Object.values(files)) l += a;
    setProg(l / (size * 1e6), `Downloading ${label}: ${mb(l)} of about ${size} MB. This happens once; the browser keeps a copy.`);
  };
}
async function loadVision() {
  if (vis) return vis;
  const dev = await pickDevice(), opt = { revision: MODEL.revision, progress_callback: progressCb('the image model', 95) };
  const proc = await T.AutoProcessor.from_pretrained(MODEL.id, opt);
  let model;
  try { model = await T.SiglipVisionModel.from_pretrained(MODEL.id, { ...opt, device: dev, dtype: 'q8' }); }
  catch (e) { if (dev !== 'webgpu') throw e; device = 'wasm'; model = await T.SiglipVisionModel.from_pretrained(MODEL.id, { ...opt, device: 'wasm', dtype: 'q8' }); }
  return (vis = { proc, model });
}
async function loadText() {
  if (txt) return txt;
  const opt = { revision: MODEL.revision, progress_callback: progressCb('the text model', 318) };
  const tok = await T.AutoTokenizer.from_pretrained(MODEL.id, opt);
  const model = await T.SiglipTextModel.from_pretrained(MODEL.id, { ...opt, device: 'wasm', dtype: 'q8' });
  return (txt = { tok, model });
}
async function loadDetector() {
  if (det) return det;
  const dev = await pickDevice(), opt = { revision: DETECTOR.revision, progress_callback: progressCb('the object detector', dev === 'webgpu' ? 361 : 205) };
  try { det = await T.pipeline('zero-shot-object-detection', DETECTOR.id, { ...opt, device: dev, dtype: dev === 'webgpu' ? 'fp16' : 'q8' }); }
  catch (e) { if (dev !== 'webgpu') throw e; det = await T.pipeline('zero-shot-object-detection', DETECTOR.id, { ...opt, device: 'wasm', dtype: 'q8' }); }
  return det;
}
const splitVecs = (data, n) => Array.from({ length: n }, (_, i) => data.subarray(i * DIM, (i + 1) * DIM));
async function embedImages(canvases) {
  const { proc, model } = await loadVision();
  const inputs = await proc(canvases.map(c => T.RawImage.fromCanvas(c)));
  const { pooler_output } = await model(inputs);
  return splitVecs(pooler_output.data, canvases.length);
}
async function embedText(q) {
  const { tok, model } = await loadText();
  // SigLIP 2 was trained on lower-case text padded to 64 tokens.
  const inputs = tok([q.toLowerCase()], { padding: 'max_length', max_length: 64, truncation: true });
  const { pooler_output } = await model(inputs);
  return pooler_output.data.slice(0, DIM);
}

// ---------------------------------------------------------------- bring in
const isMedia = (f) => /^(image|video)\//.test(f.type) || /\.(jpe?g|png|gif|webp|bmp|avif|mp4|m4v|mov|webm|mkv|ogv)$/i.test(f.name);
const isVideo = (f) => f.type.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv|ogv)$/i.test(f.name);
const fileKey = (f) => `${f.webkitRelativePath || f.name}|${f.size}|${f.lastModified}`;
let busy = false;

function videoFrames(file, every, max, onFrame) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video'), url = URL.createObjectURL(file);
    v.muted = true; v.preload = 'auto';
    const done = (e) => { URL.revokeObjectURL(url); v.removeAttribute('src'); v.load(); e ? reject(e) : resolve(); };
    const seek = (t) => new Promise((ok, no) => {
      const to = setTimeout(() => { v.onseeked = null; no(new Error('timeout')); }, 8000);
      v.onseeked = () => { clearTimeout(to); v.onseeked = null; ok(); };
      v.currentTime = t;
    });
    v.onerror = () => done(new Error('this browser cannot play it'));
    v.onloadedmetadata = async () => {
      try {
        if (!v.videoWidth || !isFinite(v.duration)) throw new Error('this browser cannot play it');
        const count = Math.min(max, Math.max(1, Math.floor(v.duration / every)));
        const step = v.duration / count;
        for (let i = 0; i < count; i++) {
          const t = Math.min(v.duration - 0.05, i * step + Math.min(step / 2, every / 2));
          try { await seek(t); } catch { continue; }
          await onFrame(scaled(v, v.videoWidth, v.videoHeight, VIEW_MAX), t, v.duration, i, count);
        }
        done();
      } catch (e) { done(e); }
    };
    v.src = url;
  });
}

async function ingest(fileList) {
  if (busy) return;
  const files = Array.from(fileList);
  if (!files.length) return;
  busy = true; show('import'); msg(''); $('#drop').inert = true;
  const rep = { images: 0, videos: [], failed: [], other: [], dup: 0, before: items.length };
  const have = new Set(items.flatMap(it => [it.key, it.vkey]).filter(Boolean));
  const media = [];
  for (const f of files) {
    if (!isMedia(f)) rep.other.push(f.name);
    else if (have.has(fileKey(f))) rep.dup++;
    else media.push(f);
  }
  try {
    if (media.length) {
      if (navigator.storage?.persist) navigator.storage.persist().catch(() => { });
      setProg(0, 'Loading the image model.');
      await loadVision();
      const every = Math.max(0.2, +$('#opt-every').value || 1), max = Math.max(1, +$('#opt-max').value || 600);
      const B = device === 'webgpu' ? 8 : 4;
      let batch = [];
      const flush = async () => {
        if (!batch.length) return;
        const vecs = await embedImages(batch.map(b => b.canvas));
        for (let j = 0; j < batch.length; j++) {
          const b = batch[j], id = nextId++;
          const tc = scaled(b.canvas, b.canvas.width, b.canvas.height, THUMB);
          const tb = await toBytes(tc, 0.8);
          const view = b.view || new Blob([await toBytes(b.canvas, 0.85)], { type: 'image/jpeg' });
          const vm = await saveView(id, view) ? view.type || 'image/jpeg' : null;
          addVector(vecs[j]);
          items.push({ id, ...b.meta, to: addThumb(tb), tl: tb.length, vm });
        }
        batch = []; stale();
      };
      for (let fi = 0; fi < media.length; fi++) {
        const f = media[fi], key = fileKey(f), label = `file ${nf(fi + 1)} of ${nf(media.length)}`;
        if (isVideo(f)) {
          let got = 0;
          try {
            await videoFrames(f, every, max, async (canvas, t, dur, i, count) => {
              batch.push({ canvas, meta: { name: f.name, kind: 'frame', src: f.name, t, key: key + '#' + t.toFixed(2), vkey: key, w: canvas.width, h: canvas.height } });
              got++;
              setProg((fi + (i + 1) / count) / media.length, `Reading ${label}: ${f.name}, frame ${nf(i + 1)} of ${nf(count)} (${fmtT(t)} of ${fmtT(dur)}).`);
              if (batch.length >= B) await flush();
            });
            await flush();
            rep.videos.push({ name: f.name, frames: got });
          } catch (e) { await flush(); got ? rep.videos.push({ name: f.name, frames: got }) : rep.failed.push(`${f.name} (${e.message})`); }
        } else {
          setProg(fi / media.length, `Reading ${label}: ${f.name}.`);
          try {
            const bmp = await createImageBitmap(f);
            batch.push({ canvas: scaled(bmp, bmp.width, bmp.height, 512), view: f, meta: { name: f.webkitRelativePath || f.name, kind: 'image', src: null, t: null, key, w: bmp.width, h: bmp.height } });
            bmp.close(); rep.images++;
            if (batch.length >= B) await flush();
          } catch { rep.failed.push(`${f.name} (the browser cannot open this image)`); }
        }
      }
      await flush();
      setProg(1, 'Saving the collection in this browser.');
      await save();
    }
  } catch (e) {
    rep.error = e.message || String(e);
    try { await save(); } catch { }
  } finally {
    busy = false; $('#prog').hidden = true; $('#drop').inert = false;
  }
  renderReview(rep);
}

// ---------------------------------------------------------------- 2. check
async function renderReview(rep) {
  const added = items.length - rep.before, frames = rep.videos.reduce((a, v) => a + v.frames, 0);
  const list = [], ck = (st, html) => list.push(`<li class="ck ${st}"><span class="ic" aria-hidden="true">${st === 'ok' ? '✓' : st === 'warn' ? '!' : '✕'}</span><span><span class="sr">${st === 'ok' ? 'Done: ' : st === 'warn' ? 'Warning: ' : 'Problem: '}</span>${html}</span></li>`);
  if (rep.imported) ck(rep.imported.n ? 'ok' : 'warn', `${plural(rep.imported.n, 'item')} added from ${esc(rep.imported.name)}. Only thumbnails come with a collection file, so these items open at thumbnail size.`);
  if (rep.images) ck('ok', `${plural(rep.images, 'image')} added.`);
  for (const v of rep.videos) ck('ok', `${esc(v.name)} gave ${plural(v.frames, 'frame')}, ${(+$('#opt-every').value || 1) === 1 ? 'one a second' : `one every ${+$('#opt-every').value} seconds`}.`);
  if (rep.failed.length) ck(added ? 'warn' : 'bad', `${plural(rep.failed.length, 'file')} could not be read: ${rep.failed.slice(0, 8).map(esc).join('; ')}${rep.failed.length > 8 ? '; and others' : ''}.`);
  if (rep.dup) ck('warn', `${plural(rep.dup, rep.imported ? 'item was' : 'file was', rep.imported ? 'items were' : 'files were')} already in the collection and ${rep.dup === 1 ? 'was' : 'were'} not added again.`);
  if (rep.other.length) ck('warn', `${plural(rep.other.length, 'file')} ${rep.other.length === 1 ? 'is' : 'are'} not an image or video and ${rep.other.length === 1 ? 'was' : 'were'} skipped: ${rep.other.slice(0, 5).map(esc).join(', ')}${rep.other.length > 5 ? ' and others' : ''}.`);
  if (rep.error) ck('bad', `Reading stopped with an error: ${esc(rep.error)}. What was read before the error is kept.`);
  if (added && !rep.imported) ck(device === 'webgpu' ? 'ok' : 'warn', device === 'webgpu' ? `The ${MODEL.label} model ran on this computer's graphics card.` : `This browser has no WebGPU, so the ${MODEL.label} model ran on the processor. That is slower but gives the same results.`);
  let used = ''; try { const est = await navigator.storage.estimate(); used = `. With the cached models, this tool uses about ${mb(est.usage || 0)} of the browser's storage`; } catch { }
  ck(dir ? 'ok' : 'warn', dir ? `The collection now holds ${plural(items.length, 'item')}${used}. The collection stays in this browser until you delete it.` : `The collection holds ${plural(items.length, 'item')} but cannot be saved in this browser, so it will be gone when you close the tab.`);
  $('#rev').innerHTML = `<div>
      <p class="eyebrow">Check what was read</p>
      <h2>${added ? `${plural(added, 'picture')} added${frames ? `, ${nf(frames)} of them video frames` : ''}` : 'Nothing new was added'}</h2>
      <ul class="checks">${list.join('')}</ul>
      <p class="note">Each picture is now described by the model as a list of numbers, and pictures with similar numbers look alike to it. That is all the groups and searches use. The model has not looked for anything in particular, and it can be wrong in ways that look convincing.</p>
    </div>
    <div class="rev-side">
      ${items.length ? '<button class="btn pri lg" type="button" id="rev-go">Open the collection</button>' : ''}
      <button class="btn" type="button" id="rev-add">Add more files</button>
    </div>`;
  $('#rev-go')?.addEventListener('click', () => openWork('clusters'));
  $('#rev-add').addEventListener('click', () => $('#file').click());
  show('review');
  $('#rev-go')?.focus();
}

// ---------------------------------------------------------------- screens
let view = 'clusters';
function show(name) {
  for (const s of ['import', 'review', 'work']) $('#scr-' + s).hidden = s !== name;
  $('#views').hidden = $('#hdr-add').hidden = name !== 'work';
  $('#hdr-count').textContent = items.length ? plural(items.length, 'item') + ' in the collection' : '';
  if (name === 'import') renderSaved();
}
function openWork(v) { show('work'); setView(v || view); }
function setView(v) {
  view = v;
  for (const b of document.querySelectorAll('#views button')) { b.classList.toggle('on', b.dataset.view === v); b.setAttribute('aria-selected', b.dataset.view === v); }
  for (const p of document.querySelectorAll('[data-view-panel]')) p.hidden = p.dataset.viewPanel !== v;
  for (const s of document.querySelectorAll('[data-for]')) s.hidden = !s.dataset.for.split(' ').includes(v);
  const vids = new Set(items.filter(it => it.src).map(it => it.src)).size, frames = items.filter(it => it.src).length;
  $('#side-stat').innerHTML = `<b>${nf(items.length)}</b> items: ${plural(items.length - frames, 'image')}${vids ? ` and ${plural(frames, 'frame')} from ${plural(vids, 'video')}` : ''}.`;
  if (v === 'clusters') renderClusters();
  if (v === 'text') $('#tq').focus();
}
function renderSaved() {
  $('#saved').innerHTML = items.length ? `<button class="sample" type="button" id="open-saved"><span class="badge">Saved in this browser</span><strong>Open your collection</strong><span class="muted">${plural(items.length, 'item')}, ready to group and search.</span><span class="go">Open the collection</span></button>` : '';
  $('#open-saved')?.addEventListener('click', () => openWork());
}
function msg(t) { const m = $('#imp-msg'); m.hidden = !t; m.textContent = t; m.classList.toggle('err', !!t); }
function setProg(f, text) {
  if (!$('#scr-work').hidden) { const s = $('#work-status'); s.hidden = !text; s.textContent = text; return; }
  $('#prog').hidden = false; $('#prog-fill').style.width = Math.round(Math.min(1, f) * 100) + '%'; $('#prog-text').textContent = text; }

// ---------------------------------------------------------------- groups and map
let worker = null, grouping = null;
function autoK(n) { return Math.max(2, Math.min(40, Math.round(Math.sqrt(n / 2)))); }
function computeGroups() {
  if (grouping) return grouping;
  const g0 = gen, n = items.length, vecs = new Float32Array(n * DIM);
  for (let i = 0; i < n; i++) vecs.set(unit(i), i * DIM);
  worker ||= new Worker('worker.js');
  grouping = new Promise((res, rej) => {
    worker.onmessage = (e) => e.data.error ? rej(new Error(e.data.error)) : res(e.data);
    worker.onerror = (e) => rej(new Error(e.message || 'The grouping worker failed.'));
    worker.postMessage({ vecs, n, dim: DIM, k: Math.min(k || autoK(n), n) }, [vecs.buffer]);
  }).then(async (r) => { if (g0 !== gen) return; groups = r.groups; xy = r.xy; mapSampled = r.sampled; await save(); })
    .finally(() => { grouping = null; });
  return grouping;
}
const COLORS = () => { const cs = getComputedStyle(document.documentElement); return Array.from({ length: 8 }, (_, i) => cs.getPropertyValue('--s' + (i + 1)).trim()); };
let openGroups = new Set();

async function renderClusters() {
  const n = items.length;
  $('#k').value = k || autoK(n);
  if (n < 2) { $('#cl-head').innerHTML = 'Add at least two pictures to see groups.'; $('#groups').innerHTML = ''; drawMap(); return; }
  if (!groups) {
    $('#cl-head').textContent = `Grouping ${plural(n, 'item')} and laying out the map.`;
    $('#groups').innerHTML = '';
    try { await computeGroups(); } catch (e) { $('#cl-head').textContent = 'Grouping failed: ' + e.message; return; }
    if (view !== 'clusters') return;
    if (!groups) return renderClusters(); // the collection changed while grouping; start again
  }
  const by = new Map();
  groups.forEach((g, i) => { if (!by.has(g)) by.set(g, []); by.get(g).push(i); });
  const order = [...by.entries()].sort((a, b) => b[1].length - a[1].length);
  const big = order[0][1].length, col = COLORS();
  $('#cl-head').innerHTML = `<b>${nf(n)}</b> items fall into <b>${nf(order.length)}</b> groups of look-alike pictures. The largest holds ${plural(big, 'item')} (${Math.round(big / n * 100)}%).`;
  $('#map-sub').textContent = 'Pictures placed close together look alike to the model; distances across the map are only rough. Drag to move, pinch or hold Ctrl while scrolling to zoom, and click a picture to open it.' + (mapSampled ? ' The map shows 4,000 evenly spaced items; the groups below list them all.' : '');
  $('#groups').innerHTML = order.map(([g, idx], r) => {
    const all = openGroups.has(g), shown = all ? idx : idx.slice(0, 24);
    const vids = new Set(idx.map(i => items[i].src).filter(Boolean)).size;
    return `<div class="grp"><div class="grp-h"><span class="dot" style="background:${col[g % 8]}"></span><strong>Group ${r + 1}</strong><span class="muted">${plural(idx.length, 'item')}${vids ? `, including frames from ${plural(vids, 'video')}` : ''}</span>
      ${idx.length > 24 ? `<button class="lnk" type="button" data-more="${g}">${all ? 'Show fewer' : `Show all ${nf(idx.length)}`}</button>` : ''}</div>
      <div class="strip">${shown.map(i => `<button type="button" data-i="${i}" title="${esc(label(items[i]))}"><img src="${thumbUrl(items[i])}" alt="${esc(label(items[i]))}" loading="lazy"></button>`).join('')}</div></div>`;
  }).join('');
  drawMap(true);
}
const label = (it) => it.src ? `${it.src} at ${fmtT(it.t)}` : it.name;

// Canvas map: thumbnails at their UMAP position, framed in their group's colour.
const map = { x: 0, y: 0, s: 1, bmps: new Map(), pts: [] };
async function drawMap(refit) {
  const cv = $('#map'), box = cv.parentElement.getBoundingClientRect(), dpr = devicePixelRatio || 1;
  cv.width = box.width * dpr; cv.height = box.height * dpr;
  const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, box.width, box.height);
  if (!groups || !items.length) return;
  if (refit || !map.pts.length) {
    const pts = [];
    items.forEach((it, i) => {
      const x = xy ? xy[i * 2] : i, y = xy ? xy[i * 2 + 1] : 0;
      if (Number.isFinite(x)) pts.push({ i, x, y });
    });
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
    const sc = Math.min((box.width - 80) / ((x1 - x0) || 1), (box.height - 80) / ((y1 - y0) || 1));
    for (const p of pts) { p.px = 40 + (p.x - x0) * sc + ((box.width - 80) - (x1 - x0) * sc) / 2; p.py = 40 + (p.y - y0) * sc + ((box.height - 80) - (y1 - y0) * sc) / 2; }
    map.pts = pts; if (refit) { map.x = 0; map.y = 0; map.s = 1; }
  }
  const col = COLORS(), size = Math.max(18, Math.min(56, 40 * Math.sqrt(map.s)));
  for (const p of map.pts) {
    const sx = p.px * map.s + map.x, sy = p.py * map.s + map.y;
    if (sx < -size || sy < -size || sx > box.width + size || sy > box.height + size) continue;
    const bmp = map.bmps.get(items[p.i].id);
    ctx.fillStyle = col[groups[p.i] % 8];
    ctx.fillRect(sx - size / 2 - 2, sy - size / 2 - 2, size + 4, size + 4);
    if (bmp) ctx.drawImage(bmp, sx - size / 2, sy - size / 2, size, size);
  }
  // Decode small square thumbnails for the map lazily, then redraw once.
  const missing = map.pts.filter(p => !map.bmps.has(items[p.i].id));
  if (missing.length && !map.loading) {
    map.loading = true;
    for (const p of missing) {
      const it = items[p.i];
      if (!it || map.pts.length === 0) break; // the collection changed meanwhile
      try { map.bmps.set(it.id, await createImageBitmap(new Blob([thumbs.subarray(it.to, it.to + it.tl)]), { resizeWidth: 64, resizeHeight: 64, resizeQuality: 'medium' })); } catch { map.bmps.set(it.id, null); }
    }
    map.loading = false; drawMap();
  }
}
function mapHit(ev) {
  const r = $('#map').getBoundingClientRect(), mx = ev.clientX - r.left, my = ev.clientY - r.top, size = Math.max(18, Math.min(56, 40 * Math.sqrt(map.s)));
  let best = null, bd = (size / 2 + 2) ** 2;
  for (const p of map.pts) { const d = (p.px * map.s + map.x - mx) ** 2 + (p.py * map.s + map.y - my) ** 2; if (d < bd) { bd = d; best = p; } }
  return best;
}
function setupMap() {
  const cv = $('#map'), tip = $('#maptip'); let drag = null;
  cv.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, mx: map.x, my: map.y, moved: 0 }; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', (e) => {
    if (drag) { map.x = drag.mx + e.clientX - drag.x; map.y = drag.my + e.clientY - drag.y; drag.moved = Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y); drawMap(); tip.hidden = true; return; }
    const p = mapHit(e);
    tip.hidden = !p;
    if (p) { const r = cv.getBoundingClientRect(); tip.textContent = label(items[p.i]); tip.style.left = Math.min(e.clientX - r.left + 12, r.width - 200) + 'px'; tip.style.top = (e.clientY - r.top + 12) + 'px'; }
  });
  cv.addEventListener('pointerup', (e) => { const d = drag; drag = null; if (d && d.moved < 4) { const p = mapHit(e); if (p) openItem(p.i); } });
  cv.addEventListener('pointerleave', () => { tip.hidden = true; });
  cv.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return; // plain scrolling moves the page; pinch or Ctrl zooms
    e.preventDefault();
    const r = cv.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top, f = Math.exp(-e.deltaY * 0.0015);
    const s = Math.max(0.3, Math.min(30, map.s * f)), g = s / map.s;
    map.x = mx - (mx - map.x) * g; map.y = my - (my - map.y) * g; map.s = s; drawMap();
  }, { passive: false });
  $('#map-reset').addEventListener('click', () => drawMap(true));
  new ResizeObserver(() => { if (view === 'clusters' && !$('#scr-work').hidden) drawMap(true); }).observe(cv.parentElement);
}

// ---------------------------------------------------------------- search
const results = { image: null, text: null };
async function searchImage(src) {
  const box = $('#res-image');
  let vec, exclude = -1;
  if (typeof src === 'number') {
    vec = unit(src); exclude = src;
    $('#qimg').src = thumbUrl(items[src]); $('#qmeta').textContent = 'Searching with ' + label(items[src]) + ' from the collection.';
  } else {
    try {
      box.innerHTML = '<p class="hint">Reading the image.</p>';
      const bmp = await createImageBitmap(src);
      const c = scaled(bmp, bmp.width, bmp.height, 512); bmp.close();
      $('#qimg').src = c.toDataURL('image/jpeg', 0.8); $('#qmeta').textContent = 'Searching with ' + (src.name || 'the pasted image') + '.';
      box.innerHTML = '<p class="hint">Loading the image model.</p>';
      [vec] = await embedImages([c]);
      $('#work-status').hidden = true;
    } catch (e) { box.innerHTML = `<p class="imp-msg err">That image could not be read: ${esc(e.message)}</p>`; return; }
  }
  $('#qdrop').hidden = true; $('#qbox').hidden = false;
  results.image = { list: rank(vec).filter(r => r.i !== exclude), q: $('#qmeta').textContent };
  renderResults('image');
}
async function searchText(q) {
  q = q.trim(); if (!q) return;
  const box = $('#res-text');
  box.innerHTML = '<p class="hint" role="status">Loading the text model. The first search downloads it, which can take a few minutes.</p>';
  $('#tgo').disabled = true;
  try {
    const vec = await embedText(q);
    results.text = { list: rank(vec), q };
    renderResults('text');
  } catch (e) { box.innerHTML = `<p class="imp-msg err">The search failed: ${esc(e.message)}</p>`; }
  finally { $('#tgo').disabled = false; $('#work-status').hidden = true; }
}

const LIMITS = '<p class="note">These are the closest items in the collection, ranked. The similarity number only compares items within this search; it is not a confidence or a probability. If what you are looking for is not in this list, it may still be in the collection: the model can miss things that are small, cropped, mirrored, re-filmed, covered by text, seen from another angle, or that fall between sampled video frames. Look through the material itself before you conclude that something is absent.</p>';
function shownList(kind) {
  const r = results[kind], n = +$('#n-res').value;
  return n ? r.list.slice(0, n) : r.list;
}
function tile(r) {
  const it = items[r.i], d = r.det;
  return `<button class="tile" type="button" data-i="${r.i}"><div class="im"><img src="${thumbUrl(it)}" alt="${esc(label(it))}" loading="lazy"></div>
    <div class="cap"><span>${esc(it.src ? it.src : it.name)}</span>${it.src ? `<span>at ${fmtT(it.t)}</span>` : ''}<span class="sc">similarity ${r.s.toFixed(3)}</span>
    ${d ? `<span class="det ${d.boxes.length ? 'yes' : 'no'}">${d.boxes.length ? `Detector box, ${d.boxes[0].score.toFixed(2)}` : 'Detector: no box'}</span>` : ''}</div></button>`;
}
// Results listed per source video, frames in time order: the catalogue view.
function byVideoSections(list) {
  const by = new Map();
  for (const x of list) { const key = items[x.i].src || ''; if (!by.has(key)) by.set(key, []); by.get(key).push(x); }
  return [...by.entries()].sort((a, b) => (!a[0] - !b[0]) || b[1].length - a[1].length).map(([src, xs]) => {
    xs = [...xs].sort((a, b) => (items[a.i].t ?? 0) - (items[b.i].t ?? 0));
    return { title: src ? `${src}: ${plural(xs.length, 'frame')}, at ${xs.map(x => fmtT(items[x.i].t)).join(', ')}` : `Images that are not from a video: ${nf(xs.length)}`, rows: xs };
  });
}
function renderResults(kind) {
  const r = results[kind], box = $('#res-' + kind);
  if (!r) { box.innerHTML = ''; return; }
  if (!items.length) { box.innerHTML = '<p class="hint">The collection is empty. Add files first.</p>'; return; }
  const list = shownList(kind), byVideo = $('#by-video').checked;
  const head = `${list.length === items.length ? `All <b>${nf(list.length)}</b> items, ranked,` : `The <b>${nf(list.length)}</b> closest of ${plural(items.length, 'item')},`} with similarity from ${list[0].s.toFixed(3)} down to ${list.at(-1).s.toFixed(3)}.`;
  let body;
  if (byVideo) {
    body = byVideoSections(list).map(s => `<div class="vid"><h4>${esc(s.title)}</h4><div class="grid">${s.rows.map(tile).join('')}</div></div>`).join('');
  } else body = `<div class="grid">${list.map(tile).join('')}</div>`;
  const detBtn = kind === 'text' ? `<button class="btn sm" type="button" data-detect>Check the top ${Math.min(24, list.length)} with the object detector</button>` : '';
  const detNote = kind === 'text' && r.detected ? `<p class="note" style="margin:0 14px 14px">The object detector (Grounding DINO) looked for "${esc(r.q)}" in the top ${nf(r.detected)} results and found it in ${nf(r.list.slice(0, r.detected).filter(x => x.det?.boxes.length).length)}. Open a picture to see the boxes. The detector also misses objects that are small, blurred or partly hidden, so "no box" is not evidence that the object is absent, and a box can be wrong.</p>` : '';
  box.innerHTML = `<p class="headline" role="status" style="margin-top:14px">${head}</p>${LIMITS}
    <section class="card" style="margin-top:14px"><header class="card-h"><div><h3>Results${kind === 'text' ? ` for "${esc(r.q)}"` : ''}</h3><p class="sub">Click a picture to see it full size.</p></div>
    <div class="ctl">${detBtn}<button class="btn sm" type="button" data-export>Download as a page</button></div></header>${detNote}${body}</section>`;
}
async function detect() {
  const r = results.text, top = r.list.slice(0, Math.min(24, shownList('text').length));
  const btn = $('#res-text [data-detect]'); btn.disabled = true;
  try {
    const query = r.q.toLowerCase().replace(/\s*,\s*/g, '. ').replace(/[.\s]+$/, '') + '.';
    btn.textContent = 'Loading the object detector';
    const d = await loadDetector();
    for (let j = 0; j < top.length; j++) {
      btn.textContent = `Checking ${j + 1} of ${top.length}`;
      const it = items[top[j].i];
      const img = await T.RawImage.fromBlob(await viewBlob(it));
      const out = await d(img, [query], { threshold: DETECTOR.threshold, percentage: true });
      top[j].det = { q: r.q, boxes: out.sort((a, b) => b.score - a.score).slice(0, 10).map(o => ({ score: o.score, ...o.box })) };
      await tick();
    }
    r.detected = top.length;
  } catch (e) { alert('The object detector failed: ' + (e.message || e)); }
  $('#work-status').hidden = true;
  renderResults('text');
}

// ---------------------------------------------------------------- item dialog
let current = -1, viewUrl = null;
async function openItem(i, det) {
  const it = items[i], dlg = $('#dlg');
  current = i;
  $('#dlg-t').textContent = it.src || it.name;
  const g = groups ? groups[i] : null;
  const rows = [['File', it.name], it.src && ['Time in video', fmtT(it.t)], ['Size', it.w && `${it.w} × ${it.h} pixels`], g != null && ['Group', groupRank(g)], det && ['Detector', det.boxes.length ? `drew ${plural(det.boxes.length, 'box', 'boxes')} for "${det.q}", best score ${det.boxes[0].score.toFixed(2)}` : `drew no box for "${det.q}"`], !it.vm && ['Note', 'Only the thumbnail is kept for this item.']].filter(r => r && r[1]);
  $('#dlg-dl').innerHTML = rows.map(([a, b]) => `<dt>${a}</dt><dd>${esc(b)}</dd>`).join('');
  $('#dlg-img').alt = label(it);
  $('#dlg-view').querySelectorAll('.bx').forEach(b => b.remove());
  if (viewUrl) URL.revokeObjectURL(viewUrl);
  $('#dlg-img').src = viewUrl = URL.createObjectURL(await viewBlob(it));
  for (const b of det?.boxes || []) {
    const el = document.createElement('div'); el.className = 'bx';
    Object.assign(el.style, { left: b.xmin * 100 + '%', top: b.ymin * 100 + '%', width: (b.xmax - b.xmin) * 100 + '%', height: (b.ymax - b.ymin) * 100 + '%' });
    el.title = b.score.toFixed(2); $('#dlg-view').append(el);
  }
  if (!dlg.open) dlg.showModal();
}
function groupRank(g) {
  const sizes = new Map(); for (const x of groups) sizes.set(x, (sizes.get(x) || 0) + 1);
  const order = [...sizes.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]);
  return `Group ${order.indexOf(g) + 1} of ${order.length}`;
}
async function removeItem(i) {
  const it = items[i];
  if (!confirm(`Remove ${label(it)} from the collection? This cannot be undone.`)) return;
  items.splice(i, 1);
  emb.copyWithin(i * DIM, (i + 1) * DIM, (items.length + 1) * DIM);
  norms.copyWithin(i, i + 1, items.length + 1);
  // ponytail: the thumbnail bytes stay in thumbs.bin until the collection is cleared; compact if it matters.
  try { await viewsDir?.removeEntry(it.id + '.bin'); } catch { }
  stale();
  for (const k of ['image', 'text']) if (results[k]) { results[k].list = results[k].list.filter(r => r.i !== i).map(r => ({ ...r, i: r.i > i ? r.i - 1 : r.i })); }
  await save();
  $('#dlg').close(); show('work'); setView(view);
  if (view !== 'clusters') renderResults(view);
}

// ---------------------------------------------------------------- files out and in
const download = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
const stamp = () => new Date().toISOString().slice(0, 10);
const dataUrl = (it) => new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(new Blob([thumbs.subarray(it.to, it.to + it.tl)], { type: 'image/jpeg' })); });

// Collection file: "JJC1", u32 header length, JSON header, int8 vectors, float32 norms, thumbnails.
function exportCollection() {
  const n = items.length, head = new TextEncoder().encode(JSON.stringify({ model: MODEL.id, revision: MODEL.revision, dim: DIM, n, items: items.map(({ vm, ...rest }) => rest) }));
  const pad = (4 - ((8 + head.length + n * DIM) % 4)) % 4;
  download(new Blob([new TextEncoder().encode('JJC1'), new Uint32Array([head.length]), head, emb.slice(0, n * DIM), new Uint8Array(pad), norms.slice(0, n), thumbs.slice(0, thumbsUsed)]), `collection-${stamp()}.jjcollection`);
}
async function importCollection(file) {
  try {
    const buf = await file.arrayBuffer(), u8 = new Uint8Array(buf);
    if (new TextDecoder().decode(u8.subarray(0, 4)) !== 'JJC1') throw new Error('This is not a collection file from this tool.');
    const hl = new DataView(buf).getUint32(4, true), head = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + hl)));
    if (head.model !== MODEL.id || head.dim !== DIM) throw new Error('This collection was made with a different model and cannot be mixed with this one.');
    let off = 8 + hl; const e = u8.subarray(off, off += head.n * DIM); off += (4 - (off % 4)) % 4;
    const nr = new Float32Array(buf.slice(off, off += head.n * 4)), th = u8.subarray(off);
    const have = new Set(items.map(it => it.key)); let added = 0, dup = 0;
    const rep = { images: 0, videos: [], failed: [], other: [], dup: 0, before: items.length };
    head.items.forEach((it, j) => {
      if (have.has(it.key)) { dup++; return; }
      const to = addThumb(th.subarray(it.to, it.to + it.tl));
      const n = items.length;
      emb = grow(emb, (n + 1) * DIM, Int8Array); norms = grow(norms, n + 1, Float32Array);
      emb.set(e.subarray(j * DIM, (j + 1) * DIM), n * DIM); norms[n] = nr[j];
      items.push({ ...it, id: nextId++, to, vm: null }); added++;
    });
    rep.dup = dup; rep.imported = { n: added, name: file.name }; stale();
    await save();
    renderReview(rep);
  } catch (err) { show('import'); msg(err.message); }
}
async function exportPage(title, intro, sections) {
  const parts = [];
  for (const s of sections) {
    const cells = [];
    for (const x of s.rows) cells.push(`<figure><img src="${await dataUrl(items[x.i])}" alt=""><figcaption>${esc(label(items[x.i]))}${x.s != null ? `<br>similarity ${x.s.toFixed(3)}` : ''}${x.det ? `<br>detector: ${x.det.boxes.length ? 'found, ' + x.det.boxes[0].score.toFixed(2) : 'found nothing'}` : ''}</figcaption></figure>`);
    parts.push(`<h2>${esc(s.title)}</h2><div class="g">${cells.join('')}</div>`);
  }
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>body{font:14px/1.45 system-ui,sans-serif;margin:24px;color:#0b1f3a;max-width:1200px}h1{font-size:24px}h2{font-size:16px;margin-top:28px;border-top:1px solid #e0e6ee;padding-top:12px}.note{border-left:3px solid #8490a3;padding:8px 12px;background:#f3f6fa;max-width:70ch}.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}figure{margin:0}img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:6px;border:1px solid #e0e6ee}figcaption{font-size:12px;color:#33445d;overflow-wrap:anywhere}</style></head><body><h1>${esc(title)}</h1><p class="note">${esc(intro)}</p><p>Made on ${stamp()} with the Investigations Lab image and video search tool, using the ${MODEL.label} model.</p>${parts.join('')}</body></html>`;
  download(new Blob([html], { type: 'text/html' }), title.replace(/[^\w-]+/g, '-').toLowerCase().slice(0, 60) + '.html');
}
async function exportGroups() {
  if (!groups) await computeGroups();
  const by = new Map(); groups.forEach((g, i) => { if (!by.has(g)) by.set(g, []); by.get(g).push({ i }); });
  const order = [...by.values()].sort((a, b) => b.length - a.length);
  await exportPage(`Groups of look-alike pictures, ${stamp()}`, 'Each group holds pictures the model sees as visually alike. A group is not a finding: pictures of the same thing can fall into different groups, and unrelated pictures can share one.', order.map((rows, r) => ({ title: `Group ${r + 1}: ${plural(rows.length, 'item')}`, rows })));
}
async function exportResults(kind) {
  const r = results[kind], list = shownList(kind);
  const title = kind === 'text' ? `Pictures matching "${r.q}"` : 'Pictures like the example image';
  await exportPage(title, 'These are the closest items in the collection, ranked by similarity. The number only compares items within this search. Items that are not listed may still show what was searched for.', $('#by-video').checked ? byVideoSections(list) : [{ title: `${plural(list.length, 'result')}, best first`, rows: list }]);
}
async function clearAll() {
  if (!confirm(`Delete the whole collection of ${plural(items.length, 'item')} from this browser? This cannot be undone. Download the collection first if you want to keep it.`)) return;
  try { const root = await navigator.storage.getDirectory(); await root.removeEntry('jepajepa-v2', { recursive: true }); } catch { }
  items = []; emb = new Int8Array(0); norms = new Float32Array(0); thumbs = new Uint8Array(0); thumbsUsed = 0; nextId = 0; k = 0; stale(); map.bmps.clear();
  results.image = results.text = null; $('#res-image').innerHTML = $('#res-text').innerHTML = '';
  await load(); show('import');
}
async function removeOld() {
  if (!confirm('Remove the collections saved by the older version of this tool? This cannot be undone.')) return;
  const root = await navigator.storage.getDirectory();
  for (const f of ['embeddings.bin', 'norms.bin', 'centroids.bin', 'metadata.json', 'thumbnails.bin', 'version.json', 'originals', 'collections']) try { await root.removeEntry(f, { recursive: true }); } catch { }
  $('#old-note').hidden = true;
}

// Folders dropped onto the page arrive as directory entries; walk them for files.
async function droppedFiles(dt) {
  const entries = [...dt.items].map(i => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dt.files];
  const out = [];
  const walk = async (en, path) => {
    if (en.isFile) out.push(await new Promise((r, j) => en.file(f => { Object.defineProperty(f, 'webkitRelativePath', { value: path + f.name }); r(f); }, j)));
    else if (en.isDirectory) { const rd = en.createReader(); let batch; do { batch = await new Promise((r, j) => rd.readEntries(r, j)); for (const c of batch) await walk(c, path + en.name + '/'); } while (batch.length); }
  };
  for (const en of entries) await walk(en, '');
  return out;
}

// ---------------------------------------------------------------- wiring
function wire() {
  $('#brand').addEventListener('click', () => { if (!busy) show('import'); });
  $('#pick').addEventListener('click', () => $('#file').click());
  $('#pick-dir').addEventListener('click', () => $('#dir').click());
  $('#hdr-add').addEventListener('click', () => $('#file').click());
  for (const id of ['#file', '#dir']) $(id).addEventListener('change', (e) => { ingest(e.target.files); e.target.value = ''; });
  $('#import-btn').addEventListener('click', () => $('#import-file').click());
  $('#import-file').addEventListener('change', (e) => { if (e.target.files[0]) importCollection(e.target.files[0]); e.target.value = ''; });
  $('#old-rm').addEventListener('click', removeOld);
  for (const b of document.querySelectorAll('#views button')) b.addEventListener('click', () => setView(b.dataset.view));
  $('#regroup').addEventListener('click', () => { k = Math.max(2, Math.min(60, Math.round(+$('#k').value) || autoK(items.length))); stale(); renderClusters(); });
  $('#groups').addEventListener('click', (e) => {
    const m = e.target.closest('[data-more]');
    if (m) { const g = +m.dataset.more; openGroups.has(g) ? openGroups.delete(g) : openGroups.add(g); renderClusters(); return; }
    const t = e.target.closest('[data-i]'); if (t) openItem(+t.dataset.i);
  });
  for (const kind of ['image', 'text']) $('#res-' + kind).addEventListener('click', (e) => {
    if (e.target.closest('[data-detect]')) return detect();
    if (e.target.closest('[data-export]')) return exportResults(kind);
    const t = e.target.closest('[data-i]');
    if (t) { const i = +t.dataset.i; openItem(i, results[kind].list.find(r => r.i === i)?.det); }
  });
  for (const id of ['#n-res', '#by-video']) $(id).addEventListener('change', () => { if (view !== 'clusters') renderResults(view); });
  $('#qpick').addEventListener('click', () => $('#qfile').click());
  $('#qfile').addEventListener('change', (e) => { if (e.target.files[0]) searchImage(e.target.files[0]); e.target.value = ''; });
  $('#qclear').addEventListener('click', () => { $('#qdrop').hidden = false; $('#qbox').hidden = true; results.image = null; renderResults('image'); });
  $('#tform').addEventListener('submit', (e) => { e.preventDefault(); searchText($('#tq').value); });
  $('#dlg-x').addEventListener('click', () => $('#dlg').close());
  $('#dlg').addEventListener('click', (e) => { if (e.target === $('#dlg')) $('#dlg').close(); });
  $('#dlg-sim').addEventListener('click', () => { $('#dlg').close(); setView('image'); searchImage(current); });
  $('#dlg-del').addEventListener('click', () => removeItem(current));
  $('#export').addEventListener('click', exportCollection);
  $('#export-map').addEventListener('click', exportGroups);
  $('#clear').addEventListener('click', clearAll);
  document.addEventListener('paste', (e) => {
    if ($('#scr-work').hidden || view !== 'image') return;
    const f = [...e.clipboardData.files].find(f => f.type.startsWith('image/')); if (f) searchImage(f);
  });
  // Drag and drop: onto the example-image box it searches; anywhere else it adds to the collection.
  let depth = 0;
  addEventListener('dragenter', (e) => { if (e.dataTransfer.types.includes('Files')) { depth++; document.body.classList.add('dragging'); } });
  addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', async (e) => {
    e.preventDefault(); depth = 0; document.body.classList.remove('dragging');
    const onQuery = !$('#scr-work').hidden && view === 'image' && !$('#qdrop').hidden && e.target.closest('#qdrop');
    if (onQuery) { const f = [...e.dataTransfer.files].find(f => f.type.startsWith('image/')); if (f) searchImage(f); return; }
    ingest(await droppedFiles(e.dataTransfer));
  });
  setupMap();
}

wire();
await load();
show('import');
