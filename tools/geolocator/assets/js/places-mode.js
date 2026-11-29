/* ========== PLACES MODE FUNCTIONALITY ========== */
const osmCategories = {
  'Services & Amenities': [
    'amenity', 'shop', 'office', 'craft', 'emergency', 'healthcare', 
    'public_transport', 'religion', 'education', 'social_facility'
  ],
  'Tourism & Leisure': [
    'tourism', 'leisure', 'sport', 'attraction', 'accommodation'
  ],
  'Transportation': [
    'highway', 'railway', 'aeroway', 'waterway', 'route', 'public_transport'
  ],
  'Physical Features': [
    'natural', 'landuse', 'waterway', 'coastline', 'seamark'
  ],
  'Built Environment': [
    'building', 'man_made', 'barrier', 'power', 'telecom'
  ],
  'Administrative': [
    'place', 'boundary', 'admin_level', 'postal_code'
  ],
  'Historical & Cultural': [
    'historic', 'archaeological_site', 'memorial', 'monument'
  ],
  'Military & Security': [
    'military', 'security', 'defence'
  ],
  'Other': [
    'entrance', 'access', 'fee', 'opening_hours', 'website', 'phone', 'email'
  ]
};

const allOsmCategories = [...new Set(Object.values(osmCategories).flat())];

let activeFilters = new Set(allOsmCategories);
let allPlaces = [];

// Track drawn markers per summary category (e.g., "amenity: cafe")
let markersByCategory = new Map();
// Categories toggled off from the Discovery Summary
let hiddenSummaryCategories = new Set();

function initFilters() {
  const grid = document.getElementById('filterGrid');
  if (!grid) {
    console.error('Filter grid element not found');
    return;
  }
  grid.innerHTML = '';
  
  const processedCategories = new Set();
  
  Object.entries(osmCategories).forEach(([categoryName, categories]) => {
    const categoryDiv = document.createElement('div');
    categoryDiv.className = 'filter-category';
    
    // Filter out categories that have already been processed to avoid duplicates
    const uniqueCategories = categories.filter(cat => {
      if (processedCategories.has(cat)) {
        return false;
      }
      processedCategories.add(cat);
      return true;
    });
    
    categoryDiv.innerHTML = `
      <div class="category-header">
        <label><input type="checkbox" id="category_${categoryName}" checked onchange="toggleCategorySelection('${categoryName}')" class="category-checkbox">
        <span class="category-name">${categoryName}</span></label>
        <span class="category-count">${uniqueCategories.length}</span>
        <button type="button" class="toggle-icon category-toggle" aria-expanded="false" aria-label="Show the keys in ${categoryName}" onclick="toggleCategory('${categoryName}')">+</button>
      </div>
      <div class="category-items" id="items_${categoryName}" hidden>
        ${uniqueCategories.map(cat => `
          <div class="filter-item checked">
            <input type="checkbox" id="filter_${cat}" checked onchange="toggleFilter('${cat}')">
            <label for="filter_${cat}">${cat}</label>
          </div>
        `).join('')}
      </div>
    `;
    grid.appendChild(categoryDiv);
  });
  
  updateFilterCount();
}

function toggleCategory(categoryName) {
  const categoryItems = document.getElementById(`items_${categoryName}`);
  const toggle = categoryItems.previousElementSibling.querySelector('.category-toggle');
  categoryItems.hidden = !categoryItems.hidden;
  toggle.textContent = categoryItems.hidden ? '+' : '−';
  toggle.setAttribute('aria-expanded', String(!categoryItems.hidden));
}

function toggleCategorySelection(categoryName) {
  const categoryCheckbox = document.getElementById(`category_${categoryName}`);
  const categories = osmCategories[categoryName];
  const isChecked = categoryCheckbox.checked;
  
  categories.forEach(cat => {
    const checkbox = document.getElementById(`filter_${cat}`);
    if (checkbox) { // Only process if checkbox exists (i.e., it's unique)
      const item = checkbox.parentElement;
      
      if (isChecked) {
        activeFilters.add(cat);
        checkbox.checked = true;
        item.classList.add('checked');
      } else {
        activeFilters.delete(cat);
        checkbox.checked = false;
        item.classList.remove('checked');
      }
    }
  });
  
  updateFilterCount();
  if (allPlaces.length > 0) filterAndDrawPlaces();
}

