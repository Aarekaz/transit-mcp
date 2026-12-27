// The street film, carriage interior and optional train race use one canvas.
import { cityFilm } from './city.js';
const rides = [
  { color: '#ee4f29', hair: '#49292a', skin: '#b16741' },
  { color: '#287aca', hair: '#191f28', skin: '#e4a174' },
  { color: '#eda624', hair: '#48291d', skin: '#8c4b35' },
  { color: '#098f83', hair: '#442821', skin: '#da8d52' },
];
export function createPoster(canvas) {
  const context = canvas.getContext('2d', { alpha: false });
  const people = [];
  const film = cityFilm(context, people);
  const c = context;
  const H = 640;

  let W, D, px, night, city, person, alt, story;
  const choice = () => story?.options[alt];
  const clamp = (v, l = 0, h = 1) => Math.min(h, Math.max(l, v));
  const mix = (a, b, p) => a + (b - a) * p;
  function ease(v) {
    const t = clamp(v);
    return t * t * (3 - 2 * t);
  }
  const pct = (t, a, b) => ease((t - a) / (b - a));
  const flip = (v, n) => ((v % n) + n) % n;
  const ink = '#162d39',
    deep = '#0c1e2b',
    metal = '#547480',
    cream = '#fff2ce',
    coral = '#e75630',
    green = '#008454';
  let ground, tiles, lights;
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
    ground = night ? '#50616a' : '#a9aaa1';
    tiles = night ? '#83959c' : '#e4dfcc';
    lights = night ? '#ffdc82' : '#ffe7b0';
  }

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
      line('#f1572a', 1.8, -4, -41, -4, -47, 0, -49);
      dot(-4, -40, 3, '#f1572a');
      dot(-4, -40, 1.7, '#bc3920');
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
  function railcar(x, y, num, dir, open, t, id, occupied = false) {
    transform(x, y, 1, dir);
    const steel = night ? '#849ca6' : city === 'bay' ? '#f5e7cc' : '#b5c6c6';
    rect(-166, -93, 332, 8, '#436170', 4);
    for (let a = -157; a < 160; a += 44) rect(a, -96, 23, 5, '#738e97', 1);
    rect(-169, -86, 338, 80, steel, 6);
    rect(-169, -83, 338, 3, cream);
    rect(-168, -72, 336, 43, '#526d79');
    for (let j = 0; j < 5; j++) rect(-166, -27 + j * 4, 330, 2, '#607d89');
    rect(-168, -5, 337, 6, deep);
    if (city === 'dc') {
      rect(-168, -76, 336, 52, '#19262f');
      rect(-167, -22, 334, 6, routeColor(num));
    } else if (city === 'bay') {
      rect(-167, -85, 334, 14, '#c83c27');
      rect(-167, -30, 334, 24, '#b4392c');
    }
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
  function comparisonStation() {
    rect(0, 285, W, 355, deep);
    for (let k = 0; k < 2; k++) {
      const y = 285 + k * 180;
      rect(0, y, W, 92, tiles);
      for (let r = 0; r < 9; r++) {
        rect(0, y + r * 11, W, 1, '#47545040');
        for (let x = 12 * (r % 2); x < W; x += 24) rect(x, y + r * 11, 1, 11, '#47545040');
      }
      rect(0, y + 30, W, 11, '#21746a');
      rect(0, y + 44, W, 3, '#21746a');
      rect(0, y + 57, W, 81, night ? '#122536' : '#294352');
      rect(0, y + 60, W, 8, deep);
      for (let i = 0; i < W + 45; i += 52) {
        rect(i, y + 57, 9, 85, ink);
        rect(i + 2, y + 57, 3, 85, '#476574');
        for (const v of [71, 118]) dot(i + 3, y + v, 1.4, '#a2af9d');
      }
      for (let j = 0; j < W + 120; j += 154) {
        rect(j + 5, y + 1, 105, 6, lights, 2);
        rect(j + 5, y + 7, 105, 2, '#10253237');
        rect(j + 16, y + 62, 42, 4, cream, 1);
      }
      for (const [dy, clr] of [
        [81, '#738892'],
        [87, '#e8a75a'],
        [120, '#647d79'],
      ]) {
        rect(0, y + dy, W, 4, deep);
        rect(0, y + dy, W, 2, clr);
      }
      rect(0, y + 128, W, 24, '#183142');
      for (let i = 0; i < W; i += 21) rect(i, y + 143, 9, 7, '#78959a');
      rect(0, y + 142, W, 3, '#435e67');
      rect(0, y + 141, W, 1.5, '#c4d3cd');
      rect(0, y + 150, W, 18, ground);
      rect(0, y + 150, W, 6, '#efae3e');
      for (let i = 0; i < W; i += 6) dot(i, y + 153, 1.05, '#935d28');
      for (let i = 0; i < W; i += 42) line('#0f344943', 1.5, i, y + 157, i + 5, y + 168);
      rect(0, y + 168, W, 12, deep);
      rect(0, y + 168, W, 3, '#425e6c');
      for (const x of [9, W - 9]) {
        rect(x - 5, y + 51, 10, 114, '#113d43');
        rect(x - 4, y + 51, 3, 114, '#366a6d');
        rect(x - 9, y + 47, 18, 8, ink);
        rect(x - 8, y + 156, 16, 10, ink);
        for (let j = 62; j <= 150; j += 12) dot(x - 2, y + j, 1.2, '#aabbac');
      }
    }
  }
  function carriage(x, y, n, open, t, scale, riding) {
    transform(x, y, scale);
    const w = 244;
    rect(-117, -12, 236, 12, ink, 4);
    for (const a of [-92, -68, 68, 92]) {
      dot(a, -4, 8, '#091b29');
      dot(a, -4, 4.6, '#758b93');
      dot(a, -4, 2, '#345063');
    }
    rect(-111, -84, 215, 8, '#5d7480', 4);
    for (let i = -92; i < 92; i += 49) rect(i, -87, 35, 4, '#82999e', 2);
    rect(-w / 2, -80, w, 71, night ? '#8aa4ab' : '#bdcccc', 7);
    rect(-120, -77, w - 4, 3, cream, 1);
    rect(-121, -67, 241, 40, '#597482');
    for (let j = 0; j < 4; j++) rect(-120, -26 + 4 * j, 239, 2, '#506f7d');
    rect(-121, -12, 238, 4, '#162e38');
    for (const xx of [-101, -15, 16, 99]) {
      rect(xx - 15, -64, 28, 33, ink, 3);
      rect(xx - 12, -61, 22, 27, night ? '#ffc36e' : cream, 2);
      dot(xx - 2, -47, 5, ink);
      rect(xx - 9, -42, 14, 8, ink, 4);
      path('#fff6cf4a', xx - 1, -61, xx + 7, -61, xx - 3, -34, xx - 11, -34);
    }
    for (const xx of [-60, 57]) {
      rect(xx - 21, -66, 42, 55, deep, 2);
      clip(xx - 19, -64, 38, 53);
      rect(xx - 19, -64, 38, 53, '#f0c781');
      rect(xx - 19, -27, 38, 17, '#6590a3');
      if (xx < 0 || riding) pedestrian(xx + 3, -12, xx < 0 ? -2 : 2, t, false, 1, 0.89, true);
      for (const j of [-1, 1]) {
        const start = xx + (j < 0 ? -20 : 0) + j * open * 19;
        rect(start, -64, 19, 4, '#a3b7ba');
        rect(start, -32, 19, 21, '#a3b7ba');
        rect(start, -61, 3, 30, ink);
        rect(start + 16, -61, 3, 30, ink);
        rect(start + 3, -60, 13, 28, xx > 0 ? '#234c5a55' : '#365661', 1);

        rect(start + 1, -16, 17, 1.6, cream);
      }
      c.restore();
      rect(xx - 7, -71, 14, 4, ink, 1);
      if (open > 0) rect(xx - 6, -70, 12, 2, open > 0.95 ? '#96ffbf' : '#ff9550', 1);
    }
    rect(-28, -74, 56, 8, deep, 1);
    text(n === '4' ? 'EXPRESS' : 'LOCAL', 0, -69.5, 6.8, lights, 'center', 650);
    rect(85, -68, 37, 49, ink, 4);
    rect(89, -66, 29, 27, '#547380', 3);
    path('#b0c7cf66', 91, -65, 104, -65, 98, -40, 90, -40);
    bullet(n, 100, -48, 12.5);
    dot(115, -26, 3.5, '#fff5c6');
    dot(90, -26, 3.5, '#fff5c6');
    rect(-122, -23, 5, 7, '#e84b2c', 1);
    c.restore();
  }
  function runLane(row, now, t, k) {
    const y = 285 + k * 180;
    const p = tripProgress(row, now);
    const sinceDeparture = (now - row.depart) / 1000;
    const sinceArrival = (now - row.arrive) / 1000;
    const sc = Math.min(0.92, W * 0.00148);
    const half = 122 * sc;
    const left = half + 23,
      right = W - half - 29;
    const x = mix(left, right, p);
    const entering = 1 - pct(sinceDeparture, -13, 0);
    const leaving = pct(sinceArrival, 0, 19);
    const open = Math.max(entering, leaving);

    rect(W - 34, y + 70, 17, 42, deep, 4);
    dot(W - 25.5, y + 80, 5, p >= 1 ? '#ffb468' : '#374d53');
    dot(W - 25.5, y + 101, 5, p < 1 ? '#74efb3' : '#334f53');
    // Four extra local stops. Their positions are schematic.
    if (k) {
      for (let j = 1; j < row.count; j++) {
        const stopX = mix(left, right, j / row.count);
        rect(stopX - 3, y + 68, 6, 61, ink);
        rect(stopX - 2, y + 68, 1, 61, '#618089');
        dot(stopX, y + 82, 8, deep);
        dot(stopX, y + 82, 5, p >= j / row.count ? '#7adcb1' : '#e2d2a7');
        dot(stopX, y + 82, 2, ink);
      }
    }
    const nose = x + half;
    clip(0, y + 58, W, 90);
    if (p < 1) {
      const beam = c.createLinearGradient(nose, 0, nose + 72, 0);
      beam.addColorStop(0, '#ffe3a331');
      beam.addColorStop(1, '#ffeaaf00');
      path(beam, nose - 2, y + 119, nose + 72, y + 99, nose + 72, y + 137, nose - 2, y + 123);
    }
    carriage(
      x,
      y + 136 + (p > 0 && p < 1 ? Math.sin(t * 32) * 0.45 : 0),
      row.badge,
      open,
      t,
      sc,
      sinceDeparture >= -9 && sinceArrival < 16,
    );
    c.restore();
    for (let j = 0; j < Math.round(W / 182); j++) {
      const px = flip(63 + 226 * j + t * (j % 2 ? 11 : -10) + (k ? 54 : 0), W + 34) - 17;
      pedestrian(px, y + 163, -(j + 4 + k), t, true, j % 2 ? 1 : -1, 0.67 + (j % 2) * 0.04);
    }
    const exitX = right + 57 * sc;
    if (sinceArrival >= 16) {
      const walk = pct(sinceArrival, 16, 57);
      pedestrian(
        exitX - walk * 45,
        y + 129 + 32 * walk,
        2,
        t,
        walk > 0 && walk < 1,
        -1,
        0.69 + 0.16 * walk,
        true,
      );
    }
    if (sinceDeparture < -9) {
      const a = pct(sinceDeparture, -31, -9);
      pedestrian(left + 57 * sc - 17 * (1 - a), y + 161 - 33 * a, 2, t, a > 0, 1, 0.82 - a * 0.14, true);
    }
  }

  // Ease into the local stops and leave a brief dwell at each one.
  function tripProgress(row, now) {
    const fraction = clamp((now - row.depart) / (row.arrive - row.depart));
    if (row.count === 1) return fraction - Math.sin(Math.PI * 2 * fraction) * 0.025;
    const stops = fraction * row.count;
    const completed = Math.floor(stops);
    return (completed + ease((stops - completed) / 0.9)) / row.count;
  }
  function drawComparison(t, elapsed, onboard) {
    const now = story.comparison.time(elapsed);
    if (onboard) {
      const p = tripProgress(choice().row, now);
      const other = tripProgress(story.options[1 - alt].row, now);
      inside(t, 7.5 + 4.15 * p, (p - other) * 9250, p > 0 && p < 1);
    } else {
      comparisonStation();
      story.options.forEach(({ row }, i) => runLane(row, now, t, i));
    }
  }
  function showComparison() {
    return person === 2 && city === 'nyc' && story?.options.length === 2;
  }
  function inside(t, tm, separation, moving = true) {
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
      const pos = moving ? flip(t * 400, 372) : 0;
      for (let i = -2; i < 4; i++) {
        const a = i * 372 - d * pos;
        rect(x + a, 127, 53, 244, '#253c4a');
        rect(x + a + 48, 196, 135, 7, '#ffe8ab');
        rect(x + a + 33, 230, 246, 4, '#485761');
        rect(x + a, 312, 273, 3, '#cc7046');
      }
      if (
        moving &&
        showComparison() &&
        (story.comparison || story.options[0].row.depart > story.options[1].row.depart)
      ) {
        const along = separation ?? (alt ? -1 : 1) * (tm - 9.6) * (W + 520);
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
    ({ city, person, alt, story } = state);
    const tm = person < 0 ? 0 : elapsed,
      cabin = !choice()?.pickup && tm >= 7.8 && tm < 11.75;
    if (story?.comparison) {
      if (!state.onboard) {
        c.save();
        c.scale(1, 285 / 304);
        film.paint(state, px);
        c.restore();
      }
      drawComparison(cityTime, elapsed, state.onboard);
      return [];
    }
    let point;
    if (cabin) {
      c.save();
      film.cabin(state, px);
      c.restore();
      point = [0.51 * W * px, 218 * px];
    } else {
      const cast = film.paint(state, px, state.preview);
      if (person < 0) return cast;
      point = cast[person];
    }
    const curtain = choice()?.pickup
      ? 0
      : 1 - pct(Math.min(Math.abs(tm - 7.8), Math.abs(tm - 11.75)), 0, 0.21);
    if (curtain > 0) {
      c.save();
      c.globalAlpha = curtain;
      rect(0, 0, W, H, deep);
      c.restore();
    }
    return [point[0], point[1], 1 - curtain];
  }

  function divider(fraction) {
    const x = Math.round(canvas.width * fraction);
    c.setTransform(D * px, 0, 0, D * px, x, 0);
    c.save();
    c.globalAlpha = clamp((Math.min(fraction, 1 - fraction) * W) / 18);
    rect(-5, 0, 10, H, deep);
    rect(-3, 0, 2, H, '#405461');
    for (let y = 12; y < H; y += 22) dot(-2, y, 0.9, '#948875');
    c.restore();
  }

  function riderAt(x, y) {
    // Front to back, just like the final stack of painted figures.
    return people.findLast(
      (p) =>
        Math.abs(x - p.x) <= Math.max(14, 15 * p.scale) && Math.abs(y - p.y) <= Math.max(18, 27 * p.scale),
    );
  }

  function resize() {
    const width = canvas.clientWidth,
      height = canvas.clientHeight;
    if (!width || !height) return;
    // Limit the backing stores on large Retina displays. A zoom into a
    // train still redraws its doors and people from the vector geometry.
    const d = Math.min(window.devicePixelRatio || 1, 2, 4096 / width, Math.sqrt(2100000 / (width * height)));
    setColors();
    D = d;
    if (canvas.width !== Math.round(width * d)) canvas.width = Math.round(width * d);
    if (canvas.height !== Math.round(height * d)) canvas.height = Math.round(height * d);
    px = height / H;
    W = width / px;
  }
  return { resize, paint, divider, riderAt, people };
}
