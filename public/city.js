// The film is drawn in a 600-unit frame. Architecture is printed once at
// display resolution. Cast, vehicles, lighting and camera share a clock.
const ink = '#102634',
  shadow = '#193746',
  paper = '#fff1d2',
  gold = '#f6b554',
  vermilion = '#f0522f';
const clamp = (v) => Math.max(0, Math.min(1, v));
const ease = (v) => clamp(v) ** 2 * (3 - 2 * clamp(v));
const mod = (x, n) => ((x % n) + n) % n;
const coats = ['#b54f34', '#1c7f89', '#ed502c', '#edaa3b'];
const friends = ['#27465c', '#13535e', '#a54634', '#b07540', '#474159', '#3e6869'];
const spots = {
  nyc: [0.16, 0.63, 0.385, 0.847],
  dc: [0.43, 0.236, 0.88, 0.66],
  bay: [0.103, 0.253, 0.75, 0.88],
};

export function cityFilm(ctx, people) {
  const back = document.createElement('canvas'),
    bg = back.getContext('2d', { alpha: false });
  let c = ctx,
    W,
    px,
    seed,
    city,
    time,
    shot,
    op,
    subject,
    lead,
    zoom,
    left,
    top;
  function rect(x, y, w, h, color, r = 0) {
    c.fillStyle = color;
    if (!r) return c.fillRect(x, y, w, h);
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    c.fill();
  }
  function dot(x, y, r, color, h = r) {
    c.beginPath();
    c.ellipse(x, y, r, h, 0, 0, Math.PI * 2);
    c.fillStyle = color;
    c.fill();
  }
  function fade(y, h, ...colors) {
    const g = c.createLinearGradient(0, y, 0, y + h);
    colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
    return g;
  }
  function glow(x, y, r, color) {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, color.slice(0, 7) + '00');
    dot(x, y, r, g);
  }
  let printed;
  function print(cityKey) {
    printed = cityKey;
    seed = 301;
    c = bg;
    back.width = ctx.canvas.width;
    back.height = ctx.canvas.height;
    const scale = back.height / 600;
    c.scale(scale, scale);
    ({ nyc: ny, dc: vault, bay: sf })[cityKey]();
    c = ctx;
  }
  function commuters(y, s, velocity, count) {
    for (let i = 0; i < count; i++) {
      const x = mod((i + 0.4) * W * 0.614 + time * velocity * (i % 3 ? 1 : -1), W + 64) - 32;
      actor(x, y + (i % 3) * 2, s + (i % 3) * 0.025, -i - 1, i % 3 ? 1 : -1, true, i % 4 === 1);
    }
  }
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  function path(d, color, width) {
    let p = new Path2D(d);
    if (width) {
      c.strokeStyle = color;
      c.lineWidth = width;
      c.stroke(p);
    } else {
      c.fillStyle = color;
      c.fill(p);
    }
  }
  function line(x, y, a, b, color, width = 1) {
    c.strokeStyle = color;
    c.lineWidth = width;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(a, b);
    c.stroke();
  }
  function txt(v, x, y, size, color, align = 'left', max = 999) {
    c.fillStyle = color;
    c.font = 'bold ' + size + 'px Helvetica Neue, Helvetica, sans-serif';
    c.textAlign = align;
    c.fillText(v, x, y, max);
  }
  function at(x, y, scale, f, d = 1) {
    c.save();
    c.translate(x, y);
    c.scale(scale * d, scale);
    f();
    c.restore();
  }

  function actor(x, y, size, i, dir = 1, walking = false, phone = false) {
    const main = i >= 0,
      k = Math.abs(i),
      coat = main ? coats[i] : friends[k % 6];
    const skin = ['#c87548', '#e89c68', '#9f4d30', '#edab72'][k % 4];
    const stride = walking ? Math.sin(time * 6 + k) : 0;
    dot(x, y, 15 * size, '#05152257', 2 * size);
    at(
      x,
      y,
      size,
      () => {
        c.lineCap = 'round';
        c.lineJoin = 'round';
        for (const j of [-1, 1]) {
          const sole = j * (4 + stride * 11),
            lift = walking ? Math.max(0, j * Math.cos(time * 6 + k)) * 5 : 0;
          const shoe = j === 1 ? '#142331' : '#1d3541';
          path('M' + j * 3 + ' -31L' + (sole * 0.53 + lift) + ' -17L' + sole + ' ' + (-4 - lift), shoe, 6.7);
          rect(sole - 3, -4 - lift, 11, 4, shoe, 2);
          rect(sole - 3, -1 - lift, 11, 1, paper);
        }
        c.translate(0, walking ? Math.abs(stride) * 1.8 : Math.sin(time * 2 + k) * 0.6);
        if (i === 0) {
          line(-6, -38, -23, -23, ink, 2);
          rect(-30, -24, 15, 21, '#17515b', 3);
          rect(-26, -22, 1, 16, '#52918d');
          dot(-27, -2, 2, ink);
          dot(-19, -2, 2, ink);
        }
        if ((!main && k % 3 === 0) || i === 1) rect(-15, -54, 12, 22, '#142a39', 5);
        path(
          i === 2 || k % 4 === 3
            ? 'M-8 -52Q-6 -60 2 -59Q9 -60 10 -38L14 -22L-13 -21Z'
            : 'M-7 -56Q2 -64 7 -55L11 -29H-10Z',
          coat,
        );
        path('M-6 -52L1 -35L8 -37L10 -32L-9 -27Z', '#351a332d');
        rect(-3, -65, 7, 10, skin);
        c.save();
        c.translate(0, -66);
        c.rotate(phone ? 0.14 : -0.04);
        dot(1, 0, 7.4, skin, 8);
        path('M7 -3L10 1L7 2Z', skin);
        dot(5, -1, 0.82, ink);
        path('M8 -5Q6 -11 -2 -10Q-11 -10 -8 1L-4 7L-1 0L2 -5Z', ink);
        dot(-1, 1, 1.7, skin);
        if (i === 2 || i === 0) {
          dot(-7, -8, 5.2, ink);
          dot(-1, 3, 1, gold);
          if (i === 0) path('M-6 -7Q-13 -6 -14 12L-5 8L-2 -5Z', ink);
        } else if (i === 3 || k % 4 === 3) {
          rect(-7, -13, 14, 10, gold, 4);
          rect(-8, -7, 16, 3, '#af462b');
          rect(-13, -5, 26, 2.5, gold, 1);
        } else if (i === 1 || k % 3 === 0) {
          rect(-8, -11, 16, 8, '#173d4d', 4);
          rect(-8, -6, 21, 2, '#295969', 1);
          if (i === 1) {
            path('M-4 3Q-7 -11 1 -10', paper, 1.6);
            dot(-3, 1, 3, paper);
          }
        }
        c.restore();
        if (i === 2) path('M-8 -60L7 -60L5 -55L-6 -56Q-14 -49 -24 -53Q-17 -54 -8 -60Z', gold);
        if (phone === 'book') {
          path('M3 -51L13 -46L24 -55L21 -43L11 -35L2 -41Z', paper);
          path('M2 -49L13 -44L24 -53L21 -41L11 -33L2 -39Z', '#9e4335');
          line(12, -44, 11, -33, ink, 1);
          line(-4, -43, 8, -37, coat, 6);
          dot(8, -37, 2.5, skin);
        } else if (phone === 'rail') {
          path('M-4 -51L12 -68L17 -85', coat, 6);
          dot(17, -85, 3, skin);
          line(17, -85, 17, -123, paper, 1.5);
        } else if (phone) {
          path('M-4 -51L0 -39L12 -44', '#0b263944', 8);
          path('M-4 -52L0 -41L12 -46', coat, 6);
          path('M13 -46L16 -54', ink, 4);
          path('M12 -48L14 -53', '#baffec', 1.6);
          dot(12, -46, 2.8, skin);
        } else {
          line(-4, -49, -5 - stride * 9, -33, coat, 7);
          dot(-5 - stride * 9, -31, 2.6, skin);
        }
        if (i === 3) {
          line(6, -55, -5, -32, ink, 1.4);
          rect(-11, -36, 14, 10, '#773729', 2);
          line(-9, -32, 1, -32, '#b86939');
        }
      },
      dir,
    );
    people.push({
      x: (x - left) * px * zoom,
      y: (y - 39 * size - top) * px * zoom,
      scale: size * px * zoom * 1.25,
      rider: i,
    });
  }
  function skyline(y, tint, big) {
    for (let x = -12; x < W; ) {
      const w = (12 + rand() * 41) * big,
        h = (18 + rand() * 72) * big;
      rect(x, y - h, w, h, tint);
      rect(x, y - h, w * 0.23, h, '#15283a17');
      if (rand() > 0.58) rect(x + 3, y - h - 5, w * 0.5, 6, tint);
      if (rand() > 0.6) line(x + w * 0.7, y - h, x + w * 0.7, y - h - 14, tint);
      for (let a = x + 5; a < x + w - 4; a += 6)
        for (let b = y - h + 7; b < y; b += 9)
          if (rand() > 0.76) rect(a, b, 2, 4, city === 'bay' ? '#ffcf7f94' : '#ffcf9057');
      x += w - 1;
    }
  }
  function tower(x, y, z) {
    at(x, y, z, () => {
      for (let a of [-14, 14]) line(a, 0, a, -32, ink, 3);
      line(-14, 0, 14, -27, ink, 1.6);
      line(14, 0, -14, -27, ink, 1.6);
      rect(-20, -68, 40, 43, '#75433a');
      rect(-20, -68, 15, 43, ink);
      path('M-24 -68L0 -85L24 -68Z', ink);
      for (let b = -63; b < -24; b += 8) rect(-20, b, 40, 1, ink);
      rect(-22, -28, 44, 4, ink);
      rect(21, -71, 1.7, 62, ink);
    });
  }
  function ny() {
    rect(0, 0, W, 308, fade(0, 308, '#f9e8cc', '#ffad79'));
    const x = W * 0.765;
    glow(x, 206, 149, '#ffbf6799');
    dot(x, 201, Math.min(84, W * 0.161), '#fb5934');
    for (let i = 0; i < 17; i++)
      rect(rand() * W, 157 + rand() * 119, rand() * 132, 0.7 + rand() * 2, '#ffedcd49');
    skyline(281, '#d18c6c', 0.93);
    at(x - 7, 284, Math.min(1, W / 394), () => {
      for (let j = 0; j < 4; j++) rect(-26 + j * 6, -94 - j * 20, 52 - j * 12, 106 + j * 20, '#46636a');
      rect(-4, -168, 8, 31, '#46636a');
      line(0, -176, 0, -151, shadow, 1.6);
      for (let k = -20; k <= 20; k += 4) line(k, -146 + Math.abs(k) * 3, k, -10, '#ffcb9c', 1.65);
    });
    skyline(291, '#916456', 0.68);
    skyline(286, '#49505a', 0.49);
    for (let i = 0; i < 2; i++) {
      let w = W * (i ? 0.19 : 0.206),
        x = i ? W - w : 0,
        y = i ? 239 : 221;
      rect(x, y, w, 90, i ? '#703a33' : '#9d4835');
      rect(x, y - 5, w, 7, ink);
      for (let a = x + 6; a < x + w - 8; a += 18)
        for (let b = y + 9; b < 300; b += 24) {
          rect(a, b, 10, 15, rand() > 0.7 ? '#ffc980' : shadow);
          rect(a, b + 6, 10, 1, ink);
          rect(a + 4, b, 1, 15, ink);
        }
      for (let k = x + 13; k < x + w - 34; k += 85) {
        for (let b = y + 26; b <= 282; b += 21) {
          rect(k, b, 30, 2, ink);
          rect(k, b - 8, 30, 1, ink);
          for (let a = 0; a <= 30; a += 3) rect(k + a, b - 8, 1, 9, ink);
          if (b + 21 < 282) line(k + 27, b, k + 4, b + 20, ink, 2);
        }
      }
      if (i) tower(x + w * 0.55, y - 4, 0.64);
    }
    for (let i = 0; i < W; i += 68) {
      const h = rand() * 15;
      for (let k = 0; k < 26; k++) dot(i + rand() * 50, 281 - h + rand() * 10, rand() * 9 + 2, '#273c40');
    }
    rect(0, 282, W, 34, ink);
    rect(0, 297, W, 2, '#c67546');
    rect(0, 317, W, 195, fade(317, 195, '#132935', '#50736e'));
    for (let x = 12; x < W; x += 125) {
      rect(x, 320, 86, 2.6, paper);
      rect(x, 323, 86, 4, '#e3b05737');
      glow(x + 46, 317, 70, '#ffd68844');
    }

    rect(0, 480, W, 120, ink);
    rect(0, 489, W, 10, '#efae4e');
    for (let a = 0; a < W; a += 5) dot(a, 494, 0.86, '#a56337');
    rect(0, 499, W, 60, fade(499, 59, '#73513c', '#403739', ink));
    for (let i = 0; i < W; i += 57) line(i, 499, i + (i - W * 0.5) * 0.14, 544, '#121a2855');
  }
  function vault() {
    rect(0, 0, W, 600, fade(0, 412, '#1d1f32', '#603d37', '#f4a659'));
    const vx = W * 0.64,
      r = Math.max(W * 0.755, 400);
    // Recessed concrete coffers converge over the far edge of the platform.
    for (let j = 0; j < 11; j++) {
      const outer = 1 - j * 0.079,
        inner = outer - 0.075;
      for (let i = 0; i < 34; i++) {
        const quad = (a, d) => {
          const angle = Math.PI * (1 + (i + a) / 34);
          return [vx + r * Math.cos(angle) * d, 369 + 390 * Math.sin(angle) * d];
        };
        const p = quad(0.036, outer),
          q = quad(0.964, outer),
          a = quad(0.964, inner),
          b = quad(0.036, inner);
        path('M' + p + 'L' + q + 'L' + a + 'L' + b + 'Z', fade(p[1], 41, '#241c29a6', '#783d293b'));
        path('M' + b + 'L' + p + 'L' + q, '#1b1b2899', 3.4);
        path('M' + q + 'L' + a + 'L' + b, '#ffb57559', 1.5);
      }
    }
    rect(0, 0, W, 320, fade(0, 320, '#191a29ee', '#231b2755', '#31172300'));
    rect(0, 317, W, 102, ink);
    rect(0, 317, W, 4, '#fbc986');
    for (let x = 0; x < W; x += 74) {
      rect(x + 2, 322, 69, 2, '#ffedc9');
      glow(x, 315, 44, '#ffd69277');
    }
    rect(0, 409, W, 191, fade(409, 164, '#af7251', '#664132', ink));
    rect(0, 409, W, 5, '#ffbc68');
    for (let j = -25; j <= 25; j++) line(vx + j * 48, 413, vx + j * 158, 561, '#261c2688', 1);
    for (let j = 0; j < 10; j++) rect(0, 420 + j * j * 2, W, 1, '#24192392');
    for (let x = 7; x < W; x += 32) {
      dot(x, 417, 3, '#fff8bd', 1.3);
      glow(x, 417, 13, '#ffd976a6');
    }
  }
  function sf() {
    rect(0, 0, W, 520, fade(0, 350, '#101c39', '#2a4366', '#88acae', '#ffb681'));
    glow(W * 0.81, 174, 96, '#ffe9985c');
    dot(W * 0.81, 174, Math.min(W * 0.105, 36), paper);
    for (let i = 0; i < 80; i++) dot(rand() * W, rand() * 260, rand() * 0.9, '#ffedcdab');
    for (let i = 0; i < 3; i++) {
      c.beginPath();
      c.moveTo(0, 510);
      for (let x = 0; x <= W + 5; x += 5)
        c.lineTo(x, 246 + 44 * i + Math.sin((x / W) * 6 + i * 2) * 32 - rand() * 8);
      c.lineTo(W, 520);
      c.fillStyle = ['#486f80', '#355564', '#234251'][i];
      c.fill();
    }
    rect(0, 294, W, 60, fade(294, 60, '#749598', '#253c58'));
    for (let j = 0; j < W * 0.6; j++) rect(rand() * W, 295 + rand() * 48, rand() * 13, 0.9, '#ffdeb456');
    at(W * 0.44, 330, Math.min(1.22, W / 520), () => {
      for (let x of [0, 130]) {
        rect(x, -107, 5, 107, '#cd624b');
        rect(x + 12, -107, 5, 107, '#cd624b');
        for (let j = -105; j < -30; j += 14) rect(x, j, 17, 3, '#cd624b');
        dot(x + 2, -107, 2, vermilion);
        dot(x + 14, -107, 2, vermilion);
      }
      path('M-168 -41Q-85 -38 7 -104 Q71 -4 137 -104 Q218 -38 328 -38', '#e48963', 2);
      rect(-160, -45, 480, 5, '#b65544');
      for (let i = 0; i <= 130; i += 5) {
        const p = i / 130;
        line(7 + i, -104 + 198 * p * (1 - p), 7 + i, -40, '#d7684d', 0.9);
      }
      for (let x = -160; x < 310; x += 9) dot(x, -45, 1, '#ffefa7');
    });
    skyline(367, '#153341', 0.43);
    for (let i = 0; i < 2; i++) {
      const x = i ? W - 68 : 8;
      rect(x, 265, 5, 230, ink);
      line(x - 45, 280, x + 65, 280, ink, 3);
      line(x + 2, 262, x + 37, 279, ink, 1.3);
    }
    path('M0 281Q' + W / 2 + ' 344 ' + W + ' 281', ink, 1.7);
    line(0, 325, W, 295, ink, 1.2);
    const vx = W * (W < 420 ? 0.57 : 0.51),
      vy = 351;
    rect(0, vy, W, 249, fade(vy, 194, '#375460', ink));
    for (let k of [-1, 1]) {
      // The two sidewalks widen toward the viewer, outside the rails.
      const edge = vx + k * W * 0.175;
      path('M' + (vx + k * 23) + ' ' + vy + 'L' + edge + ' 554H' + (vx + k * W) + 'V' + vy + 'Z', '#293f4e');
      line(vx + k * 23, vy, edge, 554, '#102631', 4);
      line(vx + k * 24, vy, edge, 554, '#819896', 1.3);
      for (let j = 0; j < 2; j++)
        line(vx + k * (4 + j * 2), vy, vx + k * W * (0.093 + j * 0.012), 545, '#759798', 1.7);

      for (let j = 0; j < 9; j++) {
        let z = 0.2 + j * j * 0.024;
        const x = vx + k * W * (0.095 + z * 0.3);
        at(x, 351 + z * 75, z, () => {
          c.scale(k, 1);
          const facade = ['#762f27', '#2c4553', '#034555', '#793e32', '#152735', '#295264'][j % 6];
          rect(0, -138, 148, 138, facade);
          path('M-6 -137L33 -173L72 -137Z', facade);
          path('M0 -124L40 -163L40 -126Z', '#c97955');
          path('M-6 -137L33 -173L72 -137', '#ffc58d', 3);
          dot(35, -154, 6, ink);
          dot(35, -154, 4, '#eca577');
          rect(-5, -138, 145, 5, '#e39870');
          for (let a = -117; a < -12; a += 36) {
            for (let i = 0; i < 4; i++) {
              rect(8 + i * 23, a, 16, 26, ink);
              rect(10 + i * 23, a + 2, 12, 20, rand() < 0.47 ? '#ffb355' : '#3b5764');
              rect(10 + i * 23, a + 9, 12, 2, ink);
              rect(15 + i * 23, a, 1, 23, ink);
            }
            rect(-3, a + 26, 108, 3, '#101b22');
          }
        });
      }
    }
    for (let j of [-1, 1]) line(vx + j * 12, 310, vx + j * W * 0.75, 155, ink, 1.7);
    line(W * 0.18, 238, W * 0.18, 435, ink, 5);
    line(W * 0.18, 239, W * 0.31, 239, ink, 3);
    rect(W * 0.31 - 10, 239, 20, 6, paper);
    const g = c.createRadialGradient(W * 0.31, 244, 0, W * 0.31, 244, 53);
    g.addColorStop(0, '#ffcf778c');
    g.addColorStop(1, '#ffcf7700');
    dot(W * 0.31, 244, 54, g);
    rect(0, 510, W, 90, fade(510, 54, '#10263400', ink));
  }
  function train(x, y, s, n, dest, open, index) {
    if (x + 159 * s < left || x - 159 * s > left + W / zoom) return;
    const height = 123;
    at(x, y - height * s, s, () => {
      const paint = city === 'dc' ? '#9e9790' : '#b2c0ba';
      c.fillStyle = fade(0, height, '#f8e1bd', paint, '#78908a');
      c.beginPath();
      c.roundRect(-156, 0, 312, height, 10);
      c.fill();
      rect(-156, 9, 312, 6, '#6b7c78');
      rect(-156, 23, 312, 55, '#263d42');
      rect(-156, 80, 312, 6, city === 'dc' ? '#43291d' : '#6c8485');
      for (let j = 91; j < height - 2; j += 5) rect(-152, j, 304, 1, '#19384350');
      for (let k of [-1, 1])
        for (let j = 0; j < 2; j++) {
          const a = k * (64 + j * 60) - 25;
          c.beginPath();
          c.roundRect(a, 29, 51, 44, 4);
          c.fillStyle = fade(29, 44, '#ffeab4', '#fcb75d');
          c.fill();
          for (let q = 0; q < 2; q++) {
            if (mod(index + j * 2 + k * 5 + q, 5) === 4) continue;
            const h = a + 13 + q * 23;
            dot(h, 54 + q * 4, 6, '#384547');
            rect(h - 8, 61 + q * 4, 16, 12 - q * 4, '#384547');
          }
          line(a + 25, 29, a + 25, 73, '#65564995', 1.3);
          line(a + 9, 71, a + 20, 30, '#fff6d556', 7);
        }
      rect(-29, 21, 58, height - 21, ink);
      rect(-26, 24, 52, height - 28, fade(24, height - 28, '#fdd387', '#895440'));
      line(0, 24, 0, height - 7, paper, 2.2);
      for (const a of [-28 - 27 * open, 27 * open]) {
        rect(a, 21, 28, height - 21, shadow);
        rect(a + 1, 22, 26, height - 22, paint);
        rect(a + 4, 31, 20, 42, '#2d494e');
        rect(a + 6, 33, 16, 37, '#6b7470');
      }
      rect(-35, 3, 70, 15, ink);
      txt(dest, 0, 14, 9.5, paper, 'center', 66);
      rect(-143, 91, 30, 12, ink);
      txt(7532 + index, -128, 100, 8, paper, 'center');
      dot(68, 98, 12, city === 'nyc' ? '#00724e' : { S: '#575660', O: '#dc661b', B: '#096ea2' }[n]);
      txt(n, 68, 103, 14, '#ffffed', 'center');
    });
  }
  function avenue() {
    for (let j = 0; j < 6; j++) {
      const x = mod(W * 0.38 + j * 18 + time * 4, W + 80) - 40,
        y = 193 + Math.cos(time * 0.72 + j) * 7 + j * 3;
      const flap = Math.sin(time * 4 + j) * 2 - 1;
      line(x - 4, y + flap, x, y, ink, 0.83);
      line(x, y, x + 4, y + flap, ink, 0.83);
    }
    at(mod(time * 49 + W * 0.38, W + 108) - 54, 289, 0.65, () => {
      path('M-39 -3L-38 -14L-23 -16L-9 -28H14L26 -16L42 -11V-3Z', '#f39a20');
      path('M-17 -16L-7 -25H13L22 -16Z', ink);
      rect(2, -26, 2, 11, gold);
      rect(-5, -32, 12, 4, paper);
      rect(36, -11, 6, 3, paper);
      rect(-38, -13, 4, 5, vermilion);
      for (let x of [-24, 24]) {
        dot(x, -4, 7, ink);
        dot(x, -4, 3, '#ae8662');
      }
    });
    commuters(292, 0.34, 10, Math.ceil(W / 102) + 3);
    const exit = W * 0.74;
    rect(exit - 35, 276, 70, 22, ink);
    txt('Subway', exit - 28, 289, 9, paper);
    for (let s of [-36, 36]) {
      rect(exit + s - 1.6, 265, 3.2, 33, ink);
      dot(exit + s, 264, 5, '#148360');
      rect(exit + s - 5, 264, 10, 2, paper);
    }
  }
  function subway(doorX, door, offset, arrived) {
    avenue();
    const center = doorX + offset;
    const from = Math.floor((left - center) / 316),
      to = Math.ceil((left + W / zoom - center) / 316);
    for (let j = from; j <= to; j++)
      train(center + 316 * j, 483, 1, op?.n || '6', op?.service || 'LOCAL', door, j);
    const stand = Math.max(W * 0.071, left + 19);
    for (let x = stand; x < W; x += 616) {
      rect(x - 7, 304, 14, 206, ink);
      rect(x - 5, 306, 3, 201, '#2c4e55');
      for (let a = 322; a < 498; a += 21) dot(x - 4, a, 1.1, '#8c987e');
      rect(x - 10, 502, 20, 9, ink);
      rect(x - 11, 305, 22, 12, ink);
    }
    const label = arrived
      ? ['Grand Central', '28 St', 'Brooklyn Bridge–City Hall', 'Grand Central'][lead]
      : '14 St–Union Sq';
    const width = label.length > 17 ? 213 : 142;
    rect(stand - 10, 325, width, 28, ink);
    rect(stand - 10, 325, width, 1.8, paper);
    txt(label, stand - 3, 345, 16, paper, 'left', width - 14);
    for (let j = 0; j < Math.ceil(W / 312); j++) {
      const a = doorX + j * 316;
      const enter = ease((shot - 2.4 - j * 0.14) / 2.6);
      if (enter === 1) continue;
      c.globalAlpha = 1 - ease((enter - 0.8) * 5);
      actor(a + 79 * (1 - enter), 502 - enter * 20, 0.78 - enter * 0.13, -j - 3, -1, true);
      c.globalAlpha = 1;
    }
    commuters(501, 0.63, 21, Math.ceil(W / 235) + 1);
  }
  function metro(doorX, door, offset) {
    const center = doorX + offset;
    for (let j = Math.floor((left - center) / 181); j <= Math.ceil((left + W / zoom - center) / 181); j++) {
      train(center + j * 181, 407, 0.57, op?.n || 'S', op?.row.label || 'Silver', door, j);
    }
    commuters(431, 0.57, 15, Math.ceil(W / 114));
    const signScale = Math.min(1.28, W / 425);
    at(Math.max(left + 10 + 100 * signScale, W * 0.315), 231, signScale, () => {
      for (const x of [-67, 70]) line(x, -120, x, 0, '#241d28', 2);
      rect(-100, 0, 210, 57, '#261e27');
      rect(-100, 0, 210, 2, paper);
      txt('Smithsonian', -90, 24, 20, paper);
      ['#0072ab', '#e5992c', '#9cabc1'].forEach((color, i) => dot(52 + i * 19, 16, 7, color));
      const other = op?.opposite;
      if (other) txt(other, -90, 45, 11, paper, 'left', 81);
      txt(
        op?.row.label || 'Orange · Silver · Blue',
        other ? 2 : -90,
        45,
        12,
        paper,
        'left',
        other ? 100 : 184,
      );
    });
    at(W * 0.817, 211, Math.min(1, W / 420), () => {
      rect(-28, 0, 54, 208, '#342528');
      rect(26, 0, 9, 208, '#85503e');
      txt('M', -2, 42, 45, paper, 'center');
      rect(-28, 52, 54, 6, '#b2bec1');
      rect(-28, 58, 54, 6, '#e59e36');
      rect(-28, 64, 54, 6, '#1d6c96');
    });
    at(W * 0.66, 457, 1, () => {
      for (let j = 0; j < 24; j++) {
        const f = (j + 1 - mod(time * 1.33, 1)) / 24;
        rect(-39 - f * 0.52 * W, f * 110, 78 + f * 1.04 * W, 5, '#171e2b');
        rect(-39 - f * 0.52 * W, f * 110, 78 + f * 1.04 * W, 1, '#8e5946');
      }
      for (let k of [-1, 1]) {
        const end = k * (44 + W * 0.27);
        path('M' + k * 43 + ' -13L' + end + ' 74V114L' + k * 43 + ' 5Z', '#5b3e38');
        line(k * 43, -16, end, 71, ink, 7);
        line(k * 43, -12, end, 75, '#ffcd7b', 2);
      }
    });
    rect(0, 511, W, 89, fade(511, 53, '#10263400', ink));
  }
  function muni(door, swap) {
    const stopped = op?.row.observation === 'stopped at';
    const waiting = op?.pickup && !stopped;
    const arrive = ease((time + 0.5) / 8) * (waiting ? 0.42 : 1);
    if (waiting) door = 0;
    const z =
      (0.48 + 0.74 * arrive + (op?.pickup ? 0 : 0.22 * ease((shot - 7) / 0.8))) * Math.min(1, W / 315);
    const front = W * (W < 420 && lead === 1 ? 0.605 : 0.515),
      road = 357 + z * 103;
    at(front, road, z * (1 - ease(swap / 0.5) + ease((swap - 0.5) / 0.5)), () => {
      line(-12, -92, 16, -119, ink, 3);
      line(16, -119, -9, -135, ink, 2);
      rect(-20, -136, 25, 2, ink);
      rect(-32, -104, 65, 11, '#496878');
      rect(-37, -24, 74, 25, ink);
      rect(-46, -99, 92, 91, '#e8dcc5', [16, 16, 7, 7]);
      rect(-45, -70, 90, 55, '#cb3d2b');
      rect(-43, -95, 86, 62, ink, [12, 12, 4, 4]);
      dot(-29, -84, 7, vermilion);
      txt('N', -29, -80, 10, paper, 'center');
      txt('JUDAH', 6, -81, 10, '#ffdd83', 'center');
      for (let i of [-1, 1]) {
        const x = i < 0 ? -38 : 3;
        rect(x, -73, 35, 36, fade(-73, 36, '#ffd185', '#ff944c'));
        dot(x + 19, -53, 6, ink);
        rect(x + 10, -48, 18, 11, ink);
        line(x + 3, -39, x + 27, -67, '#ffe8a661', 7);
        line(x + 10, -36, x + 29, -49, ink, 1);
        dot(i * 33, -23, 5, paper);
        glow(i * 33, -23, 32, '#fff6afa8');
        rect(i * 46 - (i < 0 ? door * 6 : 0), -57, door * 6, 35, '#ffdb85');
        for (let j = 0; j < 12; j++) rect(i * 32 - 10 + Math.sin(j * 3) * 7, j * 4, 18, 1.4, '#f9af6954');
      }
      txt(op?.row.detail?.replace('#', '') || 'MUNI', 0, -20, 9, paper, 'center');
      rect(-17, -9, 34, 10, ink);
    });
    at(Math.max(left + 40, W * 0.135), 446, Math.min(1, W / 365), () => {
      rect(-3, -128, 6, 134, ink);
      rect(-37, -144, 104, 38, ink);
      rect(-37, -144, 104, 4, vermilion);
      txt(op?.row.label || 'N Judah', -31, -118, 13, paper, 'left', 91);
    });
    for (let j = 0; j < 4; j++) actor(W * (0.1 + j * 0.046), 419 + j * 5, 0.5, -j - 1);
    if (op?.pickup && stopped && shot > 5.3) {
      const f = ease((shot - 5.3) / 2.4);
      const end = W * 0.253 + Math.min(34, W * 0.089);
      c.globalAlpha = ease(f * 5);
      actor(
        (front - 49 * z) * (1 - f) + end * f,
        road - 13 + (515 - road) * f,
        0.64 + 0.32 * f,
        -3,
        -1,
        f < 1,
      );
      c.globalAlpha = 1;
    }
  }
  function paint(state, scale, preview) {
    px = (scale * 640) / 600;
    W = (ctx.canvas.width * 600) / ctx.canvas.height;
    city = state.city;
    if (printed !== city || back.width !== ctx.canvas.width || back.height !== ctx.canvas.height) print(city);
    time = state.cityTime;
    subject = state.person;
    lead = subject < 0 ? (state.lead ?? 0) : subject;
    op = state.story?.options[state.swap < 0.5 ? 1 - state.alt : state.alt] ?? preview;
    shot = state.elapsed;
    if (state.story?.comparison) {
      zoom = 1;
      left = top = 0;
      c.drawImage(back, 0, 0, W, 600);
      avenue();
      return;
    }
    const focus = state.focus || 0;
    const arrived = shot >= 11.75;
    const transit = op?.pickup ? 0 : ease((shot - 5.3) / 1.4) - ease((shot - 12.1) / 1.15);
    const x = spots[city][lead] * W;
    const side = x < W * 0.5 ? 1 : -1;
    const doorX = city === 'bay' ? W * 0.525 : x + side * Math.min(W * 0.13, 54);
    const following = subject < 0 ? 0 : ease((shot - 5) / 2.65) - ease((shot - 11.75) / 3.6);
    zoom = 1 + focus * (W < 500 ? 0.15 : 0.19) + following * (op?.pickup ? 0.25 : 0.46);
    left = (1 - 1 / zoom) * (x * 0.65 + W * 0.175);
    top = (1 - 1 / zoom) * 391;
    c.save();
    c.scale((640 / 600) * zoom, (640 / 600) * zoom);
    c.translate(-left, -top);
    c.drawImage(back, 0, 0, W, 600);
    const swap = state.swap ?? 1;
    let door =
      subject < 0
        ? 0
        : ease((shot - 0.37) / 0.8) -
          ease((shot - 6.7) / 0.66) +
          ease((shot - 11.81) / 0.65) -
          ease((shot - 14) / 0.7);
    let offset =
      subject < 0
        ? Math.max(0, 2.7 - time) ** 2 * 41
        : (W + 311) * (ease((shot - 14.7) / 3) - ease((shot - 7.38) / 1.6) * (1 - ease((shot - 10) / 1.85)));
    if (swap < 1) {
      offset = (W + 311) * (swap < 0.5 ? -ease((swap - 0.1) / 0.39) : 1 - ease((swap - 0.5) / 0.37));
      door = 1 - ease(swap / 0.12) + ease((swap - 0.86) / 0.14);
    }
    if (city === 'nyc') subway(doorX, door, offset, arrived);
    if (city === 'dc') metro(doorX, door, offset);
    if (city === 'bay') muni(door, swap);
    const positions = spots[city].map((p, i) => {
      const chosen = i === subject;
      let a = p * W,
        y = city === 'dc' ? (i === 3 ? 497 : 463) : i % 2 ? 520 : 510;
      if (city === 'bay' && i === 3) {
        a -= 11;
        y = 454;
      }
      if (city === 'bay' && i === 2) a = W * 0.812;
      let s = i === lead ? 1.21 : 0.93;
      if (W < 330) s *= 0.88;
      if (city === 'dc' && i === 3) {
        const up = ease(shot / 5.4);
        y -= up * 44;
        s -= up * 0.23;
      }
      const b = chosen ? transit : 0;
      const walk = arrived && chosen && !op?.pickup ? ease((shot - 13.2) / 2.6) : 0;
      a += (doorX - a) * b + (W * 0.5 - a) * walk * 0.53;
      y += ((city === 'dc' ? 408 : 481) - y) * b;
      s *= 1 - b * (city === 'dc' ? 0.45 : 0.25);
      const dir = p > 0.5 ? -1 : 1;
      c.globalAlpha = 1 - ease((b - 0.72) / 0.28);
      if (i === 3) actor(a - dir * 21 * s, y - 2, s * 0.94, -4, dir, b > 0 || walk > 0, false);
      actor(a, y, s, i, dir, b > 0 || walk > 0, i !== 3);
      if (city === 'dc' && i === 1) {
        at(a + 22 * s, y, s, () => {
          line(-14, -37, -6, -37, ink, 2);
          path('M-7 -38L7 -4M9 -22L-8 -4', ink, 2);
          path('M-7 -26H14Q14 -11 1 -11H-2Z', '#bc4632');
          path('M6 -26V-39Q18 -38 18 -26Z', gold);
          for (let x of [-7, 9]) {
            dot(x, -3, 4, ink);
            dot(x, -3, 1.4, paper);
          }
        });
      }
      c.globalAlpha = 1;
      return [(a - left) * px * zoom, (y - s * 80 - top) * px * zoom, s * px * zoom * 80];
    });
    c.restore();
    return positions;
  }

  // Inside the same car. Keep the cast, clothing and light of this city.
  function cabin(state, scale) {
    px = (scale * 640) / 600;
    W = (ctx.canvas.width * 600) / ctx.canvas.height;
    city = state.city;
    time = state.cityTime;
    left = top = 0;
    zoom = 1;
    if (
      city === 'bay' &&
      (printed !== city || back.width !== ctx.canvas.width || back.height !== ctx.canvas.height)
    )
      print(city);
    c.scale(640 / 600, 640 / 600);
    const center = 0.51 * W;
    const warm = city === 'dc';
    rect(0, 0, W, 600, fade(0, 580, ink, warm ? '#845644' : '#3a6265', ink));
    const pace = mod(time * 246, 380);
    const count = Math.ceil(W / 660);
    for (let n = -count; n <= count; n++) {
      const x = center + n * 330 - 149;
      if (x > W || x + 298 < 0) continue;
      rect(x, 116, 298, 264, '#0f1c29', 24);
      rect(x + 5, 121, 288, 254, '#c0b99b', 20);
      c.save();
      c.beginPath();
      c.roundRect(x + 9, 125, 280, 246, 17);
      c.clip();
      if (city === 'bay') {
        const track = mod(time * 89, W);
        for (const dx of [-track, W - track]) c.drawImage(back, dx, 14, W, 587);
      } else {
        rect(x, 125, 298, 249, warm ? '#382b2b' : '#132434');
        for (let j = -1; j < 3; j++) {
          const a = x + j * 380 - pace;
          rect(a, 147, 222, 7, '#e59e5b');
          rect(a, 148, 222, 3, paper);
          rect(a + 41, 120, 43, 260, warm ? '#241c26' : '#27414a');
          rect(a, 307, 380, 4, '#cc6544');
          glow(a + 104, 147, 90, '#ffcd6756');
        }
      }
      path('M' + (x + 113) + ' 113l-86 278h50l86 -278Z', '#ffefd215');
      c.restore();
    }
    rect(0, 382, W, 6, '#112b37');
    rect(0, 392, W, 93, fade(392, 93, warm ? '#ae4f36' : '#337378', ink));
    rect(0, 478, W, 6, '#142034');
    rect(0, 70, W, 4, '#eae1bd');
    rect(0, 74, W, 6, '#091829');
    for (let x = center - 85 - Math.floor(W / 170) * 85; x < W; x += 85) {
      at(x, 76, 1, () => {
        c.rotate(Math.sin(time * 2.6) * 0.079);
        path('M0 0V26', ink, 6);
        path('M0 24L-13 48H13Z', '#e1c191', 6);
      });
    }
    for (let i = -Math.ceil(W / 338); i <= Math.ceil(W / 338); i++) {
      const x = center + i * 167;
      if (x < -50 || x > W + 50) continue;
      const tourist = state.person === 3 && i === 1;
      const prop = i === 0 ? true : tourist ? false : i === 1 ? 'book' : i === -1 ? 'rail' : false;
      actor(
        x + Math.sin(time * 2.6 + i) * 2,
        524,
        i ? 3.19 : 3.54,
        i === 0 ? state.person : tourist ? -4 : -Math.abs(i + 7),
        i > 0 ? -1 : 1,
        false,
        prop,
      );
    }
    for (let x = center + Math.floor(W / 590) * 322 + 152; x >= 0; x -= 322) {
      rect(x - 5, 69, 10, 460, '#636b68');
      rect(x - 3, 69, 3, 460, '#ffe4bd');
    }
    rect(0, 489, W, 111, fade(489, 74, '#10263400', ink));
  }
  return { paint, cabin };
}
