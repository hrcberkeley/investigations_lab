const $ = s => document.querySelector(s);

const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/build';
const MAMMOTH = 'https://cdn.jsdelivr.net/npm/mammoth@1.12.1/mammoth.browser.min.js';
const HISTORY_KEY = 'hrc_translate_history';
const HISTORY_ON_KEY = 'hrc_translate_history_on';

const MODELS = {
  nllb: { label: 'NLLB-200', defaults: { src: 'fra_Latn', tgt: 'eng_Latn' } },
  gemma: { label: 'TranslateGemma 4B', defaults: { src: 'fr_FR', tgt: 'en' } },
};

// ponytail: rough split. NLLB codes outside this set had well under a million
// training sentence pairs in the NLLB paper; Gemma codes in GEMMA_LOW scored lowest
// in its report. A per-language quality score would be the upgrade.
const NLLB_HIGH = new Set('arb_Arab bul_Cyrl cat_Latn ces_Latn dan_Latn deu_Latn ell_Grek eng_Latn est_Latn fin_Latn fra_Latn heb_Hebr hin_Deva hrv_Latn hun_Latn ind_Latn ita_Latn jpn_Jpan kor_Hang lit_Latn lvs_Latn nld_Latn nob_Latn pes_Arab pol_Latn por_Latn ron_Latn rus_Cyrl slk_Latn slv_Latn spa_Latn srp_Cyrl swe_Latn tur_Latn ukr_Cyrl vie_Latn zho_Hans zho_Hant zsm_Latn'.split(' '));
const GEMMA_LOW = new Set('sw_KE sw_TZ zu_ZA kn_IN ml_IN mr_IN pa_IN gu_IN te_IN ta_IN ur_PK fil_PH is_IS'.split(' '));
const isLow = (model, code) => model === 'nllb' ? !NLLB_HIGH.has(code) : GEMMA_LOW.has(code);

// Written for this tool; not real testimony.
const SAMPLES = {
  fr: { name: 'Sample: French witness account', nllb: 'fra_Latn', gemma: 'fr_FR',
    text: "Les soldats sont arrivés au village peu avant minuit. Ils ont fouillé plusieurs maisons et emmené deux hommes vers le camp militaire. Les familles n'ont reçu aucune nouvelle depuis." },
  sw: { name: 'Sample: Swahili displacement report', nllb: 'swh_Latn', gemma: 'sw_KE',
    text: 'Familia nyingi ziliondoka kijijini baada ya mapigano ya wiki iliyopita. Hawakuweza kubeba chakula wala mifugo yao.' },
};

const SCRIPTS = [
  ['Arabic', /[؀-ۿ]/g, 'arb_Arab', 'ar_SA'], ['Cyrillic', /[Ѐ-ӿ]/g, 'rus_Cyrl', 'ru_RU'],
  ['Chinese', /[一-鿿]/g, 'zho_Hans', 'zh_TW'], ['Devanagari', /[ऀ-ॿ]/g, 'hin_Deva', 'hi_IN'],
  ['Bengali', /[ঀ-৿]/g, 'ben_Beng', 'bn_IN'], ['Thai', /[฀-๿]/g, 'tha_Thai', 'th_TH'],
  ['Korean', /[가-힯ᄀ-ᇿ]/g, 'kor_Hang', 'ko_KR'], ['Japanese', /[぀-ヿ]/g, 'jpn_Jpan', 'ja_JP'],
  ['Greek', /[Ͱ-Ͽ]/g, 'ell_Grek', 'el_GR'], ['Hebrew', /[֐-׿]/g, 'heb_Hebr', 'he_IL'],
  ['Tamil', /[஀-௿]/g, 'tam_Taml', 'ta_IN'], ['Telugu', /[ఀ-౿]/g, 'tel_Telu', 'te_IN'],
  ['Georgian', /[Ⴀ-ჿ]/g, 'kat_Geor', null], ['Armenian', /[԰-֏]/g, 'hye_Armn', null],
  ['Ethiopic', /[ሀ-፿]/g, 'amh_Ethi', null], ['Latin', /[a-zA-ZÀ-ɏ]/g, null, null],
];
function detectScript(text) {
  const s = text.slice(0, 1000);
  let best = null, max = 0;
  for (const row of SCRIPTS) { const n = (s.match(row[1]) || []).length; if (n > max) { max = n; best = row; } }
  return best;
}

