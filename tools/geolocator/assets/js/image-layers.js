/* ========== IMAGE UPLOAD & LAYER MANAGEMENT ========== */
let imageLayers = [];
let selectedLayerId = null;
// Photos added to the selection with Shift. Only selectedLayerId has handles and controls; the
// others are selected for actions on several photos, such as one report figure.
const alsoSelectedLayerIds = new Set();
Object.defineProperty(window, 'imageLayers', {
  configurable: true,
  get: () => imageLayers
});
// L3: stable integer IDs for image layers (previously Date.now()+Math.random(),
// which produced floats that rendered awkwardly in generated onclick attrs and
// relied on exact float equality).
let _imageLayerIdCounter = 0;
function nextImageLayerId() {
  return ++_imageLayerIdCounter;
}
let isDraggingLayer = false;
let isResizingLayer = false;
let isRotatingLayer = false;
let resizeHandle = null;
let dragOffsetX = 0;
let dragOffsetY = 0;
let resizeStartX = 0;
let resizeStartY = 0;
let resizeStartScale = 1;
// The corner opposite the grabbed handle, in image pixels and in world coordinates; it stays put while resizing.
let resizeAnchorLocal = null;
let resizeAnchorWorld = null;
const RESIZE_ANCHORS = { tl: [1, 1], tr: [0, 1], bl: [1, 0], br: [0, 0] };
const MAX_IMAGE_FILE_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_IMAGE_FILE_BYTES = 45 * 1024 * 1024;
const MAX_IMAGE_LAYER_COUNT = 12;
const MAX_IMAGE_PIXELS = 40000000;
const MAX_TOTAL_IMAGE_PIXELS = 60000000;

function canReadImageFile(file) {
  if (!/^image\/(?:png|jpeg|webp|gif|bmp|avif|heic|heif)$/i.test(file.type)) return false;
  if (file.size > MAX_IMAGE_FILE_BYTES) {
    showToast(`"${file.name}" is larger than the 25 MB upload limit.`, { type: 'error' });
    return false;
  }
  return true;
}

function hasSafeImageDimensions(image, fileName) {
  if (image.naturalWidth * image.naturalHeight > MAX_IMAGE_PIXELS) {
    showToast(`"${fileName}" is too large to render safely. Use an image under 80 megapixels.`, { type: 'error' });
    return false;
  }
  return true;
}

function loadedImageBytes() {
  return imageLayers.reduce((total, layer) => total + (layer.image && layer.image.src.startsWith('data:') ? Math.floor(layer.image.src.length * 0.75) : 0), 0);
}

function loadedImagePixels() {
  return imageLayers.reduce((total, layer) => total + ((layer.image?.naturalWidth || 0) * (layer.image?.naturalHeight || 0)), 0);
}

function canAddImageBatch(files) {
  if (imageLayers.length + files.length > MAX_IMAGE_LAYER_COUNT) {
    showToast(`You can keep up to ${MAX_IMAGE_LAYER_COUNT} image layers in one project.`, { type: 'error' });
    return false;
  }
  const totalBytes = loadedImageBytes() + files.reduce((total, file) => total + file.size, 0);
  if (totalBytes > MAX_TOTAL_IMAGE_FILE_BYTES) {
    showToast('Image layers are limited to 45 MB in total to keep the app responsive.', { type: 'error' });
    return false;
  }
  return true;
}

function readImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error(`Failed to load image "${file.name}". It may be corrupted or unsupported.`));
      image.src = reader.result;
    };
    reader.onerror = () => reject(new Error(`Failed to read file "${file.name}".`));
    reader.readAsDataURL(file);
  });
}

function showImageCanvas() {
  if (imageLayers.length > 0) return;
  document.querySelector('.no-image').style.display = 'none';
  document.querySelector('.image-canvas-container').style.display = 'block';
  imagePanel.classList.remove('hidden');
  initializeCanvas();
}

// Scales a new image down (never up) so it fits the part of the canvas currently in view, and centres it.
function fitLayerToViewer(layer) {
  const width = imageCanvas.width;
  const height = imageCanvas.height;
  if (!width || !height || !layer.image.width || !layer.image.height) return;
  const viewW = width / imageZoom;
  const viewH = height / imageZoom;
  const fit = 0.95 * Math.min(viewW / layer.image.width, viewH / layer.image.height);
  layer.scale = Math.max(0.1, Math.min(1, fit));
  layer.x = -imagePanX / imageZoom + (viewW - layer.image.width * layer.scale) / 2;
  layer.y = -imagePanY / imageZoom + (viewH - layer.image.height * layer.scale) / 2;
}

function addFittedLayer(name, image) {
  showImageCanvas();
  const layer = { id: nextImageLayerId(), name, image, x: 0, y: 0, opacity: 1.0, visible: true, scale: 1.0, rotation: 0 };
  imageLayers.push(layer);
  if (typeof markProjectDirty === 'function') markProjectDirty();
  updateLayersList();
  initializeCanvas();
  fitLayerToViewer(layer);
  redrawAllLayers();
  return layer;
}

async function addImageFiles(files) {
  const imageFiles = files.filter(canReadImageFile);
  if (imageFiles.length === 0) {
    showToast('Only supported image files can be added.', { type: 'error' });
    return;
  }
  if (!canAddImageBatch(imageFiles)) return;
  for (const file of imageFiles) {
    try {
      const img = await readImageFile(file);
      if (!hasSafeImageDimensions(img, file.name)) continue;
      if (loadedImagePixels() + img.naturalWidth * img.naturalHeight > MAX_TOTAL_IMAGE_PIXELS) {
        showToast('Image layers are limited to 60 megapixels in total to keep the app responsive.', { type: 'error' });
        break;
      }
      addFittedLayer(file.name, img);
    } catch (error) {
      showToast(error.message, { type: 'error' });
    }
  }
}