function toggleFilter(category) {
  const checkbox = document.getElementById(`filter_${category}`);
  const item = checkbox.parentElement;
  
  if (checkbox.checked) {
    activeFilters.add(category);
    item.classList.add('checked');
  } else {
    activeFilters.delete(category);
    item.classList.remove('checked');
  }
  
  updateCategoryCheckboxState(category);
  
  updateFilterCount();
  if (allPlaces.length > 0) filterAndDrawPlaces();
}

function updateCategoryCheckboxState(category) {
  for (const [categoryName, categories] of Object.entries(osmCategories)) {
    if (categories.includes(category)) {
      const categoryCheckbox = document.getElementById(`category_${categoryName}`);
      const selectedInCategory = categories.filter(cat => activeFilters.has(cat));
      
      if (selectedInCategory.length === 0) {
        categoryCheckbox.checked = false;
        categoryCheckbox.indeterminate = false;
      } else if (selectedInCategory.length === categories.length) {
        categoryCheckbox.checked = true;
        categoryCheckbox.indeterminate = false;
      } else {
        categoryCheckbox.checked = false;
        categoryCheckbox.indeterminate = true;
      }
      break;
    }
  }
}

function selectAllFilters() {
  allOsmCategories.forEach(cat => {
    activeFilters.add(cat);
    const checkbox = document.getElementById(`filter_${cat}`);
    if (checkbox) {
      checkbox.checked = true;
      checkbox.parentElement.classList.add('checked');
    }
  });
  
  Object.keys(osmCategories).forEach(categoryName => {
    const categoryCheckbox = document.getElementById(`category_${categoryName}`);
    if (categoryCheckbox) {
      categoryCheckbox.checked = true;
      categoryCheckbox.indeterminate = false;
    }
  });
  
  updateFilterCount();
  if (allPlaces.length > 0) filterAndDrawPlaces();
}

function deselectAllFilters() {
  activeFilters.clear();
  allOsmCategories.forEach(cat => {
    const checkbox = document.getElementById(`filter_${cat}`);
    if (checkbox) {
      checkbox.checked = false;
      checkbox.parentElement.classList.remove('checked');
    }
  });
  
  Object.keys(osmCategories).forEach(categoryName => {
    const categoryCheckbox = document.getElementById(`category_${categoryName}`);
    if (categoryCheckbox) {
      categoryCheckbox.checked = false;
      categoryCheckbox.indeterminate = false;
    }
  });
  
  updateFilterCount();
  cluster.clearLayers();
  updateSummary([]);
}

function updateFilterCount() {
  const countSpan = document.getElementById('filterCount');
  if (countSpan) countSpan.textContent = `${activeFilters.size} of the ${allOsmCategories.length}`;
}

// 'map' is the neutral start: clicking the map only moves it, so nothing is queried by accident.
let mapMode = 'map';
let currentView = '2d';
const mapCanvas = document.getElementById('mapCanvas');

let placesMarkerVisible = false;
let placesCircleVisible = false;
let placesClusterAttached = true;
let groundDetachedView = '2d';
let groundControlsWereVisible = false;
let drawDetachedView = '2d';

function syncDrawingPanel() {
  if (typeof drawingRouter === 'undefined') return;
  if (drawingRouter && drawingRouter.konvaManager && typeof drawingRouter.konvaManager.cancelForwarding === 'function') {
    drawingRouter.konvaManager.cancelForwarding();
  }
  if (mapMode !== 'draw') {
    if (drawingRouter && drawingRouter.konvaManager) {
      // Only cancel in-progress drawings on the map overlay, not the image panel
      const mapOverlayPanel = drawingRouter.konvaManager.panels &&
        drawingRouter.konvaManager.panels.get('map-overlay');
      if (mapOverlayPanel && typeof mapOverlayPanel.cancelInProgressDrawing === 'function') {
        mapOverlayPanel.cancelInProgressDrawing();
      }
    }
    // Only reset the active panel if the user is not working in the image panel
    if (!drawingRouter.konvaManager || drawingRouter.konvaManager.activePanel !== 'image') {
      drawingRouter.setActivePanel(null);
    }
    return;
  }

  const panelByView = {
    '2d': 'map'
  };
  const panel = panelByView[currentView] || null;
  drawingRouter.setActivePanel(panel);
}

