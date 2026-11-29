// Builds the source folders of ha-dashboard (segmented bars) and ha-dashboard-smooth (smooth bars) in theme spec 2,
// and previews.json, the scenes pack.py renders. pack.py then packs them with the firmware's own packer (STI2 images).
//   node my-themes/ha-dashboard/build.mjs        (from the smalltv-studio root)
//   then, in WSL: pack.sh                          (see the README's Rebuilding section)
// Spec 2 needs smalltv-mod 3.9.0 or later. What it changes from 1.x:
//   - one weather layer whose picture group follows wx.wi, instead of one layer per weather;
//   - one moon layer whose phase follows the device's own moon age (time.moon), not Home Assistant;
//   - the outdoor and indoor humidity take turns every 15 seconds on the device's clock (show rules).
import { createServer } from 'vite';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';

const OUT = new URL('./', import.meta.url);
// Where the TV fetches the JSON that Home Assistant writes to /config/www/smalltv.json.
const DATA_URL = process.env.DATA_URL ?? 'http://YOUR-HA-IP:8123/local/smalltv.json';
// Optional: a second copy of the source folders with your real address, in my-themes/personal/ (git-ignored).
const PERSONAL_URL = process.env.PERSONAL_DATA_URL;

const vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
const C = await vite.ssrLoadModule('/src/core/core.ts');
const S = await vite.ssrLoadModule('/src/core/source.ts');

/* ---------- colors ---------- */
const hex = c => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
const mix = (a, b, t) => { const x = hex(a), y = hex(b); return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join(''); };
// Color at position t (0..1) along [[t, color], ...].
const ramp = (stops, t) => {
  for (let i = 1; i < stops.length; i++) if (t <= stops[i][0]) return mix(stops[i - 1][1], stops[i][1], (t - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]));
  return stops.at(-1)[1];
};

/* ---------- tiny raster ---------- */
function canvas(w, h) {
  const px = new Uint8ClampedArray(w * h * 4);
  const g = {
    w, h, px, c: [255, 255, 255],
    color(c) { g.c = hex(c); return g; },
    set(x, y) { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= w || y >= h) return; px.set([...g.c, 255], (y * w + x) * 4); },
    erase(x, y) { x = Math.round(x); y = Math.round(y); if (x >= 0 && y >= 0 && x < w && y < h) px.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 4); },
    disc(cx, cy, r, f = g.set) { for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r + r * 0.6) f(cx + x, cy + y); },
    ring(cx, cy, r) { for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) { const d = x * x + y * y; if (d <= r * r + r * 0.6 && d > (r - 1) * (r - 1) + (r - 1) * 0.6) g.set(cx + x, cy + y); } },
    rect(x0, y0, x1, y1) { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) g.set(x, y); },
    line(x0, y0, x1, y1, t = 1) {
      const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2 || 1;
      for (let i = 0; i <= n; i++) { const x = x0 + (x1 - x0) * i / n, y = y0 + (y1 - y0) * i / n; for (let a = 0; a < t; a++) for (let b = 0; b < t; b++) g.set(x + a - (t >> 1), y + b - (t >> 1)); }
    },
  };
  return g;
}
// Moves a drawing by whole pixels (used for 1px drifts after doubling).
const shift = (g, dx) => {
  const o = canvas(g.w, g.h);
  for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) if (x - dx >= 0 && x - dx < g.w) o.px.set(g.px.subarray((y * g.w + x - dx) * 4, (y * g.w + x - dx) * 4 + 4), (y * g.w + x) * 4);
  return o;
};
const scale2 = g => {
  const o = canvas(g.w * 2, g.h * 2);
  for (let y = 0; y < o.h; y++) for (let x = 0; x < o.w; x++) o.px.set(g.px.subarray(((y >> 1) * g.w + (x >> 1)) * 4, ((y >> 1) * g.w + (x >> 1)) * 4 + 4), (y * o.w + x) * 4);
  return o;
};

