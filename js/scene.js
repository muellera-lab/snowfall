// The header landscape. It is drawn from the forecast, not decoration alone:
// the drift is the estimated snow on the ground each hour, with its lake-effect part in teal.
// The dashed line is all the snow that has fallen, so the gap is what melted or settled. Flakes fall only over days with snow, and they lean with the wind.
// In Florida, stunned iguanas fall instead, over days that get colder than 45°F.
// With over a foot of snow on the ground, a Jeep Rubicon climbs the tallest slope of the drift.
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

  // days: [{ snow, lake, dir, iguanas }], pack: hourly { depth, lake, fallen }, all cm.
  // animate: let the drift rise from nothing.
  set(days, pack, hour, animate) {
    this.days = days;
    this.setSky(hour);
    const smooth = v => v.map((_, i) => { const w = v.slice(Math.max(0, i - 3), i + 4); return w.reduce((a, b) => a + b, 0) / w.length; });
    this.pack = pack && { depth: smooth(pack.depth), lake: smooth(pack.lake), fallen: smooth(pack.fallen) };
    this.deep = Math.max(0, ...(pack?.depth ?? [])) > 30.48; // over a foot on the ground at some point
    this.jeep = null;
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
    this.cold = this.days.map((d, i) => d.iguanas ? i : -1).filter(i => i >= 0);
    this.flakes = this.cold.length ? Array.from({ length: Math.ceil(this.cold.length * Math.max(0.8, this.W / 900)) }, () => this.iguana(true))
      : Array.from({ length: n }, () => this.flake(true));
    this.jeep = this.deep ? this.route(this.jeep) : null;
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

  iguana(anywhere) {
    const size = 15 + Math.random() * 9, day = this.cold[Math.floor(Math.random() * this.cold.length)];
    const x = Math.max(size, Math.min(this.W - size, (day + Math.random()) / this.days.length * this.W));
    return { iguana: true, x, y: anywhere ? Math.random() * this.surface(x) : -size - Math.random() * 160, size, v: 60 + size * 2.5,
      turn: Math.random() * 6.3, spin: (Math.random() < 0.5 ? -1 : 1) * (0.5 + Math.random()), flip: Math.random() < 0.5 ? -1 : 1, rest: 0 };
  },

  // Where the Jeep stands when centered near x: both wheels on the snow, tilted with the slope.
  // Beyond MAX_TILT it would look like it is falling, so the tilt stops there.
  MAX_TILT: 0.8,
  stand(x, size) {
    let tilt = 0, half = size * 0.3, left, right;
    for (let i = 0; i < 4; i++) {
      const dx = half * Math.cos(tilt);
      left = this.surface(x - dx); right = this.surface(x + dx);
      tilt = Math.atan2(right - left, dx * 2);
    }
    return { x, y: (left + right) / 2, tilt };
  },

  // The tallest climb that ends on over a foot of snow, far enough from the edges for the whole Jeep to fit.
  route(old) {
    const size = this.W < 660 ? 46 : 66, edge = size * 0.84 + 2, grow = this.grow;
    if (this.W < edge * 2) return null;
    this.grow = 1; // plan on the finished drift
    const base = this.H - this.ledge, foot = Math.min(30.48, Math.max(...this.pack.depth)) / this.scale * this.rise;
    let best = null, run = null, top = null;
    const close = () => { if (run && base - Math.min(run.y0, run.y1) >= foot - 1 && (!best || Math.abs(run.y1 - run.y0) > Math.abs(best.y1 - best.y0))) best = run; run = null; };
    for (let x = edge; x <= this.W - edge; x += 2) {
      const s = this.stand(x, size), up = -Math.sign(s.tilt), ok = Math.abs(s.tilt) > 0.06 && Math.abs(s.tilt) <= this.MAX_TILT;
      if (!top || s.y < top.y) top = s;
      if (run && (!ok || up !== run.up)) close();
      if (ok) { run ??= { up, x0: x, y0: s.y }; run.x1 = x; run.y1 = s.y; }
    }
    close();
    this.grow = grow;
    // Level or cliff-like snow has no slope to climb: park on the highest spot that fits.
    const [from, to, face] = best ? (best.up > 0 ? [best.x0, best.x1, 1] : [best.x1, best.x0, -1]) : [top.x, top.x, top.tilt > 0.06 ? -1 : 1];
    return { size, from, to, face, at: old?.at ?? 0.4, way: old?.way ?? 1, wait: 0, roll: 0 };
  },

  // Crawls up the slope, stops at the top, backs down and goes again.
  driveJeep(j, dt) {
    const length = Math.abs(j.to - j.from);
    if (length < 2) return;
    if (j.wait > 0) { j.wait -= dt; return; }
    const step = j.size * 0.22 * dt;
    j.at += j.way * step / length; j.roll += j.way * step / (j.size * 0.135);
    if (j.at >= 1 || j.at <= 0) { j.at = Math.max(0, Math.min(1, j.at)); j.wait = j.way > 0 ? 2 : 0.8; j.way = -j.way; }
  },

  // Side view, facing right. 100 units long with its wheels resting on y = 0.
  drawJeep(j) {
    const c = this.ctx, { x, y, tilt } = this.stand(j.from + (j.to - j.from) * j.at, j.size), k = j.size / 100;
    const shape = (color, points) => { c.fillStyle = color; c.beginPath(); for (const p of points) c.lineTo(...p); c.closePath(); c.fill(); };
    const RED = '#d4322c', DARK = '#1d2126';
    c.save();
    c.translate(x, y + 1); c.rotate(Math.max(-this.MAX_TILT, Math.min(this.MAX_TILT, tilt))); c.scale(k * j.face, k);
    c.lineJoin = c.lineCap = 'round';
    c.fillStyle = DARK;
    c.beginPath(); c.roundRect(-52, -44, 9, 25, 3); c.fill();                     // spare wheel
    shape(DARK, [[-43, -21], [44, -21], [44, -14], [-43, -14]]);                  // frame and rock rails
    shape(DARK, [[-43, -44], [-42, -65], [8, -65], [18, -43]]);                   // hardtop
    shape('#bfe0ee', [[-38, -46], [-37, -60], [-22, -60], [-22, -46]]);           // windows
    shape('#bfe0ee', [[-18, -45], [-18, -60], [-6, -60], [-6, -45]]);
    shape('#bfe0ee', [[-2, -45], [-2, -60], [6, -60], [12.5, -45]]);
    shape(RED, [[-43, -46], [15, -46], [17, -43], [43, -40], [45, -37], [45, -20], [-43, -20]]); // tub and hood
    c.strokeStyle = 'rgb(0 0 0 / .35)'; c.lineWidth = 1.4;                        // doors
    c.beginPath(); for (const d of [-20, -4, 13]) { c.moveTo(d, -45); c.lineTo(d, -21); } c.stroke();
    shape(DARK, [[20, -39.5], [38, -37.6], [38, -34.6], [20, -36.5]]);            // hood decal
    c.fillStyle = '#ffe9a6'; c.beginPath(); c.arc(44, -33, 4, 0, 6.3); c.fill();  // headlight
    shape(DARK, [[42, -23], [53, -23], [53, -17], [42, -17]]);                    // winch bumper
    shape('#ff8a4a', [[50, -17], [53, -17], [53, -13], [50, -13]]);               // tow hook
    for (const w of [-30, 30]) {
      shape(DARK, [[w - 18, -20], [w - 13, -31], [w + 13, -31], [w + 18, -20]]);  // squared fender flare
      c.save(); c.translate(w, -13.5); c.rotate(j.roll);
      c.fillStyle = '#0f1215'; c.beginPath();                                     // knobby tire
      for (let i = 0; i < 32; i++) { const r = i % 4 < 2 ? 14 : 12.4, a = i * Math.PI / 16; c.lineTo(r * Math.cos(a), r * Math.sin(a)); }
      c.fill();
      c.fillStyle = '#aab4bd'; c.beginPath(); c.arc(0, 0, 7, 0, 6.3); c.fill();
      c.strokeStyle = '#0f1215'; c.lineWidth = 1.6; c.beginPath();
      for (let i = 0; i < 5; i++) { const a = i * Math.PI * 0.4; c.moveTo(0, 0); c.lineTo(6.5 * Math.cos(a), 6.5 * Math.sin(a)); }
      c.stroke(); c.restore();
    }
    c.restore();
  },

  // Side view, facing right, about two sizes long with the tail.
  drawIguana(f) {
    const c = this.ctx, s = f.size / 10;
    c.save();
    c.translate(f.x, f.y); c.rotate(f.turn); c.scale(s * f.flip, s);
    c.lineCap = c.lineJoin = 'round';
    c.strokeStyle = '#5f9e3c'; c.lineWidth = 1.5; // legs, stiff with cold
    c.beginPath();
    for (const [x, foot] of [[-3.2, -5], [-1.8, -2.6], [2.4, 1.6], [3.6, 4.6]]) { c.moveTo(x, 1); c.lineTo(foot, 4.6); c.lineTo(foot + 1.3, 5); }
    c.stroke();
    c.fillStyle = '#86c754';
    c.beginPath(); // tail, body and head in one outline
    c.moveTo(-15, 2.6); c.quadraticCurveTo(-9, -1.6, -4, -2); c.quadraticCurveTo(0, -3.4, 4, -2.2);
    c.quadraticCurveTo(6, -4, 8.4, -2.8); c.quadraticCurveTo(10.6, -1.6, 10, -0.4); c.quadraticCurveTo(8.4, 0.6, 6.6, 0.4);
    c.quadraticCurveTo(6.6, 2.6, 5.2, 2.4); c.quadraticCurveTo(0, 3.4, -4, 1.8); c.quadraticCurveTo(-9, 0.6, -15, 2.6);
    c.fill();
    c.strokeStyle = '#4b7f2f'; c.lineWidth = 0.9; // tail bands
    c.beginPath(); for (const [x, y] of [[-11.5, 0.3], [-9, -0.6], [-6.6, -1.2]]) { c.moveTo(x, y); c.lineTo(x + 0.2, y + 1.7); } c.stroke();
    c.fillStyle = '#e9a23b'; // crest
    c.beginPath(); for (let k = 0; k < 6; k++) { const x = -4 + k * 1.6, y = -2 - Math.sin((k + 0.5) / 6 * 3.1) * 0.8; c.moveTo(x, y + 0.3); c.lineTo(x + 0.3, y - 1.9); c.lineTo(x + 1.5, y + 0.2); } c.fill();
    c.strokeStyle = '#17300f'; c.lineWidth = 0.6; // eye, out cold
    c.beginPath(); c.moveTo(7.4, -2.3); c.lineTo(8.6, -1.1); c.moveTo(8.6, -2.3); c.lineTo(7.4, -1.1); c.stroke();
    c.restore();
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
      if (this.jeep) this.driveJeep(this.jeep, dt);
      for (let i = 0; i < this.flakes.length; i++) {
        const f = this.flakes[i];
        if (f.iguana) {
          const ground = this.surface(f.x) - f.size * 0.2;
          if (f.y < ground) { f.y = Math.min(ground, f.y + f.v * dt); f.turn += f.spin * dt; }
          else { f.turn = Math.PI; f.rest += dt; } // lands on its back and lies there a moment
          if (f.rest > 2.5) this.flakes[i] = this.iguana(false);
          continue;
        }
        f.y += f.v * dt; f.x += (f.vx + Math.sin(t / 900 + f.p) * 7) * dt;
        if (f.y > this.surface(f.x)) this.flakes[i] = this.flake(false);
      }
    }
    this.draw();
    if (!this.calm.matches && (this.flakes.length || this.grow < 1 || this.jeep)) this.frame = requestAnimationFrame(n => this.tick(n));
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
      if (f.iguana) continue; // drawn last, in front of the drift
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
    if (this.jeep) this.drawJeep(this.jeep);
    for (const f of this.flakes) {
      if (!f.iguana) continue;
      c.globalAlpha = Math.max(0.35, Math.min(1, f.y / base)) * Math.min(1, (2.5 - f.rest) * 2); // fainter behind the text
      this.drawIguana(f);
    }
    c.globalAlpha = 1;
  },
};