function detachPlacesMode() {
  // Cancel any pending Overpass request so it cannot fire after the mode switch
  if (overpassDebounceHandle) {
    clearTimeout(overpassDebounceHandle);
    overpassDebounceHandle = null;
  }
  if (overpassAbortController) {
    overpassAbortController.abort();
    overpassAbortController = null;
  }

  placesClusterAttached = map.hasLayer(cluster);
  if (placesClusterAttached) {
    map.removeLayer(cluster);
  }

  placesMarkerVisible = !!(pin && map.hasLayer(pin));
  if (placesMarkerVisible) {
    map.removeLayer(pin);
  }

  placesCircleVisible = !!(circle && map.hasLayer(circle));
  if (placesCircleVisible) {
    map.removeLayer(circle);
  }

}

function restorePlacesMode() {
  if (placesClusterAttached && !map.hasLayer(cluster)) {
    map.addLayer(cluster);
  }

  if (pin && placesMarkerVisible && !map.hasLayer(pin)) {
    pin.addTo(map);
  }

  if (circle && placesCircleVisible && !map.hasLayer(circle)) {
    circle.addTo(map);
  }

  placesClusterAttached = map.hasLayer(cluster);
  placesMarkerVisible = !!(pin && map.hasLayer(pin));
  placesCircleVisible = !!(circle && map.hasLayer(circle));
}

function detachDrawMode() {
  drawDetachedView = currentView;

  if (currentView === '3d') {
    toggleMapView();
  }

  if (!map.dragging._enabled) {
    map.dragging.enable();
  }

  if (typeof drawingRouter !== 'undefined') {
    drawingRouter.setActivePanel(null);
  }
}

function restoreDrawMode() {
  if (drawDetachedView !== '2d' && currentView === '2d') {
    toggleMapView();
  }

  drawDetachedView = '2d';
  syncDrawingPanel();
}

function detachModeResources(mode) {
  if (mode === 'places') {
    detachPlacesMode();
  } else if (mode === 'ground') {
    detachGroundMode();
  } else if (mode === 'sun') {
    detachSunMode();
  } else if (mode === 'los') {
    if (typeof detachLOSMode === 'function') detachLOSMode();
  } else if (mode === 'angles') {
    if (typeof detachAnglesMode === 'function') detachAnglesMode();
  } else if (mode === 'draw') {
    detachDrawMode();
  }
}

function restoreModeResources(mode) {
  if (mode === 'places') {
    restorePlacesMode();
  } else if (mode === 'ground') {
    restoreGroundMode();
  } else if (mode === 'sun') {
    restoreSunMode();
  } else if (mode === 'los') {
    if (typeof restoreLOSMode === 'function') restoreLOSMode();
  } else if (mode === 'angles') {
    if (typeof restoreAnglesMode === 'function') restoreAnglesMode();
  } else if (mode === 'draw') {
    restoreDrawMode();
  }
}

const MAP_MODES = {
  map: { button: 'mapModeBtn', panel: 'mapControls', status: '' },
  places: { button: 'placesMode', panel: 'placesControls', status: 'Click the map to search around a point.' },
  ground: { button: 'groundMode', panel: 'groundControls', status: 'Click the map to look for street-level photos.' },
  draw: { button: 'drawMode', panel: 'drawControls', status: 'Pick a tool under the photo, then draw on the map.' },
  sun: { button: 'sunMode', panel: 'sunControls', status: 'Click the map to place the point for the sun.' },
  los: { button: 'losMode', panel: 'losControls', status: '' },
  angles: { button: 'anglesMode', panel: 'anglesControls', status: 'Draw an area with the polygon button on the map.' }
};

const PANEL_MODES = ['places', 'ground', 'sun', 'los', 'angles'];
const SIDE_PANEL_KEY = 'geolocator_sidePanelHidden';