/* ---------- 24x24 glyphs, drawn into g at (ox, oy); f is the animation frame ---------- */
const cloudShape = (g, ox, oy, dy = 0) => { g.disc(ox + 7, oy + 14 + dy, 4); g.disc(ox + 12, oy + 10 + dy, 6); g.disc(ox + 17, oy + 14 + dy, 4); g.rect(ox + 7, oy + 14 + dy, ox + 17, oy + 18 + dy); };
// Two-tone cloud: a lighter body with a shaded underside.
const cloud = (g, ox, oy, dy, top, shade) => {
  g.color(shade); cloudShape(g, ox, oy, dy);
  g.color(top); cloudShape(g, ox, oy - 1, dy);
};
const sunRays = (g, cx, cy, f, frames, r0, r1) => {
  for (let i = 0; i < 8; i++) {
    const a = (i + f / frames) * Math.PI / 4, c = Math.cos(a), s = Math.sin(a);
    g.line(cx + c * r0, cy + s * r0, cx + c * r1, cy + s * r1, 2);
  }
};
const drops = (g, ox, oy, f, color) => {
  g.color(color);
  [[8, 0], [13, 2], [18, 4]].forEach(([x, phase]) => { const y = 15 + Math.floor(((f + phase) % 8) * 6 / 8); g.line(ox + x, oy + y, ox + x - 1, oy + y + 2, 2); });
};
const glyphs = {
  sun(g, f, n, ox = 0, oy = 0) {
    g.color('#FFB347'); sunRays(g, ox + 12, oy + 12, 0, n, 8, 10.5);
    g.color('#FFCC00'); g.disc(ox + 12, oy + 12, 5);
    g.color('#FFE680'); g.disc(ox + 11, oy + 11, 2);
  },
  moon(g, f, n, ox = 0, oy = 0) {
    g.color('#C9D6FF'); g.disc(ox + 10, oy + 13, 7);
    g.disc(ox + 14, oy + 10, 6, (x, y) => g.erase(x, y));
    const star = (x, y, on) => { g.color(on ? '#FFFFFF' : '#5A6A8A'); g.set(x, y); if (on) { g.set(x - 1, y); g.set(x + 1, y); g.set(x, y - 1); g.set(x, y + 1); } };
    star(ox + 19, oy + 5, f % 4 < 2); star(ox + 21, oy + 15, f % 4 >= 2); star(ox + 15, oy + 21, (f + 1) % 4 < 2);
  },
  cloud(g, f, n, ox = 0, oy = 0) { cloud(g, ox, oy, 1, '#C8D2DC', '#8A949E'); },
  partly(g, f, n, ox = 0, oy = 0) {
    g.color('#FFB347'); sunRays(g, ox + 15, oy + 8, 0, n, 6, 8);
    g.color('#FFCC00'); g.disc(ox + 15, oy + 8, 4);
    cloud(g, ox - 2, oy, 2, '#E0E6EE', '#9AA5B1');
  },
  rain(g, f, n, ox = 0, oy = 0) { cloud(g, ox, oy, -3, '#B8C4D0', '#7A8794'); drops(g, ox, oy, f, '#4DA6FF'); },
  storm(g, f, n, ox = 0, oy = 0) {
    cloud(g, ox, oy, -3, '#9AA5B1', '#5E6873'); drops(g, ox, oy, f, '#4DA6FF');
    if (f % 8 === 0) { g.color('#FFE066'); g.line(ox + 13, oy + 12, ox + 10, oy + 17, 2); g.line(ox + 10, oy + 17, ox + 14, oy + 17, 2); g.line(ox + 14, oy + 17, ox + 11, oy + 23, 2); }
  },
  snow(g, f, n, ox = 0, oy = 0) {
    cloud(g, ox, oy, -3, '#E0E6EE', '#9AA5B1'); g.color('#FFFFFF');
    [[7, 0], [12, 3], [17, 1], [10, 5], [15, 4]].forEach(([x, phase]) => { const t = (f + phase) % n, y = 16 + t * 7 / n; g.rect(ox + x + (t % 4 < 2 ? 0 : 1), oy + y, ox + x + (t % 4 < 2 ? 1 : 2), oy + y + 1); });
  },
  wind(g, f, n, ox = 0, oy = 0) {
    // Each gust line sways on its own phase.
    const dx = phase => Math.round(Math.sin((f / n + phase) * 2 * Math.PI));
    const top = ox + dx(0), mid = ox + dx(0.33), low = ox + dx(0.66);
    g.color('#A8D8D8');
    g.line(top + 2, oy + 8, top + 15, oy + 8, 2); g.line(top + 15, oy + 8, top + 18, oy + 6, 2); g.line(top + 18, oy + 6, top + 17, oy + 3, 2); g.line(top + 17, oy + 3, top + 14, oy + 4, 1);
    g.color('#E0F4F4'); g.line(mid + 4, oy + 13, mid + 21, oy + 13, 2);
    g.color('#A8D8D8');
    g.line(low + 2, oy + 18, low + 13, oy + 18, 2); g.line(low + 13, oy + 18, low + 16, oy + 20, 2); g.line(low + 16, oy + 20, low + 15, oy + 23, 2); g.line(low + 15, oy + 23, low + 12, oy + 22, 1);
  },
  home(g, ox = 0, oy = 0) {
    g.line(ox + 2, oy + 12, ox + 12, oy + 3, 2); g.line(ox + 12, oy + 3, ox + 22, oy + 12, 2);
    g.rect(ox + 5, oy + 11, ox + 6, oy + 21); g.rect(ox + 18, oy + 11, ox + 19, oy + 21); g.rect(ox + 5, oy + 20, ox + 19, oy + 21); g.rect(ox + 10, oy + 14, ox + 14, oy + 21);
  },
  homeLarge(g, ox = 0, oy = 0) {
    g.line(ox + 2, oy + 15, ox + 15, oy + 3, 3); g.line(ox + 15, oy + 3, ox + 28, oy + 15, 3);
    g.rect(ox + 6, oy + 14, ox + 8, oy + 28); g.rect(ox + 22, oy + 14, ox + 24, oy + 28); g.rect(ox + 6, oy + 26, ox + 24, oy + 28); g.rect(ox + 13, oy + 18, ox + 17, oy + 28);
  },
  humidity(g, ox = 0, oy = 0) {
    g.disc(ox + 12, oy + 15, 6);
    for (let y = 2; y <= 15; y++) { const half = (y - 2) * 6 / 13; g.rect(Math.round(ox + 12 - half), oy + y, Math.round(ox + 12 + half), oy + y); }
  },
  rainSmall(g, ox, oy) { cloudShape(g, ox, oy, -3); for (const x of [8, 12, 16]) g.line(ox + x, oy + 18, ox + x - 2, oy + 22, 2); },
  windSmall(g, ox, oy) {
    g.line(ox + 2, oy + 8, ox + 15, oy + 8, 2); g.line(ox + 15, oy + 8, ox + 18, oy + 6, 2); g.line(ox + 18, oy + 6, ox + 17, oy + 3, 2); g.line(ox + 17, oy + 3, ox + 14, oy + 4, 1);
    g.line(ox + 2, oy + 13, ox + 20, oy + 13, 2);
    g.line(ox + 2, oy + 18, ox + 13, oy + 18, 2); g.line(ox + 13, oy + 18, ox + 16, oy + 20, 2); g.line(ox + 16, oy + 20, ox + 15, oy + 23, 2); g.line(ox + 15, oy + 23, ox + 12, oy + 22, 1);
  },
};