/* ─── State ─── */
const hasGPU = 'gpu' in navigator;
let model = localStorage.getItem('hrc_model') === 'gemma' && hasGPU ? 'gemma' : 'nllb';
let langSets = {};
let doc = null;            // { text, name, pages? }
let worker = null, loadState = 'idle', loadedModel = null, loadPct = 0, loadTotal = 0, loadErr = '';
let busy = false, abortId = null, translatedFrom = '';

const status = msg => { $('#status').textContent = msg; };
const fmt = n => n.toLocaleString('en-US');
const mb = b => `${fmt(Math.round(b / 1e6))} MB`;
const langName = (m, c) => langSets[m]?.[c] || c;

/* ─── Screens ─── */
function show(name) {
  for (const s of ['in', 'check', 'work']) $(`#scr-${s}`).hidden = s !== name;
  $('#nav').hidden = !doc;
  for (const b of $('#nav').querySelectorAll('button')) {
    b.classList.toggle('on', b.dataset.go === name);
    b.disabled = b.dataset.go === 'work' && !translatedFrom && !busy;
  }
  if (name === 'check') renderCheck();
  if (name === 'work') renderWork();
}
$('#nav').addEventListener('click', e => { const b = e.target.closest('button'); if (b) show(b.dataset.go); });
$('#brand').addEventListener('click', () => show('in'));

/* ─── 1. Bring in ─── */
const pasteEl = $('#pasteText');
pasteEl.addEventListener('input', () => { $('#goCheck').disabled = !pasteEl.value.trim(); });
$('#goCheck').addEventListener('click', () => useText(pasteEl.value.trim(), 'Pasted text'));
$('#pick').addEventListener('click', () => $('#file').click());
$('#file').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) readFile(f); });
for (const b of document.querySelectorAll('[data-sample]')) b.addEventListener('click', () => {
  const s = SAMPLES[b.dataset.sample];
  setLangs(s[model], MODELS[model].defaults.tgt);
  useText(s.text, s.name);
});

