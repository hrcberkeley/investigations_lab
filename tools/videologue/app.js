// Videologue: a catalogue of the things that appear in a set of videos, kept in this browser
// (IndexedDB), with collections and contact sheets. Everything runs in the page.
import * as T from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';
import { iou, nms, Tracker, dot, decodeYunet, isCut, timecode, safeName, csv, zip, GROUPS, groupOf } from './core.js';

// All pinned. D-FINE (Apache-2.0 code; weights trained on Objects365). fp16 is NOT used for
// D-FINE: on WebGPU it runs without an error and finds nothing.
const MODELS = {
  gpu: { id: 'onnx-community/dfine_m_obj365-ONNX', revision: 'f78e69849ffb6dfacbc648b61a11b3af83a06204', dtype: 'fp32', label: 'D-FINE M (Objects365)', mb: 79 },
  cpu: { id: 'onnx-community/dfine_s_obj365-ONNX', revision: 'a61e4cdfe4f9d3188a305d91e37dbf38688ffbb8', dtype: 'q8', label: 'D-FINE S (Objects365, 8-bit)', mb: 11 },
  looks: { id: 'onnx-community/dinov2-with-registers-small', revision: 'ec7abea1a8757ec4f9f7b26399d31234ffaa6e6a', label: 'DINOv2 small' },
  words: { id: 'onnx-community/grounding-dino-tiny-ONNX', revision: 'ff690b0a8050566c290287545bd059350f3e9096', label: 'Grounding DINO tiny' },
};
const MEDIAPIPE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0';
const GUN_MIN = 0.2, WAR_MIN = 0.5, FACE_MIN = 0.8, WORDS_MIN = 0.35; // what the README's check measured, or each model's usual setting
const FRAME_MAX = 1600, CROP_MAX = 900, PAGE = 120, HASH_MAX = 512 * 1024 * 1024;
T.env.allowLocalModels = false;
T.env.localModelPath = new URL('models/', import.meta.url).href;

const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = (n) => n.toLocaleString('en-US');
const plural = (n, one, many = one + 's') => `${nf(n)} ${n === 1 ? one : many}`;
const uid = () => crypto.randomUUID();
const stamp = () => new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const WARN = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M8 1.8 14.8 14H1.2Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M8 6.2v3.6M8 11.6v.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

// ---------------------------------------------------------------- storage
// videos: {id,key,name,size,modified,sha256,w,h,dur,every,through,skipped,models,added}
// things: {id,videoId,label,group,lead,model,score,t,box,crop,frame,vec,seen:[{t0,t1,n,thumb}],status,own}
// collections: {id,name,about,items:[{id,note}],created}
let db = null, videos = [], things = [], collections = [];
const files = new Map();             // video id -> File, for this visit only
const byId = (id) => things.find(t => t.id === id), vid = (t) => videos.find(v => v.id === t.videoId);
function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('videologue', 1);
    r.onupgradeneeded = () => { for (const s of ['videos', 'things', 'collections']) r.result.createObjectStore(s, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error('another tab is using it'));
  });
}
// fn receives a function that gives each store; resolves only once everything is on disk.
function write(fn) {
  if (!db) return Promise.resolve();
  return new Promise((res, rej) => {
    const tx = db.transaction(['videos', 'things', 'collections'], 'readwrite');
    tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error || new Error('the browser refused to save'));
    fn((s) => tx.objectStore(s));
  });
}
const save = (store, ...rows) => write(s => rows.forEach(r => s(store).put(r))).catch(e => alert(`This change could not be saved in the browser (${e.message}). It will be lost when you close the tab.`));
const all = (store) => new Promise((res, rej) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function load() {
  try { db = await open(); [videos, things, collections] = await Promise.all(['videos', 'things', 'collections'].map(all)); }
  catch (e) { db = null; msg(`This browser does not let the tool save its work (${e.message}). You can still look through videos, but what is found will be gone when you close the tab.`); }
}

// ---------------------------------------------------------------- words shown for a thing
const name = (t) => t.own || t.label;
const vname = (t) => vid(t)?.name || 'unknown file';
const status = (t) => t.status === 'confirmed' ? '<span class="ok-t">Marked as right</span>' : t.status === 'rejected' ? '<span class="no-t">Marked as wrong</span>' : t.lead ? `<span class="lead">${WARN} Unvalidated lead</span>` : '';
const plainStatus = (t) => t.status === 'confirmed' ? 'Marked as right by a person' : t.status === 'rejected' ? 'Marked as wrong by a person' : t.lead ? 'UNVALIDATED LEAD, not checked by a person' : 'Not checked by a person';
const urls = new Map();
function url(blob) { let u = urls.get(blob); if (!u) urls.set(blob, u = URL.createObjectURL(blob)); return u; }

// ---------------------------------------------------------------- models
let device = null; const loaded = {};
async function pickDevice() {
  if (device) return device;
  try { const a = await navigator.gpu?.requestAdapter(); device = a ? { gpu: true, f16: a.features.has('shader-f16') } : { gpu: false }; } catch { device = { gpu: false }; }
  $('#dl-note').textContent = `The first time you add a video, this tool downloads about ${device.gpu ? 150 : 60} MB: its models from Hugging Face and the code that runs them from jsDelivr. The browser keeps a copy. ${device.gpu ? '' : 'This browser cannot use the graphics card for this work, so the tool uses a smaller model and reads videos more slowly.'}`;
  if (!device.gpu) $('#described-hint').textContent = 'Use this for anything that is not in the lists above. This browser cannot use the graphics card, so every description adds about 12 seconds for each picture. Try it on a short video first.';
  return device;
}
const progress = (label) => { const f = {}; return (p) => { if (p.status !== 'progress' || !p.total) return; f[p.file] = [p.loaded, p.total]; const [l, t] = Object.values(f).reduce((a, b) => [a[0] + b[0], a[1] + b[1]], [0, 0]); prog(l / t, `Downloading ${label}: ${Math.round(l / 1e6)} of ${Math.round(t / 1e6)} MB. This happens once.`); }; };
const once = (key, fn) => loaded[key] ||= fn().catch(e => { delete loaded[key]; throw e; });

const things365 = () => once('things', async () => {
  const load = async (m, dev) => { const o = { revision: m.revision, progress_callback: progress('the model that finds things') }; return { m, proc: await T.AutoProcessor.from_pretrained(m.id, o), net: await T.AutoModelForObjectDetection.from_pretrained(m.id, { ...o, dtype: m.dtype, device: dev }) }; };
  if (!(await pickDevice()).gpu) return load(MODELS.cpu, 'wasm');
  try { return await load(MODELS.gpu, 'webgpu'); } catch (e) { console.warn('WebGPU failed; using the processor.', e); return load(MODELS.cpu, 'wasm'); }
});
const faceNet = () => once('faces', async () => {
  T.env.allowLocalModels = true; // YuNet is served from this folder, not from a model host
  try { return await T.AutoModel.from_pretrained('yunet', { local_files_only: true, dtype: 'fp32', device: 'wasm' }); } finally { T.env.allowLocalModels = false; }
});
const looksNet = (safe) => once(safe ? 'looks-cpu' : 'looks', async () => {
  const d = await pickDevice(), gpu = d.gpu && d.f16 && !safe, o = { revision: MODELS.looks.revision, progress_callback: progress('the model that compares pictures') };
  return { gpu, proc: await T.AutoProcessor.from_pretrained(MODELS.looks.id, o), net: await T.AutoModel.from_pretrained(MODELS.looks.id, { ...o, dtype: gpu ? 'fp16' : 'q8', device: gpu ? 'webgpu' : 'wasm' }) };
});
const wordsNet = () => once('words', async () => {
  const d = await pickDevice(), gpu = d.gpu && d.f16;
  return T.pipeline('zero-shot-object-detection', MODELS.words.id, { revision: MODELS.words.revision, dtype: gpu ? 'fp16' : 'q8', device: gpu ? 'webgpu' : 'wasm', progress_callback: progress('the model that reads descriptions') });
});
const warNet = () => once('war', async () => {
  prog(0, 'Loading the earlier weapon and victim model.');
  const M = await import(MEDIAPIPE + '/vision_bundle.mjs');
  return M.ObjectDetector.createFromOptions(await M.FilesetResolver.forVisionTasks(MEDIAPIPE + '/wasm'), { baseOptions: { modelAssetPath: 'exported_model 2/war-c2yrn_detector.tflite', delegate: 'CPU' }, scoreThreshold: WAR_MIN, runningMode: 'IMAGE' });
});

async function findThings(frame, opt) {
  const { m, proc, net } = await things365(), size = [[frame.height, frame.width]];
  const out = await net(await proc(T.RawImage.fromCanvas(frame)));
  const r = proc.image_processor.post_process_object_detection(out, Math.min(opt.min, GUN_MIN), size)[0], dets = [];
  r.boxes.forEach((box, i) => {
    const label = net.config.id2label[r.classes[i]], group = groupOf(label), score = r.scores[i];
    if (group === 'gun') { if (opt.gun && score >= GUN_MIN) dets.push({ group, label: 'possible firearm', lead: true, score, box, model: m.label }); }
    else if (score >= opt.min && opt.groups.has(group) && label !== 'None') dets.push({ group, label: label.toLowerCase(), score, box, model: m.label });
  });
  return nms(dets, 0.8);
}
// YuNet reads a 640 px square, so a large frame is also read in four overlapping parts to keep small faces.
const sq = Object.assign(document.createElement('canvas'), { width: 640, height: 640 }), sqx = sq.getContext('2d', { willReadFrequently: true });
async function findFaces(frame) {
  const net = await faceNet(), { width: W, height: H } = frame, parts = [[0, 0, W, H]], dets = [];
  if (Math.max(W, H) > 960) for (const x of [0, .45]) for (const y of [0, .45]) parts.push([x * W, y * H, .55 * W, .55 * H]);
  for (const [x0, y0, w, h] of parts) {
    const scale = 640 / Math.max(w, h), x = new Float32Array(3 * 640 * 640);
    sqx.fillStyle = '#000'; sqx.fillRect(0, 0, 640, 640); sqx.drawImage(frame, x0, y0, w, h, 0, 0, w * scale, h * scale);
    const px = sqx.getImageData(0, 0, 640, 640).data;
    for (let i = 0, n = 640 * 640; i < n; i++) { x[i] = px[i * 4 + 2]; x[n + i] = px[i * 4 + 1]; x[2 * n + i] = px[i * 4]; } // blue, green, red, as trained
    dets.push(...decodeYunet(await net({ input: new T.Tensor('float32', x, [1, 3, 640, 640]) }), FACE_MIN, { x0, y0, scale }));
  }
  return nms(dets, 0.3).map(d => ({ ...d, label: 'face', model: 'YuNet' }));
}
async function findDescribed(frame, phrases) {
  const net = await wordsNet(), img = T.RawImage.fromCanvas(frame), dets = [];
  // One phrase at a time: asked together, a strong match for one hides the others.
  for (const p of phrases) for (const o of await net(img, [p + '.'], { threshold: WORDS_MIN }))
    dets.push({ group: 'described: ' + p, label: p, score: o.score, box: [o.box.xmin, o.box.ymin, o.box.xmax, o.box.ymax], model: MODELS.words.label });
  return nms(dets, 0.6);
}
async function findWar(frame) {
  const r = (await warNet()).detect(frame);
  return nms(r.detections.map(d => {
    const c = d.categories[0], l = c.categoryName, b = d.boundingBox;
    const label = l === 'victim' || l === 'soldier' || l === 'Knife' ? `possible ${l.toLowerCase()}` : /heavy/i.test(l) ? 'possible heavy weapon' : 'possible weapon';
    return { group: 'war ' + label, label, lead: true, score: c.score, box: [b.originX, b.originY, b.originX + b.width, b.originY + b.height], model: 'Lab weapon and victim model (unvalidated)' };
  }), 0.5);
}
async function describeLook(canvas, safe = false) {
  const { gpu, proc, net } = await looksNet(safe);
  const h = (await net(await proc([T.RawImage.fromCanvas(canvas)]))).last_hidden_state, v = Float32Array.from(h.data.slice(0, h.dims[2]));
  const n = Math.sqrt(dot(v, v));
  if (!(n > 0 && isFinite(n))) { if (gpu) return describeLook(canvas, true); throw new Error('the picture model gave no usable answer'); }
  return v.map(x => x / n);
}

// ---------------------------------------------------------------- reading a video
const isVideo = (f) => f.type.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv|ogv|3gp)$/i.test(f.name);
const fileKey = (f) => `${f.webkitRelativePath || f.name}|${f.size}|${f.lastModified}`;
const canvasOf = (src, sx, sy, sw, sh, max) => { const s = Math.min(1, max / Math.max(sw, sh)), c = new OffscreenCanvas(Math.max(1, Math.round(sw * s)), Math.max(1, Math.round(sh * s))), x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height); return c; };
// Pictures are encoded in a worker: on the page itself the browser waits for an idle moment first,
// which cost up to a second for each picture here.
const encoder = new Worker(URL.createObjectURL(new Blob([`onmessage = async ({ data: [id, b, quality] }) => {
  try { const c = new OffscreenCanvas(b.width, b.height); c.getContext('2d').drawImage(b, 0, 0); b.close(); postMessage([id, await c.convertToBlob({ type: 'image/jpeg', quality })]); }
  catch (e) { postMessage([id, null, String(e.message || e)]); } }`], { type: 'text/javascript' })));