/* ---------- source files: every picture is written as a PNG; the firmware's packer converts them ---------- */
const files = new Map();   // relative path -> canvas
const addImage = (name, g) => files.set('images/' + name + '.png', g);
const addAnimation = (name, frames, draw) => { for (let f = 0; f < frames; f++) files.set('anim/' + name + '/' + String(f).padStart(3, '0') + '.png', draw(f)); };

/* ---------- weather: one 48x48 layer, 16 frames per weather at 4 fps; wx.wi picks the group ----------
 * Group 0 is also what shows before the first fetch, so it is the plain cloud.
 * [group, wi values, glyph, drift]: drifting icons sway 1px left and right once per 4 s. */
const GROUP = 16, FPS = 4;
const weather = [
  [0, [2, 6], 'cloud', true], [1, [0], 'sun', true], [2, [3], 'rain'], [3, [4], 'storm'], [4, [5], 'snow'], [5, [7], 'partly', true],
];
addAnimation('wx', weather.length * GROUP, i => {
  const [, , glyph, drift] = weather[Math.floor(i / GROUP)], f = i % GROUP;
  const g = canvas(24, 24); glyphs[glyph](g, f, GROUP);
  return drift ? shift(scale2(g), Math.round(Math.sin(f / GROUP * 2 * Math.PI))) : scale2(g);
});

