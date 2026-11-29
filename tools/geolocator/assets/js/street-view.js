/* ========== STREET LEVEL (Panoramax, optional Mapillary, Google link) ========== */
const MAPILLARY_TOKEN_STORAGE = 'geolocator_mapillaryToken';
const GROUND_SEARCH_DEGREES = 0.0014; // about 150 m north-south; Mapillary needs a box under 0.01 degrees
const groundLayer = L.layerGroup();
let groundPoint = null;
let groundRequest = 0;

function groundBox(latlng) {
  const dLng = GROUND_SEARCH_DEGREES / Math.max(0.2, Math.cos(latlng.lat * Math.PI / 180));
  return [latlng.lng - dLng, latlng.lat - GROUND_SEARCH_DEGREES, latlng.lng + dLng, latlng.lat + GROUND_SEARCH_DEGREES].map((v) => v.toFixed(6));
}

async function searchPanoramax(latlng) {
  const res = await fetch(`https://api.panoramax.xyz/api/search?bbox=${groundBox(latlng).join(',')}&limit=40`, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Panoramax answered ${res.status}`);
  const data = await res.json();
  return (data.features || []).filter((f) => f.geometry && f.assets && f.assets.thumb).map((f) => ({
    source: 'Panoramax',
    id: f.id,
    lat: f.geometry.coordinates[1],
    lng: f.geometry.coordinates[0],
    date: f.properties.datetimetz || f.properties.datetime,
    azimuth: f.properties['view:azimuth'],
    author: (f.providers || []).map((p) => p.name).join(', ') || f.properties['geovisio:producer'] || 'unknown',
    license: f.properties.license || 'see source',
    thumb: f.assets.thumb.href,
    large: (f.assets.sd || f.assets.thumb).href,
    link: `https://api.panoramax.xyz/#focus=pic&pic=${encodeURIComponent(f.id)}`
  }));
}

