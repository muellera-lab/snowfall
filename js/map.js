// Snowfall map: bilinear-shaded model grid on an OpenFreeMap basemap.
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
// One blue ramp. Heavier snow moves away from the background in both themes.
const RAMP = {
  light: ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e', '#071f45'],
  dark: ['#12396f', '#1757ac', '#2370cd', '#338ced', '#6aabf1', '#9dc8f7', '#cce3fd', '#ffffff'],
};
const BREAKS = { in: [0.1, 1, 2, 4, 6, 8, 12, 18], cm: [0.2, 2, 5, 10, 15, 20, 30, 45] };
const ramp = () => RAMP[darkQuery.matches ? 'dark' : 'light'];
function binOf(cm, unit) { // -1 = no shading
  const v = unit === 'in' ? cm / 2.54 : cm;
  let b = -1;
  while (b < 7 && v >= BREAKS[unit][b + 1]) b++;
  return b;
}

const mercY = lat => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
const invMercY = y => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180 / Math.PI;

const SnowMap = {
  map: null, marker: null, grid: null, field: null, image: null, format: String,

  init() {
    if (!window.maplibregl) return false;
    if (this.map) return true;
    try {
      this.map = new maplibregl.Map({
        container: 'map', style: this.style(), center: [-79, 43], zoom: 5, maxZoom: 11,
        dragRotate: false, pitchWithRotate: false, cooperativeGestures: true, attributionControl: { compact: true },
      });
    } catch { return false; } // no WebGL
    this.map.touchZoomRotate.disableRotation();
    this.map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
    this.tip = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10, className: 'maptip' });
    this.map.on('style.load', () => { this.ready = true; this.place(); });
    // Replacing the image mid-load aborts the old one; that isn't a fault.
    this.map.on('error', e => { if (!/abort/i.test(e.error?.message)) console.error(e.error); });
    this.map.on('movestart', e => { if (e.originalEvent) this.moved = true; });
    this.map.on('resize', () => { if (this.box && !this.moved) this.fit(); });
    this.map.on('mousemove', e => this.hover(e.lngLat));
    this.map.on('click', e => this.hover(e.lngLat));
    this.map.on('mouseout', () => this.tip.remove());
    darkQuery.addEventListener('change', () => { this.ready = false; this.map.setStyle(this.style()); });
    return true;
  },

  style: () => `https://tiles.openfreemap.org/styles/${darkQuery.matches ? 'dark' : 'positron'}`,

  setGrid(grid, place) {
    const g = this.grid = grid, old = JSON.stringify(this.box);
    this.box = { s: g.lat0, n: g.lat0 + g.dLat * (g.ny - 1), w: g.lon0, e: g.lon0 + g.dLon * (g.nx - 1) };
    this.map.resize();
    if (JSON.stringify(this.box) !== old) { this.moved = false; this.fit(); }
    this.marker?.remove();
    const dot = document.createElement('div');
    dot.className = 'dot';
    this.marker = new maplibregl.Marker({ element: dot }).setLngLat([place.lon, place.lat]).addTo(this.map);
  },

  fit() { this.map.fitBounds([[this.box.w, this.box.s], [this.box.e, this.box.n]], { animate: false }); },

  // Put the shaded image on the map, under borders and place names.
  place() {
    if (!this.image || !this.ready) return;
    const { n, s, w, e } = this.box, coordinates = [[w, n], [e, n], [e, s], [w, s]];
    const source = this.map.getSource('snow');
    if (source) return source.updateImage({ url: this.image, coordinates });
    const before = this.map.getStyle().layers.find(l => l.id.startsWith('boundary') || (l.type === 'symbol' && l['source-layer'] === 'place'));
    this.map.addSource('snow', { type: 'image', url: this.image, coordinates });
    this.map.addLayer({ id: 'snow', type: 'raster', source: 'snow', paint: { 'raster-opacity': 0.75, 'raster-fade-duration': 0 } }, before?.id);
  },

  clear() {
    this.image = this.field = null;
    if (this.map.getLayer('snow')) this.map.removeLayer('snow');
    if (this.map.getSource('snow')) this.map.removeSource('snow');
  },

  // Returns cm at a point, or null outside the grid or where the model has no data.
  sample(lat, lon) {
    const g = this.grid, f = this.field;
    if (!g || !f) return null;
    const y = (lat - g.lat0) / g.dLat, x = (lon - g.lon0) / g.dLon;
    if (x < 0 || y < 0 || x > g.nx - 1 || y > g.ny - 1) return null;
    const x0 = Math.min(g.nx - 2, Math.floor(x)), y0 = Math.min(g.ny - 2, Math.floor(y)), fx = x - x0, fy = y - y0;
    let sum = 0, weight = 0;
    for (const [dx, dy, w] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]]) {
      const v = f[(y0 + dy) * g.nx + x0 + dx];
      if (v != null) { sum += v * w; weight += w; }
    }
    return weight > 0.5 ? sum / weight : null;
  },

  draw(field, unit) {
    this.field = field;
    const g = this.grid, W = 480, H = 400;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d'), img = ctx.createImageData(W, H);
    const colors = ramp().map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)));
    const top = mercY(this.box.n), bottom = mercY(this.box.s);
    for (let py = 0; py < H; py++) {
      const lat = Math.max(g.lat0, Math.min(invMercY(top - (py + 0.5) / H * (top - bottom)), g.lat0 + g.dLat * (g.ny - 1)));
      for (let px = 0; px < W; px++) {
        const v = this.sample(lat, g.lon0 + (px + 0.5) / W * g.dLon * (g.nx - 1));
        const b = v == null ? -1 : binOf(v, unit);
        if (b < 0) continue;
        const o = (py * W + px) * 4;
        [img.data[o], img.data[o + 1], img.data[o + 2]] = colors[b];
        img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    this.image = c.toDataURL();
    this.place();
  },

  hover(p) {
    const v = this.sample(p.lat, p.lng);
    if (v == null) return this.tip.remove();
    this.tip.setLngLat(p).setHTML(this.format(v));
    if (!this.tip.isOpen()) this.tip.addTo(this.map);
  },
};