/* ---------- moon: 8 phases x 2 frames (two stars that twinkle in turn), picked by the device's moon age ----------
 * 0 new, 1 waxing crescent, 2 first quarter, 3 waxing gibbous, 4 full, 5 waning gibbous, 6 last quarter, 7 waning crescent.
 * The shadow edge is an ellipse, x = cos(2*pi*phase) * the disc's half-width, lit on the right while waxing. */
const MOONS = 8;
addAnimation('moon', MOONS * 2, i => {
  const k = i >> 1, f = i & 1;
  const g = canvas(48, 48), cx = 23.5, cy = 24.5, r = 16, phase = k / MOONS, c = Math.cos(phase * 2 * Math.PI);
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
    const u = (x - cx) / r, v = (y - cy) / r;
    if (u * u + v * v > 1) continue;
    const half = Math.sqrt(1 - v * v), lit = phase <= 0.5 ? u > c * half : u < -c * half;
    // A soft rim on the lit side and a faint earthshine on the dark side, so even a new moon has a shape.
    const rim = u * u + v * v > 0.86;
    g.color(lit ? (rim ? '#C9D0E6' : '#E8ECF7') : rim ? '#3A4566' : '#232B44'); g.set(x, y);
  }
  for (const [mx, my, mr] of [[18, 18, 3], [28, 29, 4], [17, 31, 2], [30, 17, 2], [24, 36, 2]]) for (let y = -mr; y <= mr; y++) for (let x = -mr; x <= mr; x++) {
    if (x * x + y * y > mr * mr) continue;
    const px = mx + x, py = my + y, j = (py * 48 + px) * 4;
    if (g.px[j + 3] && g.px[j] > 200) { g.color('#C3CADC'); g.set(px, py); }
  }
  const star = (x, y, on) => { g.color(on ? '#FFFFFF' : '#5A6A8A'); g.set(x, y); g.set(x + 1, y); g.set(x, y + 1); g.set(x + 1, y + 1); if (on) { g.rect(x - 2, y, x - 1, y + 1); g.rect(x + 2, y, x + 3, y + 1); g.rect(x, y - 2, x + 1, y - 1); g.rect(x, y + 2, x + 1, y + 3); } };
  star(42, 6, f === 0); star(4, 40, f === 1);
  return g;
});
// time.moon is the moon's age in whole days (0-29); each phase is centred on its day, 29.53 / 8 = 3.7 days apart.
const MOON_STOPS = [[0, 0], [2, 1], [6, 2], [9, 3], [13, 4], [17, 5], [20, 6], [24, 7], [28, 0]];

// Partly cloudy at night: a cloud in night tones drifts in front of the moon (pve.nc = 1).
addAnimation('night-cloud', 8, f => {
  const g = canvas(24, 24); cloud(g, -2, 0, 6, '#AEB8CC', '#6A7590');
  return shift(scale2(g), Math.round(Math.sin(f / 8 * 2 * Math.PI)));
});

// Indoor humidity: a house with a droplet inside, on black so it covers the outdoor droplet baked in the background.
const humIn = canvas(24, 24).color('#000000'); humIn.rect(0, 0, 23, 23);
humIn.color('#FF9966');
humIn.line(1, 11, 12, 1, 2); humIn.line(12, 1, 23, 11, 2);
humIn.rect(4, 10, 5, 22); humIn.rect(19, 10, 20, 22); humIn.rect(4, 21, 20, 22);
humIn.color('#8AB4F8'); humIn.disc(12, 16, 3);
for (let y = 9; y <= 15; y++) { const half = (y - 9) * 3 / 7; humIn.rect(Math.round(12 - half), y, Math.round(12 + half), y); }
addImage('hum-in', humIn);
const baseFiles = new Map(files);