// Hide or show the side panel. The map and the photo panel take the space, so their
// canvases are resized once the layout has changed.
function setSidePanel(open) {
  const work = document.querySelector('.work');
  if (work.classList.contains('side-collapsed') === !open) return;
  work.classList.toggle('side-collapsed', !open);
  const toggle = document.getElementById('panelToggle');
  toggle.setAttribute('aria-expanded', String(open));
  document.getElementById('panelToggleLabel').textContent = open ? 'Hide panel' : 'Show panel';
  document.getElementById('panelToggleIcon').setAttribute('d', open ? 'M10 3L5 8l5 5' : 'M6 3l5 5-5 5');
  document.getElementById('panelRail').hidden = open;
  try { localStorage.setItem(SIDE_PANEL_KEY, open ? '0' : '1'); } catch (e) { /* storage blocked: the choice lasts this visit */ }
  map.invalidateSize();
  window.dispatchEvent(new Event('resize'));
}

function toggleSidePanel() {
  setSidePanel(document.querySelector('.work').classList.contains('side-collapsed'));
}

document.body.dataset.mode = mapMode;
try { if (localStorage.getItem(SIDE_PANEL_KEY) === '1') setSidePanel(false); } catch (e) { /* storage blocked */ }

function setMapMode(mode) {
  if (mode === mapMode || !MAP_MODES[mode]) return;

  detachModeResources(mapMode);
  mapMode = mode;

  Object.entries(MAP_MODES).forEach(([key, def]) => {
    const button = document.getElementById(def.button);
    button.classList.toggle('on', key === mode);
    button.setAttribute('aria-pressed', String(key === mode));
    document.getElementById(def.panel).hidden = key !== mode;
  });
  document.getElementById('status').textContent = MAP_MODES[mode].status;
  document.body.dataset.mode = mode;
  // Tools whose settings and results live in the side panel bring it back; Map and Draw leave it as it is.
  if (PANEL_MODES.includes(mode)) setSidePanel(true);

  map.dragging.enable();
  const view3DCanvas = document.getElementById('view3DCanvas');
  if (view3DCanvas) view3DCanvas.classList.remove('active');

  if (mode === 'draw' && currentView === '3d') {
    view3DCanvas.classList.add('active');
    setup3DViewCanvas();
  } else if (mode !== 'los' && currentView === '3d') {
    toggleMapView();
  }
  if (mode === 'los') {
    updateLOSStatus();
  }

  restoreModeResources(mode);
  syncDrawingPanel();
  if (typeof updateDrawTarget === 'function') updateDrawTarget();
}

function toggleMapView() {
  const map2D = document.getElementById('map');
  const mapCanvas2D = document.getElementById('mapCanvas');
  const view3D = document.getElementById('view3DContainer');
  const view3DCanvasEl = document.getElementById('view3DCanvas');
  const toggleBtn = document.getElementById('viewToggleBtn');
  const infoBar = document.getElementById('viewInfoBar');
  
  if (currentView === '2d') {
    currentView = '3d';
    view3D.classList.add('active');
    if (mapMode === 'draw') {
      view3DCanvasEl.classList.add('active');
      setup3DViewCanvas();
    }
    
    map2D.style.display = 'none';
    mapCanvas2D.style.display = 'none';
    map.dragging.enable();
    
    toggleBtn.hidden = false;
    infoBar.classList.add('visible');
    
    if (window.map3D && currentView === '3d') {
      setTimeout(() => {
        window.map3D.resize();
        setup3DViewCanvas();
      }, 100);
    }
  } else {
    currentView = '2d';
    map2D.style.display = 'block';
    mapCanvas2D.style.display = 'block';
    view3D.classList.remove('active');
    view3DCanvasEl.classList.remove('active');
    toggleBtn.hidden = true;
    infoBar.classList.remove('visible');

    if (mapMode === 'draw') {
      map.dragging.disable();
    }

    setTimeout(() => {
      map.invalidateSize();
    }, 100);
  }

  syncDrawingPanel();
}

const cluster = L.markerClusterGroup({
  chunkedLoading: true,
  spiderfyOnMaxZoom: true,
  showCoverageOnHover: false,
  zoomToBoundsOnClick: true
});
map.addLayer(cluster);

let pin = null, circle = null;
const rSlider = document.getElementById('radiusSlider');
const rLabel = document.getElementById('radiusLabel');
const status = document.getElementById('status');
const summaryPanel = document.getElementById('summaryPanel');
const OVERPASS_DEBOUNCE_MS = 250;
let overpassDebounceHandle = null;
let overpassAbortController = null;
let overpassRequestCounter = 0;

