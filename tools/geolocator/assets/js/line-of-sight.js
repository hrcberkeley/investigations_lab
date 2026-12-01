/* ========== LINE OF SIGHT FUNCTIONALITY ========== */
let losPointA = null, losPointB = null;
let losMarkerA = null, losMarkerB = null;
let losLine = null;
let elevationOverlay = null;
let losMarkerAWasVisible = false;
let losMarkerBWasVisible = false;
let losLineWasVisible = false;
let losDetachedView = '2d';

function detachLOSMode() {
  losMarkerAWasVisible = !!(losMarkerA && map.hasLayer(losMarkerA));
  if (losMarkerAWasVisible) {
    map.removeLayer(losMarkerA);
  }

  losMarkerBWasVisible = !!(losMarkerB && map.hasLayer(losMarkerB));
  if (losMarkerBWasVisible) {
    map.removeLayer(losMarkerB);
  }

  losLineWasVisible = !!(losLine && map.hasLayer(losLine));
  if (losLineWasVisible) {
    map.removeLayer(losLine);
  }

  losDetachedView = currentView === '3d' ? '3d' : '2d';
  if (currentView === '3d') {
    toggleMapView();
  }
}

function restoreLOSMode() {
  if (losMarkerA && losMarkerAWasVisible && !map.hasLayer(losMarkerA)) {
    losMarkerA.addTo(map);
  }

  if (losMarkerB && losMarkerBWasVisible && !map.hasLayer(losMarkerB)) {
    losMarkerB.addTo(map);
  }

  if (losLine && losLineWasVisible && !map.hasLayer(losLine)) {
    losLine.addTo(map);
  }

  if (losDetachedView === '3d' && losPointA && losPointB) {
    initialize3DView();
  }

  updateLOSStatus();
  if (losPointA && losPointB && document.getElementById('losProfile').hidden) updateTerrainProfile();
  losDetachedView = '2d';
  losMarkerAWasVisible = false;
  losMarkerBWasVisible = false;
  losLineWasVisible = false;
}

function toggleElevationOverlay() {
  if (!elevationOverlay) {
    const opacitySlider = document.getElementById('elevationOpacity');
    const opacity = opacitySlider ? (parseInt(opacitySlider.value, 10) / 100) : 0.6;
    elevationOverlay = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}',
      { maxNativeZoom: 16, maxZoom: 22, opacity, attribution: 'Hillshade &copy; Esri' }
    );
    elevationOverlay.addTo(map);
    setTimeout(() => applyElevationOverlayStyles(), 0);
    const ctl = document.getElementById('elevationOpacityControl');
    if (ctl) ctl.hidden = false;
    document.getElementById('elevationToggle').textContent = 'Hide the shaded relief';
  } else {
    map.removeLayer(elevationOverlay);
    elevationOverlay = null;
    const ctl = document.getElementById('elevationOpacityControl');
    if (ctl) ctl.hidden = true;
    document.getElementById('elevationToggle').textContent = 'Show shaded relief on the 2D map';
  }
}

function setElevationOpacity(value) {
  if (!elevationOverlay) return;
  const opacity = Math.max(0, Math.min(1, parseInt(value, 10) / 100));
  elevationOverlay.setOpacity(opacity);
  applyElevationOverlayStyles();
}

function setElevationEnhance(value) {
  const contrast = Math.max(100, Math.min(220, parseInt(value, 10)));
  applyElevationOverlayStyles(contrast);
}