/* ---------- manifest helpers ---------- */
const text = (id, x, y, value, size, color, extra = {}) => ({ id, type: 'text', x, y, value, size, color, ...extra });
const image = (id, x, y, name, extra = {}) => ({ id, type: 'image', x, y, source: 'images/' + name + '.png', ...extra });
const anim = (id, x, y, size, frames, fps, extra = {}) => ({ id, type: 'animation', x, y, source: 'anim/' + id, width: size, height: size, frames, fps, loop: true, ...extra });
const degree = (id, x, y, radius, stroke, strokeWidth, bind) => ({ id, type: 'shape', shape: 'circle', x, y, radius, stroke, strokeWidth, ...(bind && { bind }) });
const stops = (source, ...pairs) => ({ source, stops: pairs.map(([at, value]) => ({ at, value })) });
// Outdoor humidity for seconds 0-14 of every 30, indoor for 15-29 (outdoor also before the clock is set).
const turn = half => [{ source: 'time.second', every: 30, in: [half ? [15, 29] : [0, 14]], missing: !half }];

const TEMP_STOPS = [[-50, '#8AB4F8'], [10, '#A8D8D8'], [18, '#FFCC00'], [28, '#FF9966'], [33, '#FF5555']];
const RAM_STOPS = [[0, '#00FF88'], [91, '#FF5555']], NAS_STOPS = [[0, '#8AB4F8'], [81, '#FFCC00'], [91, '#FF5555']], CPU_STOPS = [[0, '#FFFFFF'], [76, '#FF5555']];
const VERSION = '2.0.0';
const scenes = { stills: [], clips: [] };

for (const STYLE of ['segmented', 'smooth']) {
const NAME = STYLE === 'segmented' ? 'ha-dashboard' : 'ha-dashboard-smooth';
files.clear(); for (const [k, v] of baseFiles) files.set(k, v);
/* ---------- full-screen background: everything that never changes ---------- */
const BAR_X = 74, BAR_W = 90, SEG = 6, SEGS = 15, RAM_Y = 192, NAS_Y = 214, BAR_H = 12, UNLIT = '#262626';
const RAM_RAMP = [[0, '#00FF88'], [0.6, '#7CFF4D'], [0.82, '#FFCC00'], [1, '#FF5555']];
const NAS_RAMP = [[0, '#4DA6FF'], [0.6, '#8AB4F8'], [0.82, '#FFCC00'], [1, '#FF5555']];
const bg = canvas(240, 240);
for (let y = 0; y < 240; y++) { bg.color(y < 66 ? mix('#122544', '#000000', y / 66) : '#000000'); bg.rect(0, y, 239, y); }
for (const y of [70, 158]) for (let x = 10; x <= 230; x++) { bg.color(mix('#000000', '#4A6A9A', Math.max(0, 1 - Math.abs(x - 120) / 110) ** 0.7)); bg.set(x, y); }
for (let y = 162; y <= 183; y++) for (let x = 20; x <= 219; x++) {
  const cx = x < 26 ? 26 : x > 213 ? 213 : x, cy = y < 168 ? 168 : y > 177 ? 177 : y;
  if ((x - cx) ** 2 + (y - cy) ** 2 > 36) continue;
  bg.color(y === 162 || (y < 165 && (x - cx) ** 2 + (y - cy) ** 2 > 16) ? '#4A7AB5' : mix('#2E5A8F', '#132A47', (y - 162) / 21)); bg.set(x, y);
}
bg.color('#FF9966'); glyphs.home(bg, 162, 79);
bg.color('#8AB4F8'); glyphs.humidity(bg, 8, 128);
bg.color('#8AB4F8'); glyphs.rainSmall(bg, 90, 128);
bg.color('#FFFFFF'); glyphs.windSmall(bg, 168, 128);
const bakedRing = (cx, cy, r, sw, color) => { bg.color(color); for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) { const d = x * x + y * y; if (d <= r * r && d > Math.max(0, r - sw) ** 2) bg.set(cx + x, cy + y); } };
bakedRing(224, 85, 3, 2, '#FF9966');
bakedRing(210, 169, 3, 1, '#FFFFFF');
for (const [y, rampStops] of [[RAM_Y, RAM_RAMP], [NAS_Y, NAS_RAMP]]) {
  if (STYLE === 'segmented') for (let i = 0; i < SEGS; i++) {
    const c = ramp(rampStops, (i + 0.5) / SEGS), x = BAR_X + i * SEG;
    bg.color(c); bg.rect(x, y, x + SEG - 2, y + BAR_H - 1);
    bg.color(mix(c, '#FFFFFF', 0.45)); bg.rect(x, y, x + SEG - 2, y + 1);
    bg.color(mix(c, '#000000', 0.35)); bg.rect(x, y + BAR_H - 2, x + SEG - 2, y + BAR_H - 1);
  }
  else for (let i = 0; i < BAR_W; i++) for (let row = 0; row < BAR_H; row++) {
    const c = ramp(rampStops, i / (BAR_W - 1)), t = row / (BAR_H - 1);
    bg.color(t < 0.35 ? mix(c, '#FFFFFF', 0.35 * (1 - t / 0.35)) : mix(c, '#000000', 0.3 * Math.max(0, (t - 0.6) / 0.4))); bg.set(BAR_X + i, y + row);
  }
}
// The static labels go through the studio's device-font renderer, so they use the device font exactly.
const raw = new Map([['images/bg-raw.png.sti', C.fromRGBA(240, 240, bg.px)]]);
const labels = (id, x, y, value, color) => ({ id, type: 'text', x, y, value, size: 16, color });
const bgTheme = {
  spec: 1, theme: { id: 'bg', name: 'bg', author: 'x', version: '1' }, display: { width: 240, height: 240, background: '#000000' },
  layers: [{ id: 'raw', type: 'image', x: 0, y: 0, source: 'images/bg-raw.png' }, labels('pve', 28, 166, 'Proxmox', '#FFFFFF'), labels('ram', 20, 190, 'RAM', '#C8D2DC'), labels('nas', 20, 212, 'NAS', '#C8D2DC')],
};
addImage('bg', { w: 240, h: 240, px: C.render(bgTheme, raw, null) });
// Drawn over the masks: segmented bars get their gap columns back, smooth bars get rounded ends.
const overlay = canvas(BAR_W, NAS_Y - RAM_Y + BAR_H).color('#000000'), R = BAR_H / 2;
for (const y of [0, NAS_Y - RAM_Y]) {
  if (STYLE === 'segmented') for (let i = 1; i <= SEGS; i++) overlay.rect(i * SEG - 1, y, i * SEG - 1, y + BAR_H - 1);
  else for (let row = 0; row < BAR_H; row++) for (let i = 0; i < BAR_W; i++) {
    const cx = Math.min(Math.max(i + 0.5, R), BAR_W - R), cy = row + 0.5 - R;
    if ((i + 0.5 - cx) ** 2 + cy ** 2 > R * R) overlay.set(i, y + row);
  }
}
addImage('bar-' + STYLE, overlay);