const drawingLayerRegistry = (() => {
  const entries = new Map();
  const counters = new Map();

  const PANEL_LABELS = {
    image: 'On the photo',
    'map-overlay': 'On the map',
    map: 'Map',
    view3d: '3D View'
  };

  const SHAPE_LABELS = {
    rect: 'Rectangle',
    rectangle: 'Rectangle',
    ellipse: 'Ellipse',
    circle: 'Circle',
    line: 'Line',
    polyline: 'Polyline',
    polygon: 'Polygon',
    arrow: 'Arrow',
    freehand: 'Freehand',
    text: 'Text',
    marker: 'Marker'
  };

  const SHAPE_ICONS = {
    rect: 'Rect',
    rectangle: 'Rect',
    ellipse: 'Ell',
    circle: 'Circ',
    line: 'Line',
    polyline: 'Line',
    polygon: 'Poly',
    arrow: 'Arr',
    freehand: 'Free',
    text: 'Text',
    marker: 'Pin'
  };

  function toTitleCase(value) {
    if (!value) return '';
    return value
      .toString()
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (char) => char.toUpperCase())
      .trim();
  }

  function describePanel(panelKey) {
    return PANEL_LABELS[panelKey] || toTitleCase(panelKey) || 'Canvas';
  }

  function describeShape(shapeType) {
    if (!shapeType) return 'Drawing';
    const normalized = shapeType.toString().toLowerCase();
    return SHAPE_LABELS[normalized] || toTitleCase(shapeType) || 'Drawing';
  }

  function iconForShape(shapeType, panelKey) {
    const normalized = shapeType ? shapeType.toString().toLowerCase() : '';
    if (SHAPE_ICONS[normalized]) return SHAPE_ICONS[normalized];
    return 'Draw';
  }

  function nextCounter(panelKey, shapeType) {
    const key = `${panelKey}:${shapeType}`;
    const current = counters.get(key) || 0;
    const next = current + 1;
    counters.set(key, next);
    return next;
  }

  function rememberCounter(panelKey, shapeType, name) {
    const match = typeof name === 'string' ? name.match(/ (\d+)$/) : null;
    if (!match) return;
    const key = `${panelKey}:${shapeType}`;
    counters.set(key, Math.max(counters.get(key) || 0, Number(match[1])));
  }

  function getKonvaKey(shape, panelKey) {
    if (!shape) return null;
    return `konva:${panelKey}:${shape._id}`;
  }

  function ensureKonvaMetadata(shape, panelKey, shapeType) {
    if (!shape || typeof shape.getAttr !== 'function' || typeof shape.setAttr !== 'function') {
      return { createdAt: Date.now(), name: describeShape(shapeType) };
    }

    let createdAt = shape.getAttr('layerCreatedAt');
    if (!createdAt) {
      createdAt = Date.now();
      shape.setAttr('layerCreatedAt', createdAt);
    }

    let name = shape.getAttr('layerLabel');
    if (!name) {
      const counter = nextCounter(panelKey, shapeType);
      name = `${describeShape(shapeType)} ${counter}`;
      shape.setAttr('layerLabel', name);
    }
    rememberCounter(panelKey, shapeType, name);

    return { createdAt, name };
  }

  function getLeafletKey(layer) {
    if (!layer) return null;
    if (layer._leaflet_id != null) {
      return `leaflet:${layer._leaflet_id}`;
    }
    if (typeof L !== 'undefined' && typeof L.stamp === 'function') {
      return `leaflet:${L.stamp(layer)}`;
    }
    return `leaflet:${Date.now() + Math.random()}`;
  }

  function ensureLeafletMetadata(layer, shapeType) {
    if (!layer) {
      return { createdAt: Date.now(), name: describeShape(shapeType) };
    }

    let createdAt = layer._layerCreatedAt;
    if (!createdAt) {
      createdAt = Date.now();
      layer._layerCreatedAt = createdAt;
    }

    let name = layer._layerLabel;
    if (!name) {
      const counter = nextCounter('map', shapeType);
      name = `${describeShape(shapeType)} · Map ${counter}`;
      layer._layerLabel = name;
    }
    rememberCounter('map', shapeType, name);

    return { createdAt, name };
  }

  function resolveLeafletShapeType(layer) {
    if (!layer) return 'Drawing';
    if (layer.pm && typeof layer.pm.getShape === 'function') {
      return layer.pm.getShape();
    }
    if (typeof layer.getLatLng === 'function') return 'Marker';
    if (typeof layer.getLatLngs === 'function') return 'Polygon';
    return 'Drawing';
  }

  function registerKonvaShape(shape, panelKey) {
    const key = getKonvaKey(shape, panelKey);
    if (!key) return null;

    const shapeType = (shape && typeof shape.getAttr === 'function' && shape.getAttr('shapeType')) || 'drawing';
    const metadata = ensureKonvaMetadata(shape, panelKey, shapeType);

    let entry = entries.get(key);
    if (!entry) {
      entry = {
        id: key,
        type: 'konva',
        panelKey,
        shapeType,
        shape,
        name: metadata.name,
        origin: describePanel(panelKey),
        icon: iconForShape(shapeType, panelKey),
        createdAt: metadata.createdAt
      };
      entries.set(key, entry);
    } else {
      entry.shape = shape;
      entry.shapeType = shapeType;
      entry.icon = iconForShape(shapeType, panelKey);
      entry.origin = describePanel(panelKey);
      entry.name = metadata.name;
      entry.createdAt = metadata.createdAt;
    }

    updateLayersList();
    return entry;
  }

  function unregisterKonvaShape(shape, panelKey) {
    const key = getKonvaKey(shape, panelKey);
    if (!key) return;
    if (entries.delete(key)) {
      updateLayersList();
    }
  }

  function registerLeafletLayer(layer) {
    const key = getLeafletKey(layer);
    if (!key) return null;
    const shapeType = resolveLeafletShapeType(layer);
    const metadata = ensureLeafletMetadata(layer, shapeType);

    let entry = entries.get(key);
    if (!entry) {
      entry = {
        id: key,
        type: 'leaflet',
        panelKey: 'map',
        shapeType,
        layer,
        name: metadata.name,
        origin: 'Map',
        icon: iconForShape(shapeType, 'map'),
        createdAt: metadata.createdAt
      };
      entries.set(key, entry);
    } else {
      entry.layer = layer;
      entry.shapeType = shapeType;
      entry.icon = iconForShape(shapeType, 'map');
      entry.name = metadata.name;
      entry.createdAt = metadata.createdAt;
    }

    updateLayersList();
    return entry;
  }

  function unregisterLeafletLayer(layer) {
    const key = getLeafletKey(layer);
    if (!key) return;
    if (entries.delete(key)) {
      updateLayersList();
    }
  }

  function focusLayer(id) {
    const entry = entries.get(id);
    if (!entry) return;

    if (entry.type === 'konva' && entry.shape) {
      const router = window.drawingRouter;
      const panel = router.konvaManager.getPanel(entry.panelKey);
      if (!panel) return;
      router.setActivePanel(entry.panelKey);
      // Bring a map item that is out of view back into it.
      const geo = entry.shape.getAttr('geoGeometry');
      if (entry.panelKey === 'map-overlay' && geo && geo.length && !router.map.getBounds().contains(geo[0])) {
        router.map.panTo(geo[0], { animate: false });
        panel.syncWithMap();
      }
      panel.setSelection([entry.shape]);
    } else if (entry.type === 'leaflet' && entry.layer) {
      const router = window.drawingRouter;
      const mapInstance = (router && router.map) || (typeof map !== 'undefined' ? map : null);
      if (!mapInstance) return;
      try {
        if (typeof entry.layer.getBounds === 'function') {
          const bounds = entry.layer.getBounds();
          if (bounds && typeof bounds.isValid === 'function' && bounds.isValid()) {
            mapInstance.fitBounds(bounds.pad ? bounds.pad(0.1) : bounds);
          } else {
            mapInstance.fitBounds(bounds);
          }
        } else if (typeof entry.layer.getLatLng === 'function') {
          mapInstance.panTo(entry.layer.getLatLng());
        } else if (typeof entry.layer.getLatLngs === 'function' && typeof L !== 'undefined' && typeof L.latLngBounds === 'function') {
          const latlngs = entry.layer.getLatLngs();
          // Depth 2 handles Leaflet's deepest nesting (Polygon with holes)
          const flat = Array.isArray(latlngs) ? latlngs.flat(2) : [];
          const points = flat.filter((pt) => pt && typeof pt.lat === 'number' && typeof pt.lng === 'number');
          if (points.length) {
            const bounds = L.latLngBounds(points);
            if (bounds.isValid()) {
              mapInstance.fitBounds(bounds.pad ? bounds.pad(0.1) : bounds);
            }
          }
        }
      } catch (err) {
        console.warn('Failed to focus Leaflet layer', err);
      }
    }
  }

  function removeLayer(id) {
    const entry = entries.get(id);
    if (!entry) return false;

    if (entry.type === 'konva' && entry.shape) {
      const router = window.drawingRouter;
      const panel = router.konvaManager.getPanel(entry.panelKey);
      if (!panel) return false;
      router.removeShapes(panel, [entry.shape]);
      return true;
    }

    if (entry.type === 'leaflet' && entry.layer) {
      const router = window.drawingRouter;
      const mapInstance = (router && router.map) || (typeof map !== 'undefined' ? map : null);
      if (!mapInstance) return false;

      if (router && router.geomanLayers) {
        router.geomanLayers.delete(entry.layer);
      }

      if (router && typeof router.recordCommand === 'function') {
        router.recordCommand({
          type: 'remove-geoman',
          layer: entry.layer,
          undo: () => {
            entry.layer.addTo(mapInstance);
            if (router && router.geomanLayers) {
              router.geomanLayers.add(entry.layer);
            }
            registerLeafletLayer(entry.layer);
          },
          redo: () => {
            mapInstance.removeLayer(entry.layer);
            unregisterLeafletLayer(entry.layer);
            if (router && router.geomanLayers) {
              router.geomanLayers.delete(entry.layer);
            }
          }
        });
      }

      mapInstance.removeLayer(entry.layer);
      unregisterLeafletLayer(entry.layer);
      return true;
    }

    return false;
  }

  function clearAll() {
    if (entries.size === 0) return;
    entries.clear();
    updateLayersList();
  }

  // The list reads from the top item down, like the canvas.
  function getLayers() {
    const order = new Map();
    const router = window.drawingRouter;
    if (router && router.konvaManager) {
      router.konvaManager.panels.forEach((panel) => panel.orderedShapes().forEach((shape, i) => order.set(shape, i)));
    }
    return Array.from(entries.values()).sort((a, b) => (
      (a.panelKey === b.panelKey && order.has(a.shape) && order.has(b.shape))
        ? order.get(b.shape) - order.get(a.shape)
        : String(a.panelKey).localeCompare(String(b.panelKey)) || b.createdAt - a.createdAt
    ));
  }

  return {
    registerKonvaShape,
    unregisterKonvaShape,
    registerLeafletLayer,
    unregisterLeafletLayer,
    removeLayer,
    focusLayer,
    getLayers,
    clearAll
  };
})();