function syncRadiusLabel() { rLabel.textContent = rSlider.value; }
syncRadiusLabel();

function scheduleOverpassQuery({ immediate = false } = {}) {
  if (!pin) return;

  if (overpassDebounceHandle) {
    clearTimeout(overpassDebounceHandle);
    overpassDebounceHandle = null;
  }

  if (immediate) {
    queryOverpass();
    return;
  }

  overpassDebounceHandle = setTimeout(() => {
    overpassDebounceHandle = null;
    queryOverpass();
  }, OVERPASS_DEBOUNCE_MS);
}

rSlider.addEventListener('input', () => {
  syncRadiusLabel();
  if (circle) circle.setRadius(+rSlider.value);
  if (pin) scheduleOverpassQuery();
});

map.on('click', e => {
  if (mapMode === 'places') {
    cluster.clearLayers();
    if (pin) map.removeLayer(pin);
    if (circle) map.removeLayer(circle);

    pin = L.marker(e.latlng, {
      icon: LeafletIconAssets.createIcon('red')
    }).addTo(map);

    circle = L.circle(e.latlng, {
      radius: +rSlider.value,
      color: '#003262',
      weight: 2,
      fillOpacity: 0.08
    }).addTo(map);

    scheduleOverpassQuery({ immediate: true });
  } else if (mapMode === 'ground') {
    handleGroundClick(e.latlng);
  } else if (mapMode === 'sun') {
    handleSunClick(e.latlng);
  } else if (mapMode === 'los') {
    handleLOSClick(e.latlng);
  }
});

function buildQuery(lat, lon, r) {
  const activeList = Array.from(activeFilters);
  let parts = [];
  
  activeList.forEach(k => {
    parts.push(`node(around:${r},${lat},${lon})["${k}"];`);
    parts.push(`way(around:${r},${lat},${lon})["${k}"];`);
    parts.push(`rel(around:${r},${lat},${lon})["${k}"];`);
  });
  
  return `[out:json][timeout:25];(${parts.join('')});out center tags;`;
}

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter'
];
const OVERPASS_MIRROR_TIMEOUT_MS = 20000;

// Tries each public Overpass server in turn, each with its own time limit, and
// returns the parsed JSON from the first that answers with a complete result.
// Throws an Error whose message names every server and what went wrong with it.
async function overpassFetch(query, outerSignal) {
  const failures = [];
  for (const endpoint of OVERPASS_ENDPOINTS) {
    if (outerSignal && outerSignal.aborted) throw new DOMException('Superseded', 'AbortError');
    const host = new URL(endpoint).host;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), OVERPASS_MIRROR_TIMEOUT_MS);
    const onOuterAbort = () => controller.abort();
    if (outerSignal) outerSignal.addEventListener('abort', onOuterAbort, { once: true });
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        body: new URLSearchParams({ data: query }),
        signal: controller.signal
      });
      if (!res.ok) {
        failures.push(`${host} answered ${res.status}${res.status === 429 || res.status >= 502 ? ' (busy)' : ''}`);
        continue;
      }
      const data = await res.json();
      if (!data || !Array.isArray(data.elements)) {
        failures.push(`${host} sent an unreadable answer`);
        continue;
      }
      if (data.remark && /runtime error|timed out|out of memory/i.test(data.remark)) {
        failures.push(`${host} stopped the query early (${data.remark.slice(0, 120)})`);
        continue;
      }
      return data;
    } catch (error) {
      if (outerSignal && outerSignal.aborted) throw new DOMException('Superseded', 'AbortError');
      failures.push(error.name === 'AbortError' ? `${host} did not answer within ${OVERPASS_MIRROR_TIMEOUT_MS / 1000} seconds` : `${host} could not be reached`);
    } finally {
      clearTimeout(timer);
      if (outerSignal) outerSignal.removeEventListener('abort', onOuterAbort);
    }
  }
  throw new Error(`No Overpass server gave a full answer: ${failures.join('; ')}. These public servers are often busy, so wait a minute and try again.`);
}