const waiting = new Map(); let nextJpeg = 0;
encoder.onmessage = ({ data: [id, blob, error] }) => { const [res, rej] = waiting.get(id); waiting.delete(id); blob ? res(blob) : rej(new Error('a picture could not be stored: ' + error)); };
const jpeg = async (c, quality = 0.9) => { const b = await createImageBitmap(c), id = nextJpeg++; return new Promise((res, rej) => { waiting.set(id, [res, rej]); encoder.postMessage([id, b, quality], [b]); }); };
const tinyx = new OffscreenCanvas(32, 18).getContext('2d', { willReadFrequently: true });
const tiny = (c) => { tinyx.drawImage(c, 0, 0, 32, 18); return tinyx.getImageData(0, 0, 32, 18).data; };
let busy = false, stopAsked = false;

function openVideo(file) {
  return new Promise((res, rej) => {
    const v = document.createElement('video'); v.muted = true; v.preload = 'auto'; v.playsInline = true;
    v.onerror = () => rej(new Error('this browser cannot play this kind of video'));
    v.onloadeddata = () => v.videoWidth && isFinite(v.duration) ? res(v) : rej(new Error('this browser cannot read its pictures or its length'));
    v.src = URL.createObjectURL(file);
  });
}
const seek = (v, t) => new Promise((res, rej) => {
  if (Math.abs(v.currentTime - t) < 1e-4) return res(); // already there, and no event would come
  const to = setTimeout(() => rej(new Error('timeout')), 10000);
  v.onseeked = () => { clearTimeout(to); res(); };
  v.currentTime = t;
});

