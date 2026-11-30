/* ========== PANORAMA STITCHING: PANEL ==========
   Lets the investigator pick photos in left-to-right order, runs stitch-worker.js, shows how well
   each pair lined up before anything is added, and writes a record of how the panorama was made. */
(function () {
  const MAX_PHOTOS = 6;
  const MAX_OUTPUT_PIXELS = 16000000; // also keeps the canvas inside Safari's limits
  const OPENCV = { file: 'assets/vendor/opencv/opencv.js', version: '4.10.0', sha256: 'e9aa95159522347410aba2321a72b19a71764de737b29030a341439ab60ea724' };
  const $ = (id) => document.getElementById(id);
  let order = [];
  let worker = null;
  let result = null;

  // The protractor and other non-photo layers have no data: URL.
  const stitchable = () => imageLayers.filter((layer) => layer.image && layer.image.src.startsWith('data:'));

  function setStatus(text, isError) {
    const el = $('stitchStatus');
    el.textContent = text;
    el.classList.toggle('error', !!isError);
  }

  function renderList() {
    const list = $('stitchList');
    list.innerHTML = '';
    stitchable().forEach((layer) => {
      const li = document.createElement('li');
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = order.includes(layer.id);
      box.onchange = () => {
        order = box.checked ? [...order, layer.id].slice(0, MAX_PHOTOS) : order.filter((id) => id !== layer.id);
        renderList();
      };
      const badge = document.createElement('span');
      badge.className = 'stitch-order';
      badge.textContent = order.includes(layer.id) ? String(order.indexOf(layer.id) + 1) : '';
      label.append(box, badge, ` ${layer.name} (${layer.image.naturalWidth} × ${layer.image.naturalHeight})`);
      li.appendChild(label);
      list.appendChild(li);
    });
    $('stitchRun').disabled = order.length < 2 || !!worker;
  }

  function reset() {
    if (worker) { worker.terminate(); worker = null; }
    result = null;
    $('stitchResult').hidden = true;
    $('stitchResult').innerHTML = '';
    $('stitchAdd').hidden = true;
    $('stitchRecord').hidden = true;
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
    const w = layer.image.naturalWidth, h = layer.image.naturalHeight;
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(layer.image, 0, 0);
    return { name: layer.name, w, h, data: ctx.getImageData(0, 0, w, h).data };
  }

  function run() {
    const layers = order.map((id) => imageLayers.find((layer) => layer.id === id)).filter(Boolean);
    if (layers.length < 2) return;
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
    reset();
    setStatus('Starting…');
    const images = layers.map(pixelsOf);
    worker = new Worker('assets/js/stitch-worker.js');
    renderList();
    const finish = () => { if (worker) worker.terminate(); worker = null; renderList(); };
    worker.onerror = (event) => { setStatus(`The stitcher stopped: ${event.message || 'unknown error'}.`, true); finish(); };
    worker.onmessage = async ({ data }) => {
      if (data.type === 'progress') { setStatus(data.text); return; }
      finish();
      if (data.type === 'error') { setStatus(data.message, true); return; }
      try {
        await showResult(layers, data.image, data.report);
      } catch (error) {
        setStatus(error.message, true);
      }
    };
    worker.postMessage({ images, maxPixels }, images.map((im) => im.data.buffer));
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read the stitched image.'));
      reader.readAsDataURL(blob);
    });
  }

  async function showResult(layers, imageData, report) {
    const canvas = document.createElement('canvas');
    canvas.width = imageData.width; canvas.height = imageData.height;
    const ctx = canvas.getContext('2d');
    ctx.putImageData(imageData, 0, 0);
    // JPEG has no transparency: paint the uncovered corners a neutral dark grey.
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#2b2b2b';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw new Error('The browser could not encode the panorama.');
    result = { layers, report, blob, dataUrl: await blobToDataUrl(blob), added: null };

    const box = $('stitchResult');
    box.innerHTML = '';
    canvas.className = 'stitch-preview';
    box.appendChild(canvas);

    const summary = document.createElement('p');
    summary.textContent = `The panorama spans ${report.spanDeg.toFixed(1)}° of bearing at ${report.degreesPerPixel.toFixed(4)}° per pixel (${report.size.width} × ${report.size.height} px), centred on photo ${report.reference + 1}. The camera's horizontal field of view came out at ${report.fieldOfViewDeg.toFixed(1)}°.`;
    box.appendChild(summary);

    const table = document.createElement('table');
    table.className = 'stitch-table';
    table.innerHTML = '<thead><tr><th>Photos</th><th>Matching points</th><th>Fit</th><th>Verdict</th></tr></thead>';
    const body = document.createElement('tbody');
    report.pairs.forEach((pair) => {
      const verdict = pair.rmsePx < 1.5 ? 'Good' : pair.rmsePx < 3 ? 'Check the seam' : 'Poor';
      const tr = document.createElement('tr');
      [`${pair.photos[0]} and ${pair.photos[1]}`, `${pair.inliers} of ${pair.matches}`, `${pair.rmsePx.toFixed(2)} px (${pair.rmseDeg.toFixed(3)}°)`, verdict]
        .forEach((text) => { const td = document.createElement('td'); td.textContent = text; tr.appendChild(td); });
      body.appendChild(tr);
    });
    table.appendChild(body);
    box.appendChild(table);

    report.warnings.forEach((text) => {
      const p = document.createElement('p');
      p.className = 'stitch-warning';
      p.textContent = text;
      box.appendChild(p);
    });

    const note = document.createElement('p');
    note.className = 'hint';
    note.textContent = 'This is a derived image, not a photograph. Each part comes from the photo whose centre is nearest, with hard seams and nothing blended. Across the panorama, horizontal distance is bearing, so horizontal angles can be read directly to about the fit shown; vertical distance is not proportional to angle. Keep the original photos, and download the record, which lists every matched point and a fingerprint of each source.';
    box.appendChild(note);

    box.hidden = false;
    $('stitchAdd').hidden = false;
    $('stitchRecord').hidden = false;
    setStatus('Check the seams in the preview before adding it.');
  }

  function add() {
    if (!result || result.added) return;
    if (result.blob.size > MAX_IMAGE_FILE_BYTES || loadedImageBytes() + result.blob.size > MAX_TOTAL_IMAGE_FILE_BYTES) {
      setStatus('The panorama would push the project past its 45 MB limit. Remove a photo you no longer need, then stitch again.', true);
      return;
    }
    const image = new Image();
    image.onload = () => {
      const n = result.layers.length;
      result.added = addFittedLayer(`Stitched panorama of ${n} photos (derived, ${result.report.degreesPerPixel.toFixed(4)}° per px)`, image);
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

  async function downloadRecord() {
    if (!result) return;
    const { report } = result;
    const record = {
      format: 'geolocator-stitch-record',
      version: 1,
      created: new Date().toISOString(),
      note: 'Derived image. Hashes are SHA-256 of the image bytes held in the Geolocator project (null when the page was not served over https or localhost).',
      method: {
        library: OPENCV,
        detector: 'AKAZE (OpenCV defaults), found on a copy scaled to 1600 px on the long edge',
        matching: 'brute-force Hamming, nearest-neighbour ratio 0.75, RANSAC homography at 3 px (work scale) to drop outliers',
        model: 'camera turned about a fixed point; one shared field of view; rotation fitted per neighbouring pair by least squares on the RANSAC inliers, chained from the reference photo',
        projection: 'cylindrical around the reference photo; columns are bearing, rows are height on a unit cylinder',
        seams: 'hard; each output pixel comes from the photo whose centre is nearest in angle',
        blending: 'none'
      },
      sources: await Promise.all(result.layers.map(async (layer, i) => ({
        order: i + 1,
        name: layer.name,
        width: layer.image.naturalWidth,
        height: layer.image.naturalHeight,
        sha256: await sha256(dataUrlBytes(layer.image.src))
      }))),
      result: {
        layerName: result.added ? result.added.name : null,
        width: report.size.width,
        height: report.size.height,
        format: 'image/jpeg, quality 0.92',
        sha256: await sha256(new Uint8Array(await result.blob.arrayBuffer())),
        referencePhoto: report.reference + 1,
        fieldOfViewDeg: report.fieldOfViewDeg,
        spanDeg: report.spanDeg,
        degreesPerPixel: report.degreesPerPixel,
        leftEdgeDegFromReferenceCentre: report.leftEdgeDeg,
        rotations: report.rotations
      },
      pairs: report.pairs,
      warnings: report.warnings
    };
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(record, null, 1)], { type: 'application/json' }));
    link.download = `stitch-record-${record.created.slice(0, 19).replace(/[:T]/g, '-')}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  document.addEventListener('DOMContentLoaded', () => {
    const dialog = $('stitchDialog');
    if (!dialog) return;
    $('stitchRun').onclick = run;
    $('stitchAdd').onclick = add;
    $('stitchRecord').onclick = downloadRecord;
    dialog.addEventListener('close', reset);
  });

  window.openStitch = openStitch;
  window.closeStitch = closeStitch;
})();