async function queryOverpass() {
  if (!pin) return;

  if (overpassAbortController) {
    overpassAbortController.abort();
  }

  overpassAbortController = new AbortController();
  const requestController = overpassAbortController;
  const requestId = ++overpassRequestCounter;

  const {lat, lng} = pin.getLatLng();
  const radius = rSlider.value;
  status.textContent = 'Asking OpenStreetMap through Overpass. This can take up to a minute when the servers are busy.';
  summaryPanel.hidden = true;

  try {
    const data = await overpassFetch(buildQuery(lat.toFixed(6), lng.toFixed(6), radius), requestController.signal);
    if (requestId !== overpassRequestCounter) return;
    allPlaces = data.elements;
    status.textContent = `OpenStreetMap has ${allPlaces.length} tagged features within ${radius} m of the point.`;
    filterAndDrawPlaces();
  } catch (err) {
    if (requestId !== overpassRequestCounter || err.name === 'AbortError') return;
    console.error('Error querying Overpass API:', err);
    status.textContent = err.message;
    allPlaces = [];
  } finally {
    if (requestId === overpassRequestCounter) {
      overpassAbortController = null;
    }
  }
}

function filterAndDrawPlaces() {
  const filtered = allPlaces.filter(el => {
    const tags = el.tags || {};
    return allOsmCategories.some(cat => tags[cat] && activeFilters.has(cat));
  });
  
  drawElements(filtered);
  updateSummary(filtered);
  summaryPanel.hidden = false;
}

function drawElements(els) {
  cluster.clearLayers();
  markersByCategory.clear();
  
  els.forEach(el => {
    let lat, lon;
    if (el.type === 'node') {
      lat = el.lat;
      lon = el.lon;
    } else if (el.center) {
      lat = el.center.lat;
      lon = el.center.lon;
    }
    
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

    const tags = el.tags || {};
    const name = tags.name || tags['name:en'] || tags.ref || '(Unnamed location)';
    const category = getCategory(tags);
    const summaryCategory = category; // e.g., "amenity: cafe" or "miscellaneous"
    const gMapsUrl = `https://www.google.com/maps?q=${lat},${lon}`;
    
    const tagList = Object.entries(tags)
      .filter(([k,v]) => k !== 'name' && k !== 'name:en')
      .slice(0, 10)
      .map(([k,v]) => `<span class="popup-tag">${escapeHtml(k)}: ${escapeHtml(v)}</span>`)
      .join('');

    const popupHtml = `
      <div class="popup-title">${escapeHtml(name)}</div>
      <div class="popup-category">${escapeHtml(category)}</div>
      ${tagList ? `<div class="popup-tags">${tagList}</div>` : ''}
      <a href="${gMapsUrl}" target="_blank" rel="noopener noreferrer" class="popup-link">
        Open in Google Maps
      </a>
    `;

    const markerColor = getMarkerColorKey(category);
    const marker = L.marker([lat, lon], {
      icon: LeafletIconAssets.createIcon(markerColor)
    });
    
    marker.bindPopup(popupHtml, {maxWidth: 300});
    // Store marker in registry
    if (!markersByCategory.has(summaryCategory)) {
      markersByCategory.set(summaryCategory, []);
    }
    markersByCategory.get(summaryCategory).push(marker);
    // Add to map only if category is not hidden
    if (!hiddenSummaryCategories.has(summaryCategory)) {
      cluster.addLayer(marker);
    }
  });
}

function getCategory(tags) {
  for (const k of allOsmCategories) {
    if (tags[k]) return `${k}: ${tags[k]}`;
  }
  return 'miscellaneous';
}

function getMarkerColorKey(category) {
  const colors = {
    'amenity': 'blue',
    'shop': 'green',
    'tourism': 'orange',
    'leisure': 'yellow',
    'historic': 'violet'
  };

  for (const [key, color] of Object.entries(colors)) {
    if (category.startsWith(key)) return color;
  }

  return 'grey';
}