async function readVideo(file, opt, say) {
  const v = await openVideo(file), W = v.videoWidth, H = v.videoHeight, found = [], used = new Set();
  const rec = { id: uid(), key: fileKey(file), name: file.webkitRelativePath || file.name, size: file.size, modified: file.lastModified, sha256: null, w: W, h: H, dur: v.duration, every: opt.every, through: 0, looked: 0, skipped: 0, models: [], added: Date.now() };
  // A track is finished: describe its best picture, then join it to an earlier entry that looks alike, or start one.
  const finish = async (k) => {
    const [x0, y0, x1, y1] = k.best.box, px = (x1 - x0) * .08, py = (y1 - y0) * .08;
    const cx = Math.max(0, x0 - px), cy = Math.max(0, y0 - py), crop = canvasOf(k.frame, cx, cy, Math.min(W, x1 + px) - cx, Math.min(H, y1 + py) - cy, CROP_MAX);
    const vec = await describeLook(crop), seen = { t0: k.t0, t1: k.t1, n: k.n, thumb: await jpeg(canvasOf(crop, 0, 0, crop.width, crop.height, 200), .8) };
    let twin = null, s = opt.same;
    if (opt.same < 1) for (const f of found) if (f.group === k.group) { const d = dot(f.vec, vec); if (d >= s && !f.seen.some(o => o.t0 <= k.t1 && k.t0 <= o.t1)) { s = d; twin = f; } } // two things on screen together are two things
    const mine = { label: k.best.label, model: k.best.model, score: k.best.score, t: k.at, box: k.best.box };
    if (twin) { twin.seen.push(seen); if (k.q <= twin.q) return; Object.assign(twin, mine, { q: k.q, vec }); }
    else { twin = { id: uid(), videoId: rec.id, group: k.group, lead: !!k.best.lead, status: 'unchecked', own: '', ...mine, q: k.q, vec, seen: [seen] }; found.push(twin); }
    twin.crop = await jpeg(crop); twin.frame = await jpeg(canvasOf(k.frame, 0, 0, W, H, FRAME_MAX), .85);
  };
  const tracker = new Tracker(Math.max(opt.every * 2.5, 1)), count = Math.max(1, Math.ceil((v.duration - 0.05) / opt.every)), began = performance.now();
  let error = null, before = null;
  try {
    for (let i = 0; i < count && !stopAsked; i++) {
      const t = Math.min(Math.max(0, v.duration - 0.05), i * opt.every);
      try { await seek(v, t); } catch { rec.skipped++; continue; }
      const frame = canvasOf(v, 0, 0, W, H, Infinity), dets = [];
      if (opt.groups.size || opt.gun) dets.push(...await findThings(frame, opt));
      if (opt.faces) dets.push(...await findFaces(frame));
      if (opt.phrases.length) dets.push(...await findDescribed(frame, opt.phrases));
      if (opt.war) dets.push(...await findWar(frame));
      for (const d of dets) { d.box = [Math.max(0, d.box[0]), Math.max(0, d.box[1]), Math.min(W, d.box[2]), Math.min(H, d.box[3])]; used.add(d.model); }
      // After a cut, a box in the same place is something else, so nothing is followed across one.
      const now = tiny(frame); if (before && isCut(before, now)) for (const k of tracker.finish()) await finish(k);
      before = now;
      const { hits, closed } = tracker.update(dets.filter(d => d.box[2] - d.box[0] >= 8 && d.box[3] - d.box[1] >= 8), t);
      for (const [k, d] of hits) { const q = d.score * Math.sqrt((d.box[2] - d.box[0]) * (d.box[3] - d.box[1])); if (!(q <= k.q)) Object.assign(k, { q, best: d, at: t, frame }); }
      for (const k of closed) await finish(k);
      rec.looked++; rec.through = t;
      const left = (performance.now() - began) / (i + 1) * (count - i - 1) / 1000;
      say((i + 1) / count, `${timecode(t).slice(0, -4)} of ${timecode(v.duration).slice(0, -4)}, ${plural(found.length + tracker.open.length, 'thing')} so far, ${left > 90 ? `about ${Math.round(left / 60)} minutes left` : left > 5 ? `about ${Math.round(left / 5) * 5} seconds left` : 'nearly done'}`);
      await new Promise(r => setTimeout(r));
    }
  } catch (e) { error = e; }
  try { for (const k of tracker.finish()) await finish(k); } catch (e) { error ||= e; }
  URL.revokeObjectURL(v.src); v.removeAttribute('src'); v.load();
  if (!rec.looked) throw error || new Error(stopAsked ? 'stopped before it was read' : 'none of its pictures could be read');
  rec.stopped = stopAsked && rec.looked + rec.skipped < count; rec.error = error ? String(error.message || error) : null; rec.models = [...used];
  if (file.size <= HASH_MAX) try { rec.sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join(''); } catch { }
  for (const f of found) { delete f.q; f.seen.sort((a, b) => a.t0 - b.t0); }
  return { rec, found };
}

function options() {
  const f = $('#look').elements, num = (n, d) => { const x = parseFloat(f[n].value); return Number.isFinite(x) ? Math.min(+f[n].max, Math.max(+f[n].min, x)) : d; };
  return {
    groups: new Set($$('#look-groups input:checked').map(i => i.value)), faces: f.faces.checked, gun: f.gun.checked, war: f.war.checked,
    phrases: f.described.checked ? [...new Set(f.phrases.value.toLowerCase().split(/[,;\n]/).map(s => s.replace(/[.\s]+/g, ' ').trim()).filter(Boolean))].slice(0, 5) : [],
    every: num('every', .5), min: num('min', .4), same: num('same', .8),
  };
}
async function ingest(list) {
  if (busy) return;
  const given = [...list], opt = options();
  if (!given.length) return;
  show('import'); msg('');
  if (!opt.groups.size && !opt.faces && !opt.gun && !opt.war && !opt.phrases.length) return msg('Please choose at least one kind of thing to look for, and then add your videos again.');
  const rep = { done: [], failed: [], dup: 0, other: 0 }, have = new Set(videos.map(v => v.key)), todo = [];
  for (const f of given) {
    if (!isVideo(f)) rep.other++;
    else if (have.has(fileKey(f))) { rep.dup++; files.set(videos.find(v => v.key === fileKey(f)).id, f); }
    else { have.add(fileKey(f)); todo.push(f); }
  }
  busy = true; stopAsked = false; $('#stop').disabled = false; $('#drop').inert = $('#look').inert = $('#import-btn').disabled = true;
  try {
    navigator.storage?.persist?.().catch(() => { });
    if (todo.length) {
      prog(0, 'Loading the models.');
      if (opt.groups.size || opt.gun) await things365();
      if (opt.faces) await faceNet();
      if (opt.phrases.length) await wordsNet();
      if (opt.war) await warNet();
      await looksNet();
    }
    for (const [i, f] of todo.entries()) {
      if (stopAsked) { rep.failed.push(`${f.name} (stopped before it was read)`); continue; }
      try {
        const { rec, found } = await readVideo(f, opt, (p, text) => prog((i + p) / todo.length, `Reading ${todo.length > 1 ? `video ${i + 1} of ${todo.length}, ` : ''}${f.name}: ${text}.`));
        videos.push(rec); things.push(...found); files.set(rec.id, f); rep.done.push([rec, found.length]);
        try { await write(s => { s('videos').put(rec); found.forEach(x => s('things').put(x)); }); } catch (e) { rep.unsaved = e.message; }
      } catch (e) { rep.failed.push(`${f.name} (${e.message || e})`); }
    }
  } catch (e) { rep.error = String(e.message || e); }
  busy = false; $('#prog').hidden = true; $('#drop').inert = $('#look').inert = $('#import-btn').disabled = false;
  review(rep);
}

// ---------------------------------------------------------------- 2. check
function review(rep) {
  const ck = [], add = (st, html) => ck.push(`<li class="ck ${st}"><span class="ic" aria-hidden="true">${st === 'ok' ? '✓' : st === 'warn' ? '!' : '✕'}</span><span><span class="sr">${st === 'ok' ? 'Done: ' : st === 'warn' ? 'Warning: ' : 'Problem: '}</span>${html}</span></li>`);
  let n = 0;
  for (const [v, c] of rep.done) {
    n += c;
    const cut = v.stopped || v.error;
    add(cut || v.skipped ? 'warn' : 'ok', `${esc(v.name)} gave ${plural(c, 'thing')} from ${plural(v.looked, 'picture')}, one every ${v.every} seconds.${cut ? ` ${v.error ? `Reading ended with an error (${esc(v.error)})` : 'You stopped it'} at ${timecode(v.through)}, so the rest of this video has not been looked at.` : ''}${v.skipped ? ` ${plural(v.skipped, 'picture')} could not be read and ${v.skipped === 1 ? 'was' : 'were'} skipped.` : ''}`);
  }
  if (rep.imported) { n = rep.imported.n; add('ok', `The collection "${esc(rep.imported.name)}" was opened with ${plural(n, 'thing')}. The labels and marks in it were made by whoever sent it to you.`); }
  if (rep.failed.length) add(rep.done.length ? 'warn' : 'bad', `${plural(rep.failed.length, 'video')} could not be read: ${rep.failed.slice(0, 8).map(esc).join('; ')}${rep.failed.length > 8 ? '; and others' : ''}.`);
  if (rep.dup) add('warn', `${plural(rep.dup, 'video was', 'videos were')} already in the catalogue and not read again. To read a video with different settings, remove it first under "Videos and storage".`);
  if (rep.other) add('warn', `${plural(rep.other, 'file is', 'files are')} not a video and ${rep.other === 1 ? 'was' : 'were'} left out.`);
  if (rep.unsaved) add('bad', `The results could not be saved in this browser (${esc(rep.unsaved)}), so they will be gone when you close this tab. Export what you need before then.`);
  if (rep.error) add('bad', `The work stopped with an error: ${esc(rep.error)}. If a model was still downloading, check the connection and add the videos again.`);
  if (!db) add('warn', 'This browser is not saving your work, so it will be gone when you close this tab.');
  $('#rev').innerHTML = `<div><p class="eyebrow">Check what was read</p><h2>${n ? `${plural(n, 'thing')} added to your catalogue` : 'Nothing new was added'}</h2><ul class="checks">${ck.join('')}</ul>
    <p class="note">These are suggestions from a model that has never seen your case. It misses things, gives things the wrong name, and may list one person several times or group two similar things under one entry. If something is not here, that does not mean it is not in the video.</p></div>
    <div class="rev-side">${things.length ? `<button class="btn pri lg" type="button" id="rev-go">${rep.imported ? 'Open the collection' : 'See what was found'}</button>` : ''}<button class="btn" type="button" id="rev-add">${rep.done.length ? 'Add more videos' : 'Go back'}</button></div>`;
  $('#rev-go')?.addEventListener('click', () => work(rep.imported ? 'collections' : 'things'));
  $('#rev-add').addEventListener('click', () => show('import'));
  show('review'); $('#rev-go')?.focus();
}