window.drawingLayerRegistry = drawingLayerRegistry;

const imageUpload = document.getElementById('imageUpload');
const imageViewer = document.getElementById('imageViewer');
const imageCanvas = document.getElementById('imageCanvas');
const ctx = imageCanvas.getContext('2d');

// H3: filenames come from the user's OS and are injected into HTML in the layers list.
// Keep this local + uniquely named so it never collides with the cross-file global.
function escapeLayerHtml(input) {
  if (input == null) return '';
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Centralized tool state accessor - ensures consistency across all modules
function getCurrentTool() {
  return (window.drawingRouter && drawingRouter.state && drawingRouter.state.tool) || 'pan';
}

// Make globally accessible to prevent duplicate implementations
window.getCurrentTool = getCurrentTool;

function getCanvasCoords(event, canvas) {
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;

  const px = (event.clientX - rect.left) * scaleX;
  const py = (event.clientY - rect.top) * scaleY;
  return {
    x: (px - imagePanX) / imageZoom,
    y: (py - imagePanY) / imageZoom
  };
}

function worldToLayerCoords(worldX, worldY, layer, options = {}) {
  if (!layer) return null;

  const { allowOutside = false } = options;
  const w = layer.image.width * layer.scale;
  const h = layer.image.height * layer.scale;
  const centerX = layer.x + w / 2;
  const centerY = layer.y + h / 2;
  const angleRad = (layer.rotation || 0) * Math.PI / 180;
  const dx = worldX - centerX;
  const dy = worldY - centerY;

  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const unrotatedX = dx * cos + dy * sin;
  const unrotatedY = -dx * sin + dy * cos;

  const scaledX = unrotatedX + w / 2;
  const scaledY = unrotatedY + h / 2;

  if (!allowOutside && (scaledX < 0 || scaledX > w || scaledY < 0 || scaledY > h)) {
    return null;
  }

  return {
    x: scaledX / layer.scale,
    y: scaledY / layer.scale
  };
}

function layerCoordsToWorld(point, layer) {
  if (!layer || !point) return null;

  const w = layer.image.width * layer.scale;
  const h = layer.image.height * layer.scale;
  const centerX = layer.x + w / 2;
  const centerY = layer.y + h / 2;
  const scaledX = point.x * layer.scale;
  const scaledY = point.y * layer.scale;
  const offsetX = scaledX - w / 2;
  const offsetY = scaledY - h / 2;
  const angleRad = (layer.rotation || 0) * Math.PI / 180;

  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const rotatedX = offsetX * cos - offsetY * sin;
  const rotatedY = offsetX * sin + offsetY * cos;

  return {
    x: rotatedX + centerX,
    y: rotatedY + centerY
  };
}

function findTopVisibleLayerAt(worldX, worldY) {
  for (let i = imageLayers.length - 1; i >= 0; i--) {
    const layer = imageLayers[i];
    if (!layer.visible) continue;
    const localPoint = worldToLayerCoords(worldX, worldY, layer);
    if (localPoint) {
      return { layer, localPoint };
    }
  }
  return null;
}

function initializeCanvas() {
  const container = document.querySelector('.image-canvas-container');
  imageCanvas.width = container.clientWidth;
  imageCanvas.height = container.clientHeight;
  imageCanvas.style.width = container.clientWidth + 'px';
  imageCanvas.style.height = container.clientHeight + 'px';

  // The drawing overlay may have been created while the container was hidden (size 0).
  const overlay = window.drawingRouter && drawingRouter.konvaManager && drawingRouter.konvaManager.getPanel('image');
  if (overlay) overlay.resize();

  // Sync the Konva overlay after canvas resize
  if (typeof syncImageOverlay === 'function') {
    syncImageOverlay();
  }
}

// The viewer changes size when the window, the panel split or the layers list changes.
new ResizeObserver(() => {
  if (imageLayers.length > 0) {
    initializeCanvas();
    redrawAllLayers();
  }
}).observe(imageViewer);

imageUpload.addEventListener('change', (e) => {
  const files = Array.from(e.target.files);
  addImageFiles(files);
  e.target.value = '';
});

function addProtractorImage() {
  const img = new Image();
  img.onload = () => addFittedLayer('Protractor', img);
  img.onerror = () => {
    showToast('The protractor image could not be loaded.', { type: 'error' });
  };
  img.src = 'protractor.png';
}

const imageCanvasContainer = document.querySelector('.image-canvas-container');
// imageViewer is the parent of imageCanvasContainer and .no-image — it is always
// in the DOM and always covers the full drop zone, even before images are loaded.
// (imageViewer is declared once at the top of this module alongside imageUpload.)

// Prevent the browser from navigating to dropped files anywhere on the page.
// preventDefaults does NOT call stopPropagation so our own handlers still fire.
['dragenter', 'dragover', 'dragleave', 'drop'].forEach(eventName => {
  document.addEventListener(eventName, preventDefaults, false);
});

function preventDefaults(e) {
  e.preventDefault();
}

function highlight() {
  imageCanvasContainer.classList.add('drag-over');
}

function unhighlight() {
  imageCanvasContainer.classList.remove('drag-over');
}

// Returns true if the drag operation is carrying files (vs text, links, etc.).
function isDragFiles(e) {
  return e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
}

// ── Drop zone is imageViewer (parent of the canvas container) ─────────────────
//
// We attach to imageViewer rather than imageCanvasContainer so that the drop
// zone covers both the canvas and the ".no-image" placeholder, and so that the
// event path is always valid regardless of how many images are already loaded.
//
// dragenter / dragleave use bubble phase + relatedTarget to avoid false
// triggers when the drag moves between CHILD elements (canvas ↔ Konva overlay).
// Without this check, every child transition would briefly reset the counter.
//
// dragover and drop use CAPTURE phase so the Konva overlay (which may have
// pointer-events: auto) never receives the event first.

imageViewer.addEventListener('dragenter', (e) => {
  if (!isDragFiles(e)) return;
  // Skip if the drag is entering from another child of imageViewer
  // (child-to-child transition — we are still "inside" the drop zone).
  if (imageViewer.contains(e.relatedTarget)) return;
  e.preventDefault();
  highlight();
}, false); // bubble phase — relatedTarget is reliable here

imageViewer.addEventListener('dragover', (e) => {
  if (!isDragFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
}, true); // capture phase — fires before Konva overlay

imageViewer.addEventListener('dragleave', (e) => {
  // Skip if moving to another child inside the zone.
  if (imageViewer.contains(e.relatedTarget)) return;
  unhighlight();
}, false); // bubble phase — relatedTarget is reliable here

imageViewer.addEventListener('drop', (e) => {
  // stopPropagation in capture phase prevents the event from reaching any
  // child element (canvas, Konva overlay) so nothing else can swallow the drop.
  e.stopPropagation();
  unhighlight();
  handleDrop(e);
}, true); // capture phase — fires before Konva overlay

function handleDrop(e) {
  e.preventDefault();
  e.stopPropagation();
  const dt = e.dataTransfer;
  const files = Array.from(dt.files);

  addImageFiles(files);
}

function updateLayersList() {
  const list = document.getElementById('layersList');
  if (!list) return;
  // Selection changes all pass through here, and the report's photo button names the selection.
  if (typeof syncPhotoFigureButton === 'function') syncPhotoFigureButton();

  const drawingLayers = drawingLayerRegistry.getLayers();
  const hasImages = imageLayers.length > 0;
  const hasDrawings = drawingLayers.length > 0;

  if (!hasImages && !hasDrawings) {
    list.innerHTML = '<p class="no-layers hint">Photos and drawings will be listed here.</p>';
    return;
  }

  list.innerHTML = '';
  const selection = window.drawingRouter && drawingRouter.selection ? drawingRouter.selection() : null;

  drawingLayers.forEach((layer) => {
    const div = document.createElement('div');
    div.className = `layer-item drawing-layer${selection && selection.shapes.includes(layer.shape) ? ' active' : ''}`;
    div.onclick = () => drawingLayerRegistry.focusLayer(layer.id);

    const preview = document.createElement('div');
    preview.className = 'layer-preview drawing-preview';
    preview.textContent = layer.icon || 'Draw';
    preview.setAttribute('aria-hidden', 'true');
    div.appendChild(preview);

    const info = document.createElement('div');
    info.className = 'layer-info';

    const name = document.createElement('div');
    name.className = 'layer-name';
    // A text item is listed by what it says.
    const said = layer.shapeType === 'text' && layer.shape ? layer.shape.text().split('\n')[0].slice(0, 40) : '';
    name.textContent = said || layer.name;
    info.appendChild(name);

    if (layer.origin) {
      const meta = document.createElement('div');
      meta.className = 'layer-meta';
      meta.textContent = layer.origin;
      info.appendChild(meta);
    }

    div.appendChild(info);

    const controls = document.createElement('div');
    controls.className = 'layer-controls';

    const removeBtn = document.createElement('button');
    removeBtn.className = 'layer-btn';
    removeBtn.type = 'button';
    removeBtn.textContent = 'Remove';
    removeBtn.setAttribute('aria-label', `Remove ${layer.name}`);
    removeBtn.onclick = (event) => removeDrawingLayer(layer.id, event);
    controls.appendChild(removeBtn);

    div.appendChild(controls);
    list.appendChild(div);
  });

  [...imageLayers].reverse().forEach((layer) => {
    const div = document.createElement('div');
    div.className = `layer-item ${selectedLayerId === layer.id || alsoSelectedLayerIds.has(layer.id) ? 'active' : ''}`;
    div.onclick = (event) => selectLayer(layer.id, event.shiftKey);

    const canvas = document.createElement('canvas');
    canvas.width = 40;
    canvas.height = 40;
    const ctx = canvas.getContext('2d');

    if (layer.image && layer.image.complete && layer.image.naturalWidth > 0) {
      const scale = Math.min(40 / layer.image.width, 40 / layer.image.height);
      const w = layer.image.width * scale;
      const h = layer.image.height * scale;
      ctx.drawImage(layer.image, (40 - w) / 2, (40 - h) / 2, w, h);
    }

    // Every row offers Hide and Remove; the adjustments appear only on the selected photo,
    // so the list stays short and the photo above it keeps its size.
    const selected = selectedLayerId === layer.id;
    div.innerHTML = `
      <img class="layer-preview" src="${canvas.toDataURL()}" alt=""/>
      <div class="layer-info">
        <div class="layer-name" title="${escapeLayerHtml(layer.name)}">${escapeLayerHtml(layer.name)}</div>
        ${selected ? '' : `<div class="layer-meta">${layer.locked ? 'Locked in place' : 'Select to adjust opacity, size and rotation'}</div>`}
      </div>
      <button class="layer-btn" type="button" onclick="toggleLayerVisibility(${layer.id}, event)">${layer.visible ? 'Hide' : 'Show'}</button>
      <button class="layer-btn" type="button" aria-pressed="${layer.locked ? 'true' : 'false'}" title="A locked photo cannot be moved or resized by accident; dragging on it moves the view instead" onclick="toggleLayerLock(${layer.id}, event)">${layer.locked ? 'Unlock' : 'Lock'}</button>
      <button class="layer-btn" type="button" onclick="removeLayer(${layer.id}, event)" aria-label="Remove ${escapeLayerHtml(layer.name)}">Remove</button>
      ${selected ? `<div class="layer-controls">
        <div class="layer-control-row">
          <span class="control-label">Opacity</span>
          <input type="range" min="0" max="100" value="${layer.opacity * 100}"
                 onchange="updateLayerOpacity(${layer.id}, this.value)"
                 oninput="updateLayerOpacity(${layer.id}, this.value)"
                 onclick="event.stopPropagation()"
                 title="Opacity: ${Math.round(layer.opacity * 100)}%"/>
        </div>
        <div class="layer-control-row">
          <span class="control-label">Scale</span>
          <input type="range" min="10" max="300" value="${layer.scale * 100}"
                 onchange="updateLayerScale(${layer.id}, this.value)"
                 oninput="updateLayerScale(${layer.id}, this.value)"
                 onclick="event.stopPropagation()"
                 title="Scale: ${Math.round(layer.scale * 100)}%"/>
        </div>
        <div class="layer-control-row">
          <span class="control-label">Rotate</span>
          <button class="layer-btn" type="button" onclick="rotateLayerLeft(${layer.id}, event)" aria-label="Rotate 5 degrees anticlockwise">-5°</button>
          <button class="layer-btn" type="button" onclick="rotateLayerFineLeft(${layer.id}, event)" aria-label="Rotate 1 degree anticlockwise">-1°</button>
          <button class="layer-btn" type="button" onclick="rotateLayerFineRight(${layer.id}, event)" aria-label="Rotate 1 degree clockwise">+1°</button>
          <button class="layer-btn" type="button" onclick="rotateLayerRight(${layer.id}, event)" aria-label="Rotate 5 degrees clockwise">+5°</button>
          <button class="layer-btn" type="button" onclick="resetLayerRotation(${layer.id}, event)">Reset</button>
        </div>
        <div class="layer-control-row">
          <button class="layer-btn" type="button" onclick="moveLayerUp(${layer.id}, event)">Move up</button>
          <button class="layer-btn" type="button" onclick="moveLayerDown(${layer.id}, event)">Move down</button>
        </div>
      </div>` : ''}
    `;

    list.appendChild(div);
  });
}

function removeDrawingLayer(layerId, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  drawingLayerRegistry.removeLayer(layerId);
}

function selectLayer(layerId, add = false) {
  if (add && selectedLayerId != null && selectedLayerId !== layerId) {
    if (alsoSelectedLayerIds.has(layerId)) alsoSelectedLayerIds.delete(layerId); else alsoSelectedLayerIds.add(layerId);
  } else if (!add || selectedLayerId == null) {
    selectedLayerId = layerId;
    alsoSelectedLayerIds.clear();
  }
  // A plain click selects only this photo; Shift adds it to the drawings or photos selected.
  if (window.drawingRouter && !add) drawingRouter.konvaManager.clearSelections();
  updateLayersList();
  redrawAllLayers();
}

function toggleLayerLock(layerId, event) {
  event.stopPropagation();
  const layer = imageLayers.find(l => l.id === layerId);
  if (!layer) return;
  layer.locked = !layer.locked;
  if (typeof markProjectDirty === 'function') markProjectDirty();
  updateLayersList();
  redrawAllLayers();
}

function toggleLayerVisibility(layerId, event) {
  event.stopPropagation();
  const layer = imageLayers.find(l => l.id === layerId);
  if (layer) {
    layer.visible = !layer.visible;
    if (typeof markProjectDirty === 'function') markProjectDirty();
    updateLayersList();
    redrawAllLayers();
    syncDrawingsWithLayer(layerId);
    if (typeof syncStickyNotesWithImageLayer === 'function') syncStickyNotesWithImageLayer(layerId);
  }
}

function updateLayerOpacity(layerId, value) {
  const layer = imageLayers.find(l => l.id === layerId);
  if (layer) {
    layer.opacity = value / 100;
    if (typeof markProjectDirty === 'function') markProjectDirty();
    redrawAllLayers();
  }
}

function syncDrawingsWithLayer(layerId) {
  if (!window.drawingRouter || !window.drawingRouter.konvaManager) return;
  const panel = window.drawingRouter.konvaManager.getPanel('image');
  if (panel && typeof panel.syncWithImageLayer === 'function') {
    panel.syncWithImageLayer(layerId);
  }
}

function updateLayerScale(layerId, value) {
  const layer = imageLayers.find(l => l.id === layerId);
  if (layer) {
    layer.scale = value / 100;
    if (typeof markProjectDirty === 'function') markProjectDirty();
    redrawAllLayers();
    syncDrawingsWithLayer(layerId);
  }
}

function rotateLayerLeft(layerId, event) {
  event.stopPropagation();
  const layer = imageLayers.find(l => l.id === layerId);
  if (layer) {
    layer.rotation = (layer.rotation || 0) - 5;
    if (typeof markProjectDirty === 'function') markProjectDirty();
    if (layer.rotation < 0) layer.rotation += 360;
    redrawAllLayers();
    updateLayersList();
    syncDrawingsWithLayer(layerId);
  }
}

function rotateLayerRight(layerId, event) {
  event.stopPropagation();
  const layer = imageLayers.find(l => l.id === layerId);
  if (layer) {
    layer.rotation = (layer.rotation || 0) + 5;
    if (typeof markProjectDirty === 'function') markProjectDirty();
    if (layer.rotation >= 360) layer.rotation -= 360;
    redrawAllLayers();
    updateLayersList();
    syncDrawingsWithLayer(layerId);
  }
}

function rotateLayerFineLeft(layerId, event) {
  event.stopPropagation();
  const layer = imageLayers.find(l => l.id === layerId);
  if (layer) {
    layer.rotation = (layer.rotation || 0) - 1;
    if (typeof markProjectDirty === 'function') markProjectDirty();
    if (layer.rotation < 0) layer.rotation += 360;
    redrawAllLayers();
    updateLayersList();
    syncDrawingsWithLayer(layerId);
  }
}

function rotateLayerFineRight(layerId, event) {
  event.stopPropagation();
  const layer = imageLayers.find(l => l.id === layerId);
  if (layer) {
    layer.rotation = (layer.rotation || 0) + 1;
    if (typeof markProjectDirty === 'function') markProjectDirty();
    if (layer.rotation >= 360) layer.rotation -= 360;
    redrawAllLayers();
    updateLayersList();
    syncDrawingsWithLayer(layerId);
  }
}

function resetLayerRotation(layerId, event) {
  event.stopPropagation();
  const layer = imageLayers.find(l => l.id === layerId);
  if (layer) {
    layer.rotation = 0;
    if (typeof markProjectDirty === 'function') markProjectDirty();
    redrawAllLayers();
    updateLayersList();
    syncDrawingsWithLayer(layerId);
  }
}

function moveLayerUp(layerId, event) {
  event.stopPropagation();
  const index = imageLayers.findIndex(l => l.id === layerId);
  if (index < imageLayers.length - 1) {
    if (typeof markProjectDirty === 'function') markProjectDirty();
    [imageLayers[index], imageLayers[index + 1]] = [imageLayers[index + 1], imageLayers[index]];
    updateLayersList();
    redrawAllLayers();
  }
}

function moveLayerDown(layerId, event) {
  event.stopPropagation();
  const index = imageLayers.findIndex(l => l.id === layerId);
  if (index > 0) {
    if (typeof markProjectDirty === 'function') markProjectDirty();
    [imageLayers[index], imageLayers[index - 1]] = [imageLayers[index - 1], imageLayers[index]];
    updateLayersList();
    redrawAllLayers();
  }
}

async function removeLayer(layerId, event) {
  if (event) event.stopPropagation();
  const target = imageLayers.find((l) => l.id === layerId);
  if (!target) return;
  const ok = await confirmAction(`Remove "${target.name}" with the drawings and notes attached to it? This cannot be undone.`, 'Remove');
  if (!ok) return;
  if (typeof markProjectDirty === 'function') markProjectDirty();
  const removedShapes = new Set();
  const removedNotes = new Set(
    Array.isArray(stickyNotes) ? stickyNotes.filter((note) => note.anchorLayerId === layerId) : []
  );
  if (window.drawingRouter && window.drawingRouter.konvaManager) {
    const panel = window.drawingRouter.konvaManager.getPanel('image');
    if (panel) {
      [...panel.shapes]
        .filter((shape) => shape.getAttr('anchorLayerId') === layerId)
        .forEach((shape) => {
          removedShapes.add(shape);
          panel.removeShape(shape);
        });
    }
    const touches = (command) => (command.parts ? command.parts.some(touches) : removedShapes.has(command.shape) || removedNotes.has(command.note));
    const keepCommand = (command) => !touches(command);
    window.drawingRouter.undoStack = window.drawingRouter.undoStack.filter(keepCommand);
    window.drawingRouter.redoStack = window.drawingRouter.redoStack.filter(keepCommand);
  }
  if (typeof removeStickyNotesForImageLayer === 'function') removeStickyNotesForImageLayer(layerId);
  imageLayers = imageLayers.filter(l => l.id !== layerId);
  if (selectedLayerId === layerId) selectedLayerId = null;
  alsoSelectedLayerIds.delete(layerId);
  updateLayersList();

  if (imageLayers.length === 0) {
    document.querySelector('.no-image').style.display = '';
    document.querySelector('.image-canvas-container').style.display = 'none';
  } else {
    redrawAllLayers();
  }
}

function deselectImageLayer() {
  if (selectedLayerId == null && !alsoSelectedLayerIds.size) return;
  selectedLayerId = null;
  alsoSelectedLayerIds.clear();
  updateLayersList();
  redrawAllLayers();
}

window.deselectImageLayer = deselectImageLayer;

function redrawAllLayers() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, imageCanvas.width, imageCanvas.height);
  ctx.setTransform(imageZoom, 0, 0, imageZoom, imagePanX, imagePanY);

  imageLayers.forEach(layer => {
    if (layer.visible) {
      ctx.save();

      // Apply rotation around the center of the image
      const w = layer.image.width * layer.scale;
      const h = layer.image.height * layer.scale;
      const centerX = layer.x + w / 2;
      const centerY = layer.y + h / 2;

      ctx.translate(centerX, centerY);
      ctx.rotate((layer.rotation || 0) * Math.PI / 180);
      ctx.translate(-centerX, -centerY);

      ctx.globalAlpha = layer.opacity;
      ctx.drawImage(layer.image, layer.x, layer.y, w, h);

      ctx.restore();

      if (layer.id === selectedLayerId || alsoSelectedLayerIds.has(layer.id)) {
        ctx.save();
        ctx.globalAlpha = 1.0;

        // Draw bounding box with rotation
        ctx.translate(centerX, centerY);
        ctx.rotate((layer.rotation || 0) * Math.PI / 180);
        ctx.translate(-centerX, -centerY);

        ctx.strokeStyle = '#9D2235';
        ctx.lineWidth = Math.max(1, 2 / imageZoom);
        ctx.setLineDash([10, 5]);
        ctx.strokeRect(layer.x, layer.y, w, h);
        ctx.setLineDash([]);

        const handleSize = 8 / imageZoom;
        ctx.fillStyle = '#9D2235';
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = Math.max(1, 2 / imageZoom);

        // Corner resize handles, and a turn handle on a stalk above the top edge. A locked photo has none.
        const handles = layer.locked || layer.id !== selectedLayerId ? [] : [[layer.x, layer.y], [layer.x + w, layer.y], [layer.x, layer.y + h], [layer.x + w, layer.y + h], [layer.x + w / 2, layer.y - ROTATE_HANDLE_OFFSET / imageZoom]];
        if (handles.length) {
          ctx.save();
          ctx.strokeStyle = '#9D2235';
          ctx.beginPath();
          ctx.moveTo(layer.x + w / 2, layer.y);
          ctx.lineTo(layer.x + w / 2, layer.y - ROTATE_HANDLE_OFFSET / imageZoom);
          ctx.stroke();
          ctx.restore();
        }
        handles.forEach(([hx, hy]) => {
          ctx.beginPath();
          ctx.arc(hx, hy, handleSize, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        });

        ctx.restore();
      }
    }
  });

  ctx.setTransform(1, 0, 0, 1, 0, 0);

  // Sync the Konva overlay to match image transform (AFTER canvas is drawn)
  if (typeof syncImageOverlay === 'function') {
    syncImageOverlay();
  }
}

function getResizeHandle(x, y, layer) {
  // Handles are drawn 8 screen pixels wide at any zoom, so hit-test them in screen pixels too.
  const handleSize = 8 / imageZoom;
  const w = layer.image.width * layer.scale;
  const h = layer.image.height * layer.scale;

  // Transform point to account for rotation
  const centerX = layer.x + w / 2;
  const centerY = layer.y + h / 2;
  const angle = -(layer.rotation || 0) * Math.PI / 180;

  const dx = x - centerX;
  const dy = y - centerY;
  const rotatedX = dx * Math.cos(angle) - dy * Math.sin(angle) + centerX;
  const rotatedY = dx * Math.sin(angle) + dy * Math.cos(angle) + centerY;

  if (Math.sqrt(Math.pow(rotatedX - layer.x, 2) + Math.pow(rotatedY - layer.y, 2)) <= handleSize) {
    return 'tl';
  }
  if (Math.sqrt(Math.pow(rotatedX - (layer.x + w), 2) + Math.pow(rotatedY - layer.y, 2)) <= handleSize) {
    return 'tr';
  }
  if (Math.sqrt(Math.pow(rotatedX - layer.x, 2) + Math.pow(rotatedY - (layer.y + h), 2)) <= handleSize) {
    return 'bl';
  }
  if (Math.sqrt(Math.pow(rotatedX - (layer.x + w), 2) + Math.pow(rotatedY - (layer.y + h), 2)) <= handleSize) {
    return 'br';
  }

  return null;
}

const ROTATE_HANDLE_OFFSET = 28;

function getRotateHandle(x, y, layer) {
  const handle = layerCoordsToWorld({ x: layer.image.width / 2, y: -ROTATE_HANDLE_OFFSET / imageZoom / layer.scale }, layer);
  return Math.hypot(x - handle.x, y - handle.y) <= 8 / imageZoom;
}

let activeImagePointerId = null;

function isNonMousePointerEvent(event) {
  return event
    && typeof event.type === 'string'
    && event.type.startsWith('pointer')
    && event.pointerType
    && event.pointerType !== 'mouse';
}

function updateImageCanvasCursorForCurrentTool() {
  const tool = getCurrentTool();
  const isDrawingTool = window.drawingRouter && typeof window.drawingRouter.isDrawingTool === 'function'
    ? window.drawingRouter.isDrawingTool(tool)
    : false;

  if (tool === 'pan') {
    imageCanvas.style.cursor = 'grab';
  } else if (isDrawingTool) {
    imageCanvas.style.cursor = 'crosshair';
  }
}

function handleImageCanvasPointerDown(e) {
  const tool = getCurrentTool();

  if (tool === 'note') {
    const rect = imageCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    createStickyNote(x, y, document.querySelector('.image-canvas-container'));
    return;
  }

  // For drawing tools other than pan and note, let the Konva overlay handle it
  // This prevents conflicts between canvas handlers and Konva drawing handlers
  const isDrawingTool = window.drawingRouter && typeof window.drawingRouter.isDrawingTool === 'function'
    ? window.drawingRouter.isDrawingTool(tool)
    : false;

  if (isDrawingTool && tool !== 'pan') {
    // Let the event propagate to the Konva overlay for drawing tools
    return;
  }

  if (tool === 'pan') {
    const coords = getCanvasCoords(e, imageCanvas);

    if (selectedLayerId) {
      const selectedLayer = imageLayers.find(l => l.id === selectedLayerId);
      if (selectedLayer && selectedLayer.visible && !selectedLayer.locked) {
        if (getRotateHandle(coords.x, coords.y, selectedLayer)) {
          isRotatingLayer = true;
          return;
        }
        const handle = getResizeHandle(coords.x, coords.y, selectedLayer);
        if (handle) {
          isResizingLayer = true;
          resizeHandle = handle;
          resizeStartX = coords.x;
          resizeStartY = coords.y;
          resizeStartScale = selectedLayer.scale;
          const [ax, ay] = RESIZE_ANCHORS[handle];
          resizeAnchorLocal = { x: ax * selectedLayer.image.width, y: ay * selectedLayer.image.height };
          resizeAnchorWorld = layerCoordsToWorld(resizeAnchorLocal, selectedLayer);
          return;
        }
      }
    }

    for (let i = imageLayers.length - 1; i >= 0; i--) {
      const layer = imageLayers[i];
      if (!layer.visible) continue;

      if (worldToLayerCoords(coords.x, coords.y, layer)) {
        // Shift adds the photo to the selection (or takes it out) without moving anything.
        if (e.shiftKey) {
          selectLayer(layer.id, true);
          return;
        }
        // A locked photo is part of the background: the press pans the view.
        if (layer.locked) break;
        isDraggingLayer = true;
        dragOffsetX = coords.x - layer.x;
        dragOffsetY = coords.y - layer.y;
        selectLayer(layer.id);
        return;
      }
    }
    // A press on empty canvas, or on a locked photo, lets go of the selected photo.
    deselectImageLayer();
  }

}

function handleImageCanvasPointerMove(e) {
  const tool = getCurrentTool();

  // Let drawing tools handle their own mouse movement
  const isDrawingTool = window.drawingRouter && typeof window.drawingRouter.isDrawingTool === 'function'
    ? window.drawingRouter.isDrawingTool(tool)
    : false;

  if (isDrawingTool && tool !== 'pan') {
    return;
  }

  const coords = getCanvasCoords(e, imageCanvas);

  if (tool === 'pan' && selectedLayerId && !isDraggingLayer && !isResizingLayer && !isRotatingLayer) {
    const selectedLayer = imageLayers.find(l => l.id === selectedLayerId);
    if (selectedLayer && selectedLayer.visible && !selectedLayer.locked) {
      const handle = getResizeHandle(coords.x, coords.y, selectedLayer);
      if (getRotateHandle(coords.x, coords.y, selectedLayer)) {
        imageCanvas.style.cursor = 'crosshair';
      } else if (handle === 'tl' || handle === 'br') {
        imageCanvas.style.cursor = 'nwse-resize';
      } else if (handle === 'tr' || handle === 'bl') {
        imageCanvas.style.cursor = 'nesw-resize';
      } else {
        imageCanvas.style.cursor = 'grab';
      }
    }
  }

  if (isRotatingLayer && selectedLayerId) {
    const layer = imageLayers.find(l => l.id === selectedLayerId);
    if (layer) {
      // The handle sits straight above the centre, so the photo turns to face the pointer. Shift snaps to 15 degrees.
      const cx = layer.x + layer.image.width * layer.scale / 2;
      const cy = layer.y + layer.image.height * layer.scale / 2;
      let angle = Math.atan2(coords.y - cy, coords.x - cx) * 180 / Math.PI + 90;
      if (e.shiftKey) angle = Math.round(angle / 15) * 15;
      layer.rotation = ((angle % 360) + 360) % 360;
      redrawAllLayers();
      syncDrawingsWithLayer(layer.id);
      if (typeof syncStickyNotesWithImageLayer === 'function') syncStickyNotesWithImageLayer(layer.id);
    }
  } else if (isDraggingLayer && selectedLayerId) {
    const layer = imageLayers.find(l => l.id === selectedLayerId);
    if (layer) {
      layer.x = coords.x - dragOffsetX;
      layer.y = coords.y - dragOffsetY;
      redrawAllLayers();
      syncDrawingsWithLayer(layer.id);
      if (typeof syncStickyNotesWithImageLayer === 'function') syncStickyNotesWithImageLayer(layer.id);
    }
  } else if (isResizingLayer && selectedLayerId) {
    const layer = imageLayers.find(l => l.id === selectedLayerId);
    if (layer) {
      // Pointer movement in the photo's own axes, so handles work the same on a rotated photo.
      const angle = (layer.rotation || 0) * Math.PI / 180;
      const wx = coords.x - resizeStartX;
      const wy = coords.y - resizeStartY;
      const dx = wx * Math.cos(angle) + wy * Math.sin(angle);
      const dy = -wx * Math.sin(angle) + wy * Math.cos(angle);
      const [ax, ay] = RESIZE_ANCHORS[resizeHandle];
      const scaleChange = ((ax ? -dx : dx) + (ay ? -dy : dy)) / (layer.image.width + layer.image.height);

      layer.scale = Math.max(0.1, Math.min(3, resizeStartScale + scaleChange));
      const anchor = layerCoordsToWorld(resizeAnchorLocal, layer);
      layer.x += resizeAnchorWorld.x - anchor.x;
      layer.y += resizeAnchorWorld.y - anchor.y;
      redrawAllLayers();
      syncDrawingsWithLayer(layer.id);
      if (typeof syncStickyNotesWithImageLayer === 'function') syncStickyNotesWithImageLayer(layer.id);
    }
  }
}

function finishImageLayerInteraction() {
  const movedLayerId = (isDraggingLayer || isResizingLayer || isRotatingLayer) ? selectedLayerId : null;
  isDraggingLayer = false;
  isResizingLayer = false;
  isRotatingLayer = false;
  resizeHandle = null;
  activeImagePointerId = null;
  updateImageCanvasCursorForCurrentTool();
  if (movedLayerId) {
    if (typeof markProjectDirty === 'function') markProjectDirty();
    syncDrawingsWithLayer(movedLayerId);
    if (typeof syncStickyNotesWithImageLayer === 'function') syncStickyNotesWithImageLayer(movedLayerId);
    updateLayersList();
  }
}

imageCanvas.addEventListener('mousedown', (e) => {
  handleImageCanvasPointerDown(e);
});

imageCanvas.addEventListener('pointerdown', (e) => {
  if (!isNonMousePointerEvent(e)) return;
  activeImagePointerId = e.pointerId;
  e.preventDefault();
  if (typeof imageCanvas.setPointerCapture === 'function') {
    try {
      imageCanvas.setPointerCapture(e.pointerId);
    } catch (_err) {
      // Ignore capture failures; global listeners still guard interaction cleanup.
    }
  }
  handleImageCanvasPointerDown(e);
});

// On window, so a drag or resize keeps going when the pointer crosses the drawing overlay
// (it starts taking events once the panel is focused mid-press) or leaves the canvas.
window.addEventListener('mousemove', (e) => {
  if (e.target === imageCanvas || isDraggingLayer || isResizingLayer || isRotatingLayer) handleImageCanvasPointerMove(e);
});

imageCanvas.addEventListener('pointermove', (e) => {
  if (!isNonMousePointerEvent(e)) return;
  if (activeImagePointerId != null && e.pointerId !== activeImagePointerId) return;
  e.preventDefault();
  handleImageCanvasPointerMove(e);
});

imageCanvas.addEventListener('mouseup', () => {
  finishImageLayerInteraction();
});

imageCanvas.addEventListener('pointerup', (e) => {
  if (!isNonMousePointerEvent(e)) return;
  if (activeImagePointerId != null && e.pointerId !== activeImagePointerId) return;
  e.preventDefault();
  finishImageLayerInteraction();
});

imageCanvas.addEventListener('pointercancel', (e) => {
  if (!isNonMousePointerEvent(e)) return;
  if (activeImagePointerId != null && e.pointerId !== activeImagePointerId) return;
  e.preventDefault();
  finishImageLayerInteraction();
});

window.addEventListener('mouseup', () => {
  if (isDraggingLayer || isResizingLayer || isRotatingLayer) {
    finishImageLayerInteraction();
  }
}, true);

window.addEventListener('pointerup', (e) => {
  if (!isNonMousePointerEvent(e)) return;
  if (activeImagePointerId != null && e.pointerId !== activeImagePointerId) return;
  finishImageLayerInteraction();
}, true);

window.addEventListener('pointercancel', (e) => {
  if (!isNonMousePointerEvent(e)) return;
  if (activeImagePointerId != null && e.pointerId !== activeImagePointerId) return;
  finishImageLayerInteraction();
}, true);

window.addEventListener('blur', () => {
  if (isDraggingLayer || isResizingLayer || isRotatingLayer || activeImagePointerId != null) {
    finishImageLayerInteraction();
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' && (isDraggingLayer || isResizingLayer || isRotatingLayer || activeImagePointerId != null)) {
    finishImageLayerInteraction();
  }
});