function updateSummary(places) {
  document.getElementById('totalPlaces').textContent = places.length;
  
  const categoryData = {};
  places.forEach(el => {
    const tags = el.tags || {};
    for (const cat of allOsmCategories) {
      if (tags[cat]) {
        const key = `${cat}: ${tags[cat]}`;
        if (!categoryData[key]) {
          categoryData[key] = [];
        }
        categoryData[key].push(el);
      }
    }
  });
  
  const uniqueCategories = Object.keys(categoryData).length;
  document.getElementById('totalCategories').textContent = uniqueCategories;
  
  const categoryList = document.getElementById('categoryList');
  categoryList.innerHTML = '';
  
  const sorted = Object.entries(categoryData)
    .sort((a,b) => b[1].length - a[1].length)
    .slice(0, 15);
  
  if (sorted.length === 0) {
    categoryList.innerHTML = '<p class="hint">No features of the selected kinds are mapped here. OpenStreetMap is often thin outside cities, so an empty result does not mean the place is empty.</p>';
  } else {
    sorted.forEach(([cat, placesList], index) => {
      const div = document.createElement('div');
      div.className = 'category-item';
      const categoryId = `cat-${index}`;

      // M6: build with DOM APIs + addEventListener so external OSM text (cat labels,
      // place names) can never break out of an onclick attribute or inject script.
      const header = document.createElement('div');
      header.className = 'category-header';

      const label = document.createElement('label');
      label.title = 'Show or hide the pins of this kind';

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = !hiddenSummaryCategories.has(cat);
      checkbox.addEventListener('change', () => toggleSummaryCategory(cat));
      label.appendChild(checkbox);

      const nameSpan = document.createElement('span');
      nameSpan.className = 'name';
      nameSpan.textContent = cat;
      label.appendChild(nameSpan);
      header.appendChild(label);

      const countSpan = document.createElement('span');
      countSpan.className = 'count';
      countSpan.textContent = String(placesList.length);
      header.appendChild(countSpan);

      const toggleIcon = document.createElement('button');
      toggleIcon.type = 'button';
      toggleIcon.className = 'toggle-icon';
      toggleIcon.id = `icon-${categoryId}`;
      toggleIcon.textContent = '+';
      toggleIcon.setAttribute('aria-label', `List the places of kind ${cat}`);
      toggleIcon.setAttribute('aria-expanded', 'false');
      toggleIcon.addEventListener('click', () => toggleCategoryDisplay(categoryId));
      header.appendChild(toggleIcon);

      div.appendChild(header);

      const placesDiv = document.createElement('div');
      placesDiv.className = 'category-places';
      placesDiv.id = categoryId;

      placesList.forEach(place => {
        const name = place.tags.name || place.tags['name:en'] || place.tags.ref || '(Unnamed)';
        let lat, lon;
        if (place.type === 'node') {
          lat = place.lat;
          lon = place.lon;
        } else if (place.center) {
          lat = place.center.lat;
          lon = place.center.lon;
        }

        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'place-item';
        item.addEventListener('click', () => centerMapOnPlace(lat, lon, name));
        item.textContent = name;

        placesDiv.appendChild(item);
      });

      div.appendChild(placesDiv);
      categoryList.appendChild(div);
    });
  }
}

function toggleCategoryDisplay(categoryId) {
  const placesDiv = document.getElementById(categoryId);
  const icon = document.getElementById(`icon-${categoryId}`);
  
  const open = placesDiv.classList.toggle('expanded');
  icon.textContent = open ? '−' : '+';
  icon.setAttribute('aria-expanded', String(open));
}

// Show/hide markers for a given summary category label (e.g., "amenity: cafe")
function toggleSummaryCategory(catLabel) {
  if (hiddenSummaryCategories.has(catLabel)) {
    hiddenSummaryCategories.delete(catLabel);
    const arr = markersByCategory.get(catLabel) || [];
    arr.forEach(m => {
      if (!cluster.hasLayer(m)) cluster.addLayer(m);
    });
  } else {
    hiddenSummaryCategories.add(catLabel);
    const arr = markersByCategory.get(catLabel) || [];
    arr.forEach(m => {
      if (cluster.hasLayer(m)) cluster.removeLayer(m);
    });
  }
}

function centerMapOnPlace(lat, lon, name) {
  const latNum = Number(lat);
  const lonNum = Number(lon);

  if (Number.isFinite(latNum) && Number.isFinite(lonNum)) {
    map.setView([latNum, lonNum], 20);
    
    cluster.eachLayer(marker => {
      const markerLatLng = marker.getLatLng();
      if (Math.abs(markerLatLng.lat - latNum) < 0.0001 && Math.abs(markerLatLng.lng - lonNum) < 0.0001) {
        marker.openPopup();
      }
    });
  }
}