// ---------------------------------------------------------------- screens
let view = 'things', like = null, shown = PAGE, order = [], current = null, coll = null;
const hidden = new Set(), chosen = new Set();
function show(s) {
  for (const x of ['import', 'review', 'work']) $('#scr-' + x).hidden = x !== s;
  $('#views').hidden = $('#hdr-add').hidden = s !== 'work';
  $('#hdr-count').textContent = things.length ? `${plural(things.length, 'thing')} from ${plural(videos.length, 'video')}` : '';
  if (s === 'import') {
    $('#saved').innerHTML = things.length ? `<button class="sample" type="button"><span class="badge">Saved in this browser</span><strong>Go back to your catalogue</strong><span class="muted">It holds ${plural(things.length, 'thing')} from ${plural(videos.length, 'video')}${collections.length ? ` and ${plural(collections.length, 'collection')}` : ''}.</span><span class="go">Open the catalogue</span></button>` : '';
    $('#saved button')?.addEventListener('click', () => work());
  }
}
function work(v = view) {
  view = v; show('work');
  for (const b of $$('#views button')) { const on = b.dataset.view === v; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
  for (const e of $$('#scr-work [data-for]')) e.hidden = e.dataset.for !== v;
  v === 'things' ? renderThings() : renderCollections();
}
const msg = (t) => { const m = $('#imp-msg'); m.hidden = !t; m.textContent = t; m.classList.toggle('err', !!t); };
const prog = (f, text) => { if (!busy) return; $('#prog').hidden = false; $('#prog-fill').style.width = Math.round(Math.min(1, f) * 100) + '%'; $('#prog-text').textContent = text; };

// ---------------------------------------------------------------- 3. found things
function listThings() {
  const v = $('#f-video').value, st = $('#f-status').value, so = $('#f-sort').value;
  const passed = things.filter(t => (!v || t.videoId === v) && (st === 'all' || (st === 'open' ? t.status !== 'rejected' : t.status === st)));
  const at = new Map(videos.map((x, i) => [x.id, i])), often = (t) => t.seen.reduce((a, s) => a + s.n, 0);
  const list = passed.filter(t => !hidden.has(name(t)));
  if (like) { const s = new Map(list.map(t => [t, dot(like.vec, t.vec)])); list.sort((a, b) => s.get(b) - s.get(a)); }
  else list.sort(so === 'score' ? (a, b) => b.score - a.score : so === 'often' ? (a, b) => often(b) - often(a) : (a, b) => at.get(a.videoId) - at.get(b.videoId) || a.seen[0].t0 - b.seen[0].t0);
  return { passed, list };
}
const tile = (t, extra = '') => `<div class="tile${chosen.has(t.id) ? ' sel' : ''}" data-id="${esc(t.id)}">
  <button class="im" type="button" data-open aria-label="Open ${esc(name(t))} from ${esc(vname(t))} at ${timecode(t.t)}"><img src="${url(t.crop)}" alt="" loading="lazy"></button>${extra}</div>`;
function renderThings() {
  const fv = $('#f-video'), keep = fv.value;
  fv.innerHTML = `<option value="">All ${plural(videos.length, 'video')}</option>` + videos.map(v => `<option value="${esc(v.id)}">${esc(v.name)}</option>`).join('');
  fv.value = videos.some(v => v.id === keep) ? keep : '';
  const { passed, list } = listThings(), counts = new Map();
  for (const t of passed) counts.set(name(t), (counts.get(name(t)) || 0) + 1);
  $('#f-labels').innerHTML = [...counts].sort((a, b) => b[1] - a[1]).map(([l, n]) => `<label class="${hidden.has(l) ? 'off' : ''}" style="grid-template-columns:16px minmax(0,1fr) auto"><input type="checkbox" value="${esc(l)}" ${hidden.has(l) ? '' : 'checked'}><span class="t">${esc(l)}</span><span class="n">${nf(n)}</span></label>`).join('') || '<p class="hint">Nothing matches these filters.</p>';
  $('#vids').innerHTML = videos.map(v => `<div class="vrow"><b>${esc(v.name)}</b><button class="lnk" type="button" data-rm="${esc(v.id)}" aria-label="Remove ${esc(v.name)}">Remove</button><span class="muted">${v.dur ? `${timecode(v.dur).slice(0, -4)} long, ` : ''}${plural(things.filter(t => t.videoId === v.id).length, 'thing')}${v.stopped || v.error ? `, read only up to ${timecode(v.through).slice(0, -4)}` : ''}${v.imported ? ', from a collection file' : ''}</span></div>`).join('');
  order = list.map(t => t.id);
  const leads = list.filter(t => t.lead && t.status === 'unchecked').length;
  $('#t-head').innerHTML = !things.length ? 'There is nothing in your catalogue yet. Add a video to begin.'
    : like ? `These are ordered by how much they look like the <b style="font-size:inherit">${esc(name(like))}</b> from ${esc(vname(like))}, most alike first. A resemblance is not an identification. <button class="lnk" type="button" id="unlike">Go back to the full list</button>`
    : `<b>${nf(list.length)}</b> ${list.length === 1 ? 'thing' : 'things'} from ${plural(new Set(list.map(t => t.videoId)).size, 'video')}${leads ? `, including ${plural(leads, 'unvalidated lead')} that a person still needs to check` : ''}.`;
  $('#unlike')?.addEventListener('click', () => { like = null; renderThings(); });
  $('#t-grid').innerHTML = list.slice(0, shown).map(t => tile(t, `<label class="tick"><span class="sr">Choose ${esc(name(t))} at ${timecode(t.t)}</span><input type="checkbox" data-pick ${chosen.has(t.id) ? 'checked' : ''}></label>
    <div class="cap"><b>${esc(name(t))}</b>${status(t)}<span class="mono">${timecode(t.t)}</span><span class="f" title="${esc(vname(t))}">${esc(vname(t))}</span>${t.seen.length > 1 ? `<span>Seen ${t.seen.length} separate times</span>` : ''}</div>`)).join('');
  $('#t-more').hidden = list.length <= shown; $('#t-more button').textContent = `Show more of the ${nf(list.length)}`;
  renderPicked();
}
const collOptions = () => `<option value="new">A new collection</option>${collections.map(c => `<option value="${esc(c.id)}" ${c === coll ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}`;
function renderPicked() {
  const n = chosen.size;
  $('#picked').innerHTML = n ? `<b>${plural(n, 'thing')} chosen</b><label class="sr" for="p-to">Collection</label><select id="p-to">${collOptions()}</select><button class="btn sm pri" type="button" data-act="add">Add to this collection</button><button class="btn sm" type="button" data-act="confirmed">Mark as right</button><button class="btn sm" type="button" data-act="rejected">Mark as wrong</button><button class="lnk" type="button" data-act="none">Clear the choice</button>`
    : `<span class="muted">Tick the pictures you want to keep, and you can add them to a collection or mark whether the tool was right.</span>${order.length ? `<button class="lnk" type="button" data-act="all">Choose all ${nf(order.length)}</button>` : ''}`;
}
function addTo(id, ids) {
  let c = collections.find(x => x.id === id);
  if (!c) {
    const n = prompt('What would you like to call this collection?', `Collection ${collections.length + 1}`); if (n === null) return null;
    collections.push(c = { id: uid(), name: n.trim().slice(0, 140) || `Collection ${collections.length + 1}`, about: '', items: [], created: Date.now() });
  }
  const have = new Set(c.items.map(i => i.id)); c.items.push(...ids.filter(i => !have.has(i)).map(id => ({ id, note: '' })));
  coll = c; save('collections', c); return c;
}
function mark(ids, st) { const l = ids.map(byId).filter(Boolean); l.forEach(t => { t.status = st; }); return save('things', ...l); }

async function remove(videoId) {
  const v = videos.find(x => x.id === videoId), gone = things.filter(t => t.videoId === videoId), ids = new Set(gone.map(t => t.id));
  const inColl = collections.filter(c => c.items.some(i => ids.has(i.id)));
  if (!confirm(`Remove ${v.name} and the ${plural(gone.length, 'thing')} found in it?${inColl.length ? ` They will also disappear from ${inColl.map(c => `"${c.name}"`).join(', ')}.` : ''} This cannot be undone. Your own video file is not touched.`)) return;
  for (const c of inColl) c.items = c.items.filter(i => !ids.has(i.id));
  things = things.filter(t => !ids.has(t.id)); videos = videos.filter(x => x !== v); ids.forEach(i => chosen.delete(i)); if (like && ids.has(like.id)) like = null;
  await write(s => { s('videos').delete(videoId); ids.forEach(i => s('things').delete(i)); inColl.forEach(c => s('collections').put(c)); });
  show('work'); renderThings();
}
async function wipe() {
  if (!confirm(`Delete all ${plural(things.length, 'thing')} and ${plural(collections.length, 'collection')} from this browser? This cannot be undone, so download the collections you want to keep first. Your own video files are not touched.`)) return;
  await write(s => ['videos', 'things', 'collections'].forEach(x => s(x).clear()));
  videos = []; things = []; collections = []; chosen.clear(); like = coll = null; for (const u of urls.values()) URL.revokeObjectURL(u); urls.clear(); show('import');
}

// ---------------------------------------------------------------- one thing
const boxStyle = (t) => { const v = vid(t), [a, b, c, d] = t.box; return `left:${a / v.w * 100}%;top:${b / v.h * 100}%;width:${(c - a) / v.w * 100}%;height:${(d - b) / v.h * 100}%`; };
function openThing(id) {
  const t = byId(id), v = vid(t); if (!t || !v) return;
  current = id; const at = order.indexOf(id), file = files.get(v.id);
  $('#dlg-prev').disabled = at <= 0; $('#dlg-next').disabled = at < 0 || at >= order.length - 1;
  $('#dlg-t').textContent = name(t);
  $('#dlg-b').innerHTML = `<div><div class="view" id="d-view"><img src="${url(t.frame)}" alt="The frame at ${timecode(t.t)}"><span class="bx" style="${boxStyle(t)}"></span></div>
      <p class="hint" style="margin-top:8px">${file ? `<button class="lnk" type="button" data-d="play">Watch this moment in the video</button>` : 'To watch this moment in the video, add the same file again. It will be recognised and not read a second time.'}</p>
      <h3 style="margin:16px 0 0;font-size:15px">Where it was seen</h3>
      <p class="hint">The tool follows a thing by its place in the picture, so it can switch from one person to another when they cross.${t.seen.length > 1 ? ' It grouped these separate appearances because they look alike to a model. Please check that they show the same thing.' : ''}</p>
      <div class="seen">${t.seen.slice(0, 60).map(s => `<figure><img src="${url(s.thumb)}" alt=""><figcaption class="tl-time">${timecode(s.t0)}${s.t1 > s.t0 ? ` to ${timecode(s.t1)}` : ''}</figcaption></figure>`).join('')}</div></div>
    <div>${t.lead && t.status === 'unchecked' ? `<p class="note" style="margin-top:0;border-color:var(--caveat)"><span class="lead">${WARN} This is an unvalidated lead.</span> The detector that suggested it is often wrong. Please look at the frame, and at the video around it, before you rely on it.</p>` : ''}
      <dl><dt>File</dt><dd>${esc(v.name)}</dd><dt>Time</dt><dd class="mono">${timecode(t.t)}</dd><dt>The tool's label</dt><dd>${esc(t.label)}</dd><dt>Score</dt><dd>${t.score.toFixed(2)} from ${esc(t.model)}. It ranks guesses and is not a probability.</dd><dt>Checked</dt><dd>${esc(plainStatus(t))}</dd>${v.sha256 ? `<dt>File's SHA-256</dt><dd class="mono" style="font-size:11.5px">${esc(v.sha256)}</dd>` : ''}</dl>
      <div class="acts"><button class="btn" type="button" data-d="confirmed" aria-pressed="${t.status === 'confirmed'}">The label is right</button><button class="btn" type="button" data-d="rejected" aria-pressed="${t.status === 'rejected'}">The label is wrong</button>${t.status !== 'unchecked' ? '<button class="lnk" type="button" data-d="unchecked">Undo the mark</button>' : ''}</div>
      <label class="fld"><span>Your own label, if you would call it something else</span><input type="text" id="d-own" maxlength="80" value="${esc(t.own)}" placeholder="${esc(t.label)}"></label>
      <label class="fld"><span>Collection</span><select id="d-to">${collOptions()}</select></label>
      <div class="acts"><button class="btn pri" type="button" data-d="add">Add to this collection</button><button class="btn" type="button" data-d="like">Find things that look like this</button></div>
      <p class="hint" id="d-msg" role="status" style="margin-top:8px"></p></div>`;
  if (!$('#dlg').open) $('#dlg').showModal();
}
function dlgAct(a) {
  const t = byId(current);
  if (['confirmed', 'rejected', 'unchecked'].includes(a)) { mark([t.id], a); openThing(t.id); $(`#dlg-b [data-d=${a}]`)?.focus(); }
  if (a === 'add') { const c = addTo($('#d-to').value, [t.id]); if (c) { $('#d-to').innerHTML = collOptions(); $('#d-msg').textContent = `It is now in "${c.name}".`; } }
  if (a === 'like') { like = t; shown = PAGE; $('#dlg').close(); work('things'); $('#main').scrollTop = 0; }
  if (a === 'play') { const v = document.createElement('video'), u = URL.createObjectURL(files.get(t.videoId)); v.controls = v.muted = true; v.src = u; v.onloadedmetadata = () => { v.currentTime = Math.max(0, t.t - 1); v.play().catch(() => { }); }; $('#d-view').replaceChildren(v); }
}

