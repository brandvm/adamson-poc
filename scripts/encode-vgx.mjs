// Cuts the VGx animation into the files the home preloader study needs:
//
//   intro.mp4          23s → 34s with the speed ramp baked in, 1080p at 60fps. Plays once, forwards.
//   intro-mobile.mp4   the same at 720p
//   scrub.mp4          34s → just before the white screen, 1080p, a keyframe every few frames so scrolling can seek it
//   scrub-mobile.mp4   the same at 720p
//   poster.jpg         the frame at 34s: the last frame of the intro and the first of the scrub
//
//   node scripts/encode-vgx.mjs "/path/to/VGx Animation.mp4" [--out site/public/home/vgx] [--only intro]
//
// Needs ffmpeg. Nothing is written to disk in between: frames are piped through.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args.splice(i, 2)[1]; };
const out = resolve(flag('out', new URL('../site/public/home/vgx', import.meta.url).pathname));
const only = flag('only', '');
const src = args[0];
if (!src) { console.error('Usage: node scripts/encode-vgx.mjs <video> [--out dir] [--only intro|scrub|poster]'); process.exit(1); }
mkdirSync(out, { recursive: true });

// ── The cut ───────────────────────────────────────────────────────────────────────────────────
const FPS = 30000 / 1001;       // source frame rate
const FIRST = 690;              // frame at 23s (VGx_00691.png, counting from 0)
const LAST = 1019;              // frame at 34s
const STOP = 2823;              // last frame of the scroll: 1:34.19, two frames before the fade to white starts (2825)

// ── The ramp ──────────────────────────────────────────────────────────────────────────────────
// `ease` maps intro progress (0..1) to how far through 23s → 34s we are. It bursts in at about 4x
// and winds down to roughly half speed, so the driver settles just before the scroll takes over.
const RAMP_SECONDS = 4.8;
const TAIL = 0.2;               // 0 = stops dead at the end, 1 = constant speed (no ramp)
const ease = (u) => TAIL * u + (1 - TAIL) * (1 - (1 - u) ** 2);

const GOP = 8;                  // scrub: keyframe spacing. Lower seeks faster, higher is smaller.

const COLOR = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];
// aq-mode 3 spends more bits in the dark, where this animation lives and where banding shows
const X264 = (crf) => ['-c:v', 'libx264', '-profile:v', 'high', '-preset', 'slow', '-crf', String(crf), '-aq-mode', '3', '-pix_fmt', 'yuv420p', ...COLOR, '-movflags', '+faststart', '-an'];
const scale = (w, h) => `scale=${w}:${h}:flags=lanczos`;
const fromFrame = (n) => `select='gte(n,${n})',setpts=PTS-STARTPTS`;

const run = (a) => new Promise((ok, no) => {
  const p = spawn('ffmpeg', ['-v', 'error', '-nostdin', '-y', ...a], { stdio: ['ignore', 'inherit', 'inherit'] });
  p.on('exit', (c) => (c ? no(new Error(`ffmpeg exited ${c}`)) : ok()));
});
const report = (f) => console.log(`${f.padEnd(18)} ${(statSync(join(out, f)).size / 1e6).toFixed(2)} MB`);

async function intro(file, w, h, crf) {
  const size = (w * h * 3) / 2;       // yuv420p
  const dec = spawn('ffmpeg', ['-v', 'error', '-nostdin', '-i', src, '-map', '0:v:0', '-fps_mode', 'passthrough',
    '-vf', `${fromFrame(FIRST)},${scale(w, h)},format=yuv420p`, '-frames:v', String(LAST - FIRST + 1), '-f', 'rawvideo', '-'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const enc = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${w}x${h}`, '-r', '60',
    '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-i', '-', ...X264(crf), join(out, file)], { stdio: ['pipe', 'inherit', 'inherit'] });

  // Frames come in order and are only needed while the moving window covers them
  const frames = new Map();
  let have = 0, left = Buffer.alloc(0), done = false;
  const it = dec.stdout[Symbol.asyncIterator]();
  const need = async (i) => {
    while (have <= i && !done) {
      const r = await it.next();
      if (r.done) { done = true; break; }
      left = left.length ? Buffer.concat([left, r.value]) : r.value;
      while (left.length >= size) { frames.set(have++, Buffer.from(left.subarray(0, size))); left = left.subarray(size); }
    }
  };

  const span = LAST - FIRST, total = Math.round(RAMP_SECONDS * 60);
  const at = (k) => span * ease(Math.min(1, Math.max(0, k / (total - 1))));
  for (let k = 0; k < total; k++) {
    const pos = at(k);
    // Blend over the stretch of source this frame stands for. It smooths the uneven frame steps
    // and adds a little motion blur when it is moving fast. The last frame is left untouched, so
    // it matches the scrub's first frame exactly.
    const radius = k === total - 1 ? 1e-6 : Math.max(1, (at(k + 1) - at(k - 1)) / 2);
    const lo = Math.max(0, Math.ceil(pos - radius)), hi = Math.min(span, Math.floor(pos + radius));
    await need(hi);
    const parts = [];
    let sum = 0;
    for (let i = lo; i <= hi; i++) { const wgt = 1 - Math.abs(i - pos) / radius; if (wgt > 1e-3 && frames.has(i)) { parts.push([frames.get(i), wgt]); sum += wgt; } }
    if (!parts.length) { const i = Math.round(pos); await need(i); parts.push([frames.get(i), 1]); sum = 1; }
    let buf;
    if (parts.length === 1) buf = parts[0][0];
    else {
      const acc = new Float32Array(size).fill(0.5);
      for (const [f, wgt] of parts) { const g = wgt / sum; for (let j = 0; j < size; j++) acc[j] += f[j] * g; }
      buf = Buffer.allocUnsafe(size);
      for (let j = 0; j < size; j++) buf[j] = acc[j];
    }
    if (!enc.stdin.write(buf)) await once(enc.stdin, 'drain');
    for (const i of frames.keys()) if (i < lo - 2) frames.delete(i);
  }
  enc.stdin.end();
  await once(enc, 'exit');
  dec.kill();
  report(file);
}

async function scrub(file, w, h, crf) {
  await run(['-i', src, '-map', '0:v:0', '-vf', `${fromFrame(LAST)},${scale(w, h)},format=yuv420p`, '-r', '30000/1001', '-frames:v', String(STOP - LAST + 1),
    ...X264(crf), '-g', String(GOP), '-keyint_min', String(GOP), '-sc_threshold', '0', '-bf', '0', join(out, file)]);
  report(file);
}

if (!only || only === 'poster') {
  await run(['-i', src, '-map', '0:v:0', '-vf', `${fromFrame(LAST)},${scale(1920, 1080)}:in_color_matrix=bt709:out_color_matrix=bt601:out_range=pc,format=yuvj444p`, '-frames:v', '1', '-q:v', '3', join(out, 'poster.jpg')]);
  report('poster.jpg');
}
if (!only || only === 'intro') { await intro('intro.mp4', 1920, 1080, 20); await intro('intro-mobile.mp4', 1280, 720, 22); }
if (!only || only === 'scrub') { await scrub('scrub.mp4', 1920, 1080, 27); await scrub('scrub-mobile.mp4', 1280, 720, 28); }
console.log(`source ${((LAST - FIRST) / FPS).toFixed(2)}s → intro ${RAMP_SECONDS}s`);
