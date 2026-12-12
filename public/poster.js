// A camera into a 640-unit-high street and station. The same journey clock
// drives the cutaway, walkers, doors and the onboard scene.
import { cities } from './stories.js';
const rides = [
  { color: '#ee4f29', hair: '#49292a', skin: '#b16741' },
  { color: '#287aca', hair: '#191f28', skin: '#e4a174' },
  { color: '#eda624', hair: '#48291d', skin: '#8c4b35' },
  { color: '#098f83', hair: '#442821', skin: '#da8d52' },
];
export function createPoster(canvas) {
  const context = canvas.getContext('2d', { alpha: false });
  let c = context;
  const H = 640;
  const people = [];
  let W, D, px, night, city, person, alt, story, reading;
  const choice = () => story?.options[alt];
  const clamp = (v, l = 0, h = 1) => Math.min(h, Math.max(l, v));
  const mix = (a, b, p) => a + (b - a) * p;
  function ease(v) {
    const t = clamp(v);
    return t * t * (3 - 2 * t);
  }
  const pct = (t, a, b) => ease((t - a) / (b - a));
  const flip = (v, n) => ((v % n) + n) % n;
  function random(seed) {
    return () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  }
  const view = { left: 0, up: 0, k: 1 };
  const at = (x, y) => [(x - view.left) * view.k * px, (y - view.up) * view.k * px];
  const project = (i) =>
    [
      [W * 0.238, 262],
      [W * 0.74, 449],
      [W * 0.277, 595],
      [W * 0.823, 262],
    ][i];
  const ink = '#162d39',
    deep = '#0c1e2b',
    metal = '#547480',
    cream = '#fff2ce',
    coral = '#e75630',
    green = '#008454';
  let sky, pavement, glass, ground, tiles, lights;
  function rect(x, y, w, h, color, r = 0) {
    c.fillStyle = color;
    if (!r) c.fillRect(x, y, w, h);
    else {
      c.beginPath();
      c.roundRect(x, y, w, h, r);
      c.fill();
    }
  }
  function dot(x, y, r, color) {
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fillStyle = color;
    c.fill();
  }
  function oval(x, y, rx, ry, color) {
    c.beginPath();
    c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    c.fillStyle = color;
    c.fill();
  }
  function path(color, ...p) {
    c.beginPath();
    c.moveTo(p[0], p[1]);
    for (let i = 2; i < p.length; i += 2) c.lineTo(p[i], p[i + 1]);
    c.fillStyle = color;
    c.closePath();
    c.fill();
  }
  function line(color, w, ...p) {
    c.beginPath();
    c.moveTo(p[0], p[1]);
    for (let i = 2; i < p.length; i += 2) c.lineTo(p[i], p[i + 1]);
    c.lineWidth = w;
    c.strokeStyle = color;
    c.stroke();
  }
  function text(s, x, y, size, color, align = 'left', bold = 700, max = 900) {
    c.font = bold + ' ' + size + 'px Helvetica Neue, Arial, sans-serif';
    c.textAlign = align;
    c.textBaseline = 'middle';
    c.fillStyle = color;
    c.fillText(s, x, y, max);
  }
  function grad(ya, yb, a, b) {
    const f = c.createLinearGradient(0, ya, 0, yb);
    f.addColorStop(0, a);
    f.addColorStop(1, b);
    return f;
  }
  function clip(x, y, w, h) {
    c.save();
    c.beginPath();
    c.rect(x, y, w, h);
    c.clip();
  }
  function transform(x, y, s = 1, d = 1) {
    c.save();
    c.translate(x, y);
    c.scale(s * d, s);
  }
  function routeColor(n) {
    return city === 'dc'
      ? { B: '#007bbf', S: '#b6c1c5', O: '#ffa82a' }[n] || ink
      : city === 'bay'
        ? '#ffc740'
        : green;
  }
  function bullet(n, x, y, r) {
    dot(x, y, r, routeColor(n));
    text(n, x, y + 0.7, r * 1.55, city === 'nyc' || n === 'B' ? cream : ink, 'center', 700);
  }
  function setColors() {
    night = getComputedStyle(canvas).colorScheme === 'dark';
    sky = night ? '#203c56' : '#f8eace';
    pavement = night ? '#657983' : '#e6cda1';
    glass = night ? '#e8b470' : '#355163';
    ground = night ? '#50616a' : '#a9aaa1';
    tiles = night ? '#83959c' : '#e4dfcc';
    lights = night ? '#ffdc82' : '#ffe7b0';
  }
  let crowdSize = 14;
  const crowd = [
    '#274961',
    '#cf5129',
    '#538d80',
    '#965447',
    '#c0812b',
    '#48719b',
    '#6f687b',
    '#215259',
    '#334458',
  ];
  function pedestrian(x, y, i, time, walk = false, d = 1, s = 1, phone = false, front = false, rider = i) {
    const lead = i >= 0,
      a = lead ? rides[i] : null;
    const k = Math.abs(i),
      jacket = a?.color || crowd[k % crowd.length],
      hair = a?.hair || ['#57301f', '#21282a', '#371f1e', '#a0552e'][k % 4],
      skin = a?.skin || ['#cd8353', '#7c4931', '#e1a576', '#ad6747'][k % 4];
    const stride = walk ? Math.sin(time * 8 + k) * 0.87 : 0;
    oval(x + 2 * s, y, 13 * s, 3 * s, '#101a303f');
    transform(x, y, s, d);
    // Keep the hit area with the drawing, including its parent camera or carriage.
    if (c === context) {
      const m = c.getTransform();
      const scale = Math.abs(m.d) / D;
      const cx = (m.e - m.c * 26) / D,
        cy = (m.f - m.d * 26) / D;
      if (cx > -20 * scale && cx < W * px + 20 * scale && cy > -26 * scale && cy < H * px + 26 * scale) {
        people.push({ x: cx, y: cy, scale, rider });
      }
    }
    c.lineCap = 'round';
    c.lineJoin = 'round';
    for (let j = -1; j <= 1; j += 2) {
      const ankle = j * (stride * 10 + 2.7),
        knee = j * (stride * 5 + 2) + 2.4,
        lift = walk ? Math.max(0, j * Math.cos(time * 8 + k) * 4) : 0;
      line(j === 1 ? '#25374b' : '#14212c', 5, -j * 1.9, -18, knee, -10, ankle, -3 - lift);
      line(ink, 4, ankle, -2 - lift, ankle + 4, -2 - lift);
      line(cream, 1.3, ankle - 1, -0.6 - lift, ankle + 5, -0.6 - lift);
    }
    c.translate(0, walk ? -Math.abs(stride) * 2 : 0.5 * Math.sin(time * 2 + k));
    const armX = 8 + stride * 6;
    line(ink, 5, 1, -29, armX, -18);
    dot(armX, -17, 2.7, skin);
    rect(-7.2, -33, 14.7, 19.4, jacket, 4.5);
    path('#122e3d3d', -7, -28, -1, -26, -1, -14, -7, -14);
    if (i === 0 || (!lead && k % 2 === 0)) rect(-11, -30, 7, 15, i === 0 ? '#ebaa44' : '#483936', 3);
    rect(-2, -37, 6, 6, skin, 1.3);
    if (i === 0 || k % 3 === 0) oval(-4, -39, 7, 9, hair);
    rect(-5.5, -46, 12.8, 13, skin, 5);
    dot(6, -37.8, 1.6, skin);
    oval(-0.5, -44, 7.5, 5.7, hair);
    rect(-6.6, -44, 4, 8, hair, 2);
    dot(4, -39.8, 0.97, deep);
    if (i === 1 || k % 5 === 1) {
      rect(-7.6, -50, 14.2, 8, i === 1 ? '#144988' : '#84412b', 3.8);
      rect(-6, -44, 17, 2.8, i === 1 ? '#133255' : hair, 1.3);
    }
    if (i === 2) {
      dot(-5, -48, 5, hair);
      rect(-6, -46, 13, 2.5, '#d89b2b');
    }
    if (i === 3) {
      // A sun hat, a rolled map, and a camera hanging from a neck strap.
      rect(-8, -54, 15, 10, '#e4ac50', 4);
      rect(-8, -49, 15, 4, '#a94b2a');
      rect(-12, -46, 26, 3, '#ffe2a0', 2);
      rect(-11, -29, 6, 14, '#413a30', 2);
      line('#f1d9ab', 1.2, -3, -32, 5, -22, 6, -31);
      rect(1, -24, 10, 7, ink, 1.5);
      dot(7, -20.5, 2.4, cream);
      dot(7, -20.5, 1.55, ink);
      rect(-11, -33, 3, 13, cream, 1);
    }
    if (i === 0) rect(-6, -33, 11, 3, '#ffdb92', 1);
    if (phone) {
      line(jacket, 5, -4, -29, 1, -20, 10, -26);
      dot(10, -26, 2.6, skin);
      line(deep, 5, 10, -26, 13, -33);
      line('#a6eef5', 2, 9, -27, 11.6, -32);
    } else {
      line(jacket, 5, -4, -29, -3 - stride * 6, -17);
      dot(-3 - stride * 6, -15, 2.5, skin);
    }
    if (i === 0 && !front) {
      line('#2a3534', 1.5, -6, -18, -15, -17, -19, -9);
      rect(-24, -13, 11, 12, '#184951', 2);
      rect(-21, -13, 1, 12, '#438e89');
      dot(-16, -1, 1.6, ink);
      dot(-22, -1, 1.6, ink);
    }
    c.restore();
  }
  function companion(x, y, t, walking, d = 1, size = 1) {
    pedestrian(x, y, -5, t, walking, d, 0.95 * size, false, false, 3);
    if (walking) return;
    transform(x, y, size, d);
    // Lift the camera to the eye, hold the pose, then lower it.
    const cycle = flip(t, 5.2);
    const up = pct(cycle, 0.5, 1.2) - pct(cycle, 3.3, 4);
    const lens = -24 - 13 * up;
    line('#ae7931', 4, -3, -27, 4, -22 - up * 7, 10, lens);
    rect(6, lens - 4, 10, 7, ink, 1);
    rect(15, lens - 3, 4, 5, '#4c6467');
    if (cycle > 2 && cycle < 2.18) dot(18, lens - 5, 2.8, cream);
    c.restore();
  }
  function tourists(x, y, t) {
    companion(x + 28, y - 2, t, false, -1);
    pedestrian(x, y, 3, t, false, -1, 1.04, true);
  }
  function tree(x, y, s, seed) {
    transform(x, y, s);
    const r = random(seed),
      leaves = night ? ['#183e42', '#29585a', '#48716b'] : ['#306560', '#599171', '#8fad66'];
    oval(9, 0, 32, 5, '#17354442');
    rect(-4, -63, 8, 64, '#65432e');
    line('#5b4531', 4, -2, -23, 15, -54);
    for (let i = 0; i < 33; i++) {
      const a = r() * 6.28,
        rad = r() * 31;
      dot(rad * Math.cos(a), -62 + rad * Math.sin(a), 8 + r() * 12, leaves[i < 18 ? 0 : i < 27 ? 1 : 2]);
    }
    for (let i = 0; i < 38; i++) rect(-26 + r() * 51, -88 + r() * 49, 3, 2, leaves[i % 3]);
    c.restore();
  }
  function cab(x, y, s, d, color, t) {
    transform(x, y, s, d);
    oval(3, 0, 48, 4, '#12263252');
    rect(-45, -21, 92, 18, color, 4);
    path(color, -34, -20, -21, -34, 16, -34, 33, -20);
    path('#244754', -29, -21, -19, -31, -4, -31, -4, -21);
    path('#244754', -1, -31, 15, -31, 28, -21, -1, -21);
    rect(-45, -10, 92, 4, '#263944');
    for (const xx of [-27, 27]) {
      dot(xx, -6, 8, deep);
      dot(xx, -6, 4, '#819196');
      dot(xx + Math.sin(t * 22) * 2, -6 + Math.cos(t * 22) * 2, 1, cream);
    }
    if (color === '#f4ad21') {
      rect(-9, -39, 18, 5, '#ffe7ae', 1);
      dot(3, -16, 5, ink);
      text('T', 3, -15.6, 7, '#f4ad21', 'center');
    }
    rect(39, -18, 8, 4, lights, 1.4);
    rect(-45, -18, 4, 4, coral);
    c.restore();
  }
  const background = document.createElement('canvas');
  let cached;
  function street(t, arrived, dest) {
    const key = city + (arrived ? person : 'start');
    if (cached !== key) {
      c = background.getContext('2d');
      c.setTransform(D * px, 0, 0, D * px, 0, 0);
      buildings(arrived);
      station(dest);
      c = context;
      cached = key;
    }
    c.drawImage(background, 0, 0, W, H);
    if (view.up > 280) return;
    // A flock crosses the skyline above the traffic.
    if (view.up < 85) {
      clip(W * 0.296, 0, W * 0.451, 85);
      const x = flip(t * 33, W + 130) - 60;
      for (let i = 0; i < 3; i++) {
        const y = 46 + 9 * Math.sin(t * 0.5 + i) + i * 4;
        const a = x - 24 * i,
          lift = Math.sin(t * 6 + i * 2) * 3 - 1;
        line(night ? '#f9e9c8' : '#493b37', 1.6, a - 6, y + lift, a, y + 1.5, a + 6, y + lift);
      }
      c.restore();
    }
    clip(W * 0.292, 166, W * 0.512, 44);
    cab(flip(W * 0.62 - t * 77, W + 120) - 60, 185, 0.61, -1, '#dcdcd1', t);
    cab(flip(W * 0.56 + t * 94, W + 120) - 60, 206, 0.86, 1, '#f4ad21', t);
    c.restore();
    for (let j = 0; j < crowdSize / 2; j++) {
      const d = j % 2 ? 1 : -1;
      pedestrian(
        flip(j * 159 + 62 + t * (16 + (j % 4) * 3) * d, W + 40) - 20,
        227 + ((j * 17) % 13),
        -j - 1,
        t,
        true,
        d,
        0.66 + 0.06 * (j % 3),
      );
    }

    if (!arrived && person !== 0) pedestrian(0.238 * W, 262, 0, t, false, 1, 1.04, true);
    if (!arrived && person !== 3) tourists(0.823 * W, 262, t);
  }
  function landmarks() {
    if (city === 'dc') {
      const stone = night ? '#bfb498' : '#f8e5ba';
      const x = W * 0.62;
      rect(x - 84, 113, 168, 54, stone);
      dot(x, 101, 44, stone);
      rect(x - 44, 98, 88, 38, stone);
      rect(x - 8, 42, 16, 24, stone);
      rect(x - 2, 23, 4, 21, ink);
      rect(x - 50, 102, 100, 5, ink);
      for (let j = -3; j <= 3; j++) rect(x + 10 * j - 2, 85, 5, 12, metal);
      for (let j = -7; j <= 7; j++) rect(x + 10 * j - 3, 122, 6, 42, metal);
      path(stone, x - 80, 123, x, 97, x + 80, 123);
      const m = W * 0.409;
      path(stone, m - 12, 168, m - 8, 34, m, 12, m + 8, 34, m + 12, 168);
      path('#b99370', m, 168, m, 12, m + 8, 34, m + 12, 168);
    } else {
      rect(0, 139, W, 31, '#598b9b');
      const red = '#c33f25';
      const a = W * 0.377,
        b = 0.69 * W;
      for (const x of [a, b]) {
        for (const dx of [-11, 11]) rect(x + dx - 3, 19, 7, 147, red);
        for (let y = 28; y < 128; y += 26) rect(x - 10, y, 21, 6, red);
      }
      for (let k = -1; k < 2; k++) {
        const start = a + (b - a) * k;
        for (let j = 1; j <= 36; j++) {
          const x = start + ((b - a) * j) / 36,
            y = 23 + 78 * Math.sin((Math.PI * j) / 36);
          line(red, 3, x - (b - a) / 36, 23 + 78 * Math.sin((Math.PI * (j - 1)) / 36), x, y);
          line(red, 1.2, x, y, x, 120);
        }
      }
      rect(0, 120, W, 8, red);
    }
  }
  function buildings(arrived) {
    const r = random(9426 + (arrived ? person + 30 : 0)),
      hu = night ? '#f4ae67' : '#ec502d',
      esb = W * (arrived ? 0.41 : 0.56);
    rect(0, 0, W, 280, grad(0, 180, sky, night ? '#b16c58' : '#ffc88b'));
    if (night) for (let i = 0; i < 50; i++) dot(r() * W, r() * 110, 0.8, cream);
    dot(esb + 18, 85, 72, hu);
    for (let j = 0; j < 5; j++) {
      const u = flip(j * 276 + 42, W + 130) - 130;
      path('#fff1d565', u, 24 + j * 12, u + 100, 23 + j * 12, u + 42, 20 + j * 12);
    }
    for (let j = 0; j < 3; j++)
      for (let x = -5; x < W; ) {
        const w = 14 + r() * 37,
          h = 39 + r() * 78 * (1 - j * 0.2),
          y = 179 - h;
        const col = (night ? ['#55586b', '#334755', '#243940'] : ['#e9b590', '#ad9090', '#637f89'])[j];
        rect(x, y, w, h, col);
        rect(x + w * 0.68, y, w * 0.32, h, '#1824402b');
        if (r() > 0.4) rect(x + 4, y - 6, w * 0.35, 7, col);
        if (j > 0)
          for (let a = x + 3; a < x + w - 5; a += 6)
            for (let b = y + 4; b < 176; b += 8)
              if (r() > 0.39) rect(a, b, 2.5, 4, r() > 0.48 ? lights : '#19354568');
        x += w + 2;
      }
    if (city !== 'nyc') landmarks();
    else {
      for (const [w, y] of [
        [1, 5],
        [2, 21],
        [4, 33],
        [9, 41],
        [13, 55],
        [19, 69],
        [26, 120],
      ]) {
        rect(esb - w, y, w * 2, 157 - y, metal);
        rect(esb + 1, y, w - 1, 157 - y, ink);
        if (w > 4)
          for (let j = 3 - w; j < w; j += 4)
            rect(esb + j, y + 3, 1.1, 142 - y, night ? '#f6c475' : '#b2c7be');
      }
      dot(esb, 5, 1.6, coral);
      if (arrived && (person === 0 || person === 3)) {
        const stone = night ? '#737a7d' : '#d2a979';
        transform(0.54 * W, 168, Math.min(1, W / 820));
        rect(-199, -67, 393, 71, stone);
        rect(-138, -93, 276, 99, stone);
        path(stone, -140, -94, 0, -133, 140, -94);
        line('#694b3c', 4, -140, -94, 0, -133, 140, -94);
        for (const x of [-80, 0, 80]) {
          dot(x, -51, 28, ink);
          rect(x - 28, -51, 56, 56, ink);
          for (let j = -20; j <= 20; j += 8) rect(x + j, -68, 3, 68, '#edb966');
          rect(x - 30, -22, 60, 4, stone);
          rect(x - 30, -46, 60, 4, stone);
        }
        dot(0, -115, 24, ink);
        dot(0, -115, 20, cream);
        line(ink, 2.6, 7, -127, 0, -115, -10, -101);
        rect(-140, -95, 280, 6, '#846246');
        text('GRAND  CENTRAL', 0, -84, 10, ink, 'center');
        c.restore();
      }
      if (arrived && person === 2) {
        rect(0, 137, W, 33, '#588094');
        for (let k = 0; k < 54; k++) rect(r() * W, 138 + r() * 28, r() * 27, 1, '#ffc575');
        const a = W * 0.384,
          b = W * 0.698;
        for (let j = -1; j < 2; j++) {
          const span = b - a;
          let prev = a + j * span;
          for (let k = 1; k <= 30; k++) {
            const x = prev + span / 30,
              y = 22 + 85 * Math.sin((Math.PI * k) / 30);
            line(ink, 2.2, prev, 22 + 85 * Math.sin((Math.PI * (k - 1)) / 30), x, y);
            line(ink, 1.25, x, y, x, 122);
            prev = x;
          }
        }
        for (const x of [a, b]) {
          rect(x - 26, 14, 52, 140, '#885b43');
          rect(x - 25, 18, 43, 131, '#b07850');
          rect(x - 29, 11, 58, 9, '#6b4939');
          for (const dx of [-11, 10])
            path('#2d434d', x + dx - 8, 119, x + dx - 8, 55, x + dx, 39, x + dx + 8, 55, x + dx + 8, 119);
        }
        rect(0, 120, W, 8, ink);
        rect(0, 120, W, 2, cream);
      }
    }
    rect(0, 170, W, 40, '#59676d');
    rect(0, 194, W, 2, '#f3d9a8');
    for (let x = 0; x < W; x += 47) rect(x, 185, 27, 2.7, '#d8d1b5');
    for (let x = -35; x <= 35; x += 10)
      path(
        '#ddd7c2',
        W * 0.432 + x,
        168,
        W * 0.432 + x + 5,
        168,
        W * 0.432 + x + 12,
        210,
        W * 0.432 + x + 4,
        210,
      );
    rect(0, 211, W, 78, pavement);
    rect(0, 209, W, 4, '#fff2cf');
    for (let x = -50; x < W; x += 48) line('#39444433', 1, x, 211, x + 9, 284);
    for (let y = 222; y < 286; y += 17) rect(0, y, W, 1, '#3e444429');
    function brownstone(x, w, l) {
      const brick = night
          ? '#584549'
          : city === 'dc'
            ? '#bd9d75'
            : city === 'bay'
              ? l
                ? '#639c96'
                : '#af7566'
              : l
                ? '#ba6040'
                : '#b9744a',
        shadow = night ? '#392f38' : '#874632';
      rect(x, -10, w, 225, brick);
      rect(x + w - 7, 0, 8, 217, shadow);
      for (let y = 9; y < 124; y += 6)
        for (let xx = x + 5; xx < x + w - 13; xx += 15) if (r() < 0.26) rect(xx, y, 10, 3, '#ffbf8e47');
      const n = Math.max(2, Math.floor(w / 49)),
        step = w / n;
      for (let i = 0; i < n; i++) {
        const a = x + i * step + step * 0.22;
        for (const y of [-24, 41]) {
          rect(a - 3, y - 4, step * 0.58 + 6, 53, shadow);
          rect(a, y, step * 0.58, 44, glass);
          rect(a, y, step * 0.58, 6, ink);
          rect(a + step * 0.29, y, 2, 44, ink);
          rect(a, y + 20, step * 0.58, 2, brick);
          rect(a - 4, y + 44, step * 0.58 + 8, 4, '#d9af83');
          rect(a - 2, y - 4, step * 0.58 + 4, 4, '#d9af83');
        }
      }
      const start = x + (l ? w * 0.56 : 8),
        end = start + step * 1.47;
      for (let j = 0; j < 2; j++) {
        const f = 18 + j * 61;
        line(ink, 3, start, f, end, f);
        line(ink, 1.4, start, f - 18, end, f - 18);
        for (let a = start; a <= end; a += 6) rect(a, f - 18, 1.6, 20, ink);
        line(ink, 2, start + 7, f, end - 10, f - 61);
        line(ink, 1.5, start + 17, f, end, f - 61);
      }
      rect(x, 104, w, 114, l ? '#215354' : '#833e30');
      rect(x - 3, 99, w + 6, 6, ink);
      rect(x + 5, 128, w - 10, 85, ink);
      for (let xx = x + 9; xx < x + w - 29; xx += 29) {
        rect(xx, 141, 25, 57, l ? '#d59458' : glass);
        path('#fff9d73f', xx, 151, xx + 20, 151, xx + 6, 192, xx, 192);
        rect(xx, 166, 25, 3, ink);
        rect(xx, 186, 25, 3, ink);
        for (let i = 0; i < 4; i++) rect(xx + i * 6, 178 + r() * 4, 4, 7, cream);
      }
      if (l) {
        rect(x + 15, 144, 44, 71, '#174243');
        rect(x + 20, 151, 34, 48, glass);
        for (let i = 0; i < w + 5; i += 11) {
          const a = x - 3 + i,
            b = i % 22 === 0 ? '#ec5030' : '#ffe8bd';
          path(b, a, 128, a + 11, 128, a + 14, 150, a + 3, 150);
          rect(a + 3, 148, 11, 9, b, 2);
        }
      } else {
        rect(x - 5, 126, w + 6, 21, '#264744');
        rect(x - 5, 145, w + 6, 5, cream);
      }
      const shop =
        city === 'dc'
          ? l
            ? 'MUSEUM'
            : 'GALLERY'
          : city === 'bay'
            ? l
              ? 'BAKERY'
              : 'RECORDS'
            : l
              ? arrived
                ? ['VANDERBILT', 'PARK  AVE', 'CITY  HALL', 'VANDERBILT'][person]
                : 'UNION   CAFÉ'
              : arrived
                ? 'NEWS'
                : 'BOOKS';
      text(shop, x + w / 2, 116, 16, '#ffe9ba', 'center', 750, w - 14);
    }
    brownstone(-8, W * 0.292 + 8, true);
    brownstone(W * 0.805, W * 0.195 + 4, false);
    tree(W * 0.32, 226, 0.95, 537);
    tree(W * 0.79, 223, 0.82, 323);
    const a = 0.48 * W,
      b = 0.67 * W;
    path('#866948', a, 241, b, 241, b + 10, 271, a - 9, 271);
    rect(a, 240, b - a, 30, ink);
    rect(a - 1, 201, b - a + 4, 29, '#142731');
    text(
      city === 'dc' ? 'Metro' : city === 'bay' ? 'Muni' : 'Subway',
      a + 6,
      215,
      16,
      '#fff9e7',
      'left',
      650,
      b - a - 63,
    );
    (arrived && city === 'nyc' && person === 1 ? [6] : cities[city].routes).forEach((n, i) =>
      bullet(n, b - 44 + i * 16, 215, 7.3),
    );
    for (let x of [a, b]) {
      rect(x - 2, 186, 5, 81, '#235856');
      dot(x + 1, 186, 10, '#eff4da');
      dot(x + 1, 183, 8, green);
      rect(x - 8, 184, 18, 3, cream);
    }
    for (let i = 0; i < 6; i++) rect(a + 4, 246 + i * 4, b - a - 8, 1.6, '#637573');
    for (let j = 0; j < 3; j++) {
      const x = 10 + j * 14;
      rect(x, 228, 12, 16, '#a85236', 1);
      for (let k = -1; k <= 1; k++) dot(x + 6 + k * 3, 225 + k * 4, 5, '#3c7560');
    }
    rect(0, 275, W, 10, ink);
    rect(0, 275, W, 2, '#fff0cc');
  }
  function stationName(x, y, max, name) {
    rect(x, y, max, 30, '#10252f');
    rect(x, y, max, 2, '#f7efda');
    text(name, x + max / 2, y + 17, 17.5, '#fff4dc', 'center', 650, max - 18);
  }
  function station(dest) {
    rect(0, 285, W, 355, '#0a202d');
    for (let y of [287, 473]) {
      const h = y === 287 ? 156 : 130;
      rect(0, y, W, h, tiles);
      for (let j = 0; j < h; j += 9) {
        rect(0, y + j, W, 0.75, '#1e393e37');
        for (let x = (j % 2) * 10; x < W; x += 21) rect(x, y + j, 1, 9, '#3954462b');
      }
      rect(0, y + 23, W, 7, '#1c6560');
      rect(0, y + 31, W, 2, '#197266');
      for (let j = 0; j < W; j += 180) {
        rect(j + 12, y + 4, 105, 6, cream, 2);
        rect(j + 12, y + 10, 105, 2, '#18364740');
      }
      rect(0, y + h - 38, W, 45, '#162f39');
    }
    // Leave room for the foreground columns on narrow platforms.
    stationName(W * 0.065 + 5, 300, W * 0.31, dest || cities[city].station);
    stationName(W * 0.664 - 5, 484, W * 0.285, dest || cities[city].station);
    rect(0, 437, W, 33, ground);
    rect(0, 438, W, 7, '#f3b839');
    rect(0, 584, W, 39, ground);
    rect(0, 585, W, 7, '#f3b839');
    for (let j = 0; j < W; j += 6) {
      dot(j, 441, 0.95, '#80521d');
      dot(j, 588, 0.95, '#80521d');
    }
    for (let j = -20; j < W; j += 37) {
      line('#0f365838', 1, j, 446, j + 8, 468);
      line('#0f365838', 1, j, 592, j - 7, 622);
    }
    rect(0, 464, W, 12, '#0a2433');
    rect(0, 463, W, 3, '#344f5c');
    rect(0, 621, W, 21, deep);
    for (let j = 0; j < W; j += 31) {
      rect(j, 623, 4, 17, metal);
      dot(j + 2, 627, 1, cream);
      dot(j + 2, 636, 1, cream);
    }
  }
  function stairs(t) {
    const x0 = 0.58 * W,
      x1 = 0.386 * W,
      y0 = 271,
      y1 = 447;
    path('#122b36', x0 - 24, 271, x0 + 26, 271, x1 + 31, 449, x1 - 32, 449);
    for (let i = 0; i < 21; i++) {
      const x = mix(x0, x1, i / 20),
        y = mix(y0, y1, i / 20);
      rect(x - 22, y, 46, 10, '#375364');
      rect(x - 22, y, 47, 3, '#a5b3ad');
    }
    for (let edge of [-26, 25]) {
      line('#193543', 4, x0 + edge, 254, x1 + edge, 427, x1 + edge, 449);
      line('#e5ddbf', 1.1, x0 + edge, 253, x1 + edge, 426);
      for (let u = 0; u < 1; u += 0.25)
        line(ink, 2, mix(x0, x1, u) + edge, mix(254, 427, u), mix(x0, x1, u) + edge, mix(254, 427, u) + 21);
    }
    const u = flip(t * 0.094, 1);
    pedestrian(mix(x0, x1, u), mix(y0, y1, u), -2, t, true, -1, 0.75);
  }
  function pilaster(x, y, h, arrived) {
    rect(x - 7, y, 14, h, '#14424b');
    rect(x - 6, y, 4, h, '#407478');
    rect(x - 11, y, 22, 9, '#0d2e37');
    rect(x - 9, y + h - 9, 19, 9, '#0d2e37');
    for (let j = 16; j < h - 14; j += 12) dot(x - 3, y + j, 1, '#9aa796');
    rect(x - 8, y + 26, 16, 30, ink);
    text(
      city === 'dc' ? 'M' : city === 'bay' ? 'N' : arrived ? ['42', '28', 'BB', '42'][person] : '14',
      x,
      y + 41,
      12,
      cream,
      'center',
    );
  }
  function railcar(x, y, num, dir, open, t, id, occupied = false) {
    transform(x, y, 1, dir);
    const steel = night ? '#849ca6' : '#b5c6c6';
    rect(-166, -93, 332, 8, '#436170', 4);
    for (let a = -157; a < 160; a += 44) rect(a, -96, 23, 5, '#738e97', 1);
    rect(-169, -86, 338, 80, steel, 6);
    rect(-169, -83, 338, 3, cream);
    rect(-168, -72, 336, 43, '#526d79');
    for (let j = 0; j < 5; j++) rect(-166, -27 + j * 4, 330, 2, '#607d89');
    rect(-168, -5, 337, 6, deep);
    if (city !== 'nyc') rect(-167, -24, 334, 9, city === 'dc' ? routeColor(num) : '#be3729');
    for (const xx of [-132, -49, 49, 132]) {
      rect(xx - 22, -69, 44, 36, '#d8e5d7', 4);
      rect(xx - 20, -67, 40, 32, ink, 3);
      rect(xx - 18, -65, 36, 28, night ? '#efa660' : '#fae5b5', 2);
      for (let i = 0; i < 2; i++) {
        const a = xx - 8 + 16 * i,
          top = -51 + 5 * ((i + id + xx * xx) % 2);
        dot(a, top, 4, ink);
        rect(a - 6, top + 4, 12, -40 - top, ink, 3);
      }
      rect(xx, -65, 1.8, 28, ink);
      path('#fffde54d', xx - 3, -65, xx + 9, -65, xx - 2, -37, xx - 13, -37);
    }
    for (const xx of [-91, 0, 91]) {
      rect(xx - 23, -73, 46, 69, deep, 3);
      rect(xx - 21, -71, 42, 66, '#e6b478');
      rect(xx - 21, -71, 42, 5, cream);
      rect(xx - 21, -31, 42, 26, '#79868b');
      const featured = occupied && xx === 0;
      if (open > 0.02 || featured) {
        rect(xx - 10, -65, 2, 54, ink);
        if (featured) {
          clip(-21, -70, 42, 65);
          if (person === 3) companion(-13, -9, t, false, 1, 0.89);
          pedestrian(4, -8, person, t, false, 1, 0.96, true);
          c.restore();
        } else if ((Math.abs(xx) + id) % 3 !== 0) {
          clip(xx - 20, -65, 40, 60);
          pedestrian(xx + 12, -7, -7 - id - (xx > 0 ? 3 : 0), t, false, -1, 0.96);
          c.restore();
        }
      }
      clip(xx - 25, -74, 50, 70);
      for (const d of [-1, 1]) {
        const j = xx + (d === 1 ? 0 : -22) + d * open * 22;
        // Let the boarded rider remain visible behind the two moving window panes.
        rect(j, -72, 22, 6, steel);
        rect(j, -34, 22, 30, steel);
        rect(j, -66, 3, 32, steel);
        rect(j + 19, -66, 3, 32, steel);
        rect(j, -72, 1.5, 68, ink);
        if (featured) {
          rect(j + 3, -66, 16, 32, '#34596954', 3);
          c.strokeStyle = ink;
          c.lineWidth = 2;
          c.strokeRect(j + 4, -65, 14, 30);
        } else {
          rect(j + 3, -66, 16, 32, ink, 3);
          rect(j + 5, -64, 12, 28, '#38525c', 2);
        }
        rect(j + 5, -64, 12, 3, cream);
        rect(j + 2, -10, 18, 1, cream);
      }
      c.restore();
      rect(xx - 8, -80, 16, 4, ink, 2);
      if (open > 0) rect(xx - 6, -79, 12, 2, open > 0.97 ? '#82e99f' : '#ffab36', 1);
    }
    if (dir === -1) c.scale(-1, 1);
    rect(-73, -80, 51, 9, deep, 1);
    const service =
      choice()?.n === num
        ? choice().service
        : city === 'dc'
          ? 'METRO'
          : city === 'bay'
            ? 'N JUDAH'
            : num === '6'
              ? 'LOCAL'
              : 'EXPRESS';
    text(service, -48, -75, 7, lights, 'center');
    bullet(num, 48, -19, 10);
    c.restore();
  }
  function train(x, y, n, dir, open, t, occupied) {
    const first = Math.ceil((view.start - 174 - x) / 341);
    const last = Math.floor((view.end + 174 - x) / 341);
    for (let j = first; j <= last; j++)
      railcar(x + j * 341, y, n, dir, open, t, Math.abs(j), occupied && j === 0);
  }
  function earlierLine() {
    const selected = choice();
    return story?.rows.find((row) => row.depart < selected.row.depart)?.badge;
  }
  function idleLine(row) {
    if (!row && reading) return reading.badge;
    const { routes } = cities[city];
    return routes[row ? routes.length - 1 : 0];
  }
  function railView(t, tm) {
    const journey = person !== -1,
      downtown = person === 2;
    const cross = journey && tm >= 11.75;
    const dest =
      cross && city === 'nyc' ? (person === 3 ? 'Grand Central' : cities.nyc.riders[person][1]) : '';
    const door = person === 0 || person === 3 ? 0.54 * W : person === 1 ? 0.74 * W : W * 0.277;

    const active = choice();
    street(t, cross, dest);
    const opening =
      pct(tm, 5.28, 5.92) * (1 - pct(tm, 6.75, 7.38)) + pct(tm, 11.95, 12.57) * (1 - pct(tm, 14.75, 15.4));
    for (let row = 0; row < 2; row++) {
      const d = row ? -1 : 1,
        floor = row ? 583 : 436,
        main = journey && (row === 1) === downtown;
      if (floor + 28 < view.up || floor - 96 > view.up + H / view.k) continue;
      const base = row ? W * 0.277 : W * 0.735;
      let xp;
      let n = idleLine(row),
        o = 0;
      if (!main || !active) {
        const p = flip(t + (row ? 1.6 : 4.2), 12);
        xp = base + d * 682 * pct(p, 3.8, 12);
        o = pct(p, 0, 0.8) * (1 - pct(p, 2.3, 3.3));
      } else {
        n = active.n;
        const prev = earlierLine();
        const skip = !!prev;
        if (skip && tm < 3.7) {
          xp = door + d * 682 * pct(tm, 1.5, 5.35);
          n = prev;
          o = 1 - pct(tm, 0.6, 1.25);
        } else {
          xp =
            door +
            d *
              (-682 * (1 - pct(tm, skip ? 1.5 : 1.28, 5.35)) +
                682 * pct(tm, 7.45, 9.5) +
                682 * pct(tm, 15.46, 17.6));
          if (cross) xp -= d * 682;
          o = opening;
        }
      }
      train(xp, floor, n, d, o, t, main && tm >= 6.6 && tm < 12.56);
      if (row === 0) stairs(t);
      for (let k = 0; k < Math.floor(crowdSize * 0.45); k++) {
        const x = flip(k * 217 + (k % 2 === 1 ? t * 16 : 0) + 88 + row * 46, W + 12);
        if (x < view.start - 15 || x > view.end + 15) continue;
        if (Math.abs(x - (main ? door : base)) < 46 || (!row && Math.abs(x - W * 0.4) < 51)) continue;
        pedestrian(x, floor + 20 + (k % 3), -k - 3 - row, t, k % 2 === 1, k % 3 ? 1 : -1, 0.81, k % 2 === 0);
      }
      if (!cross && person !== (row ? 2 : 1))
        pedestrian(base, floor + 12, row ? 2 : 1, t, false, row ? -1 : 1, 1.02, true);
      for (const a of row ? [0.085, 0.57, 0.949] : [0.065, 0.635, 0.94])
        pilaster(W * a, row ? 476 : 284, row ? 132 : 171, cross);
    }
    if (!journey) return;
    const pos = position(tm);
    const boarded = tm >= 6.6 && tm < 12.56;
    if (!boarded) {
      const walks =
        (tm > 1.55 && tm < 5.4 && (person === 0 || person === 3)) ||
        (tm > 5.9 && tm < 6.75) ||
        (tm > 12.5 && tm < 15.65);
      const left =
        downtown ||
        (person === 0 && tm > 2.9 && tm < 4.5) ||
        (person === 3 && (tm < 4.5 || (tm > 13 && tm < 14)));
      const enter = pct(tm, 5.9, 6.6) - pct(tm, 12.56, 13.05);
      if (person === 3)
        companion(
          pos[0] + mix(27, -12, enter),
          pos[1] - 2,
          tm >= 15.65 ? 2.4 : t,
          walks,
          tm >= 15.65 || left ? -1 : 1,
        );
      pedestrian(pos[0], pos[1], person, t, walks, left ? -1 : 1, 1.08 - 0.12 * enter, !walks);
      if (city === 'nyc' && person === 1 && alt && tm > 3)
        pedestrian(pos[0] - 24, pos[1] - 4, -9, t, walks, 1, 0.94);
    }
  }
  function showComparison() {
    return person === 2 && city === 'nyc' && story?.options.length === 2;
  }
  function inside(t, tm) {
    const d = person === 2 ? -1 : 1;
    rect(0, 0, W, 640, grad(0, 640, '#c5cecb', '#607e89'));
    const center = 0.51 * W;
    for (let j = -Math.ceil(W / 644); j <= Math.ceil(W / 644); j++) {
      const x = center + j * 322 - 148;
      if (x > W || x + 298 < 0) continue;
      rect(x, 100, 296, 272, ink, 24);
      rect(x + 9, 109, 278, 254, '#a8b7ac', 19);
      rect(x + 14, 114, 268, 244, deep, 16);
      clip(x + 14, 114, 268, 244);
      const pos = flip(t * 400, 372);
      for (let i = -2; i < 4; i++) {
        const a = i * 372 - d * pos;
        rect(x + a, 127, 53, 244, '#253c4a');
        rect(x + a + 48, 196, 135, 7, '#ffe8ab');
        rect(x + a + 33, 230, 246, 4, '#485761');
        rect(x + a, 312, 273, 3, '#cc7046');
      }
      if (showComparison() && story.options[0].row.depart > story.options[1].row.depart) {
        const along = (alt ? -1 : 1) * (tm - 9.6) * (W + 520);
        const mx = along + center;
        if (Math.abs(along) < W + 850) {
          for (let j = -2; j <= 2; j++) {
            const a = mx + j * 620;
            if (a < x - 334 || a > x + 616) continue;
            transform(a, 344, 1.8);
            railcar(0, 0, story.options[1 - alt].n, -1, 0, t, j + 3);
            c.restore();
          }
        }
      }
      path('#ffffff15', x + 7, 110, x + 125, 110, x + 74, 360, x - 40, 360);
      c.restore();
    }
    rect(0, 0, W, 82, night ? '#54727a' : '#e6e6d8');
    rect(0, 73, W, 11, metal);
    rect(0, 18, W, 19, '#fff8de');
    rect(0, 18, W, 2, '#f2c765');
    // The onboard display uses the train selected for this particular ride.
    const trip = choice();
    const sign =
      city === 'nyc' ? trip.service : city === 'dc' ? trip.row.label : 'N Judah ' + trip.row.detail;
    const size = Math.min(292, W * 0.43);
    const left = W - size - 16;
    rect(left, 8, size, 52, deep, 6);
    bullet(trip.n, left + 28, 34, 17);
    text(sign.toUpperCase(), left + 53, 34, 18, '#ffce78', 'left', 650, size - 66);
    rect(0, 378, W, 96, '#537e9e');
    rect(0, 383, W, 12, '#81a2bd');
    rect(0, 468, W, 172, '#435661');
    for (let i = 0; i < W; i += 68) rect(i, 386, 2, 82, metal);
    rect(0, 462, W, 13, ink);
    for (let i = 0; i < 3; i++) rect(0, 494 + i * 48, W, 1, '#263a46');
    for (const x of [W * 0.16, W * 0.84]) {
      rect(x - 7, 47, 14, 515, '#354955', 7);
      rect(x - 5, 47, 8, 513, '#d8dcce');
      rect(x - 5, 50, 2, 504, cream);
    }
    rect(0, 68, W, 10, '#597483');
    rect(0, 67, W, 4, cream);
    for (let i = 45; i < W; i += 92) {
      transform(i, 75);
      c.rotate(0.075 * Math.sin(t * 2.7));
      line(ink, 5, 0, 0, 0, 26);
      line('#e3d3aa', 7, 0, 26, -15, 53, 15, 53, 0, 26);
      c.restore();
    }
    const seats = Math.ceil(W / 340);
    for (let j = -seats; j <= seats; j++) {
      const x = center + j * 178;
      if (x < 0 || x > W) continue;
      transform(x, 566, j === 0 ? 6 : 5.5, j > 0 ? -1 : 1);
      c.rotate(0.015 * Math.sin(t * 2.7 + j));
      if (j === -1 && person === 3) companion(0, 0, t, false);
      else pedestrian(0, 0, j === 0 ? person : -Math.abs(j + 6), t, false, 1, 1, j === 0 || j === -2, true);
      c.restore();
    }
    rect(0, 591, W, 52, ink);
    rect(0, 591, W, 3, '#dee5d9');
    for (let j = 0; j < 4; j++)
      rect(
        24 + j * ((W - 48) / 4),
        615,
        (W - 48) / 4 - 6,
        6,
        (tm - 7.5) / 4.15 > j / 4 ? '#51cd92' : '#47616d',
        2,
      );
  }
  function position(tm) {
    let [x, y] = project(person);
    if (person === 0 || person === 3) {
      const a = pct(tm, 1.55, 2.9),
        b = pct(tm, 2.9, 4.5),
        d = pct(tm, 4.5, 5.45);
      x = mix(x, 0.58 * W, a) + W * (-0.194 * b + 0.154 * d);
      y = 262 + 9 * a + 176 * b + 2 * d;
    }
    y -= 21 * (pct(tm, 5.9, 6.6) - pct(tm, 12.56, 13.05));
    if (person === 3) {
      const exit = pct(tm, 13.08, 13.78),
        up = pct(tm, 13.78, 15.08),
        photo = pct(tm, 15.08, 15.8);
      x += W * (-0.154 * exit + 0.194 * up + 0.128 * photo);
      y -= 178 * up + 9 * photo;
    } else x += W * [0.19, 0.14, -0.15][person] * pct(tm, 13.1, 15.65);
    return [x, y];
  }
  // Adjacent stations share the output canvas. Clip in screen space before
  // applying the rider camera so a zoomed train cannot spill onto the next track.
  function paint(state, offset = 0) {
    c.setTransform(D * px, 0, 0, D * px, Math.round(canvas.width * offset), 0);
    if (!offset) return draw(state);
    c.save();
    c.beginPath();
    c.rect(0, 0, canvas.width / (D * px), H);
    c.clip();
    const position = draw(state, offset);
    c.restore();
    return position;
  }
  function draw(state, offset = 0) {
    people.length = 0;
    const { elapsed, cityTime } = state;
    ({ city, person, alt, story, reading } = state);
    const tm = person < 0 ? 0 : elapsed,
      cabin = tm >= 7.8 && tm < 11.75;
    view.k = 1;
    view.left = 0;
    view.up = 0;
    let x, y;
    if (person >= 0) {
      [x, y] = position(tm);
      const zoom = pct(tm, 0, 1.25) - pct(tm, 14.2, 16);
      view.k += zoom * 0.35 + 1.72 * (pct(tm, 4.85, 6.66) - pct(tm, 12.18, 13.64));
      view.left = clamp(x - (W * 0.5) / view.k, 0, W - W / view.k);
      view.up = clamp(y - (H * 0.67) / view.k, 0, H - H / view.k);
    }
    // Cull carriages and pedestrians outside this station's visible slice.
    view.start = view.left + (Math.max(0, -offset) * W) / view.k;
    view.end = view.left + (Math.min(1, 1 - offset) * W) / view.k;
    c.save();
    if (cabin) inside(cityTime, tm);
    else {
      c.scale(view.k, view.k);
      c.translate(-view.left, -view.up);
      railView(cityTime, tm);
    }
    c.restore();

    if (person < 0)
      return rides.map((_, i) => {
        const [a, b] = project(i);
        return [a * px, (b - 59) * px];
      });
    const curtain = 1 - pct(Math.min(Math.abs(tm - 7.8), Math.abs(tm - 11.75)), 0, 0.21);
    if (curtain > 0) {
      c.save();
      c.globalAlpha = curtain;
      rect(0, 0, W, H, deep);
      c.restore();
    }
    const point = cabin ? [0.51 * W * px, 218 * px] : at(x, y - 63);
    return [...point, 1 - curtain];
  }

  function divider(fraction) {
    const x = Math.round(canvas.width * fraction);
    c.setTransform(D * px, 0, 0, D * px, x, 0);
    c.save();
    c.globalAlpha = clamp((Math.min(fraction, 1 - fraction) * W) / 18);
    // A streetlight above the shared support between the platforms.
    rect(-3, 115, 6, 157, ink);
    rect(-7, 240, 14, 34, ink, 3);
    rect(-10, 105, 20, 26, ink, 6);
    rect(-7, 109, 14, 17, lights, 3);
    rect(-12, 102, 24, 5, deep, 2);
    rect(-10, 274, 20, 366, deep);
    rect(-7, 274, 11, 366, '#14424b');
    rect(-6, 274, 3, 366, '#407478');
    for (let y = 293; y < H; y += 16) dot(-4, y, 1.2, '#a7b9ad');
    for (const y of [274, 460, 609]) rect(-14, y, 28, 11, ink);
    c.restore();
  }

  function riderAt(x, y) {
    // Front to back, just like the final stack of painted figures.
    return people.findLast(
      (p) =>
        Math.abs(x - p.x) <= Math.max(14, 15 * p.scale) && Math.abs(y - p.y) <= Math.max(18, 27 * p.scale),
    );
  }

  function portrait(target, i) {
    target.width = target.height = 96;
    c = target.getContext('2d');
    pedestrian(48, 157, i, 0, false, 1, 2.74, false, true);
    c = context;
  }

  function resize() {
    const width = canvas.clientWidth,
      height = canvas.clientHeight;
    if (!width || !height) return;
    // Limit the backing stores on large Retina displays. A zoom into a
    // train still redraws its doors and people from the vector geometry.
    const d = Math.min(window.devicePixelRatio || 1, 2, 4096 / width, Math.sqrt(2100000 / (width * height)));
    const wasNight = night;
    setColors();
    if (wasNight !== night) cached = undefined;
    if (d === D && width === W * px && height === H * px) return;
    D = d;
    background.width = Math.round(width * D);
    background.height = Math.round(height * D);
    if (canvas.width !== background.width) canvas.width = background.width;
    if (canvas.height !== background.height) canvas.height = background.height;
    px = height / H;
    W = width / px;
    crowdSize = clamp(Math.ceil(W / 63), 14, 28);
    cached = undefined;
  }
  return { resize, paint, divider, portrait, riderAt, people };
}