const barMask = (id, y, source) => ({
  id, type: 'shape', shape: 'rectangle', x: BAR_X, y, width: BAR_W, height: BAR_H, fill: UNLIT,
  bind: { x: { source, input: [0, 100], output: [BAR_X, BAR_X + BAR_W] }, width: { source, input: [0, 100], output: [BAR_W, 0] } },
});
const theme = url => ({
  spec: 2,
  theme: { id: NAME, name: STYLE === 'segmented' ? 'HA Dashboard' : 'HA Dashboard Smooth', author: 'idokimhi', version: VERSION },
  display: { width: 240, height: 240, background: '#000000' },
  data: [
    { id: 'wx', url, interval: 30, fields: ['t', 'h', 'c', 'hu', 'hin', 'pp', 'w', 'wi'].map(id => ({ id, path: 'wx.' + id })) },
    { id: 'pve', url, interval: 30, fields: [...['cpu', 'ram', 'nas', 'tl'].map(id => ({ id, path: 'pve.' + id })), ...['pph', 'nc'].map(id => ({ id, path: 'wx.' + id }))] },
  ],
  layers: [
    image('bg', 0, 0, 'bg'),
    text('time', 24, 4, '{HH}:{MM}', 40, '#FFFFFF'),
    text('seconds', 181, 18, '{SS}', 24, '#8AB4F8'),
    text('date', 120, 48, '{WD} {DD} {MON}', 16, '#8AB4F8', { anchor: 'top-center' }),
    // The weather picture: wx.wi picks the group, which then plays. Hidden at night (wi 1), when the moon shows.
    anim('wx', 14, 76, 48, weather.length * GROUP, FPS, {
      bind: { frame: { source: 'wx.wi', group: GROUP, stops: weather.flatMap(([grp, wis]) => wis.map(at => ({ at, frame: grp }))).sort((a, b) => a.at - b.at) } },
      show: [{ source: 'wx.wi', in: [[null, 0.5], [1.5, null]], missing: true }],
    }),
    // Night (wi 1): the real moon phase, from the device's own clock.
    anim('moon', 14, 76, 48, MOONS * 2, 1, {
      bind: { frame: { source: 'time.moon', group: 2, stops: MOON_STOPS.map(([at, frame]) => ({ at, frame })) } },
      show: [{ source: 'wx.wi', in: [[1, 1]] }],
    }),
    anim('night-cloud', 14, 76, 48, 8, 2, { show: [{ source: 'pve.nc', in: [[1, 1]] }] }),
    text('temp', 70, 78, '{wx.t}', 24, '#FFCC00', { bind: { color: stops('wx.t', ...TEMP_STOPS) } }),
    // The font has no degree sign: a ring placed after the last digit (pve.tl = number of characters).
    degree('temp-deg', 110, 83, 4, '#FFCC00', 2, { x: { source: 'pve.tl', input: [1, 3], output: [92, 128] }, stroke: stops('wx.t', ...TEMP_STOPS) }),
    text('home', 190, 82, '{wx.h}', 20, '#FF9966'),
    text('cond', 70, 106, '{wx.c}', 16, '#FFFFFF'),
    text('hum', 36, 132, '{wx.hu}', 16, '#8AB4F8', { show: turn(0) }),
    image('hum-in-icon', 8, 128, 'hum-in', { show: turn(1) }),
    text('hum-in', 36, 132, '{wx.hin}%', 16, '#FF9966', { show: turn(1) }),
    text('pp', 118, 132, '{wx.pp}', 16, '#8AB4F8', { bind: { color: stops('pve.pph', [0, '#8AB4F8'], [1, '#4DA6FF']) } }),
    text('wind', 196, 132, '{wx.w}', 16, '#FFFFFF'),
    text('cpu', 206, 166, 'CPU {pve.cpu}', 16, '#FFFFFF', { anchor: 'top-right', bind: { color: stops('pve.cpu', ...CPU_STOPS) } }),
    barMask('ram-mask', RAM_Y, 'pve.ram'),
    barMask('nas-mask', NAS_Y, 'pve.nas'),
    image('bar-' + STYLE, BAR_X, RAM_Y, 'bar-' + STYLE),
    text('ram', 220, 190, '{pve.ram}%', 16, '#00FF88', { anchor: 'top-right', bind: { color: stops('pve.ram', ...RAM_STOPS) } }),
    text('nas', 220, 212, '{pve.nas}%', 16, '#8AB4F8', { anchor: 'top-right', bind: { color: stops('pve.nas', ...NAS_STOPS) } }),
  ],
});

