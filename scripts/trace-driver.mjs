// Traces the driver's outline through the end of the preloader's intro clip, so the ADAMSON wordmark
// can be cut away behind it while it turns. Run it again after changing the cut or the ramp in
// encode-vgx.mjs.
//
//   node scripts/trace-driver.mjs   → site/src/data/driver-outline.json
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const clip = new URL('../site/public/home/vgx/intro.mp4', import.meta.url).pathname;
const out = new URL('../site/src/data/driver-outline.json', import.meta.url).pathname;
const MS = 1100;        // how much of the end of the clip to trace
const EVERY = 3;        // one outline every 3 frames (60fps)
const POINTS = 44;      // points per outline; every outline needs the same number to animate
const LEVEL = 24;       // brighter than this (0–255) counts as the driver
const W = 640, H = 360;

const total = 288, first = total - 1 - Math.floor((MS / 1000) * 60 / EVERY) * EVERY;
const { stdout } = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', '-i', clip, '-vf', `select='gte(n,${first})*not(mod(n-${first},${EVERY}))',scale=${W}:${H},gblur=1.2,format=gray`, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 28 });
const count = stdout.length / (W * H);

// Convex hull (monotone chain) of the bright pixels around the middle of the frame
const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const hull = (p) => {
  p.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (q) => { const h = []; for (const x of q) { while (h.length > 1 && cross(h[h.length - 2], h[h.length - 1], x) <= 0) h.pop(); h.push(x); } h.pop(); return h; };
  return [...half(p), ...half([...p].reverse())];
};
// Where a ray from the centre leaves the hull, so each outline has the same points in the same order
const ray = (h, cx, cy, ang) => {
  const dx = Math.cos(ang), dy = Math.sin(ang);
  for (let i = 0; i < h.length; i++) {
    const [x1, y1] = h[i], [x2, y2] = h[(i + 1) % h.length], ex = x2 - x1, ey = y2 - y1, d = dx * ey - dy * ex;
    if (Math.abs(d) < 1e-9) continue;
    const t = ((x1 - cx) * ey - (y1 - cy) * ex) / d, u = ((x1 - cx) * dy - (y1 - cy) * dx) / d;
    if (t > 0 && u >= 0 && u <= 1) return [cx + dx * t, cy + dy * t];
  }
};

const outlines = [];
for (let f = 0; f < count; f++) {
  const px = [];
  for (let y = H * 0.14 | 0; y < H * 0.86; y++) for (let x = W * 0.2 | 0; x < W * 0.8; x++) if (stdout[f * W * H + y * W + x] > LEVEL) px.push([x, y], [x + 1, y + 1]);
  const h = hull(px), poly = [];
  for (let i = 0; i < POINTS; i++) { const [x, y] = ray(h, W / 2, H / 2, (i / POINTS) * Math.PI * 2); poly.push(`${((x / W) * 100).toFixed(1)}% ${((y / H) * 100).toFixed(1)}%`); }
  outlines.push(poly.join(', '));
}
writeFileSync(out, JSON.stringify({ ms: Math.round(((total - 1 - first) / 60) * 1000), outlines }, null, 1) + '\n');
console.log(`${outlines.length} outlines, ${POINTS} points each`);
