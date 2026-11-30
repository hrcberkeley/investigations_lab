/* ========== PANORAMA STITCHING: PANEL ==========
   1. The investigator ticks photos in left-to-right order; stitch-worker.js finds matching points
      between neighbours.
   2. Each pair is listed with its points and fit. A pair can be edited by hand: click a feature in
      the left photo, then the same feature in the right one. Pairs with too little detail
      (sky, haze) need at least four such points before the panorama can be built.
   3. The worker projects the photos; the preview, fit and warnings are shown before anything is
      added, and a record of how the panorama was made can be downloaded. */
/* global StitchCore */
(function () {
  const MAX_PHOTOS = 6;
  const MIN_BY_HAND = 4;
  const MAX_OUTPUT_PIXELS = 16000000; // also keeps the canvas inside Safari's limits
  const OPENCV = { file: 'assets/vendor/opencv/opencv.js', version: '4.10.0', sha256: 'e9aa95159522347410aba2321a72b19a71764de737b29030a341439ab60ea724' };
  const $ = (id) => document.getElementById(id);
  let order = [];
  let worker = null;
  let layers = [];
  let pairs = []; // [{ matches, auto: {pa, pb}, hand: {pa, pb} }]
  let editing = -1;
  let pending = null; // left-photo click waiting for its partner
  let result = null;

  // The protractor and other non-photo layers have no data: URL.
  const stitchable = () => imageLayers.filter((layer) => layer.image && layer.image.src.startsWith('data:'));
  const size = (layer) => ({ w: layer.image.naturalWidth, h: layer.image.naturalHeight });
  const count = (pts) => pts.pa.length / 2;
  const pointsOf = (p) => ({ pa: [...p.auto.pa, ...p.hand.pa], pb: [...p.auto.pb, ...p.hand.pb] });
  const pairReady = (p) => count(pointsOf(p)) >= StitchCore.MANY || count(p.hand) >= MIN_BY_HAND;

  function setStatus(text, isError) {
    const el = $('stitchStatus');
    el.textContent = text;
    el.classList.toggle('error', !!isError);
  }

  function el(tag, props, children) {
    const node = Object.assign(document.createElement(tag), props || {});
    (children || []).forEach((c) => node.append(c));
    return node;
  }

  /* ---------- choosing photos ---------- */

  function renderList() {
    const list = $('stitchList');
    list.innerHTML = '';
    stitchable().forEach((layer) => {
      const box = el('input', { type: 'checkbox', checked: order.includes(layer.id), disabled: !!worker || pairs.length > 0 });
      box.onchange = () => {
        order = box.checked ? [...order, layer.id].slice(0, MAX_PHOTOS) : order.filter((id) => id !== layer.id);
        renderList();
      };
      const badge = el('span', { className: 'stitch-order', textContent: order.includes(layer.id) ? String(order.indexOf(layer.id) + 1) : '' });
      list.appendChild(el('li', {}, [el('label', {}, [box, badge, ` ${layer.name} (${layer.image.naturalWidth} × ${layer.image.naturalHeight})`])]));
    });
    $('stitchRun').hidden = pairs.length > 0;
    $('stitchRun').disabled = order.length < 2 || !!worker;
    $('stitchRestart').hidden = pairs.length === 0;
  }

  function clearResult() {
    result = null;
    $('stitchResult').hidden = true;
    $('stitchResult').innerHTML = '';
    $('stitchAdd').hidden = true;
    $('stitchRecord').hidden = true;
  }

  function reset() {
    if (worker) { worker.terminate(); worker = null; }
    layers = []; pairs = []; editing = -1; pending = null;
    clearResult();
    $('stitchPairs').hidden = true;
    $('stitchEditor').hidden = true;
    $('stitchBuild').hidden = true;
    setStatus('');
  }

  function openStitch() {
    if (stitchable().length < 2) {
      showToast('Add at least two overlapping photos before stitching.', { type: 'error' });
      return;
    }
    reset();
    order = order.filter((id) => stitchable().some((layer) => layer.id === id));
    renderList();
    $('stitchDialog').showModal();
  }

  function closeStitch() {
    reset();
    $('stitchDialog').close();
  }

  function pixelsOf(layer) {
    const { w, h } = size(layer);
    const canvas = el('canvas', { width: w, height: h });
    const ctx = canvas.getContext('2d');
    ctx.drawImage(layer.image, 0, 0);
    return { name: layer.name, w, h, data: ctx.getImageData(0, 0, w, h).data };
  }

  /* ---------- step 1: find points ---------- */

  function run() {
    const chosen = order.map((id) => imageLayers.find((layer) => layer.id === id)).filter(Boolean);
    if (chosen.length < 2) return;
    reset();
    layers = chosen;
    setStatus('Starting…');
    const images = layers.map(pixelsOf);
    worker = new Worker('assets/js/stitch-worker.js');
    worker.onerror = (event) => { setStatus(`The stitcher stopped: ${event.message || 'unknown error'}.`, true); reset(); renderList(); };
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') setStatus(data.text);
      else if (data.type === 'error') { setStatus(data.message, true); if (result && result.pending) { result = null; renderPairs(); } }
      else if (data.type === 'matched') onMatched(data.pairs);
      else if (data.type === 'rendered') onRendered(data.image, data.layout).catch((error) => setStatus(error.message, true));
    };
    renderList();
    worker.postMessage({ type: 'match', images }, images.map((im) => im.data.buffer));
  }

  function onMatched(found) {
    pairs = found.map((f) => ({ matches: f.matches, auto: { pa: f.pa, pb: f.pb }, hand: { pa: [], pb: [] } }));
    renderList();
    renderPairs();
    const weak = pairs.map((p, i) => (pairReady(p) ? null : i)).filter((i) => i !== null);
    if (!weak.length) { build(); return; }
    setStatus(`${weak.map((i) => `Photos ${i + 1} and ${i + 2}`).join(', ')} share too little detail to line up automatically. Use Edit points to mark at least ${MIN_BY_HAND} features you can see in both, such as peaks, roof corners, poles or window edges, spread across the overlap. Then build the panorama.`);
  }

  /* ---------- step 2: review and edit pairs ---------- */

  // Fit with every pair that has at least four points; null when some pair has fewer.
  function trySolve() {
    if (!pairs.length || pairs.some((p) => count(pointsOf(p)) < 4)) return null;
    try { return StitchCore.solve(layers.map(size), pairs.map(pointsOf)); } catch { return null; }
  }

  function verdict(p, fit) {
    if (!pairReady(p)) return 'Needs points';
    if (!fit) return '';
    return fit.rmse < 1.5 ? 'Good' : fit.rmse < 3 ? 'Check the seam' : 'Poor';
  }

  function renderPairs() {
    const sol = trySolve();
    const body = el('tbody');
    pairs.forEach((p, i) => {
      const fit = sol && sol.fits[i];
      const auto = count(p.auto), hand = count(p.hand);
      const edit = el('button', { className: 'btn sm', type: 'button', textContent: editing === i ? 'Editing' : 'Edit points', disabled: editing === i });
      edit.onclick = () => openEditor(i);
      body.appendChild(el('tr', {}, [
        el('td', { textContent: `${i + 1} and ${i + 2}` }),
        el('td', { textContent: `${auto} found${hand ? `, ${hand} by hand` : ''}` }),
        el('td', { textContent: fit ? `${fit.rmse.toFixed(2)} px (${fit.rmseDeg.toFixed(3)}°)` : '–' }),
        el('td', { textContent: verdict(p, fit) }),
        el('td', {}, [edit])
      ]));
    });
    const table = el('table', { className: 'stitch-table' });
    table.innerHTML = '<thead><tr><th>Photos</th><th>Matching points</th><th>Fit</th><th>Verdict</th><th></th></tr></thead>';
    table.appendChild(body);
    $('stitchPairs').replaceChildren(table);
    $('stitchPairs').hidden = false;
    $('stitchBuild').hidden = !!result;
    $('stitchBuild').disabled = !pairs.every(pairReady) || !worker;
  }

  function errorColour(px) { return px < 2 ? '#12b76a' : px < 5 ? '#f79009' : '#d92d20'; }

  function openEditor(i) {
    editing = i; pending = null;
    const box = $('stitchEditor');
    const intro = el('p', { textContent: `Photos ${i + 1} and ${i + 2}: click a feature in the left photo, then the same feature in the right photo. Pick sharp, distant features spread across the overlap; nearby objects shift as the camera turns. Click a numbered point to remove it. Dots are the points found automatically. Colours show how far each point is from where the fit puts it: green under 2 px, amber under 5 px, red beyond.` });
    const canvases = [0, 1].map((side) => el('canvas', { className: 'stitch-edit-canvas' }));
    canvases.forEach((c, side) => { c.onclick = (event) => clickPhoto(side, event, c); });
    const readout = el('p', { className: 'hint', id: 'stitchEditReadout' });
    const removeAuto = el('button', { className: 'btn sm', type: 'button', textContent: 'Remove the automatic points' });
    removeAuto.onclick = () => { pairs[i].auto = { pa: [], pb: [] }; edited(); };
    const undo = el('button', { className: 'btn sm', type: 'button', textContent: 'Undo last point' });
    undo.onclick = () => { const h = pairs[i].hand; if (pending) pending = null; else { h.pa.splice(-2); h.pb.splice(-2); } edited(); };
    const done = el('button', { className: 'btn sm pri', type: 'button', textContent: 'Done' });
    done.onclick = () => { editing = -1; pending = null; box.hidden = true; renderPairs(); };
    box.replaceChildren(intro, el('div', { className: 'stitch-edit-pair' }, canvases), readout, el('div', { className: 'row' }, [removeAuto, undo, done]));
    box.hidden = false;
    renderPairs();
    drawEditor();
    box.scrollIntoView({ block: 'nearest' });
  }

  // Any change to the points makes an earlier preview stale.
  function edited() {
    if (result) clearResult();
    renderPairs();
    drawEditor();
  }

  function editorCanvases() { return [...$('stitchEditor').querySelectorAll('canvas')]; }

  function drawEditor() {
    if (editing < 0) return;
    const p = pairs[editing], a = layers[editing], b = layers[editing + 1];
    const sol = trySolve();
    const pts = pointsOf(p);
    let errors = null;
    if (sol) errors = StitchCore.pointErrors(sol.fits[editing], sol.s, pts, size(a), size(b));
    else if (count(pts) >= 4) {
      const fit = StitchCore.fitPair(pts, size(a), size(b));
      errors = StitchCore.pointErrors(fit, fit.s, pts, size(a), size(b));
    }
    const nAuto = count(p.auto);
    editorCanvases().forEach((canvas, side) => {
      const layer = side ? b : a, { w, h } = size(layer);
      const cssW = canvas.clientWidth || 340, dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssW * h / w * dpr);
      canvas.style.height = `${cssW * h / w}px`;
      const k = canvas.width / w, ctx = canvas.getContext('2d');
      ctx.drawImage(layer.image, 0, 0, canvas.width, canvas.height);
      const list = side ? pts.pb : pts.pa;
      for (let j = 0; j < list.length / 2; j++) {
        const x = list[2 * j] * k, y = list[2 * j + 1] * k, colour = errors ? errorColour(errors[j]) : '#ffffff';
        ctx.strokeStyle = '#000'; ctx.fillStyle = colour; ctx.lineWidth = dpr;
        if (j < nAuto) { ctx.beginPath(); ctx.arc(x, y, 2.5 * dpr, 0, 7); ctx.fill(); ctx.stroke(); continue; }
        ctx.beginPath(); ctx.arc(x, y, 8 * dpr, 0, 7); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#000'; ctx.font = `700 ${10 * dpr}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(j - nAuto + 1), x, y + 0.5 * dpr);
      }
      if (pending && !side) {
        ctx.strokeStyle = '#ffeb3b'; ctx.lineWidth = 2 * dpr;
        ctx.beginPath(); ctx.arc(pending[0] * k, pending[1] * k, 9 * dpr, 0, 7); ctx.stroke();
      }
    });
    const hand = count(p.hand), fitText = errors ? ` The fit for this pair is ${Math.sqrt(errors.reduce((s, e) => s + e * e, 0) / errors.length).toFixed(2)} px.` : '';
    $('stitchEditReadout').textContent = pending
      ? 'Now click the same feature in the right photo.'
      : `${hand} point${hand === 1 ? '' : 's'} placed by hand${nAuto ? ` and ${nAuto} found automatically` : ''}.${hand < MIN_BY_HAND && !pairReady(p) ? ` Place at least ${MIN_BY_HAND}.` : ''}${fitText}`;
  }

  function clickPhoto(side, event, canvas) {
    const p = pairs[editing], layer = layers[editing + side], { w } = size(layer);
    const rect = canvas.getBoundingClientRect(), k = rect.width / w;
    const x = (event.clientX - rect.left) / k, y = (event.clientY - rect.top) / k;
    const own = side ? p.hand.pb : p.hand.pa;
    // Clicking near a numbered point removes that pair.
    for (let j = 0; j < own.length / 2; j++) {
      if (Math.hypot(own[2 * j] - x, own[2 * j + 1] - y) * k < 10) {
        p.hand.pa.splice(2 * j, 2); p.hand.pb.splice(2 * j, 2); pending = null;
        edited();
        return;
      }
    }
    if (!side) { pending = [x, y]; drawEditor(); return; }
    if (!pending) { $('stitchEditReadout').textContent = 'Click the feature in the left photo first.'; return; }
    p.hand.pa.push(pending[0], pending[1]); p.hand.pb.push(x, y); pending = null;
    edited();
  }

  /* ---------- step 3: build, review, add ---------- */

  function build() {
    const sol = trySolve();
    if (!sol || !pairs.every(pairReady)) return;
    if (imageLayers.length >= MAX_IMAGE_LAYER_COUNT) {
      setStatus(`The project already has ${MAX_IMAGE_LAYER_COUNT} image layers, the most it can hold. Remove one first.`, true);
      return;
    }
    // Room left under the per-image and per-project pixel limits.
    const maxPixels = Math.min(MAX_OUTPUT_PIXELS, MAX_IMAGE_PIXELS, MAX_TOTAL_IMAGE_PIXELS - loadedImagePixels());
    if (maxPixels < 1000000) {
      setStatus('The photos already use almost all of the 60 megapixels a project can hold, so there is no room for a panorama. Remove a photo you are not stitching, then try again.', true);
      return;
    }
    editing = -1; pending = null; $('stitchEditor').hidden = true;
    clearResult();
    $('stitchBuild').disabled = true;
    result = { pending: true, sol, maxPixels };
    worker.postMessage({ type: 'render', R: sol.R, s: sol.s, ref: sol.ref, maxPixels });
  }

  function warningsFor(sol) {
    const out = [];
    const fov = StitchCore.hfovDeg(sol.s);
    if (fov < 15 || fov > 120) out.push(`The estimated field of view (${fov.toFixed(1)}°) is unusual, so the photos may not be from the same spot or may be cropped differently.`);
    if (sol.fovFromFewPoints) out.push('Every pair relies on a few points placed by hand, so the field of view, and with it the degrees per pixel, is only roughly known. Check a known bearing before measuring angles.');
    const fovs = sol.free.filter((f, i) => count(pointsOf(pairs[i])) >= StitchCore.MANY).map((f) => StitchCore.hfovDeg(f.s));
    if (fovs.length > 1 && Math.max(...fovs) - Math.min(...fovs) > 5) out.push('The photos disagree about the field of view, which usually means a zoom change or cropping between them. Expect misalignment at the seams.');
    sol.fits.forEach((f, i) => { if (f.rmse > 3) out.push(`Photos ${i + 1} and ${i + 2} line up only to ${f.rmse.toFixed(1)} px. The camera probably moved between them (parallax), something in the overlap moved, or a point was misplaced.`); });
    return out;
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read the stitched image.'));
      reader.readAsDataURL(blob);
    });
  }

  async function onRendered(imageData, layout) {
    if (!result || !result.pending) return; // the points changed while it was rendering
    const { sol } = result;
    const canvas = el('canvas', { width: imageData.width, height: imageData.height, className: 'stitch-preview' });
    const ctx = canvas.getContext('2d');
    ctx.putImageData(imageData, 0, 0);
    // JPEG has no transparency: paint the uncovered corners a neutral dark grey.
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#2b2b2b';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw new Error('The browser could not encode the panorama.');
    const fov = StitchCore.hfovDeg(sol.s), spanDeg = (layout.tMax - layout.tMin) * 180 / Math.PI;
    result = { sol, layout, blob, dataUrl: await blobToDataUrl(blob), fov, spanDeg, warnings: warningsFor(sol), added: null };

    const box = $('stitchResult');
    box.replaceChildren(canvas,
      el('p', { textContent: `The panorama spans ${spanDeg.toFixed(1)}° of bearing at ${layout.degPerPx.toFixed(4)}° per pixel (${layout.W} × ${layout.H} px), centred on photo ${sol.ref + 1}. The camera's horizontal field of view came out at ${fov.toFixed(1)}°.` }),
      ...result.warnings.map((text) => el('p', { className: 'stitch-warning', textContent: text })),
      el('p', { className: 'hint', textContent: 'This is a derived image, not a photograph. Each part comes from the photo whose centre is nearest, with hard seams and nothing blended. Across the panorama, horizontal distance is bearing, so horizontal angles can be read directly to about the fit shown; vertical distance is not proportional to angle. Keep the original photos, and download the record, which lists every point used, whether it was found or placed by hand, and a fingerprint of each source.' }));
    box.hidden = false;
    renderPairs();
    $('stitchAdd').hidden = false;
    $('stitchRecord').hidden = false;
    setStatus('Check the seams in the preview before adding it. Editing points makes a new preview necessary.');
  }

  function add() {
    if (!result || !result.blob || result.added) return;
    if (result.blob.size > MAX_IMAGE_FILE_BYTES || loadedImageBytes() + result.blob.size > MAX_TOTAL_IMAGE_FILE_BYTES) {
      setStatus('The panorama would push the project past its 45 MB limit. Remove a photo you no longer need, then build again.', true);
      return;
    }
    const image = new Image();
    image.onload = () => {
      result.added = addFittedLayer(`Stitched panorama of ${layers.length} photos (derived, ${result.layout.degPerPx.toFixed(4)}° per px)`, image);
      $('stitchAdd').hidden = true;
      setStatus('Added to the layers. Download the record too if this may become evidence.');
    };
    image.onerror = () => setStatus('The stitched image could not be loaded.', true);
    image.src = result.dataUrl;
  }

  async function sha256(bytes) {
    if (!window.crypto || !crypto.subtle) return null; // needs https or localhost
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  const dataUrlBytes = (url) => Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0));
  const round = (a) => Array.from(a, (v) => Math.round(v * 10) / 10);

  async function downloadRecord() {
    if (!result || !result.blob) return;
    const { sol, layout } = result;
    const record = {
      format: 'geolocator-stitch-record',
      version: 1,
      created: new Date().toISOString(),
      note: 'Derived image. Hashes are SHA-256 of the image bytes held in the Geolocator project (null when the page was not served over https or localhost). Points are full-resolution pixel coordinates, x then y.',
      method: {
        library: OPENCV,
        detector: 'AKAZE (OpenCV defaults), found on a copy scaled to 1600 px on the long edge',
        matching: 'brute-force Hamming, nearest-neighbour ratio 0.75, RANSAC homography at 3 px (work scale) to drop outliers; pairs with fewer than 8 survivors keep no automatic points',
        byHand: 'points placed by the investigator in the pair editor, clicked on the photos as shown',
        model: 'camera turned about a fixed point; one shared field of view (from pairs with at least 12 points when there are any); rotation fitted per neighbouring pair by least squares on all points, chained from the reference photo',
        projection: 'cylindrical around the reference photo; columns are bearing, rows are height on a unit cylinder',
        seams: 'hard; each output pixel comes from the photo whose centre is nearest in angle',
        blending: 'none'
      },
      sources: await Promise.all(layers.map(async (layer, i) => ({
        order: i + 1, name: layer.name, ...size(layer), sha256: await sha256(dataUrlBytes(layer.image.src))
      }))),
      result: {
        layerName: result.added ? result.added.name : null,
        width: layout.W,
        height: layout.H,
        format: 'image/jpeg, quality 0.92',
        sha256: await sha256(new Uint8Array(await result.blob.arrayBuffer())),
        referencePhoto: sol.ref + 1,
        fieldOfViewDeg: result.fov,
        spanDeg: result.spanDeg,
        degreesPerPixel: layout.degPerPx,
        leftEdgeDegFromReferenceCentre: layout.tMin * 180 / Math.PI,
        rotations: sol.R.map((r) => r.map((v) => Math.round(v * 1e6) / 1e6))
      },
      pairs: pairs.map((p, i) => ({
        photos: [i + 1, i + 2],
        candidateMatches: p.matches,
        fitPx: sol.fits[i].rmse,
        fitDeg: sol.fits[i].rmseDeg,
        found: { left: round(p.auto.pa), right: round(p.auto.pb) },
        placedByHand: { left: round(p.hand.pa), right: round(p.hand.pb) }
      })),
      warnings: result.warnings
    };
    const link = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(record, null, 1)], { type: 'application/json' })), download: `stitch-record-${record.created.slice(0, 19).replace(/[:T]/g, '-')}.json` });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  document.addEventListener('DOMContentLoaded', () => {
    const dialog = $('stitchDialog');
    if (!dialog) return;
    $('stitchRun').onclick = run;
    $('stitchRestart').onclick = () => { reset(); renderList(); };
    $('stitchBuild').onclick = build;
    $('stitchAdd').onclick = add;
    $('stitchRecord').onclick = downloadRecord;
    dialog.addEventListener('close', reset);
    window.addEventListener('resize', () => { if (editing >= 0) drawEditor(); });
  });

  window.openStitch = openStitch;
  window.closeStitch = closeStitch;
})();