let dragDepth = 0;
addEventListener('dragenter', e => { if (e.dataTransfer?.types.includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => {
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
  const f = e.dataTransfer?.files[0]; if (f) readFile(f);
});

function impError(msg) { const el = $('#impMsg'); el.textContent = msg; el.hidden = !msg; }

function useText(text, name, extra = {}) {
  impError('');
  doc = { text, name, ...extra };
  translatedFrom = '';
  $('#inputText').value = text;
  $('#outputText').value = '';
  $('#dsName').textContent = name;
  const sc = detectScript(text);
  const code = sc && sc[model === 'nllb' ? 2 : 3];
  if (code) setLangs(code, $('#tgtLang').value === code ? MODELS[model].defaults.tgt : $('#tgtLang').value);
  doc.script = sc?.[0] || 'unknown';
  doc.scriptCode = code;
  startLoad();
  show('check');
}

async function readFile(file) {
  const n = file.name.toLowerCase();
  const isPdf = n.endsWith('.pdf') || file.type === 'application/pdf';
  const isDocx = n.endsWith('.docx') || file.type.includes('wordprocessingml');
  if (!isPdf && !isDocx) return impError(`${file.name} is not a PDF or a .docx Word document, so it cannot be read here. Copy its text into the box below instead.`);
  impError(''); status(`Reading ${file.name}`);
  try {
    const r = isPdf ? await extractPdf(file) : { text: await extractDocx(file) };
    status('');
    if (!r.text) return impError(isPdf
      ? `${file.name} has no text layer, which usually means it is a scan. This tool cannot read images of text; run it through OCR first.`
      : `${file.name} contains no text.`);
    useText(r.text, file.name, { pages: r.pages, kind: isPdf ? 'PDF' : 'Word document' });
  } catch (err) {
    console.error(err); status('');
    impError(`${file.name} could not be read: ${err.message}`);
  }
}

// A gap much larger than the page's own smallest line gap is a paragraph break;
// anything else is a wrapped line. Multi-column layouts are not reconstructed.
function pdfLinesToText(items) {
  const lines = [];
  let cur = null;
  for (const item of items) {
    if (!cur) cur = { str: '', y: item.transform[5], height: 0 };
    cur.height = Math.max(cur.height, item.height || 0);
    cur.str += item.str;
    if (item.hasEOL) { lines.push(cur); cur = null; } else cur.str += ' ';
  }
  if (cur && cur.str.trim()) lines.push(cur);
  const gaps = [];
  for (let i = 1; i < lines.length; i++) { const g = lines[i - 1].y - lines[i].y; if (g > 0) gaps.push(g); }
  const normalGap = gaps.length ? Math.min(...gaps) : (lines[0]?.height || 12);
  let text = '', prevY = null;
  for (const line of lines) {
    const str = line.str.trim();
    if (!str) continue;
    if (prevY !== null) text += prevY - line.y > normalGap * 1.5 ? '\n\n' : '\n';
    text += str;
    prevY = line.y;
  }
  return text.trim();
}

async function extractPdf(file) {
  const pdfjs = await import(`${PDFJS}/pdf.min.mjs`);
  pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS}/pdf.worker.min.mjs`;
  const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) pages.push(pdfLinesToText((await (await pdf.getPage(i)).getTextContent()).items));
  return { text: pages.filter(Boolean).join('\n\n').trim(), pages: pdf.numPages };
}

let mammothP;
async function extractDocx(file) {
  mammothP ||= new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = MAMMOTH; s.onload = () => ok(window.mammoth); s.onerror = () => fail(new Error('the Word reader did not download'));
    document.head.append(s);
  });
  const { value } = await (await mammothP).extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return value.trim();
}

/* ─── 2. Check ─── */
const srcSel = $('#srcLang'), tgtSel = $('#tgtLang');

function fillSelects() {
  const opts = Object.entries(langSets[model]).sort(([, a], [, b]) => a.localeCompare(b))
    .map(([c, n]) => `<option value="${c}">${n}</option>`).join('');
  srcSel.innerHTML = tgtSel.innerHTML = opts;
}
function setLangs(src, tgt) {
  if (src && langSets[model]?.[src]) srcSel.value = src;
  if (tgt && langSets[model]?.[tgt]) tgtSel.value = tgt;
  renderLowNote();
}
srcSel.addEventListener('change', () => { renderLowNote(); renderCheck(); });
tgtSel.addEventListener('change', renderLowNote);
$('#swapBtn').addEventListener('click', () => setLangs(tgtSel.value, srcSel.value));

function renderLowNote() {
  const low = [srcSel.value, tgtSel.value].filter(c => isLow(model, c)).map(c => langName(model, c));
  const text = low.length ? `Machine translation for ${low.join(' and ')} is often unreliable; check important passages with a speaker.` : '';
  for (const id of ['#lowNote', '#lowNote2']) { $(id).textContent = text; $(id).hidden = !text; }
}

for (const r of document.querySelectorAll('input[name=model]')) r.addEventListener('change', () => switchModel(r.value));
if (!hasGPU) {
  const r = $('input[value=gemma]'); r.disabled = true;
  $('#mode-gemma').classList.add('off');
  $('#mode-gemma').title = 'This browser does not offer WebGPU, which TranslateGemma needs.';
}
function syncModelRadios() {
  for (const r of document.querySelectorAll('input[name=model]')) { r.checked = r.value === model; r.closest('.mode').classList.toggle('on', r.checked); }
}

function switchModel(m) {
  if (m === model || busy) return syncModelRadios();
  // Keep the chosen languages when the other model has a language with the same name.
  const byName = (code) => Object.entries(langSets[m]).find(([, n]) => n === langName(model, code))?.[0];
  const src = byName(srcSel.value) || MODELS[m].defaults.src, tgt = byName(tgtSel.value) || MODELS[m].defaults.tgt;
  model = m;
  localStorage.setItem('hrc_model', m);
  fillSelects(); setLangs(src, tgt); syncModelRadios();
  translatedFrom = '';
  startLoad(); renderCheck();
}

function ck(cls, html) { return `<li class="ck ${cls}"><span class="ic" aria-hidden="true">${cls === 'ok' ? '✓' : cls === 'warn' ? '!' : '×'}</span><span>${html}</span></li>`; }
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function renderCheck() {
  if (!doc) return;
  const t = doc.text;
  const words = (t.match(/\S+/g) || []).length;
  const paras = t.split(/\n[ \t]*\n+/).filter(p => p.trim()).length;
  $('#ckTitle').textContent = doc.name;
  const items = [];
  items.push(ck('ok', `${doc.kind ? `The ${doc.kind}${doc.pages ? ` has ${fmt(doc.pages)} page${doc.pages > 1 ? 's' : ''} and` : ''} gave` : 'The text has'} ${fmt(t.length)} characters, about ${fmt(words)} words in ${fmt(paras)} paragraph${paras > 1 ? 's' : ''}.`));
  if (doc.scriptCode) items.push(ck(srcSel.value === doc.scriptCode ? 'ok' : 'warn',
    `The text is mostly in ${doc.script} script, so the source was set to ${esc(langName(model, doc.scriptCode))}. Other languages use the same script, so change it below if that is wrong.`));
  else items.push(ck('warn', `The text is mostly in ${doc.script} script, which many languages share, so the tool cannot tell which one it is. The source is set to ${esc(langName(model, srcSel.value))}; change it below if that is wrong.`));
  if (words > 5000) items.push(ck('warn', `Long texts translate slowly in a browser; expect several minutes for ${fmt(words)} words.`));
  const name = MODELS[model].label;
  if (loadState === 'ready') items.push(ck('ok', `${name} is loaded and ready.`));
  else if (loadState === 'error') items.push(ck('bad', `${name} could not be loaded: ${esc(loadErr)}`));
  else items.push(ck('warn', loadTotal
    ? `${name} is downloading from Hugging Face, ${loadPct}% of ${mb(loadTotal)}. It is kept in this browser for next time.`
    : `${name} is loading. The first time, it downloads from Hugging Face.`));
  $('#checks').innerHTML = items.join('');
  $('#preview').textContent = t;
  $('#translateBtn').disabled = loadState !== 'ready' || busy;
  $('#translateBtn').title = loadState === 'ready' ? '' : 'The model is still loading.';
}

/* ─── Worker ─── */
function startLoad() {
  if (loadedModel === model && loadState === 'ready') return;
  if (!worker) { worker = new Worker('worker.js', { type: 'module' }); worker.onmessage = onWorker; }
  loadState = 'loading'; loadPct = 0; loadTotal = 0;
  worker.postMessage({ type: 'load', data: { model } });
  status(`Loading ${MODELS[model].label}`);
}

let lastRender = 0;
function onWorker({ data: msg }) {
  switch (msg.status) {
    case 'progress': {
      loadTotal = msg.data.total; loadPct = Math.floor(msg.data.loaded / msg.data.total * 100);
      status(`Downloading ${MODELS[model].label}, ${loadPct}%`);
      if (Date.now() - lastRender > 500) { lastRender = Date.now(); renderCheck(); }
      break;
    }
    case 'ready':
      loadState = 'ready'; loadedModel = model; status(`${MODELS[model].label} is ready`); renderCheck(); break;
    case 'chunk_progress': {
      const { current, total } = msg.data;
      $('#progFill').style.width = `${(current - 1) / total * 100}%`;
      $('#progText').textContent = `Translating part ${current} of ${total}.`;
      break;
    }
    case 'partial': {
      const o = $('#outputText'); o.value += msg.data; o.scrollTop = o.scrollHeight; break;
    }
    case 'chunk_error':
      console.warn('Part could not be translated', msg.data); break;
    case 'complete':
      done('The translation is finished.'); saveHistory(); break;
    case 'aborted':
      done('Stopped. The translation below is incomplete.'); break;
    case 'error':
      if (busy) done(`The translation failed: ${msg.data}`);
      else { loadState = 'error'; loadErr = msg.data; status(''); renderCheck(); }
      break;
  }
}

/* ─── 3. Translate ─── */
function translate() {
  const text = $('#inputText').value.trim();
  if (!text || busy || loadState !== 'ready') return;
  busy = true; abortId = Date.now(); translatedFrom = text;
  $('#outputText').value = '';
  $('#progFill').style.width = '0%';
  $('#progText').textContent = 'Starting.';
  status('Translating');
  show('work');
  worker.postMessage({ type: 'translate', abortId, data: { text, src_lang: srcSel.value, tgt_lang: tgtSel.value, model } });
}
function done(msg) {
  busy = false;
  $('#outputText').value = $('#outputText').value.trim();
  $('#progFill').style.width = '100%';
  $('#progText').textContent = msg;
  status('');
  renderWork();
}
$('#translateBtn').addEventListener('click', translate);
$('#againBtn').addEventListener('click', translate);
$('#changeBtn').addEventListener('click', () => show('check'));
$('#stopBtn').addEventListener('click', () => worker.postMessage({ type: 'abort' }));
$('#copyBtn').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#outputText').value); status('The translation was copied.'); }
  catch { status('Copying was blocked by the browser; select the text and copy it by hand.'); }
});
$('#inputText').addEventListener('input', renderWork);
document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && doc) { e.preventDefault(); translate(); }
});

function renderWork() {
  const src = langName(model, srcSel.value), tgt = langName(model, tgtSel.value);
  $('#pairText').textContent = `From ${src} to ${tgt}, with ${MODELS[model].label}.`;
  const out = $('#outputText').value, inp = $('#inputText').value;
  const words = s => (s.match(/\S+/g) || []).length;
  $('#srcSub').textContent = `${src}, ${fmt(words(inp))} words. You can edit it and translate again.`;
  $('#outSub').textContent = out ? `${tgt}, ${fmt(words(out))} words.` : tgt;
  $('#headline').innerHTML = busy
    ? `Translating <b>${fmt(words(translatedFrom))}</b> words from ${esc(src)} into ${esc(tgt)}.`
    : out ? `<b>${fmt(words(translatedFrom))}</b> words of ${esc(src)} became <b>${fmt(words(out))}</b> words of ${esc(tgt)}. Read both side by side, and look for sentences that are missing or shorter than the source.`
    : 'Nothing has been translated yet.';
  $('#stopBtn').hidden = !busy;
  $('#againBtn').hidden = busy;
  $('#againBtn').disabled = loadState !== 'ready' || inp.trim() === translatedFrom;
  $('#copyBtn').disabled = busy || !out;
  renderHistory();
}

/* ─── History: off unless the user turns it on ─── */
const histOn = () => localStorage.getItem(HISTORY_ON_KEY) === '1';
function getHistory() { try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) || []; } catch { return []; } }
function clearHistory() { localStorage.removeItem(HISTORY_KEY); renderHistory(); }
function saveHistory() {
  if (!histOn()) return;
  const src = translatedFrom, tgt = $('#outputText').value.trim();
  if (!src || !tgt) return;
  const h = getHistory();
  h.unshift({ ts: Date.now(), sl: srcSel.value, tl: tgtSel.value, src, tgt, model });
  h.length = Math.min(h.length, 50);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(h));
  renderHistory();
}
$('#histOn').addEventListener('change', e => {
  if (e.target.checked) { localStorage.setItem(HISTORY_ON_KEY, '1'); if (!busy) saveHistory(); }
  else { localStorage.removeItem(HISTORY_ON_KEY); clearHistory(); }
  renderHistory();
});
$('#histClear').addEventListener('click', clearHistory);

function renderHistory() {
  const h = getHistory(), on = histOn();
  $('#histOn').checked = on;
  $('#histCnt').textContent = on ? `${h.length} saved` : (h.length ? `off, ${h.length} saved earlier` : 'off');
  $('#histClear').hidden = !h.length;
  $('#histList').innerHTML = h.map((it, i) => `<button type="button" data-i="${i}">
    <span>${esc(langName(it.model || 'nllb', it.sl))} to ${esc(langName(it.model || 'nllb', it.tl))}, ${new Date(it.ts).toLocaleString()}</span>
    <span class="t">${esc(it.src.slice(0, 120))}</span></button>`).join('');
}
$('#histList').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || busy) return;
  const it = getHistory()[+b.dataset.i];
  if ((it.model || 'nllb') !== model && (it.model !== 'gemma' || hasGPU)) switchModel(it.model || 'nllb');
  doc = { text: it.src, name: 'From history', script: detectScript(it.src)?.[0] || 'unknown' };
  setLangs(it.sl, it.tl);
  translatedFrom = it.src;
  $('#inputText').value = it.src; $('#outputText').value = it.tgt;
  $('#dsName').textContent = doc.name;
  show('work');
});

/* ─── Start ─── */
(async () => {
  const [a, b] = await Promise.all(['./languages.json', './gemma-languages.json'].map(u => fetch(u).then(r => r.json())));
  langSets = { nllb: a, gemma: b };
  fillSelects();
  setLangs(MODELS[model].defaults.src, MODELS[model].defaults.tgt);
  syncModelRadios();
  renderHistory();
  show('in');
})();