function applyElevationOverlayStyles(contrastOverride) {
  if (!elevationOverlay || !map) return;
  // M3: scope the scan to the elevation overlay's OWN tile container instead of
  // every tile img in the document (the old query hit base-map + satellite tiles
  // too — hundreds of nodes once zoomed in). L.GridLayer.getContainer() returns
  // this layer's own <div class="leaflet-layer">.
  const layerEl = (typeof elevationOverlay.getContainer === 'function')
    ? elevationOverlay.getContainer()
    : null;
  const tiles = layerEl ? layerEl.querySelectorAll('img') : [];
  const desiredOpacity = typeof elevationOverlay.options.opacity === 'number' ? elevationOverlay.options.opacity : 0.6;
  const enhanceInput = document.getElementById('elevationEnhance');
  const enhanceRaw = contrastOverride || (enhanceInput ? parseInt(enhanceInput.value, 10) : 135);
  const blendSelect = document.getElementById('elevationBlend');
  let blend = blendSelect ? blendSelect.value : 'multiply';
  if (blendSelect && !blendSelect.dataset.userSet) {
    if (currentLayer === 'satellite' || currentLayer === 'google') {
      blend = 'screen';
      blendSelect.value = 'screen';
    } else {
      blend = 'multiply';
      blendSelect.value = 'multiply';
    }
  }
  const intensity = Math.max(0, Math.min(1, (enhanceRaw - 100) / 120));
  let contrastPct = 110 + Math.round(50 * intensity);
  let brightnessPct = 100 - Math.round(40 * intensity);
  let saturatePct = 110 - Math.round(20 * intensity);
  if (blend === 'screen') {
    brightnessPct = Math.max(40, brightnessPct - 10);
  }
  tiles.forEach(img => {
    img.style.mixBlendMode = blend;
    img.style.opacity = String(desiredOpacity);
    img.style.filter = `contrast(${contrastPct}%) brightness(${brightnessPct}%) saturate(${saturatePct}%)`;
    img.style.willChange = 'filter, opacity';
    img.decoding = 'async';
    img.loading = 'lazy';
  });
}

function setElevationBlend(mode) {
  const blendSelect = document.getElementById('elevationBlend');
  if (blendSelect) blendSelect.dataset.userSet = '1';
  applyElevationOverlayStyles();
}

function updateLOSStatus() {
  const statusEl = document.getElementById('losStatus');
  if (!losPointA) {
    statusEl.textContent = 'Click the observer\'s position.';
  } else if (!losPointB) {
    statusEl.textContent = 'Now click the target.';
  } else {
    const distance = L.latLng(losPointA).distanceTo(losPointB);
    const bearing = calculateBearing(losPointA, losPointB);
    const km = distance >= 1000 ? `${(distance / 1000).toFixed(2)} km` : `${Math.round(distance)} m`;
    statusEl.innerHTML = '';
    statusEl.append('The target is ');
    const b1 = document.createElement('b'); b1.textContent = km;
    const b2 = document.createElement('b'); b2.textContent = `${Math.round(bearing)}°`;
    statusEl.append(b1, ' away on a bearing of ', b2, '.');
  }
}

function handleLOSClick(latlng) {
  if (!losPointA) {
    losPointA = latlng;
    losMarkerA = L.marker(latlng, {
      icon: LeafletIconAssets.createIcon('green')
    }).addTo(map).bindPopup('Observer');
    updateLOSStatus();
  } else if (!losPointB) {
    losPointB = latlng;
    losMarkerB = L.marker(latlng, {
      icon: LeafletIconAssets.createIcon('blue')
    }).addTo(map).bindPopup('Target');
    if (typeof markProjectDirty === 'function') markProjectDirty();

    losLine = L.polyline([losPointA, losPointB], {
      color: '#c8102e',
      weight: 3,
      opacity: 0.8,
      dashArray: '10, 10'
    }).addTo(map);

    updateLOSStatus();
    // Points restored from a project in another mode wait until Line of sight is opened, so the
    // elevation server is only contacted for a check the user is looking at.
    if (mapMode === 'los') {
      updateTerrainProfile();
      initialize3DView();
    }
  } else {
    clearLineOfSight();
    handleLOSClick(latlng);
  }
}

// The check as project files keep it: the two points and the two heights.
const LosState = {
  get: () => (losPointA && losPointB ? { a: [losPointA.lat, losPointA.lng], b: [losPointB.lat, losPointB.lng], eye: readHeight('losObserverHeight'), target: readHeight('losTargetHeight') } : null),
  set(state) {
    clearLineOfSight();
    if (!state) return;
    document.getElementById('losObserverHeight').value = state.eye;
    document.getElementById('losTargetHeight').value = state.target;
    handleLOSClick(L.latLng(state.a));
    handleLOSClick(L.latLng(state.b));
    if (mapMode !== 'los') detachLOSMode();
  }
};

