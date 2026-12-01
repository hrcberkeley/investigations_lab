/* ========== REPORT ==========
   Figures taken from the map and the photo panel, a key built from the Match pins, and a page
   that prints. A figure is a picture made when it is added; it does not follow later changes.
   The page is built with textContent only, because project files are untrusted. */
(function () {
  const $ = (id) => document.getElementById(id);
  const MAP_SCALE = 2; // figure pixels per screen pixel, so drawings stay sharp in print
  const MAX_FIGURES = 40;
  const TEXT_FIELDS = ['title', 'claim', 'conclusion', 'confidence', 'methodology', 'limits', 'author'];
  const CONFIDENCE = ['Confirmed', 'Probable', 'Possible', 'Not established'];
  const blank = () => ({ title: '', claim: '', conclusion: '', confidence: '', methodology: '', limits: '', author: '', exhibits: [], features: Object.create(null) });
  let report = blank();

  function el(tag, props, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(Boolean));
    return node;
  }

  function changed() {
    if (typeof markProjectDirty === 'function') markProjectDirty();
  }

  function editable(tag, object, key, placeholder, className = '') {
    const node = el(tag, { className: `edit ${className}`, textContent: object[key] || '' });
    try { node.contentEditable = 'plaintext-only'; } catch (error) { node.contentEditable = 'true'; }
    node.dataset.placeholder = placeholder;
    node.setAttribute('aria-label', placeholder);
    node.addEventListener('input', () => {
      object[key] = node.innerText.trim();
      // A cleared field can keep a stray <br>, which would hide the placeholder.
      if (!object[key]) node.textContent = '';
      changed();
    });
    return node;
  }

  const degrees = (latlng) => `${latlng.lat.toFixed(6)}, ${latlng.lng.toFixed(6)}`;

  /* ----- Match pins, read from both drawing panels ----- */

  function pins() {
    const found = new Map();
    [['image', 'photo'], ['map-overlay', 'map']].forEach(([key, where]) => {
      const panel = drawingRouter.konvaManager.getPanel(key);
      if (!panel) return;
      panel.orderedShapes().filter((shape) => shape.getAttr('pin')).forEach((shape) => {
        const label = shape.text();
        const pin = found.get(label) || { label, colour: shape.fill(), photos: [], latlng: null };
        if (where === 'photo') {
          const layer = imageLayers.find((candidate) => candidate.id === shape.getAttr('anchorLayerId'));
          pin.photos.push(layer ? layer.name : 'outside the photos');
        }
        // A map pin is placed by its corner; the feature is under its centre.
        else pin.latlng = map.containerPointToLatLng(L.point(shape.x() + shape.width() / 2, shape.y() + shape.height() / 2));
        found.set(label, pin);
      });
    });
    return [...found.values()].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  }

  /* ----- Figures ----- */

  function loadTile(url) {
    return new Promise((resolve) => {
      const image = new Image();
      image.crossOrigin = 'anonymous';
      image.onload = () => resolve(image);
      image.onerror = () => resolve(null);
      image.src = url;
    });
  }

  // The drawings of one panel as a canvas, without the selection handles.
  function drawingsCanvas(panel, options) {
    panel.transformer.hide();
    const canvas = panel.stage.toCanvas(options);
    panel.transformer.show();
    return canvas;
  }

  // What Leaflet itself shows on the map (the sightline, sun lines, place pins, search circles,
  // junctions), drawn from each layer's coordinates and style.
  function drawLeafletLayers(c) {
    const at = (latlng) => map.latLngToContainerPoint(latlng);
    const paint = (o) => {
      if (o.fill) { c.globalAlpha = o.fillOpacity; c.fillStyle = o.fillColor || o.color; c.fill(); }
      if (o.stroke && o.weight) {
        c.globalAlpha = o.opacity; c.strokeStyle = o.color; c.lineWidth = o.weight;
        c.setLineDash(o.dashArray ? String(o.dashArray).split(/[\s,]+/).map(Number) : []);
        c.stroke();
      }
      c.globalAlpha = 1;
      c.setLineDash([]);
    };
    const labels = [];
    c.font = 'bold 11px Inter, Arial, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    map.eachLayer((layer) => {
      if (layer instanceof L.CircleMarker) { // also L.Circle, whose _radius is already in pixels
        const p = at(layer.getLatLng());
        c.beginPath();
        c.arc(p.x, p.y, layer._radius, 0, Math.PI * 2);
        paint(layer.options);
      } else if (layer instanceof L.Polyline) {
        const latlngs = layer.getLatLngs();
        const rings = !Array.isArray(latlngs[0]) ? [latlngs] : Array.isArray(latlngs[0][0]) ? latlngs.flat() : latlngs;
        c.beginPath();
        rings.forEach((ring) => {
          ring.forEach((latlng, i) => { const p = at(latlng); if (i) c.lineTo(p.x, p.y); else c.moveTo(p.x, p.y); });
          if (layer instanceof L.Polygon) c.closePath();
        });
        paint(layer.options);
      } else if (layer instanceof L.Marker && layer._icon) {
        const p = at(layer.getLatLng());
        if (layer._icon.tagName === 'IMG') {
          const o = layer.options.icon.options;
          const [w, h] = o.iconSize || [25, 41];
          const [ax, ay] = o.iconAnchor || [12, 41];
          if (layer._icon.complete) c.drawImage(layer._icon, p.x - ax, p.y - ay, w, h);
        } else { // a cluster of places: a disc with its count
          c.beginPath();
          c.arc(p.x, p.y, 15, 0, Math.PI * 2);
          c.fillStyle = 'rgba(0,50,98,0.85)';
          c.fill();
          c.fillStyle = '#fff';
          c.fillText(layer._icon.textContent.trim(), p.x, p.y);
        }
      }
      const tip = layer.getTooltip && layer.getTooltip();
      if (tip && tip.options.permanent && layer.getCenter) labels.push([at(layer.getCenter()), String(tip.getContent())]);
    });
    labels.forEach(([p, text]) => {
      const w = c.measureText(text).width + 10;
      c.fillStyle = 'rgba(255,255,255,0.85)';
      c.fillRect(p.x - w / 2, p.y - 9, w, 18);
      c.fillStyle = '#111';
      c.fillText(text, p.x, p.y);
    });
  }

  // The facts of the check the map is showing, so a figure taken in Line of sight, Sun or Places
  // carries its numbers. Read from what the side panel already says.
  async function checkFacts(day) {
    const said = (id) => $(id).textContent.trim();
    if (mapMode === 'los' && losPointA && losPointB) {
      if (!said('losVerdict') || /^Reading/.test(said('losVerdict'))) throw new Error('The terrain is still being read. Try again in a moment.');
      const svg = $('losProfileChart').cloneNode(true);
      svg.setAttribute('width', 960);
      svg.setAttribute('height', 300);
      const styles = getComputedStyle(document.documentElement);
      const markup = new XMLSerializer().serializeToString(svg).replace(/var\((--[\w-]+)\)/g, (match, name) => styles.getPropertyValue(name).trim() || '#888');
      return {
        caption: 'Line of sight from the observer (green) to the target (blue), with the terrain between them',
        detail: `Observer ${degrees(losPointA)}; target ${degrees(losPointB)}. ${said('losStatus')} Eye height ${$('losObserverHeight').value} m, target height ${$('losTargetHeight').value} m. ${said('losVerdict')} ${said('losGround')} The profile runs from the observer, on the left, to the target; the dashed line is the sightline. It uses the Mapterhorn elevation model at about 20 m per pixel, without buildings or trees, and allows for the Earth's curve and normal refraction.`,
        source: `Mapterhorn elevation model (tiles.mapterhorn.com), fetched ${day}`,
        chart: await loadTile(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`)
      };
    }
    const sun = mapMode === 'sun' && window.SunState && SunState.get();
    if (sun) {
      const times = [...$('sunCandidates').querySelectorAll('p, li')].slice(0, 13).map((node) => node.textContent.replace(' Click one to show it on the map.', '').trim());
      return {
        caption: 'Sun direction (orange) and shadow direction (dark, dashed) at the point',
        detail: [`Point ${degrees(L.latLng(sun.point))}. ${said('sunReadout')} Check that the offset from UTC is right for the place and date, including daylight saving time.`, ...times].join('\n'),
        source: 'Sun position computed in the browser with SunCalc'
      };
    }
    if (mapMode === 'places' && pin && !$('summaryPanel').hidden) {
      return {
        caption: 'Features OpenStreetMap has around the point',
        detail: `${said('totalPlaces')} places in ${said('totalCategories')} kinds within ${$('radiusSlider').value} m of ${degrees(pin.getLatLng())}. Numbered discs stand for that many places close together. OpenStreetMap is only as complete as the local mapping.`,
        source: `OpenStreetMap contributors, through the Overpass API, fetched ${day}`
      };
    }
    return null;
  }

  // A street-level photo open in the map panel (Panoramax or Mapillary), copied with its credit.
  async function captureStreet() {
    if ($('photoView').hidden) throw new Error('Open a street-level photo first.');
    const image = await loadTile($('photoViewImage').src);
    if (!image) throw new Error('The server holding this photo does not let it be copied into the report. Take a screenshot of it and paste it into the photo panel instead.');
    const k = Math.min(1, 2400 / image.naturalWidth);
    const canvas = el('canvas', { width: Math.round(image.naturalWidth * k), height: Math.round(image.naturalHeight * k) });
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    const credit = `${$('photoViewCaption').firstChild.textContent.trim()} ${$('photoViewCaption').querySelector('a').href}`;
    return { src: canvas.toDataURL('image/jpeg', 0.9), caption: 'Street-level photo taken nearby', detail: credit, source: credit };
  }

  // Draws the tiles again from the map's own maths instead of copying the page, so it works when
  // the map is turned: each tile is placed by where three of its corners fall on screen.
  async function captureMap() {
    const k = MAP_SCALE;
    const size = map.getSize();
    const canvas = el('canvas', { width: size.x * k, height: size.y * k });
    const c = canvas.getContext('2d');
    c.fillStyle = '#e8e8e8';
    c.fillRect(0, 0, canvas.width, canvas.height);

    const [label, layers] = {
      street: ['OpenStreetMap street map', [streetLayer]],
      satellite: ['Esri World Imagery', [satelliteLayer, labelsOverlay]],
      google: ['Google satellite imagery', [googleSatelliteLayer]],
      googlemap: ['Google Maps road map', [googleMapLayer]]
    }[currentLayer];
    let drawn = 0;
    for (const layer of layers) {
      const z = layer._tileZoom;
      if (z == null) continue;
      const n = 2 ** z;
      const corners = [[0, 0], [size.x, 0], [0, size.y], [size.x, size.y]].map((p) => map.project(map.containerPointToLatLng(p), z).divideBy(256));
      const range = (axis) => [Math.floor(Math.min(...corners.map((p) => p[axis]))), Math.floor(Math.max(...corners.map((p) => p[axis])))];
      const [x0, x1] = range('x');
      const [y0, y1] = range('y');
      // Unrounded, unlike latLngToContainerPoint, so neighbouring tiles meet without gaps.
      const at = (x, y) => map.layerPointToContainerPoint(map.project(map.unproject([x * 256, y * 256], z)).subtract(map.getPixelOrigin()));
      const jobs = [];
      for (let x = x0; x <= x1; x++) {
        for (let y = Math.max(0, y0); y <= Math.min(n - 1, y1); y++) {
          const origin = at(x, y), right = at(x + 1, y), down = at(x, y + 1);
          jobs.push(loadTile(layer.getTileUrl({ x: ((x % n) + n) % n, y, z })).then((image) => ({ image, origin, right, down })));
        }
      }
      c.globalAlpha = layer.options.opacity == null ? 1 : layer.options.opacity;
      (await Promise.all(jobs)).forEach(({ image, origin, right, down }) => {
        if (!image) return;
        c.setTransform((right.x - origin.x) / 256 * k, (right.y - origin.y) / 256 * k, (down.x - origin.x) / 256 * k, (down.y - origin.y) / 256 * k, origin.x * k, origin.y * k);
        c.drawImage(image, 0, 0, 256.5, 256.5);
        drawn++;
      });
    }
    if (!drawn) throw new Error('The map tiles could not be read, so no figure was added. Check the connection and try again.');
    c.globalAlpha = 1;
    c.setTransform(k, 0, 0, k, 0, 0);
    drawLeafletLayers(c);
    c.setTransform(1, 0, 0, 1, 0, 0);
    const panel = drawingRouter.konvaManager.getPanel('map-overlay');
    if (panel) c.drawImage(drawingsCanvas(panel, { pixelRatio: k }), 0, 0);

    // North arrow, scale bar and attribution, each on a pale plate so they read on any imagery.
    const bearing = (typeof map.getBearing === 'function' && map.getBearing()) || 0;
    c.setTransform(k, 0, 0, k, 0, 0);
    const plate = (x, y, w, h) => { c.fillStyle = 'rgba(255,255,255,0.85)'; c.fillRect(x, y, w, h); c.fillStyle = c.strokeStyle = '#111'; };
    plate(8, 8, 34, 44);
    c.save();
    c.translate(25, 32);
    c.rotate(bearing * Math.PI / 180);
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(0, 14); c.lineTo(0, -12); c.moveTo(-5, -6); c.lineTo(0, -13); c.lineTo(5, -6);
    c.stroke();
    c.restore();
    c.textAlign = 'center';
    c.fillText('N', 25, 15);

    const centre = L.point(size.x / 2, size.y / 2);
    const metresPerPixel = map.distance(map.containerPointToLatLng(centre), map.containerPointToLatLng(centre.add([100, 0]))) / 100;
    const target = metresPerPixel * 120;
    const power = 10 ** Math.floor(Math.log10(target));
    const length = [5, 2, 1].map((step) => step * power).find((value) => value <= target);
    const barWidth = length / metresPerPixel;
    plate(8, size.y - 30, barWidth + 62, 22);
    c.fillRect(14, size.y - 21, barWidth, 3);
    c.textAlign = 'left';
    c.fillText(length >= 1000 ? `${length / 1000} km` : `${length} m`, barWidth + 20, size.y - 19);

    const credit = layers.map((layer) => layer.options.attribution).join(', ').replace(/&copy;/g, '©');
    c.font = '10px Inter, Arial, sans-serif';
    const creditWidth = c.measureText(credit).width + 10;
    plate(size.x - creditWidth, size.y - 16, creditWidth, 16);
    c.fillText(credit, size.x - creditWidth + 5, size.y - 8);

    const mapCentre = map.wrapLatLng(map.getCenter());
    const day = new Date().toISOString().slice(0, 10);
    const check = await checkFacts(day);
    let figure = canvas;
    if (check && check.chart) {
      // The terrain profile goes under the map, in the same figure.
      figure = el('canvas', { width: canvas.width, height: canvas.height + 170 * k });
      const f = figure.getContext('2d');
      f.fillStyle = '#fff';
      f.fillRect(0, 0, figure.width, figure.height);
      f.drawImage(canvas, 0, 0);
      f.drawImage(check.chart, 0, canvas.height + 24 * k, canvas.width, 140 * k);
      f.fillStyle = '#111';
      f.font = `bold ${11 * k}px Inter, Arial, sans-serif`;
      f.textBaseline = 'middle';
      f.fillText('Observer', 6 * k, canvas.height + 12 * k);
      f.textAlign = 'right';
      f.fillText('Target', canvas.width - 6 * k, canvas.height + 12 * k);
    }
    return {
      src: figure.toDataURL('image/jpeg', 0.9),
      caption: check ? check.caption : '',
      detail: `${check ? `${check.detail}\n` : ''}${label}. Centre ${degrees(mapCentre)}, zoom ${map.getZoom()}${bearing ? `, turned ${Math.round(bearing)}°` : ', north up'}. Tiles fetched ${day}; the imagery itself may be older.`,
      source: `${label} (${credit}), fetched ${day}${check ? `\n${check.source}` : ''}`
    };
  }

  async function sha256(dataUrl) {
    const bytes = Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(',') + 1)), (ch) => ch.charCodeAt(0));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  // The photos and their drawings as shown, cropped to the photos and drawn again at up to four
  // times the screen size so the figure is sharper than the panel.
  // What the photo figure button takes. With something selected: the photos selected (Shift adds
  // more) or under the selected drawings, plus selected drawings that are not on a photo, such as
  // text beside it. With nothing selected: every photo shown and every drawing in the panel.
  function figureSelection() {
    const panel = drawingRouter.konvaManager.getPanel('image');
    const onPhoto = (shape) => imageLayers.some((layer) => layer.id === shape.getAttr('anchorLayerId'));
    const ids = new Set(selectedLayerId == null ? [] : [selectedLayerId, ...alsoSelectedLayerIds]);
    const loose = [];
    const sel = !ids.size && drawingRouter.selection();
    if (sel && sel.panel.key === 'image') sel.shapes.forEach((shape) => (onPhoto(shape) ? ids.add(shape.getAttr('anchorLayerId')) : loose.push(shape)));
    if (ids.size || loose.length) return { photos: imageLayers.filter((layer) => ids.has(layer.id) && layer.visible), loose, chosen: true };
    return { photos: imageLayers.filter((layer) => layer.visible), loose: panel ? panel.orderedShapes().filter((shape) => shape.visible() && !onPhoto(shape)) : [], chosen: false };
  }

  function syncPhotoFigureButton() {
    const button = $('photoFigureBtn');
    if (!button) return;
    const { photos, loose, chosen } = figureSelection();
    // The label stays short: a long name is cut in the middle (keeping its end, often a number or
    // extension) and given in full in the tooltip; several photos are counted.
    const short = (name) => (name.length > 24 ? `${name.slice(0, 14)}…${name.slice(-8)}` : name);
    button.textContent = !chosen ? 'Add photo view to report'
      : loose.length ? 'Add selection to report'
      : photos.length > 1 ? `Add ${photos.length} photos to report` : `Add ${short(photos[0].name)} to report`;
    const parts = [...photos.map((layer) => layer.name), ...(loose.length ? [`${loose.length} ${loose.length > 1 ? 'drawings' : 'drawing'} beside the photos`] : [])];
    button.title = chosen
      ? `Adds ${parts.join(', ')}, with the drawings and pins on the photos, as framed now, to the report as one figure. Shift-click photos or drawings to add or take out more; click an empty part of the panel to add everything.`
      : 'Adds every photo shown and every drawing, as framed now, to the report as one figure. Select photos or drawings first, Shift-clicking for more, to add only those.';
  }

  async function capturePhoto({ photos: shown, loose } = figureSelection()) {
    if (!shown.length && !loose.length) throw new Error('There is nothing to add. Add a photo on the right first.');
    const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    const grow = (x, y) => {
      box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x);
      box.y0 = Math.min(box.y0, y); box.y1 = Math.max(box.y1, y);
    };
    const placed = shown.map((layer) => {
      const w = layer.image.width * layer.scale, h = layer.image.height * layer.scale;
      const cx = layer.x + w / 2, cy = layer.y + h / 2;
      const turn = (layer.rotation || 0) * Math.PI / 180;
      [[-w, -h], [w, -h], [-w, h], [w, h]].forEach(([dx, dy]) => grow(
        (cx + (dx * Math.cos(turn) - dy * Math.sin(turn)) / 2) * imageZoom + imagePanX,
        (cy + (dx * Math.sin(turn) + dy * Math.cos(turn)) / 2) * imageZoom + imagePanY));
      return { layer, w, h, cx, cy, turn };
    });
    // Drawings beside the photos widen the figure to take them in, with their arrow measurements.
    const extras = loose.flatMap((shape) => [shape, shape._measurementLabel].filter((node) => node && !node.isDestroyed?.()));
    extras.forEach((node) => {
      const r = node.getClientRect();
      grow(r.x - 6, r.y - 6);
      grow(r.x + r.width + 6, r.y + r.height + 6);
    });
    const x0 = Math.max(0, Math.floor(box.x0)), y0 = Math.max(0, Math.floor(box.y0));
    const width = Math.min(imageCanvas.width, Math.ceil(box.x1)) - x0;
    const height = Math.min(imageCanvas.height, Math.ceil(box.y1)) - y0;
    if (width < 2 || height < 2) throw new Error('What you chose is outside the view. Double-click the photo panel to bring it back, then try again.');

    const k = Math.max(1, Math.min(4, 2400 / width));
    const canvas = el('canvas', { width: Math.round(width * k), height: Math.round(height * k) });
    const c = canvas.getContext('2d');
    c.fillStyle = '#fff';
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.setTransform(imageZoom * k, 0, 0, imageZoom * k, (imagePanX - x0) * k, (imagePanY - y0) * k);
    placed.forEach(({ layer, w, h, cx, cy, turn }) => {
      c.save();
      c.translate(cx, cy);
      c.rotate(turn);
      c.globalAlpha = layer.opacity;
      c.drawImage(layer.image, -w / 2, -h / 2, w, h);
      c.restore();
    });
    c.setTransform(1, 0, 0, 1, 0, 0);
    // Photos not chosen, with their drawings, are hidden for a moment, the way Hide in the Layers
    // list does it, and so are drawings beside the photos that were not chosen, so the figure
    // holds only what was chosen.
    const panel = drawingRouter.konvaManager.getPanel('image');
    const others = imageLayers.filter((layer) => layer.visible && !shown.includes(layer));
    const strays = panel ? panel.orderedShapes()
      .filter((shape) => shape.visible() && !loose.includes(shape) && !imageLayers.some((layer) => layer.id === shape.getAttr('anchorLayerId')))
      .flatMap((shape) => [shape, shape._measurementLabel].filter(Boolean)) : [];
    const setShown = (visible) => {
      others.forEach((layer) => { layer.visible = visible; syncDrawingsWithLayer(layer.id); });
      strays.forEach((node) => node.visible(visible));
    };
    setShown(false);
    try {
      if (panel) c.drawImage(drawingsCanvas(panel, { x: x0, y: y0, width, height, pixelRatio: k }), 0, 0);
    } finally {
      setShown(true);
    }

    const files = [];
    for (const { layer } of placed) {
      files.push(layer.image.src.startsWith('data:') ? `${layer.name} (SHA-256 ${await sha256(layer.image.src)})` : layer.name);
    }
    return {
      src: canvas.toDataURL('image/jpeg', 0.9),
      caption: '',
      detail: [
        shown.length ? `${shown.length > 1 ? 'Photos' : 'Photo'}: ${shown.map((layer) => layer.name).join(', ')}.` : '',
        loose.length ? (shown.length ? 'With drawings or text added beside the photos in Geolocator.' : 'Drawings or text made in Geolocator, without a photo.') : ''
      ].filter(Boolean).join(' '),
      source: files.join('; ')
    };
  }

  async function addExhibit(kind) {
    try {
      if (report.exhibits.length >= MAX_FIGURES) throw new Error(`A report holds at most ${MAX_FIGURES} figures. Remove one first.`);
      // The 3D view opens by itself in Line of sight; the figure is of the 2D map under it.
      if (kind === 'map' && mapMode === 'los' && currentView === '3d') {
        toggleMapView();
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      if (kind === 'map' && currentView !== '2d') throw new Error('Figures are taken from the 2D map. Go back to the map first.');
      report.exhibits.push(await { map: captureMap, photo: capturePhoto, street: captureStreet }[kind]());
      changed();
      render();
      showToast(`Added to the report as figure ${report.exhibits.length}. Open Report, in the top bar, to caption it.`, { type: 'success' });
    } catch (error) {
      console.error('Report figure failed:', error);
      showToast(error.message, { type: 'error', duration: 8000 });
    }
  }

  /* ----- The page ----- */

  function figure(exhibit, index) {
    const move = (by) => {
      const to = index + by;
      if (to < 0 || to >= report.exhibits.length) return;
      report.exhibits.splice(to, 0, report.exhibits.splice(index, 1)[0]);
      changed();
      render();
    };
    const remove = async () => {
      if (!await confirmAction(`Remove figure ${index + 1} from the report? It cannot be brought back.`, 'Remove')) return;
      report.exhibits.splice(index, 1);
      changed();
      render();
    };
    const button = (text, onclick, disabled = false) => el('button', { className: 'btn sm', type: 'button', textContent: text, onclick, disabled });
    return el('figure', {},
      el('img', { src: exhibit.src, alt: exhibit.caption || `Figure ${index + 1}` }),
      el('figcaption', {}, el('b', { textContent: `Figure ${index + 1}. ` }), editable('span', exhibit, 'caption', 'Say what this figure shows')),
      el('p', { className: 'meta', textContent: exhibit.detail }),
      el('div', { className: 'row no-print' },
        button('Move up', () => move(-1), index === 0),
        button('Move down', () => move(1), index === report.exhibits.length - 1),
        button('Remove', remove)));
  }

  function keyRow(pin) {
    const feature = report.features[pin.label] || (report.features[pin.label] = { name: '', text: '' });
    const badge = el('span', { className: 'pin-badge', textContent: pin.label });
    badge.style.background = pin.colour;
    const where = [...pin.photos, ...(pin.latlng ? ['map'] : [])].join(', ');
    return el('tr', {},
      el('td', {}, badge),
      el('td', {}, editable('div', feature, 'name', 'Name of the feature')),
      el('td', {}, editable('div', feature, 'text', 'What is seen in the photo and how it matches the map')),
      el('td', { className: 'meta' }, where, pin.latlng ? el('div', { textContent: degrees(map.wrapLatLng(pin.latlng)) }) : null));
  }

  function render() {
    const page = $('reportPage');
    if (!page) return;
    const list = pins().filter((pin) => pin.label.toUpperCase() !== 'C');
    const camera = pins().find((pin) => pin.label.toUpperCase() === 'C' && pin.latlng);

    const confidence = el('select', { className: 'confidence', onchange: () => { report.confidence = confidence.value; confidence.dataset.set = confidence.value; changed(); } },
      el('option', { value: '', textContent: 'Confidence: choose' }),
      ...CONFIDENCE.map((value) => el('option', { value, textContent: `Confidence: ${value.toLowerCase()}` })));
    confidence.value = CONFIDENCE.includes(report.confidence) ? report.confidence : '';
    confidence.dataset.set = confidence.value;
    confidence.setAttribute('aria-label', 'Confidence in the conclusion');

    const draft = el('button', { className: 'btn sm no-print', type: 'button', textContent: 'Draft from this project', title: 'Writes a first version from the figures, photos and Match pins, for you to edit', onclick: draftMethodology });
    const sources = [...new Set(report.exhibits.flatMap((exhibit) => exhibit.source.split('\n')).filter(Boolean))];
    page.replaceChildren(
      editable('h1', report, 'title', 'Title of the report'),
      editable('p', report, 'claim', 'What is being checked: the photo or video, where it came from, and what is claimed about where it was taken', 'lead'),
      el('section', { className: 'report-verdict' },
        el('h2', { textContent: 'Conclusion' }),
        confidence,
        editable('p', report, 'conclusion', 'Where it was taken, and the main reasons'),
        camera
          ? el('p', {}, el('b', { textContent: 'Camera position: ' }), `${degrees(map.wrapLatLng(camera.latlng))} (latitude, longitude, WGS 84)`)
          : el('p', { className: 'hint no-print', textContent: 'To give the camera position here, place a Match pin on the map where the camera stood, then double-click it and rename it C.' })),
      el('section', {},
        el('h2', { textContent: 'Methodology' }),
        editable('p', report, 'methodology', 'How the location was tested: what was compared, with which imagery and data, and which checks were made'),
        draft),
      el('section', { className: 'report-figures' },
        ...(report.exhibits.length
          ? report.exhibits.map(figure)
          : [el('p', { className: 'hint no-print', textContent: 'No figures yet. Go back to the workbench, set up the map or the photo the way the figure should look, and use Add map to report or Add photo view to report.' })])),
      el('section', {},
        el('h2', { textContent: 'Matched features' }),
        list.length
          ? el('table', { className: 'report-key' },
            el('thead', {}, el('tr', {}, ...['', 'Feature', 'What matches', 'Marked on'].map((text) => el('th', { textContent: text })))),
            el('tbody', {}, ...list.map(keyRow)))
          : el('p', { className: 'hint no-print', textContent: 'No Match pins yet. With the Match tool, the numbered circle at the end of the drawing tools, click a feature in each photo where it appears and on the map (in Draw mode). Each feature is listed here.' })),
      el('section', {},
        el('h2', { textContent: 'Limits' }),
        editable('p', report, 'limits', 'What this does not establish, and what could change the conclusion')),
      el('section', {},
        el('h2', { textContent: 'Sources' }),
        sources.length ? el('ul', {}, ...sources.map((text) => el('li', { textContent: text }))) : null,
        editable('p', report, 'author', 'Prepared by'),
        el('p', { className: 'meta', textContent: `Prepared with Geolocator (Investigations Lab). Printed ${new Date().toISOString().slice(0, 10)}.` })));
  }

  // A first version of the methodology, from what the project holds. Only what can be read from
  // the figures and pins is stated; the rest is for the author to add.
  async function draftMethodology() {
    if (report.methodology && !await confirmAction('Replace the methodology text with a new draft from this project?', 'Replace')) return;
    const sources = report.exhibits.map((exhibit) => exhibit.source).join('\n');
    const has = (text) => sources.includes(text);
    const list = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items[0] || '');
    const photos = imageLayers.filter((layer) => !/protractor/i.test(layer.name)).map((layer) => layer.name);
    const backgrounds = ['OpenStreetMap street map', 'Esri World Imagery', 'Google Maps road map', 'Google satellite imagery'].filter(has);
    const features = pins().filter((pin) => pin.label.toUpperCase() !== 'C');
    const both = features.filter((pin) => pin.photos.length && pin.latlng);
    const dates = [...new Set(sources.match(/fetched \d{4}-\d\d-\d\d/g) || [])].map((text) => text.slice(8));
    const parts = [];
    if (photos.length || backgrounds.length) {
      parts.push(`${photos.length ? `The ${photos.length > 1 ? 'photos' : 'photo'} ${list(photos)} ${photos.length > 1 ? 'were' : 'was'}` : 'The material was'} compared with ${backgrounds.length ? list(backgrounds) : 'map imagery'} in Geolocator.`);
    }
    if (features.length) {
      parts.push(`${features.length} ${features.length > 1 ? 'features' : 'feature'} visible in the ${photos.length > 1 ? 'photos' : 'photo'} ${features.length > 1 ? 'were' : 'was'} identified${both.length ? `, ${both.length} of them also on the map` : ''}. Each is numbered alike in the figures and listed under Matched features with its position.`);
    }
    if (has('Mapterhorn')) parts.push('Line of sight between the camera position and the target was checked against the Mapterhorn elevation model (about 20 m per pixel). It represents bare terrain, without buildings or trees, and allows for the curve of the Earth and normal refraction.');
    if (has('SunCalc')) parts.push('The position of the sun and the direction of shadows were computed with SunCalc for the place and the date and time stated in the figure, to compare with the shadows in the material.');
    if (has('Overpass')) parts.push('Features mapped in OpenStreetMap around the location were listed through the Overpass API. OpenStreetMap is only as complete as local mapping.');
    if (has('Panoramax')) parts.push('Street-level photos published on Panoramax near the location were compared with the material; each is credited in its figure.');
    if (dates.length) parts.push(`Map tiles and data were retrieved on ${list(dates)}. The capture date of satellite imagery varies by area and is not always known.`);
    if (!parts.length) {
      showToast('There is nothing to draft from yet. Add figures or Match pins first.', { type: 'error' });
      return;
    }
    report.methodology = parts.join('\n\n');
    changed();
    render();
  }

  function openReport() {
    render();
    $('reportView').hidden = false;
    document.body.classList.add('report-open');
  }

  function closeReport() {
    $('reportView').hidden = true;
    document.body.classList.remove('report-open');
  }

  // From a project file or the copy kept in the browser: only the known fields, as text.
  function set(data) {
    const text = (value) => (typeof value === 'string' ? value : '');
    report = blank();
    if (data && typeof data === 'object') {
      TEXT_FIELDS.forEach((key) => { report[key] = text(data[key]); });
      report.exhibits = (Array.isArray(data.exhibits) ? data.exhibits : [])
        .filter((item) => item && /^data:image\/jpeg;base64,/.test(item.src))
        .slice(0, MAX_FIGURES)
        .map((item) => ({ src: item.src, caption: text(item.caption), detail: text(item.detail), source: text(item.source) }));
      Object.entries(data.features && typeof data.features === 'object' ? data.features : {}).forEach(([key, item]) => {
        if (item) report.features[key] = { name: text(item.name), text: text(item.text) };
      });
    }
    render();
  }

  window.addExhibit = addExhibit;
  window.syncPhotoFigureButton = syncPhotoFigureButton;
  window.openReport = openReport;
  window.closeReport = closeReport;
  window.GeolocatorReport = { get: () => report, set };
})();