// ---------------------------------------------------------------- collections
const itemsOf = (c) => c.items.map(i => ({ ...i, t: byId(i.id) })).filter(i => i.t && vid(i.t));
function renderCollections() {
  if (!collections.includes(coll)) coll = collections[0] || null;
  $('#clist').innerHTML = collections.map(c => `<button class="cbtn" type="button" data-c="${esc(c.id)}" aria-current="${c === coll}"><b>${esc(c.name)}</b><span class="muted">${plural(c.items.length, 'thing')}</span></button>`).join('') || '<p class="hint">You have not made any yet.</p>';
  const el = $('#cview');
  if (!coll) { el.innerHTML = '<p class="headline">A collection is where you gather the things that matter, from any of your videos, in the order you want, with your own notes. Start one here, or tick pictures under "Found things" and add them.</p>'; return; }
  const items = itemsOf(coll); order = items.map(i => i.id);
  el.innerHTML = `<section class="card"><div class="cform"><label class="fld"><span>Name</span><input type="text" id="c-name" maxlength="140" value="${esc(coll.name)}"></label>
      <label class="fld"><span>What this collection is for</span><textarea id="c-about" rows="2" maxlength="4000">${esc(coll.about)}</textarea></label>
      <div class="side-acts"><button class="btn pri" type="button" data-c-act="sheet" ${items.length ? '' : 'disabled'}>Make a contact sheet</button><button class="btn" type="button" data-c-act="zip" ${items.length ? '' : 'disabled'}>Download pictures and table</button><button class="btn" type="button" data-c-act="file" ${items.length ? '' : 'disabled'}>Download the collection file</button><button class="btn" type="button" data-c-act="sort" ${items.length > 1 ? '' : 'disabled'}>Put in order of video and time</button><button class="btn ghost" type="button" data-c-act="del">Delete</button></div>
      <p class="hint" id="c-msg" role="status">The pictures and table come as a ZIP file with every picture, its source file and its time. The collection file can be opened again in Videologue on another computer.</p></div></section>
    ${items.length ? `<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(210px,1fr))">${items.map((i, k) => tile(i.t, `<div class="cap"><b>${k + 1}. ${esc(name(i.t))}</b>${status(i.t)}<span class="mono">${timecode(i.t.t)}</span><span class="f" title="${esc(vname(i.t))}">${esc(vname(i.t))}</span>
      <textarea data-note maxlength="600" aria-label="Note for picture ${k + 1}" placeholder="Write a note about this picture">${esc(i.note)}</textarea>
      <span class="mv"><button class="lnk" type="button" data-mv="-1" ${k ? '' : 'disabled'} aria-label="Move picture ${k + 1} earlier">Earlier</button><button class="lnk" type="button" data-mv="1" ${k < items.length - 1 ? '' : 'disabled'} aria-label="Move picture ${k + 1} later">Later</button><button class="lnk" type="button" data-mv="0" aria-label="Take picture ${k + 1} out of the collection">Take out</button></span></div>`)).join('')}</div>` : '<p class="headline">This collection is empty. Tick pictures under "Found things" and add them here.</p>'}`;
}
async function collAct(a) {
  const c = coll, say = (t) => { $('#c-msg').textContent = t; };
  if (a === 'sheet') return openSheet();
  if (a === 'sort') { const at = new Map(videos.map((v, i) => [v.id, i])); c.items = itemsOf(c).sort((x, y) => at.get(x.t.videoId) - at.get(y.t.videoId) || x.t.t - y.t.t).map(({ id, note }) => ({ id, note })); save('collections', c); return renderCollections(); }
  if (a === 'del') { if (!confirm(`Delete the collection "${c.name}" and its notes? The things in it stay in your catalogue. This cannot be undone.`)) return; collections = collections.filter(x => x !== c); await write(s => s('collections').delete(c.id)); return renderCollections(); }
  say('Preparing the download.');
  try { a === 'zip' ? await exportZip(c) : await exportFile(c); say('The file is ready in your downloads.'); } catch (e) { say(`The file could not be made: ${e.message}`); }
}

// ---------------------------------------------------------------- exports
function download(blob, file) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
const dataUrl = (b) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
const CAVEAT = 'Labels and boxes were suggested by a computer model and can be wrong. Something that is missing here may still appear in the videos.';

async function exportZip(c) {
  const items = itemsOf(c), out = [], rows = [['Number', 'Label', 'Label given by the tool', 'Source file', 'Time in video', 'Seconds', 'All appearances', 'Checked', 'Unvalidated detector', 'Score', 'Model', 'Box left', 'Box top', 'Box right', 'Box bottom', 'Frame width', 'Frame height', 'Source SHA-256', 'Note', 'Picture', 'Frame']];
  for (const [k, { t, note }] of items.entries()) {
    const v = vid(t), base = `${String(k + 1).padStart(3, '0')}_${safeName(name(t), 30)}_${safeName(v.name.split('/').pop(), 50)}_${timecode(t.t).replace(/[:.]/g, '-')}.jpg`;
    out.push(['pictures/' + base, new Uint8Array(await t.crop.arrayBuffer())], ['frames/' + base, new Uint8Array(await t.frame.arrayBuffer())]);
    rows.push([k + 1, name(t), t.label, v.name, timecode(t.t), +t.t.toFixed(3), t.seen.map(s => `${timecode(s.t0)} to ${timecode(s.t1)}`).join('; '), plainStatus(t), t.lead ? 'yes' : 'no', +t.score.toFixed(3), t.model, ...t.box.map(Math.round), v.w, v.h, v.sha256 || '', note, 'pictures/' + base, 'frames/' + base]);
  }
  out.push(['items.csv', csv(rows)], ['about.txt', `${c.name}\n\n${c.about ? c.about + '\n\n' : ''}Made with Videologue on ${stamp()}.\n${CAVEAT}\nTimes count from the start of each video file. They are not the date or hour when the events took place.\n`]);
  download(new Blob(zip(out), { type: 'application/zip' }), safeName(c.name) + '.zip');
}
async function exportFile(c) {
  const items = itemsOf(c), vs = new Set(items.map(i => vid(i.t)));
  const out = { format: 'videologue-collection', version: 1, made: stamp(), name: c.name, about: c.about, videos: [...vs], items: [] };
  for (const { t, note } of items) out.items.push({ note, thing: { ...t, vec: Array.from(t.vec, x => +x.toFixed(4)), crop: await dataUrl(t.crop), frame: await dataUrl(t.frame), seen: await Promise.all(t.seen.map(async s => ({ ...s, thumb: await dataUrl(s.thumb) }))) } });
  download(new Blob([JSON.stringify(out)], { type: 'application/json' }), safeName(c.name) + '.videologue');
}
// A collection file comes from someone else, so every field is checked before it is kept.
async function importFile(file) {
  msg('');
  try {
    const d = JSON.parse(await file.text()); if (d?.format !== 'videologue-collection' || d.version !== 1 || !Array.isArray(d.items) || !Array.isArray(d.videos)) throw new Error('it is not a Videologue collection');
    const str = (x, n) => typeof x === 'string' ? x.slice(0, n) : '', num = (x) => { if (typeof x !== 'number' || !isFinite(x)) throw new Error('it is damaged'); return x; };
    const pic = (x) => { const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(x); if (!m) throw new Error('one of its pictures is damaged'); return new Blob([Uint8Array.from(atob(m[1]), ch => ch.charCodeAt(0))], { type: 'image/jpeg' }); };
    const map = new Map(), newV = [], newT = [], items = [];
    for (const v of d.videos) {
      const key = str(v.key, 2000), have = videos.find(x => x.key === key);
      if (have) { map.set(v.id, have); continue; }
      const n = { id: uid(), key, name: str(v.name, 500) || 'unknown file', size: num(v.size), modified: num(v.modified), sha256: /^[0-9a-f]{64}$/.test(v.sha256) ? v.sha256 : null, w: num(v.w), h: num(v.h), dur: num(v.dur), every: num(v.every), through: num(v.through), looked: num(v.looked), skipped: num(v.skipped), stopped: !!v.stopped, error: str(v.error, 300) || null, models: [], added: Date.now(), imported: true };
      map.set(v.id, n); newV.push(n);
    }
    for (const { note, thing: t } of d.items) {
      const v = map.get(t.videoId); if (!v || !Array.isArray(t.box) || t.box.length !== 4 || !Array.isArray(t.vec) || t.vec.length !== 384 || !Array.isArray(t.seen) || !t.seen.length) throw new Error('it is damaged');
      const same = things.find(x => x.videoId === v.id && x.t === t.t && x.label === t.label && iou(x.box, t.box) > .99);
      const n = same || { id: uid(), videoId: v.id, label: str(t.label, 80), group: str(t.group, 120), lead: !!t.lead, model: str(t.model, 120), score: num(t.score), t: num(t.t), box: t.box.map(num), vec: Float32Array.from(t.vec, num), status: ['confirmed', 'rejected'].includes(t.status) ? t.status : 'unchecked', own: str(t.own, 80), crop: pic(t.crop), frame: pic(t.frame), seen: t.seen.map(s => ({ t0: num(s.t0), t1: num(s.t1), n: num(s.n), thumb: pic(s.thumb) })) };
      if (!same) newT.push(n); items.push({ id: n.id, note: str(note, 600) });
    }
    const c = { id: uid(), name: str(d.name, 140) || 'Collection', about: str(d.about, 4000), items, created: Date.now() };
    await write(s => { newV.forEach(v => s('videos').put(v)); newT.forEach(t => s('things').put(t)); s('collections').put(c); });
    videos.push(...newV); things.push(...newT); collections.push(c); coll = c;
    review({ done: [], failed: [], imported: { name: c.name, n: items.length } });
  } catch (e) { msg(`This collection file could not be opened, because ${e instanceof SyntaxError ? 'it is not a Videologue collection' : e.message}. Nothing was added.`); }
}

// Contact sheets are drawn as A4 pages at 300 dots per inch, captions included, so that a picture
// cannot be separated from its source and time.
const PW = 2480, PH = 3508, MG = 130, GAP = 44;
function wrap(x, text, w, max) {
  const lines = []; let line = '';
  for (const word of String(text).split(/(?<=[\s/_-])/)) {
    let rest = word;
    if (line && x.measureText(line + rest).width > w) { lines.push(line); line = ''; }
    while (x.measureText(rest).width > w) { let n = rest.length - 1; while (n > 1 && x.measureText(rest.slice(0, n)).width > w) n--; lines.push(rest.slice(0, n)); rest = rest.slice(n); }
    line += rest;
  }
  if (line) lines.push(line);
  if (lines.length > max) { lines.length = max; lines[max - 1] = lines[max - 1].slice(0, -2) + '…'; }
  return lines.map(l => l.trimEnd());
}
async function sheetPages(c, o, only) {
  await document.fonts.ready; await Promise.all(['400 30px "Public Sans"', '700 30px "Public Sans"', '500 30px "Red Hat Mono"'].map(f => document.fonts.load(f)));
  const items = itemsOf(c), w = (PW - 2 * MG - GAP * (o.cols - 1)) / o.cols, ih = w * (o.pic === 'frame' ? .5625 : .85), fs = Math.max(24, 40 - o.cols * 2.5), lh = fs * 1.3;
  const sans = (b, s = fs) => `${b} ${s}px "Public Sans", sans-serif`, mono = `500 ${fs}px "Red Hat Mono", monospace`;
  const mx = document.createElement('canvas').getContext('2d');
  const cells = items.map(({ t, note }, k) => {
    const L = [], put = (font, text, max, color) => { mx.font = font; for (const l of wrap(mx, text, w, max)) L.push([font, l, color]); };
    put(sans(700), `${k + 1}. ${name(t)}`, 2, '#0f1720'); put(mono, timecode(t.t), 1, '#0f1720'); put(sans(400), vname(t), 3, '#4b5563');
    if (t.status !== 'unchecked' || t.lead) put(sans(700, fs * .88), plainStatus(t), 2, t.status === 'confirmed' ? '#0a7b5e' : '#9a5200');
    if (o.notes && note) put(sans(400), note, 5, '#0f1720');
    return { t, L, h: ih + 14 + L.length * lh };
  });
  const head = (x, n) => { let y = MG; if (!n) { x.fillStyle = '#0f1720'; x.font = sans(800, 72); for (const l of wrap(x, o.title, PW - 2 * MG, 2)) { y += 76; x.fillText(l, MG, y); } x.font = sans(400, 34); x.fillStyle = '#4b5563'; for (const l of c.about ? wrap(x, c.about.replace(/\s+/g, ' '), PW - 2 * MG, 4) : []) { y += 46; x.fillText(l, MG, y + 14); } y += 60; } return y; };
  // Lay the rows out over pages first, so each page can print "page 2 of 5".
  const rows = [], pages = [[]]; for (let i = 0; i < cells.length; i += o.cols) rows.push(cells.slice(i, i + o.cols));
  let y = head(mx, 0);
  for (const r of rows) { const h = Math.max(...r.map(q => q.h)); if (y + h > PH - MG - 110 && pages.at(-1).length) { pages.push([]); y = head(mx, 1); } pages.at(-1).push([y, r]); y += h + GAP; }
  const out = [];
  for (const [n, page] of pages.entries()) {
    if (only && n) break;
    const cv = document.createElement('canvas'); cv.width = PW; cv.height = PH; const x = cv.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, PW, PH); x.imageSmoothingQuality = 'high'; head(x, n);
    for (const [top, r] of page) for (const [j, q] of r.entries()) {
      const X = MG + j * (w + GAP), b = await createImageBitmap(o.pic === 'frame' ? q.t.frame : q.t.crop), s = Math.min(w / b.width, ih / b.height), bw = b.width * s, bh = b.height * s, bx = X + (w - bw) / 2, by = top + (ih - bh) / 2;
      x.fillStyle = '#f4f5f7'; x.fillRect(X, top, w, ih); x.drawImage(b, bx, by, bw, bh); b.close();
      if (o.pic === 'frame') { const v = vid(q.t), [a, e, f, g] = q.t.box, R = [bx + a / v.w * bw, by + e / v.h * bh, (f - a) / v.w * bw, (g - e) / v.h * bh]; x.lineWidth = 9; x.strokeStyle = '#0f1720'; x.strokeRect(...R); x.lineWidth = 5; x.strokeStyle = '#ffe26a'; x.strokeRect(...R); }
      let ty = top + ih + 14; for (const [font, l, col] of q.L) { ty += lh; x.font = font; x.fillStyle = col; x.fillText(l, X, ty - lh * .25); }
    }
    x.fillStyle = '#cdd3db'; x.fillRect(MG, PH - MG - 78, PW - 2 * MG, 3); x.font = sans(400, 28); x.fillStyle = '#4b5563';
    x.fillText(`Videologue, ${stamp()}. ${CAVEAT}`, MG, PH - MG - 32); x.fillText(`Times count from the start of each file. Page ${n + 1} of ${pages.length}.`, MG, PH - MG + 8);
    out.push(cv);
  }
  return { out, total: pages.length };
}
const sheetOpts = () => { const f = $('#sheet-f').elements; return { title: f.title.value.trim() || coll.name, pic: f.pic.value, cols: +f.cols.value, notes: f.notes.checked }; };
let drawing = 0;
async function previewSheet() {
  const me = ++drawing, { out: [p], total } = await sheetPages(coll, sheetOpts(), true); if (me !== drawing) return;
  const c = $('#sheet-prev').getContext('2d'); c.imageSmoothingQuality = 'high'; c.drawImage(p, 0, 0, 1240, 1754);
  $('#sheet-n').textContent = `${plural(itemsOf(coll).length, 'picture')} on ${plural(total, 'A4 page')}. ${total > 1 ? 'You are looking at the first page.' : ''}`;
}
function openSheet() { $('#sheet-f').elements.title.value = coll.name; $('#sheet-msg').textContent = ''; $('#sheet').showModal(); previewSheet(); }
async function sheetPng() {
  const o = sheetOpts(), { out } = await sheetPages(coll, o), png = (c) => new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('the page is too large for this browser')), 'image/png'));
  if (out.length === 1) return download(await png(out[0]), safeName(o.title) + '.png');
  const f = []; for (const [i, c] of out.entries()) f.push([`${safeName(o.title)}-page-${String(i + 1).padStart(2, '0')}.png`, new Uint8Array(await (await png(c)).arrayBuffer())]);
  download(new Blob(zip(f), { type: 'application/zip' }), safeName(o.title) + '-contact-sheet.zip');
}
async function sheetHtml() {
  const o = sheetOpts(), figs = [];
  for (const [k, { t, note }] of itemsOf(coll).entries()) figs.push(`<figure><div class="p"><div class="i"><img src="${await dataUrl(o.pic === 'frame' ? t.frame : t.crop)}" alt="">${o.pic === 'frame' ? `<span style="${boxStyle(t)}"></span>` : ''}</div></div><figcaption><b>${k + 1}. ${esc(name(t))}</b><code>${timecode(t.t)}</code>${esc(vname(t))}${t.status !== 'unchecked' || t.lead ? `<em>${esc(plainStatus(t))}</em>` : ''}${o.notes && note ? `<p>${esc(note)}</p>` : ''}</figcaption></figure>`);
  download(new Blob([`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(o.title)}</title><style>@page{size:A4;margin:12mm}body{font:12px/1.4 system-ui,sans-serif;color:#0f1720;margin:24px auto;max-width:1100px;padding:0 16px}h1{font-size:26px;margin:0 0 6px}.g{display:grid;grid-template-columns:repeat(${o.cols},minmax(0,1fr));gap:14px;margin-top:18px}figure{margin:0;break-inside:avoid}.p{background:#f4f5f7;aspect-ratio:${o.pic === 'frame' ? '16/9' : '1/.85'};display:grid;place-items:center;overflow:hidden}.i{position:relative;max-height:100%}img{display:block;max-width:100%;max-height:${o.pic === 'frame' ? '100%' : `${Math.round(900 / o.cols * .85)}px`}}.i span{position:absolute;border:2px solid #ffe26a;outline:1px solid #0f1720}figcaption{margin-top:5px;overflow-wrap:anywhere;color:#4b5563}figcaption b,figcaption code,figcaption em{display:block;color:#0f1720}figcaption em{font-style:normal;font-weight:700;color:#9a5200}figcaption p{margin:3px 0 0;color:#0f1720}footer{margin-top:22px;border-top:1px solid #cdd3db;padding-top:8px;color:#4b5563}@media print{body{margin:0;padding:0;max-width:none}*{print-color-adjust:exact;-webkit-print-color-adjust:exact}}</style></head><body><h1>${esc(o.title)}</h1>${coll.about ? `<p>${esc(coll.about)}</p>` : ''}<div class="g">${figs.join('')}</div><footer>Made with Videologue on ${stamp()}. ${CAVEAT} Times count from the start of each file.</footer></body></html>`], { type: 'text/html' }), safeName(o.title) + '-contact-sheet.html');
}