async function searchMapillary(latlng, token) {
  const fields = 'id,thumb_256_url,thumb_1024_url,captured_at,compass_angle,computed_compass_angle,geometry,creator';
  const res = await fetch(`https://graph.mapillary.com/images?fields=${fields}&bbox=${groundBox(latlng).join(',')}&limit=40`, {
    headers: { Authorization: `OAuth ${token}` },
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) throw new Error(`Mapillary answered ${res.status}, which usually means the token is wrong or expired`);
  const data = await res.json();
  return (data.data || []).filter((img) => img.geometry && img.thumb_256_url).map((img) => ({
    source: 'Mapillary',
    id: img.id,
    lat: img.geometry.coordinates[1],
    lng: img.geometry.coordinates[0],
    date: img.captured_at ? new Date(img.captured_at).toISOString() : null,
    azimuth: img.computed_compass_angle ?? img.compass_angle,
    author: img.creator && img.creator.username ? img.creator.username : 'unknown',
    license: 'CC BY-SA 4.0',
    thumb: img.thumb_256_url,
    large: img.thumb_1024_url || img.thumb_256_url,
    link: `https://www.mapillary.com/app/?pKey=${encodeURIComponent(img.id)}`
  }));
}

function describeShot(shot, from) {
  const metres = Math.round(from.distanceTo([shot.lat, shot.lng]));
  const when = shot.date ? String(shot.date).slice(0, 10) : 'an unknown date';
  const facing = Number.isFinite(shot.azimuth) ? `, facing ${Math.round(shot.azimuth)}°` : '';
  return { title: `${metres} m away, ${when}${facing}`, credit: `${shot.source} photo by ${shot.author}, ${shot.license}` };
}

function renderGroundResults(shots, notes) {
  const list = document.getElementById('groundResults');
  list.replaceChildren();
  groundLayer.eachLayer((layer) => { if (layer !== groundPoint) groundLayer.removeLayer(layer); });
  const from = groundPoint.getLatLng();
  const summary = document.createElement('p');
  summary.className = 'headline';
  summary.textContent = shots.length
    ? `${shots.length} photos were taken within about 150 m.`
    : 'No open street-level photos were found within about 150 m. Try a nearby street or the Google Maps link below.';
  list.appendChild(summary);
  notes.forEach((text) => {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = text;
    list.appendChild(p);
  });
  shots.slice(0, 30).forEach((shot) => {
    const info = describeShot(shot, from);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'shot';
    const img = document.createElement('img');
    img.src = shot.thumb;
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    const text = document.createElement('span');
    const title = document.createElement('b');
    title.textContent = info.title;
    text.append(title, document.createTextNode(info.credit));
    button.append(img, text);
    const marker = L.circleMarker([shot.lat, shot.lng], { radius: 6, color: '#003262', weight: 2, fillColor: '#ffffff', fillOpacity: 1 });
    const open = () => {
      list.querySelectorAll('.shot.on').forEach((el) => el.classList.remove('on'));
      button.classList.add('on');
      openPhotoView(shot, info);
    };
    button.addEventListener('click', open);
    marker.on('click', (e) => { L.DomEvent.stop(e); open(); });
    groundLayer.addLayer(marker);
    list.appendChild(button);
  });
}

async function handleGroundClick(latlng) {
  if (!map.hasLayer(groundLayer)) groundLayer.addTo(map);
  if (groundPoint) groundLayer.removeLayer(groundPoint);
  groundPoint = L.marker(latlng, { icon: LeafletIconAssets.createIcon('blue') });
  groundLayer.addLayer(groundPoint);
  const link = document.getElementById('googleMapsLink');
  link.href = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${latlng.lat.toFixed(6)},${latlng.lng.toFixed(6)}`;
  document.getElementById('groundLinks').hidden = false;

  const request = ++groundRequest;
  const token = (document.getElementById('mapillaryToken').value || '').trim();
  document.getElementById('status').textContent = token ? 'Searching Panoramax and Mapillary.' : 'Searching Panoramax.';
  const searches = [searchPanoramax(latlng)];
  if (token) searches.push(searchMapillary(latlng, token));
  const results = await Promise.allSettled(searches);
  if (request !== groundRequest) return;
  const notes = [];
  let shots = [];
  results.forEach((result, index) => {
    const name = index === 0 ? 'Panoramax' : 'Mapillary';
    if (result.status === 'fulfilled') shots = shots.concat(result.value);
    else notes.push(`${name} could not be searched: ${result.reason && result.reason.name === 'TimeoutError' ? 'it did not answer in 20 seconds' : result.reason.message}.`);
  });
  shots.sort((a, b) => latlng.distanceTo([a.lat, a.lng]) - latlng.distanceTo([b.lat, b.lng]));
  renderGroundResults(shots, notes);
  document.getElementById('status').textContent = '';
}

function openPhotoView(shot, info) {
  const view = document.getElementById('photoView');
  const img = document.getElementById('photoViewImage');
  img.referrerPolicy = 'no-referrer';
  img.src = shot.large;
  const caption = document.getElementById('photoViewCaption');
  caption.replaceChildren(document.createTextNode(`${info.title}. ${info.credit}. `));
  const link = document.createElement('a');
  link.className = 'lnk';
  link.href = shot.link;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = `Open in ${shot.source}`;
  caption.appendChild(link);
  view.hidden = false;
  currentView = 'streetview';
  if (typeof syncDrawingPanel === 'function') syncDrawingPanel();
}

function closePhotoView() {
  const view = document.getElementById('photoView');
  if (view.hidden) return;
  view.hidden = true;
  document.getElementById('photoViewImage').removeAttribute('src');
  currentView = '2d';
  if (typeof syncDrawingPanel === 'function') syncDrawingPanel();
}

function detachGroundMode() {
  closePhotoView();
  if (map.hasLayer(groundLayer)) map.removeLayer(groundLayer);
}

function restoreGroundMode() {
  if (groundPoint) groundLayer.addTo(map);
}

/* ========== Help, first run and shared panels ========== */
function showHelp() {
  const dialog = document.getElementById('helpOverlay');
  if (!dialog.open) dialog.showModal();
}

function hideHelp() {
  document.getElementById('helpOverlay').close();
}

document.getElementById('helpOverlay').addEventListener('click', (event) => {
  if (event.target === event.currentTarget) hideHelp();
});

function dismissFirstRun() {
  document.getElementById('firstRun').hidden = true;
  try { localStorage.setItem('geolocator_seenIntro', '1'); } catch (e) { /* storage blocked: show it again next time */ }
}

function startTask(mode) {
  dismissFirstRun();
  setMapMode(mode);
  if (mode === 'ground' && !imageLayers.length) document.getElementById('imageUpload').click();
}

document.addEventListener('DOMContentLoaded', () => {
  ['mapillaryClientId', 'mapillaryClientSecret', 'mapillaryAccessToken', 'mapillaryTokenExpiry', 'geolocator_googleStreetViewApiKey', 'googleStreetViewApiKey', 'mapboxToken'].forEach((key) => {
    localStorage.removeItem(key);
  });
  const token = document.getElementById('mapillaryToken');
  token.value = localStorage.getItem(MAPILLARY_TOKEN_STORAGE) || '';
  token.addEventListener('change', () => {
    const value = token.value.trim();
    if (value) localStorage.setItem(MAPILLARY_TOKEN_STORAGE, value);
    else localStorage.removeItem(MAPILLARY_TOKEN_STORAGE);
  });

  let seen = false;
  try { seen = localStorage.getItem('geolocator_seenIntro') === '1'; } catch (e) { seen = false; }
  document.getElementById('firstRun').hidden = seen;

  initFilters();
  setTimeout(() => {
    map.invalidateSize();
    resizeMapCanvas();
  }, 100);
});

window.handleGroundClick = handleGroundClick;
window.closePhotoView = closePhotoView;
window.showHelp = showHelp;
window.hideHelp = hideHelp;
window.dismissFirstRun = dismissFirstRun;
window.startTask = startTask;