function clearLineOfSight() {
  losPointA = null;
  losPointB = null;
  
  if (losMarkerA) {
    map.removeLayer(losMarkerA);
    losMarkerA = null;
  }
  if (losMarkerB) {
    map.removeLayer(losMarkerB);
    losMarkerB = null;
  }
  if (losLine) {
    map.removeLayer(losLine);
    losLine = null;
  }
  
  if (currentView === '3d') {
    toggleMapView();
  }
  
  if (window.map3D) {
    try {
      window.map3D.remove();
    } catch (e) {
      console.warn('Error removing map3D:', e);
    }
    window.map3D = null;
  }
  if (window.map3DResizer) { window.map3DResizer.disconnect(); window.map3DResizer = null; }

  profileRequest++;
  updateTerrainProfile();
  updateLOSStatus();
  if (typeof markProjectDirty === 'function') markProjectDirty();
  losMarkerAWasVisible = false;
  losMarkerBWasVisible = false;
  losLineWasVisible = false;
}

function hide3DView() {
  document.getElementById('view3DContainer').classList.remove('active');
}

// Open, keyless terrain: Mapterhorn terrain-RGB tiles (terrarium encoding, 512 px).
// ponytail: zoom 12 (about 20 m per pixel) everywhere, because finer zooms exist only in parts
// of Europe and return 404 elsewhere; read Mapterhorn's coverage index if finer detail matters.
const DEM_TILES = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
const DEM_MAX_ZOOM = 12;
const DEM_ATTRIBUTION = '<a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">Mapterhorn</a>';

function build3DStyle() {
  const satellite = currentLayer === 'satellite';
  const google = currentLayer === 'google' || currentLayer === 'googlemap';
  const sources = {
    base: google
      ? { type: 'raster', tileSize: 256, maxzoom: 21, tiles: ['0', '1', '2', '3'].map(s => `https://mt${s}.google.com/vt/lyrs=${currentLayer === 'googlemap' ? 'm' : 's'}&x={x}&y={y}&z={z}`), attribution: '&copy; Google' }
      : satellite
      ? { type: 'raster', tileSize: 256, maxzoom: 19, tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], attribution: 'Imagery &copy; Esri' }
      : { type: 'raster', tileSize: 256, maxzoom: 19, tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], attribution: '&copy; OpenStreetMap contributors' },
    dem: { type: 'raster-dem', tiles: [DEM_TILES], encoding: 'terrarium', tileSize: 512, maxzoom: DEM_MAX_ZOOM, attribution: DEM_ATTRIBUTION },
    openfreemap: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a>' }
  };
  const layers = [{ id: 'base', type: 'raster', source: 'base' }];
  if (satellite) {
    sources.labels = { type: 'raster', tileSize: 256, tiles: ['a', 'b', 'c', 'd'].map(s => `https://${s}.basemaps.cartocdn.com/light_only_labels/{z}/{x}/{y}.png`), attribution: 'Labels &copy; CARTO' };
    layers.push({ id: 'labels', type: 'raster', source: 'labels' });
  }
  layers.push({
    id: 'buildings',
    type: 'fill-extrusion',
    source: 'openfreemap',
    'source-layer': 'building',
    minzoom: 13,
    filter: ['!=', ['get', 'hide_3d'], true],
    paint: {
      'fill-extrusion-color': '#d8d2c4',
      'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 0],
      'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
      'fill-extrusion-opacity': 0.85
    }
  });
  return {
    version: 8,
    sources,
    layers,
    // Exaggeration stays at 1 so heights seen in the view are true heights.
    terrain: { source: 'dem', exaggeration: 1 },
    sky: { 'sky-color': '#9ec5e8', 'horizon-color': '#e8eef4', 'sky-horizon-blend': 0.6 }
  };
}