// ---------------------------------------------------------------- wiring
async function dropped(dt) {
  const entries = [...dt.items].map(i => i.webkitGetAsEntry?.()).filter(Boolean), out = [];
  if (!entries.length) return [...dt.files];
  const walk = async (en, path) => {
    if (en.isFile) out.push(await new Promise((r, j) => en.file(f => { if (path) Object.defineProperty(f, 'webkitRelativePath', { value: path + f.name }); r(f); }, j)));
    else { const rd = en.createReader(); let b; do { b = await new Promise((r, j) => rd.readEntries(r, j)); for (const c of b) await walk(c, path + en.name + '/'); } while (b.length); }
  };
  for (const en of entries) await walk(en, '');
  return out;
}
const on = (s, ev, fn) => $(s).addEventListener(ev, fn);
const hit = (e, sel) => e.target.closest(sel), idOf = (e) => hit(e, '[data-id]')?.dataset.id;

$('#look-groups').innerHTML = Object.entries({ ...GROUPS, other: ['Everything else', ''] }).map(([k, [title, l]]) => `<label class="pick"><input type="checkbox" value="${k}" ${['people', 'vehicles', 'street', 'carried'].includes(k) ? 'checked' : ''}><strong>${title}</strong>${k === 'people' ? '' : `<span class="hint">${k === 'other' ? 'Adds furniture, food, sports equipment, clothing and some 200 other everyday things, which usually makes for a very long list.' : `For example ${{ vehicles: 'cars, pickup trucks, heavy trucks, ambulances, helicopters and boats', street: 'flags, traffic signs, tents, barrels and surveillance cameras', carried: 'helmets, masks, backpacks, phones, cameras, megaphones and knives', animals: 'dogs, horses, donkeys and camels' }[k]}.`}</span>`}</label>`).join('');
on('#look', 'submit', e => e.preventDefault());
on('#look', 'input', () => { const f = $('#look').elements; $('#o-min').textContent = (+f.min.value).toFixed(2); $('#o-same').textContent = (+f.same.value).toFixed(2); $('#phrases-f').hidden = !f.described.checked; });
on('#brand', 'click', () => { if (!busy) show('import'); });
on('#pick', 'click', () => $('#file').click()); on('#pick-dir', 'click', () => $('#dir').click()); on('#hdr-add', 'click', () => show('import'));
for (const i of ['#file', '#dir']) on(i, 'change', e => { ingest(e.target.files); e.target.value = ''; });
on('#stop', 'click', () => { stopAsked = true; $('#stop').disabled = true; });
on('#import-btn', 'click', () => $('#import-file').click());
on('#import-file', 'change', e => { if (e.target.files[0]) importFile(e.target.files[0]); e.target.value = ''; });
for (const b of $$('#views button')) b.addEventListener('click', () => { like = null; work(b.dataset.view); });
for (const s of ['#f-video', '#f-status', '#f-sort']) on(s, 'change', () => { shown = PAGE; like = s === '#f-sort' ? null : like; renderThings(); });
on('#f-labels', 'change', e => { const l = e.target.value, focus = l; e.target.checked ? hidden.delete(l) : hidden.add(l); renderThings(); $$('#f-labels input').find(i => i.value === focus)?.focus(); });
on('#f-all', 'click', () => { hidden.clear(); renderThings(); }); on('#f-none', 'click', () => { things.forEach(t => hidden.add(name(t))); renderThings(); });
on('#t-more', 'click', () => { shown += PAGE; renderThings(); });
on('#vids', 'click', e => { const b = hit(e, '[data-rm]'); if (b) remove(b.dataset.rm); }); on('#wipe', 'click', wipe);
on('#t-grid', 'click', e => { if (hit(e, '[data-open]')) openThing(idOf(e)); });
on('#t-grid', 'change', e => { const id = idOf(e); e.target.checked ? chosen.add(id) : chosen.delete(id); hit(e, '.tile').classList.toggle('sel', e.target.checked); renderPicked(); });
on('#picked', 'click', async e => {
  const a = hit(e, '[data-act]')?.dataset.act, ids = order.filter(i => chosen.has(i)).concat([...chosen].filter(i => !order.includes(i))); if (!a) return;
  if (a === 'add') { const c = addTo($('#p-to').value, ids); if (!c) return; chosen.clear(); renderThings(); $('#picked').insertAdjacentHTML('afterbegin', `<b role="status">Added to "${esc(c.name)}".</b>`); return; }
  if (a === 'all') order.forEach(i => chosen.add(i)); else { if (a !== 'none') await mark(ids, a); chosen.clear(); }
  renderThings();
});
on('#dlg-b', 'click', e => { const a = hit(e, '[data-d]')?.dataset.d; if (a) dlgAct(a); });
on('#dlg-b', 'change', e => { if (e.target.id === 'd-own') { const t = byId(current); t.own = e.target.value.trim(); $('#dlg-t').textContent = name(t); save('things', t); } });
on('#dlg-prev', 'click', () => openThing(order[order.indexOf(current) - 1])); on('#dlg-next', 'click', () => openThing(order[order.indexOf(current) + 1]));
on('#dlg', 'close', () => { $('#dlg-b').innerHTML = ''; if (!$('#scr-work').hidden) { view === 'things' ? renderThings() : renderCollections(); $(`[data-id="${current}"] [data-open]`)?.focus({ preventScroll: true }); } });
for (const b of $$('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());
on('#c-new', 'click', () => { if (addTo('new', [])) renderCollections(); });
on('#clist', 'click', e => { const b = hit(e, '[data-c]'); if (b) { coll = collections.find(c => c.id === b.dataset.c); renderCollections(); } });
on('#cview', 'click', e => {
  const a = hit(e, '[data-c-act]')?.dataset.cAct; if (a) return collAct(a);
  if (hit(e, '[data-open]')) return openThing(idOf(e));
  const m = hit(e, '[data-mv]')?.dataset.mv; if (m == null) return;
  const i = coll.items.findIndex(x => x.id === idOf(e)), [x] = coll.items.splice(i, 1); if (m !== '0') coll.items.splice(i + +m, 0, x);
  save('collections', coll); renderCollections(); $(`#cview [data-id="${x.id}"] [data-mv="${m}"]`)?.focus();
});
on('#cview', 'change', e => {
  const v = e.target.value; if (e.target.id === 'c-name') coll.name = v.trim() || coll.name; else if (e.target.id === 'c-about') coll.about = v; else if (e.target.matches('[data-note]')) coll.items.find(x => x.id === idOf(e)).note = v; else return;
  save('collections', coll); if (e.target.id === 'c-name') $('#clist [aria-current=true] b').textContent = coll.name;
});
on('#sheet-f', 'input', previewSheet);
const sheetGo = async (fn) => { const m = $('#sheet-msg'); m.textContent = 'Preparing the contact sheet.'; try { await fn(); m.textContent = 'The contact sheet is ready in your downloads.'; } catch (e) { m.textContent = `The contact sheet could not be made: ${e.message}`; } };
on('#sheet-f', 'submit', e => { e.preventDefault(); sheetGo(sheetPng); }); on('#sheet-html', 'click', () => sheetGo(sheetHtml));
let depth = 0; const over = (v) => { depth = v; document.body.classList.toggle('dragging', v > 0); };
addEventListener('dragenter', e => { if (e.dataTransfer.types.includes('Files')) over(depth + 1); }); addEventListener('dragleave', () => over(Math.max(0, depth - 1)));
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', async e => { e.preventDefault(); over(0); if (!$$('dialog').some(d => d.open)) ingest(await dropped(e.dataTransfer)); });
addEventListener('beforeunload', e => { if (busy) e.preventDefault(); });

await load(); await pickDevice(); show('import');
