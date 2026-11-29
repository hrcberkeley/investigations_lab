(function() {
  function loadStyle(id, href) {
    if (document.getElementById(id)) return;
    const link = document.createElement('link');
    link.id = id;
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  }

  // MapLibre GL 6 ships only as an ES module; it finds its worker next to itself.
  async function loadMapLibre() {
    if (window.maplibregl) return window.maplibregl;
    loadStyle('maplibreStyle', 'assets/vendor/maplibre-gl/maplibre-gl.css');
    window.maplibregl = await import(new URL('assets/vendor/maplibre-gl/maplibre-gl.mjs', document.baseURI).href);
    return window.maplibregl;
  }

  window.loadMapLibre = loadMapLibre;
})();