// Writes one source folder: theme.json plus every PNG.
const writeSource = async (dir, url) => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(new URL('theme.json', dir), JSON.stringify(theme(url), null, 1));
  for (const [path, g] of files) {
    mkdirSync(new URL(path.slice(0, path.lastIndexOf('/') + 1), dir), { recursive: true });
    writeFileSync(new URL(path, dir), await S.encodePNG(g.w, g.h, g.px));
  }
};
await writeSource(new URL('src-' + STYLE + '/', OUT), DATA_URL);
if (PERSONAL_URL) await writeSource(new URL('../personal/src-' + STYLE + '/', OUT), PERSONAL_URL);
console.log(NAME + ':', theme(DATA_URL).layers.length, 'layers,', files.size, 'pictures');

/* ---------- preview scenes, rendered by pack.py with the firmware's own renderer ---------- */
const pre = STYLE === 'segmented' ? 'preview' : 'preview-smooth';
const day = { 'wx.t': 20, 'wx.h': 25, 'wx.c': 'Sunny', 'wx.hu': '77%', 'wx.hin': 52, 'wx.pp': '0%', 'wx.w': 8, 'wx.wi': 0, 'pve.cpu': 43, 'pve.ram': 86, 'pve.nas': 40, 'pve.tl': 2, 'pve.pph': 0, 'pve.nc': 0 };
scenes.stills.push(
  { style: STYLE, file: pre + '.png', time: '2026-10-14T21:37:07', data: day },
  { style: STYLE, file: pre + '-indoor.png', time: '2026-10-14T21:37:22', data: day },
  { style: STYLE, file: pre + '-partly.png', time: '2026-10-14T13:05:02', data: { ...day, 'wx.t': 31, 'wx.h': 26, 'wx.c': 'Partly cloudy', 'wx.hu': '45%', 'wx.pp': '10%', 'wx.w': 14, 'wx.wi': 7, 'pve.cpu': 52, 'pve.ram': 47, 'pve.nas': 63 } },
  { style: STYLE, file: pre + '-alert.png', time: '2026-10-14T16:20:44', data: { ...day, 'wx.t': 7, 'wx.h': 19, 'wx.c': 'Storm', 'wx.hu': '88%', 'wx.pp': '80%', 'wx.w': 31, 'wx.wi': 4, 'pve.cpu': 81, 'pve.ram': 93, 'pve.nas': 95, 'pve.tl': 1, 'pve.pph': 1 } },
  // A clear night on 2026-10-22: the moon is a waxing gibbous.
  { style: STYLE, file: pre + '-night.png', time: '2026-10-22T23:05:12', data: { ...day, 'wx.t': 17, 'wx.h': 24, 'wx.c': 'Clear', 'wx.hu': '71%', 'wx.w': 6, 'wx.wi': 1, 'pve.ram': 78 } },
  { style: STYLE, file: pre + '-night-clouds.png', time: '2026-10-22T23:05:12', data: { ...day, 'wx.t': 16, 'wx.h': 24, 'wx.c': 'Partly cloudy', 'wx.hu': '74%', 'wx.pp': '5%', 'wx.w': 9, 'wx.wi': 1, 'pve.ram': 78, 'pve.nc': 1 } },
);
// README animations (docs/*.gif). The first one crosses second 15, so the humidity turns from outdoor to indoor.
const [still] = scenes.stills.slice(-6);
if (STYLE === 'segmented') scenes.clips.push(
  { style: STYLE, name: 'dashboard', time: '2026-10-14T21:37:10', seconds: 8, data: still.data },
  { style: STYLE, name: 'dashboard-partly', time: '2026-10-14T13:05:02', seconds: 6, data: scenes.stills.at(-4).data },
  { style: STYLE, name: 'dashboard-night', time: '2026-10-22T23:05:02', seconds: 6, data: scenes.stills.at(-1).data },
);
else scenes.clips.push({ style: STYLE, name: 'dashboard-smooth-storm', time: '2026-10-14T16:20:40', seconds: 6, data: scenes.stills.at(-3).data });
}
writeFileSync(new URL('previews.json', OUT), JSON.stringify(scenes, null, 1));

// Every frame of the weather layer (one row per weather) and the eight moon phases, to check the animations.
const sheet = (name, rows, cols, size) => {
  const out = canvas(cols * (size + 4), rows * (size + 4)).color('#000000'); out.rect(0, 0, out.w - 1, out.h - 1);
  for (let i = 0; i < rows * cols; i++) {
    const g = baseFiles.get('anim/' + name + '/' + String(i).padStart(3, '0') + '.png'), ox = (i % cols) * (size + 4) + 2, oy = Math.floor(i / cols) * (size + 4) + 2;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (g.px[(y * size + x) * 4 + 3]) out.px.set(g.px.subarray((y * size + x) * 4, (y * size + x) * 4 + 4), ((oy + y) * out.w + ox + x) * 4);
  }
  return out;
};
const frames = sheet('wx', weather.length, GROUP, 48), moons = sheet('moon', 2, MOONS, 48);
writeFileSync(new URL('frames.png', OUT), await S.encodePNG(frames.w, frames.h, frames.px));
writeFileSync(new URL('moons.png', OUT), await S.encodePNG(moons.w, moons.h, moons.px));
await vite.close();
