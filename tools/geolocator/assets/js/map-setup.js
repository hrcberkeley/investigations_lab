/* ========== MAP SETUP ========== */
const map = L.map('map', {
  center: [19.4326, -99.1332],
  zoom: 13,
  zoomControl: true,
  scrollWheelZoom: true,
  doubleClickZoom: true,
  boxZoom: true,
  keyboard: true,
  maxZoom: 20,
  minZoom: 2,
  // The view cannot be dragged past the edges of the Mercator world (latitude 85.05). Beyond them
  // there is no map, and notes or shapes dropped there would snap back to the edge on the next
  // redraw. Longitude stays unlimited so the view can still pan across the antimeridian.
  maxBounds: [[-85.0511, -Infinity], [85.0511, Infinity]],
  maxBoundsViscosity: 1,
  rotate: true,
  bearing: 0,
  touchRotate: true
});

// Add Geoman drawing controls
map.pm.addControls({
  position: 'topright',
  drawCircle: false,
  drawMarker: false,
  drawCircleMarker: false,
  drawPolyline: false,
  drawText: false,
  // Undo and project files only track created shapes, so erase, cut and rotate stay hidden.
  removalMode: false,
  cutPolygon: false,
  rotateMode: false
});

L.Control.RotationControl = L.Control.extend({
  onAdd: function(map) {
    const container = L.DomUtil.create('div', 'leaflet-bar leaflet-control compass');
    container.innerHTML = `
      <svg width="44" height="44" viewBox="0 0 50 50" aria-hidden="true">
        <circle cx="25" cy="25" r="23" fill="none" stroke="currentColor" stroke-width="1.5"/>
        <path d="M25 6 L25 44 M25 6 L21 11 M25 6 L29 11" stroke="#c8102e" stroke-width="2.5" fill="none"/>
        <text x="25" y="20" text-anchor="middle" font-size="9" font-weight="700" fill="currentColor">N</text>
      </svg>
      <span class="compass-val" aria-live="polite">0°</span>
      <span class="compass-btns">
        <button type="button" data-step="-5" title="Rotate the map 5 degrees anticlockwise" aria-label="Rotate the map 5 degrees anticlockwise">&#x21B6;</button>
        <button type="button" data-step="0" title="Point the map north" aria-label="Point the map north">N</button>
        <button type="button" data-step="5" title="Rotate the map 5 degrees clockwise" aria-label="Rotate the map 5 degrees clockwise">&#x21B7;</button>
      </span>`;
    const svg = container.querySelector('svg');
    const value = container.querySelector('.compass-val');
    container.querySelectorAll('button').forEach((btn) => {
      L.DomEvent.on(btn, 'click', (e) => {
        L.DomEvent.stop(e);
        const step = Number(btn.dataset.step);
        map.setBearing(step === 0 ? 0 : (map.getBearing() || 0) + step);
      });
    });
    function updateCompass() {
      const bearing = map.getBearing() || 0;
      svg.style.transform = `rotate(${bearing}deg)`;
      value.textContent = Math.round(bearing) + '°';
    }
    map.on('rotate', updateCompass);
    updateCompass();
    L.DomEvent.disableClickPropagation(container);
    return container;
  }
});

new L.Control.RotationControl({ position: 'bottomleft' }).addTo(map);

let currentLayer = 'street';
const streetLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '&copy; OpenStreetMap contributors',
  // Scale the zoom 19 tiles up at zoom 20 instead of showing a blank map.
  maxNativeZoom: 19,
  maxZoom: 20
}).addTo(map);

const satelliteLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
  attribution: '&copy; Esri',
  maxNativeZoom: 19,
  maxZoom: 20
});

// Google's imagery is often sharper and more recent than Esri's in the places
// investigators look. It is an unofficial tile endpoint (not the Maps API), so it
// can stop working without notice, and Google sees the area being viewed.
const googleSatelliteLayer = L.tileLayer('https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', {
  attribution: 'Imagery &copy; Google',
  subdomains: '0123',
  maxZoom: 21
});

const labelsOverlay = L.tileLayer('https://{s}.basemaps.cartocdn.com/light_only_labels/{z}/{x}/{y}.png', {
  attribution: '&copy; OpenStreetMap contributors, &copy; CARTO',
  subdomains: 'abcd',
  maxZoom: 20,
  opacity: 0.9
});

const geocoder = L.Control.geocoder({
  // Nominatim, with results rendered as plain text rather than the library's HTML template.
  geocoder: L.Control.Geocoder.nominatim({ htmlTemplate: null }),
  defaultMarkGeocode: false,
  position: 'topright',
  placeholder: 'Search for a place',
  errorMessage: 'Nominatim found nothing with that name.'
}).on('markgeocode', function(e) {
  const latlng = e.geocode.center;
  map.setView(latlng, 15);
  const label = document.createElement('div');
  label.textContent = e.geocode.name;
  L.marker(latlng, { icon: LeafletIconAssets.createIcon('red') }).addTo(map).bindPopup(label).openPopup();
}).addTo(map);

function setMapLayer(layer) {
  // L2: guard each removal — removeLayer on a non-member is a no-op in Leaflet
  // but noisy if anyone ever turns on debug logging.
  [streetLayer, satelliteLayer, googleSatelliteLayer].forEach(l => {
    if (map.hasLayer(l)) map.removeLayer(l);
  });
  if (map.hasLayer(labelsOverlay)) map.removeLayer(labelsOverlay);
  
  if (layer === 'street') {
    map.addLayer(streetLayer);
  } else if (layer === 'satellite') {
    map.addLayer(satelliteLayer);
    labelsOverlay.addTo(map);
  } else if (layer === 'google') {
    map.addLayer(googleSatelliteLayer);
  }
  
  currentLayer = layer;
  
  document.getElementById('layerStreet').classList.toggle('on', layer === 'street');
  document.getElementById('layerSatellite').classList.toggle('on', layer === 'satellite');
  document.getElementById('layerGoogle').classList.toggle('on', layer === 'google');
  applyElevationOverlayStyles();
}

// AutoBolt and other tools link here as #lat,lng. Any other hash is ignored.
let hashLeadMarker = null;
function showHashLead() {
  const match = /^#(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(window.location.hash);
  if (!match) return;
  const lat = Number(match[1]);
  const lng = Number(match[2]);
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return;
  if (hashLeadMarker) map.removeLayer(hashLeadMarker);
  map.setView([lat, lng], 14);
  hashLeadMarker = L.marker([lat, lng], { icon: LeafletIconAssets.createIcon('violet'), title: 'Lead from AutoBolt' })
    .addTo(map)
    .bindPopup('Lead from AutoBolt')
    .openPopup();
}
window.addEventListener('hashchange', showHashLead);
showHashLead();