async function initialize3DView() {
  if (!losPointA || !losPointB) return;

  let maplibregl;
  try {
    maplibregl = await loadMapLibre();
  } catch (error) {
    showToast(`The 3D view could not be loaded: ${error.message}`, { type: 'error' });
    return;
  }

  const distance = L.latLng(losPointA.lat, losPointA.lng).distanceTo(L.latLng(losPointB.lat, losPointB.lng));
  const bearing = calculateBearing(losPointA, losPointB);

  document.getElementById('view3DDistance').textContent = `${(distance / 1000).toFixed(2)} km`;
  document.getElementById('view3DBearing').textContent = `${Math.round(bearing)}°`;

  if (currentView === '2d') {
    toggleMapView();
  }

  if (window.map3D) {
    window.map3D.remove();
  }

  const a = [losPointA.lng, losPointA.lat];
  const b = [losPointB.lng, losPointB.lat];
  window.map3D = new maplibregl.Map({
    container: 'map3DContainer',
    style: build3DStyle(),
    bounds: [[Math.min(a[0], b[0]), Math.min(a[1], b[1])], [Math.max(a[0], b[0]), Math.max(a[1], b[1])]],
    fitBoundsOptions: { padding: 80, maxZoom: 16 },
    pitch: 60,
    bearing,
    maxPitch: 85
  });
  // The container can be hidden or resized after creation (panel toggles, splitter),
  // which leaves MapLibre drawing a blank 0x0 canvas until it is told to resize.
  const container3D = document.getElementById('map3DContainer');
  if (window.map3DResizer) window.map3DResizer.disconnect();
  window.map3DResizer = new ResizeObserver(() => window.map3D && window.map3D.resize());
  window.map3DResizer.observe(container3D);

  window.map3D.on('load', () => {
    window.map3D.addSource('route', {
      type: 'geojson',
      data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [a, b] } }
    });
    window.map3D.addLayer({
      id: 'route',
      type: 'line',
      source: 'route',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#c8102e', 'line-width': 3, 'line-opacity': 0.9 }
    });

    new maplibregl.Marker({ color: '#2ecc71' })
      .setLngLat(a)
      .setPopup(new maplibregl.Popup().setText('Observer'))
      .addTo(window.map3D);
    new maplibregl.Marker({ color: '#e74c3c' })
      .setLngLat(b)
      .setPopup(new maplibregl.Popup().setText('Target'))
      .addTo(window.map3D);

    setup3DViewCanvas();
  });

  window.map3D.addControl(new maplibregl.NavigationControl({ visualizePitch: true }));
}

/* ---------- Terrain profile between the observer and the target ---------- */
const EARTH_RADIUS_M = 6371000;
const REFRACTION_K = 0.13; // standard atmospheric refraction coefficient
const demTileCache = new Map();
let profileRequest = 0;

function demTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (!demTileCache.has(key)) {
    const url = DEM_TILES.replace('{z}', z).replace('{x}', x).replace('{y}', y);
    demTileCache.set(key, fetch(url)
      .then((response) => {
        if (!response.ok) throw new Error(`elevation tile ${key} returned HTTP ${response.status}`);
        return response.blob();
      })
      .then((blob) => createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }))
      .then((image) => {
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(image, 0, 0);
        return { size: image.width, data: ctx.getImageData(0, 0, image.width, image.height).data };
      })
      .catch((error) => {
        demTileCache.delete(key);
        throw error;
      }));
  }
  return demTileCache.get(key);
}

