// The header landscape. It is drawn from the forecast, not decoration alone:
// the drift is the estimated snow on the ground each hour, with its lake-effect part in teal.
// The dashed line is all the snow that has fallen, so the gap is what melted or settled. Flakes fall only over days with snow, and they lean with the wind.
const Scene = {
  days: [], flakes: [], grow: 1, frame: 0, visible: true,
  calm: matchMedia('(prefers-reduced-motion: reduce)'),
  SKIES: { // top, middle, horizon; dark enough throughout for white text
    night: ['#071326', '#10294a', '#2b5078'],
    dawn: ['#1b2650', '#54456f', '#a4606a'],
    day: ['#12436f', '#25658f', '#4c88a8'],
    dusk: ['#171f48', '#533c68', '#a65b55'],
  },

  init() {
    this.box = $('#scene'); this.canvas = $('#sky'); this.ctx = this.canvas.getContext('2d');
    new ResizeObserver(() => this.resize()).observe(this.box);
    new IntersectionObserver(([e]) => { this.visible = e.isIntersecting; this.run(); }).observe(this.box);
    document.addEventListener('visibilitychange', () => this.run());
    this.calm.addEventListener('change', () => this.run());
    this.setSky(new Date().getHours());
    this.resize();
  },

  setSky(hour) {
    const name = hour < 6 || hour >= 19 ? 'night' : hour < 9 ? 'dawn' : hour < 16 ? 'day' : 'dusk';
    this.sky = this.SKIES[name];
    this.box.style.background = `linear-gradient(${this.sky[0]}, ${this.sky[1]} 55%, ${this.sky[2]})`;
    document.querySelectorAll('meta[name=theme-color]').forEach(m => { m.content = this.sky[0]; });
  },

  // days: [{ snow, lake, dir }], pack: hourly { depth, lake, fallen }, all cm.
  // animate: let the drift rise from nothing.
  set(days, pack, hour, animate) {
    this.days = days;
    this.setSky(hour);
    const smooth = v => v.map((_, i) => { const w = v.slice(Math.max(0, i - 3), i + 4); return w.reduce((a, b) => a + b, 0) / w.length; });
    this.pack = pack && { depth: smooth(pack.depth), lake: smooth(pack.lake), fallen: smooth(pack.fallen) };
    this.scale = Math.max(15, ...(pack?.fallen ?? [])); // full height is at least 15 cm, so light snow looks light
    this.start = animate && !this.calm.matches ? performance.now() : 0;
    this.grow = this.start ? 0 : 1;
    this.seed(); this.run();
  },

  resize() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    this.W = this.box.clientWidth; this.H = this.box.clientHeight;
    this.canvas.width = this.W * dpr; this.canvas.height = this.H * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const small = this.W < 660;
    this.ledge = small ? 62 : 70;    // snow under the day labels
    this.rise = small ? 96 : 140;    // height of a full drift
    this.seed(); this.draw(); this.run(); // draw now: resizing a canvas clears it
    if (this.pack && typeof renderScene === 'function' && state.raw && state.days.length) renderScene();
  },

  // Height in pixels of the dashed line at its highest over a day.
  lineAt(day) { return Math.max(0, ...(this.pack?.fallen.slice(day * 24, day * 24 + 24) ?? [])) / this.scale * this.rise; },

  // y of a series at a position across the width.
  yOf(series, x) {
    const v = this.pack?.[series], base = this.H - this.ledge;
    if (!v?.length) return base;
    const t = Math.max(0, Math.min(v.length - 1, x / this.W * v.length - 0.5)), i = Math.floor(t), next = v[Math.min(v.length - 1, i + 1)];
    return base - (v[i] + (next - v[i]) * (t - i)) / this.scale * this.rise * this.grow;
  },
  surface(x) { return this.yOf('depth', x); },

  seed() {
    const total = this.days.reduce((s, d) => s + d.snow, 0);
    const n = total < 0.1 ? 0 : Math.round(Math.min(this.W / 4.5, 40 + total * 9));
    this.flakes = Array.from({ length: n }, () => this.flake(true));
    // Pines stand behind the drift and get buried as it deepens. Fixed pseudo-random layout.
    const rnd = i => { const v = Math.sin(i * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); };
    this.pines = Array.from({ length: Math.ceil(this.W / 46) }, (_, i) => ({
      x: (i + rnd(i)) * 46, h: 44 + rnd(i + 50) * (this.rise * 0.6), w: 0.2 + rnd(i + 90) * 0.08,
    }));
  },

  flake(anywhere) {
    const total = this.days.reduce((s, d) => s + d.snow, 0);
    let pick = Math.random() * total, i = 0;
    while (i < this.days.length - 1 && (pick -= this.days[i].snow) > 0) i++;
    const d = this.days[i], z = Math.random(), x = (i + Math.random()) / this.days.length * this.W;
    const lean = d.dir == null ? 0.2 : -Math.sin(d.dir * Math.PI / 180) * 0.45;
    const y = anywhere ? Math.random() * this.surface(x) : -8, v = 22 + z * 46;
    // Start upwind, so the flake lands on its own day.
    return { x: x - lean * (this.surface(x) - y), y, v, vx: v * lean, r: 0.8 + z * 1.9, a: 0.35 + z * 0.55,
      lake: Math.random() < d.lake / (d.snow || 1), p: Math.random() * 6.3 };
  },

  run() {
    cancelAnimationFrame(this.frame);
    this.last = 0;
    if (this.visible && !document.hidden) this.frame = requestAnimationFrame(t => this.tick(t));
  },

  tick(t) {
    const dt = this.last ? Math.min(0.05, (t - this.last) / 1000) : 0;
    this.last = t;
    if (this.grow < 1) { const k = Math.max(0, Math.min(1, (t - this.start) / 1400)); this.grow = 1 - (1 - k) ** 3; }
    if (!this.calm.matches) {
      for (let i = 0; i < this.flakes.length; i++) {
        const f = this.flakes[i];
        f.y += f.v * dt; f.x += (f.vx + Math.sin(t / 900 + f.p) * 7) * dt;
        if (f.y > this.surface(f.x)) this.flakes[i] = this.flake(false);
      }
    }
    this.draw();
    if (!this.calm.matches && (this.flakes.length || this.grow < 1)) this.frame = requestAnimationFrame(n => this.tick(n));
  },

  trace(series, reverse) {
    const step = 3, n = Math.ceil(this.W / step);
    for (let i = 0; i <= n; i++) { const x = Math.min(this.W, (reverse ? n - i : i) * step); this.ctx.lineTo(x, this.yOf(series, x)); }
  },
  drift(series) {
    const c = this.ctx;
    c.beginPath(); c.moveTo(0, this.H); this.trace(series); c.lineTo(this.W, this.H); c.closePath(); c.fill();
  },

  // Stands over December 25, with lights that twinkle while the scene is moving.
  christmasTree(x, base) {
    const c = this.ctx, h = this.rise * 0.62, t = this.calm.matches ? 0 : performance.now() / 700;
    c.globalAlpha = 1; c.fillStyle = '#1b6b4a';
    c.beginPath();
    for (let k = 0; k < 4; k++) {
      const top = base - h + k * h * 0.2, half = h * 0.27 * (0.4 + k * 0.2), foot = top + h * 0.36;
      c.moveTo(x, top); c.lineTo(x + half, foot); c.lineTo(x - half, foot); c.closePath();
    }
    c.fill();
    const colors = ['#ffd45e', '#ff7b6b', '#8fd3ff', '#ffffff'];
    [[0, .2], [-.05, .34], [.06, .4], [-.09, .53], [.02, .55], [.11, .62], [-.14, .74], [-.03, .76], [.08, .8], [.17, .88]].forEach(([dx, dy], i) => {
      c.globalAlpha = 0.65 + 0.35 * Math.sin(t + i * 2.1); c.fillStyle = colors[i % 4];
      c.beginPath(); c.arc(x + dx * h, base - h + dy * h, Math.max(1.6, h * 0.022), 0, 6.3); c.fill();
    });
    c.globalAlpha = 1; c.fillStyle = '#ffd45e'; c.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = h * (i % 2 ? 0.035 : 0.085), a = i * Math.PI / 5 - Math.PI / 2;
      c.lineTo(x + r * Math.cos(a), base - h + r * Math.sin(a));
    }
    c.closePath(); c.fill();
  },

  draw() {
    const c = this.ctx, base = this.H - this.ledge;
    c.clearRect(0, 0, this.W, this.H);
    c.fillStyle = this.sky[0]; c.globalAlpha = 0.5;
    for (const p of this.pines) {
      c.beginPath();
      for (let k = 0; k < 4; k++) {
        const top = base - p.h + k * p.h * 0.2, half = p.h * p.w * (0.4 + k * 0.2), foot = top + p.h * 0.36;
        c.moveTo(p.x, top); c.lineTo(p.x + half, foot); c.lineTo(p.x - half, foot); c.closePath();
      }
      c.rect(p.x - 1.5, base - p.h * 0.1, 3, p.h * 0.1 + 4);
      c.fill();
    }
    const xmas = state.days.findIndex(d => d.date.endsWith('-12-25'));
    if (xmas >= 0 && this.days.length) this.christmasTree((xmas + 0.5) / this.days.length * this.W, base);
    for (const f of this.flakes) {
      c.globalAlpha = f.a * Math.max(0.35, Math.min(1, f.y / base)); // fainter behind the text
      c.fillStyle = f.lake ? '#9ff0dd' : '#ffffff';
      c.beginPath(); c.arc(f.x, f.y, f.r, 0, 6.3); c.fill();
    }
    c.globalAlpha = 1;
    const snow = c.createLinearGradient(0, base - this.rise, 0, this.H);
    snow.addColorStop(0, '#ffffff'); snow.addColorStop(1, '#d3e2ef');
    if (this.pack) { // what fell but didn't last
      c.fillStyle = 'rgb(255 255 255 / .13)';
      c.beginPath(); this.trace('fallen'); this.trace('depth', true); c.closePath(); c.fill();
      c.strokeStyle = 'rgb(255 255 255 / .85)'; c.lineWidth = 1.5; c.setLineDash([5, 5]);
      c.beginPath(); this.trace('fallen'); c.stroke(); c.setLineDash([]);
    }
    c.fillStyle = snow; this.drift('depth');
    c.fillStyle = '#7fd8c5'; this.drift('lake');
    c.fillStyle = '#e3edf5'; c.fillRect(0, base, this.W, this.ledge + 1);
  },
};