async function demElevation(lat, lng, z) {
  const n = 2 ** z;
  const fx = (lng + 180) / 360 * n;
  const fy = (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * n;
  const x = Math.floor(fx);
  const y = Math.floor(fy);
  const tile = await demTile(z, ((x % n) + n) % n, y);
  const px = Math.min(tile.size - 1, Math.floor((fx - x) * tile.size));
  const py = Math.min(tile.size - 1, Math.floor((fy - y) * tile.size));
  const i = (py * tile.size + px) * 4;
  return tile.data[i] * 256 + tile.data[i + 1] + tile.data[i + 2] / 256 - 32768;
}

// profile: [{ d: metres from the observer, h: ground elevation }]. Pure, so scripts/test-los.js can check it.
function sightlineVerdict(profile, observerHeight, targetHeight) {
  const total = profile[profile.length - 1].d;
  const eye = profile[0].h + observerHeight;
  const top = profile[profile.length - 1].h + targetHeight;
  const effectiveRadius = EARTH_RADIUS_M / (1 - REFRACTION_K);
  const points = profile.map(({ d, h }) => ({ d, ground: h + d * (total - d) / (2 * effectiveRadius), ray: eye + (top - eye) * d / total }));
  let worst = null;
  for (let i = 1; i < points.length - 1; i++) {
    const clearance = points[i].ray - points[i].ground;
    if (!worst || clearance < worst.clearance) worst = { d: points[i].d, clearance };
  }
  return { visible: !worst || worst.clearance > 0, worst, eye, top, points };
}

function readHeight(id) {
  const value = parseFloat(document.getElementById(id).value);
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

async function updateTerrainProfile() {
  const box = document.getElementById('losProfile');
  if (!losPointA || !losPointB) {
    box.hidden = true;
    return;
  }
  const request = ++profileRequest;
  const verdictEl = document.getElementById('losVerdict');
  box.hidden = false;
  verdictEl.textContent = 'Reading the terrain between the two points.';
  document.getElementById('losProfileChart').innerHTML = '';

  const total = L.latLng(losPointA).distanceTo(losPointB);
  const zoom = Math.max(5, Math.min(DEM_MAX_ZOOM, Math.floor(Math.log2(120000 / Math.max(total / 1000, 0.001)))));
  const samples = Math.max(32, Math.min(400, Math.round(total / 20)));
  let profile;
  try {
    // ponytail: points are spaced evenly in latitude and longitude, which matches the straight
    // line drawn on the map; for lines of hundreds of kilometres a great-circle path would differ.
    profile = await Promise.all(Array.from({ length: samples + 1 }, (_, i) => {
      const t = i / samples;
      const lat = losPointA.lat + (losPointB.lat - losPointA.lat) * t;
      const lng = losPointA.lng + (losPointB.lng - losPointA.lng) * t;
      return demElevation(lat, lng, zoom).then((h) => ({ d: total * t, h }));
    }));
  } catch (error) {
    if (request === profileRequest) verdictEl.textContent = `The terrain could not be read: ${error.message}.`;
    return;
  }
  if (request !== profileRequest) return;

  const result = sightlineVerdict(profile, readHeight('losObserverHeight'), readHeight('losTargetHeight'));
  drawTerrainProfile(result, total);
  const km = (m) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);
  const where = result.worst ? ` at ${km(result.worst.d)} from the observer` : '';
  verdictEl.textContent = result.visible
    ? `Visible over the terrain. The sightline passes at least ${Math.round(result.worst ? result.worst.clearance : 0)} m above the ground${where}.`
    : `Blocked by the terrain. The ground rises ${Math.round(-result.worst.clearance)} m above the sightline${where}.`;
  document.getElementById('losGround').textContent =
    `The ground is about ${Math.round(profile[0].h)} m above sea level at the observer and ${Math.round(profile[profile.length - 1].h)} m at the target. The vertical line marks the closest point${result.visible ? '' : ', where the view is blocked'}.`;
}

function drawTerrainProfile(result, total) {
  const W = 320, H = 140, pad = 4;
  const values = result.points.flatMap((p) => [p.ground, p.ray]);
  const min = Math.min(...values), max = Math.max(...values);
  const span = Math.max(max - min, 1);
  const x = (d) => (d / total) * W;
  const y = (h) => H - pad - ((h - min) / span) * (H - 2 * pad);
  const ground = result.points.map((p) => `${x(p.d).toFixed(1)},${y(p.ground).toFixed(1)}`).join(' ');
  const colour = result.visible ? 'var(--good)' : 'var(--crit)';
  const ns = 'vector-effect="non-scaling-stroke"';
  let svg = `<polygon points="0,${H} ${ground} ${W},${H}" fill="var(--surface-2)" stroke="var(--ink-2)" stroke-width="1" ${ns}/>`;
  svg += `<line x1="0" y1="${y(result.eye).toFixed(1)}" x2="${W}" y2="${y(result.top).toFixed(1)}" stroke="${colour}" stroke-width="2" stroke-dasharray="6 4" ${ns}/>`;
  if (result.worst) {
    const p = result.points.find((q) => q.d === result.worst.d);
    svg += `<line x1="${x(p.d).toFixed(1)}" y1="0" x2="${x(p.d).toFixed(1)}" y2="${H}" stroke="${colour}" stroke-width="1" ${ns}/>`;
  }
  document.getElementById('losProfileChart').innerHTML = svg;
}

function setup3DViewCanvas() {
  if (typeof drawingRouter !== 'undefined') {
    const panel = drawingRouter.konvaManager.getPanel('view3d');
    if (panel) panel.resize();
  }
}

function calculateBearing(from, to) {
  const lat1 = from.lat * Math.PI / 180;
  const lat2 = to.lat * Math.PI / 180;
  const dLng = (to.lng - from.lng) * Math.PI / 180;
  
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  const bearing = Math.atan2(y, x) * 180 / Math.PI;
  
  return (bearing + 360) % 360;
}
