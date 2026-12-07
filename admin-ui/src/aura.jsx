import { useRef } from 'react';
import { ORB_MODES, useAnimatedCanvas } from './hud.jsx';

/**
 * The app's default look: the particle sphere (OrbView.kt, Style.SPHERE) and the voice wave under it (WaveRenderer.kt).
 * Same maths, same colours per state. The app measures the real sound; in a text chat there is none, so while Praxon is
 * answering the intensity follows a syllable-like rhythm and it is still otherwise.
 */
const TAU = Math.PI * 2;
const rgba = (hex, a) => `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',')},${Math.max(0, Math.min(1, a))})`;
const channel = (hex, i) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
const mix = (a, b, k) => `#${[0, 1, 2].map((i) => Math.round(channel(a, i) + (channel(b, i) - channel(a, i)) * k).toString(16).padStart(2, '0')).join('')}`;
const reduced = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

/** Intensity 0..1 of the (simulated) voice: only while speaking, like the app, which reads sound only when listening or speaking. */
const voice = (mode, t) => (mode === 'speaking' ? Math.min(1, Math.max(0, 0.45 + 0.2 * Math.sin(t * 2.1) + 0.1 * Math.sin(t * 3.7 + 2))) : 0);

/**
 * While Praxon speaks its colour drifts slowly through a few soft tones (ivory, amber, sage, lilac) and eases back to the
 * resting colour when it stops. Sphere and wave read the same clock, so they always share the tone.
 */
const SPEAK_TINTS = ['#f3f0e8', '#d9b273', '#8fc4bd', '#a99bd6'];
const speakTint = (t) => {
  const p = (t / 4) % SPEAK_TINTS.length;
  const i = Math.floor(p);
  const f = p - i;
  return mix(SPEAK_TINTS[i], SPEAK_TINTS[(i + 1) % SPEAK_TINTS.length], f * f * (3 - 2 * f));
};
const tinted = (m, st, mode, t) => {
  st.speak += ((mode === 'speaking' ? 1 : 0) - st.speak) * (st.snap ? 1 : 0.04);
  if (st.speak < 0.01) return m;
  const core = mix(m.core, speakTint(t), st.speak);
  return { ...m, core, glow: mix(m.glow, mix(core, '#000000', 0.7), st.speak) };
};

/** The real sound when the page has it (microphone or the answer's audio, passed as `level`); otherwise the simulated one. */
const heard = (st, mode, t) => {
  const real = st.read?.();
  return typeof real === 'number' ? real : voice(mode, t);
};

// ---------- Particle sphere ----------
const POINTS = 280;
const sphere = (() => {
  const x = new Float32Array(POINTS);
  const y = new Float32Array(POINTS);
  const z = new Float32Array(POINTS);
  const seed = new Float32Array(POINTS);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < POINTS; i++) {
    const yy = 1 - (2 * (i + 0.5)) / POINTS;
    const ring = Math.sqrt(1 - yy * yy);
    const a = i * golden;
    x[i] = ring * Math.cos(a);
    y[i] = yy;
    z[i] = ring * Math.sin(a);
    seed[i] = (((i * 7919) % 1000) / 1000) * TAU;
  }
  const links = new Int16Array(POINTS * 2); // each particle joins its two nearest ones: the mesh of the sphere
  for (let i = 0; i < POINTS; i++) {
    let b1 = -1;
    let b2 = -1;
    let d1 = Infinity;
    let d2 = Infinity;
    for (let j = 0; j < POINTS; j++) {
      if (j === i) continue;
      const d = (x[i] - x[j]) ** 2 + (y[i] - y[j]) ** 2 + (z[i] - z[j]) ** 2;
      if (d < d1) [d2, b2, d1, b1] = [d1, b1, d, j];
      else if (d < d2) [d2, b2] = [d, j];
    }
    links[i * 2] = b1;
    links[i * 2 + 1] = b2;
  }
  return { x, y, z, seed, links };
})();

function drawSphere(ctx, w, h, t, base0, st, mode) {
  const m = tinted(base0, st, mode, t);
  const dt = Math.min(0.1, Math.max(0, t - st.last));
  st.last = t;
  const phase = (t % 12) / 12;
  const tau = (n) => phase * n * TAU;
  st.energy += (m.energy - st.energy) * (st.snap ? 1 : 0.08);
  const target = heard(st, mode, t);
  st.level += (target - st.level) * (st.snap ? 1 : target > st.level ? 0.1 : 0.04); // slow attack and release: no flicker
  const lv = st.level * 0.6; // the sphere only hints at the voice; the wave carries the detail
  const e = Math.max(st.energy, lv);
  st.yaw = (st.yaw + dt * (0.25 + (mode === 'thinking' ? 1.1 : 0) + 0.4 * lv)) % TAU;
  const dp = Math.max(0.45, Math.min(w, h) / 250); // the app draws it in a 250 dp box; in the side menu it stays visible at 24 px
  const cx = w / 2;
  const cy = h / 2;
  const r = (Math.min(w, h) / 2) * 0.92;

  const haloR = r * (0.95 + 0.05 * lv);
  const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, haloR);
  halo.addColorStop(0.15, rgba(m.glow, 0.4 + 0.3 * e));
  halo.addColorStop(0.6, rgba(m.glow, 0.1));
  halo.addColorStop(1, rgba(m.glow, 0));
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, haloR, 0, TAU);
  ctx.fill();

  const tilt = 0.4 + 0.08 * Math.sin(tau(1));
  const cyw = Math.cos(st.yaw);
  const syw = Math.sin(st.yaw);
  const ct = Math.cos(tilt);
  const stt = Math.sin(tilt);
  const base = r * 0.6 * (1 + 0.04 * lv);
  const bright = mix(m.core, '#ffffff', 0.55);
  const { x, y, z, seed, links } = sphere;
  const px = st.px;
  const py = st.py;
  const pd = st.pd;
  for (let i = 0; i < POINTS; i++) {
    const spike = lv * 0.22 * (0.5 + 0.5 * Math.sin(seed[i] * 5 + tau(4)));
    const swell = e * 0.07 * Math.sin(5 * seed[i] + tau(6) + y[i] * 6);
    const k = 1 + swell + spike;
    const x0 = x[i] * k;
    const y0 = y[i] * k;
    const z0 = z[i] * k;
    const x1 = x0 * cyw + z0 * syw;
    const z1 = -x0 * syw + z0 * cyw;
    const y2 = y0 * ct - z1 * stt;
    const z2 = y0 * stt + z1 * ct;
    px[i] = cx + x1 * base;
    py[i] = cy + y2 * base;
    pd[i] = (z2 / k + 1) / 2;
  }

  ctx.strokeStyle = rgba(m.core, 0.14 + 0.22 * e);
  ctx.lineWidth = 0.8 * dp;
  ctx.beginPath();
  for (let i = 0; i < POINTS; i++) {
    for (let l = 0; l < 2; l++) {
      const j = links[i * 2 + l];
      if (j < 0 || pd[i] < 0.38 || pd[j] < 0.38) continue;
      ctx.moveTo(px[i], py[i]);
      ctx.lineTo(px[j], py[j]);
    }
  }
  ctx.stroke();

  for (let i = 0; i < POINTS; i++) {
    const d = pd[i];
    const hot = seed[i] < 0.6;
    ctx.fillStyle = rgba(hot ? bright : mix(m.glow, m.core, 0.4 + 0.6 * d), 0.12 + 0.85 * d);
    ctx.beginPath();
    ctx.arc(px[i], py[i], (0.7 + 2.3 * d + (hot ? 0.8 : 0) * lv) * dp, 0, TAU);
    ctx.fill();
  }

  const core = base * (0.32 + 0.12 * lv);
  const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, core * 2);
  glow.addColorStop(0, rgba('#ffffff', 0.5 + 0.12 * lv));
  glow.addColorStop(0.45, rgba(m.core, 0.35 + 0.3 * e));
  glow.addColorStop(1, rgba(m.core, 0));
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, core * 2, 0, TAU);
  ctx.fill();
}

/** The particle sphere. `mode` is a key of ORB_MODES (offline, idle, wake, listening, thinking, speaking, paused, alert). */
export function Sphere({ mode = 'idle', className = '', label, level, maxFps = 0, still = false }) {
  const state = useRef({ energy: 0, level: 0, speak: 0, yaw: 0, last: 0, snap: false, px: new Float32Array(POINTS), py: new Float32Array(POINTS), pd: new Float32Array(POINTS) });
  state.current.snap = reduced() || still; // a still sphere jumps straight to the state it shows
  state.current.read = level;
  const ref = useAnimatedCanvas((ctx, w, h, t) => drawSphere(ctx, w, h, t, ORB_MODES[mode] ?? ORB_MODES.idle, state.current, mode), [mode], { maxFps, paused: still });
  return <canvas ref={ref} className={className} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;
}

// ---------- Voice wave ----------
const HISTORY = 64;
const PUSH_MS = 45;
const TONES = [null, ['#c9a66b', 0.45], ['#8fa3b0', 0.5]];
const AMPLITUDE = { speaking: 0.22, listening: 0.1, thinking: 0.12 };

function drawWave(ctx, w, h, t, base0, st, mode) {
  const m = tinted(base0, st, mode, t);
  st.energy += (m.energy - st.energy) * (st.snap ? 1 : 0.08);
  const target = heard(st, mode, t);
  st.level += (target - st.level) * (st.snap ? 1 : target > st.level ? 0.55 : 0.12);
  const level = st.level;
  const now = t * 1000;
  let steps = Math.min(8, Math.floor((now - st.lastPush) / PUSH_MS));
  if (steps > 0) {
    st.lastPush += steps * PUSH_MS;
    while (steps-- > 0) {
      st.history.copyWithin(1, 0, HISTORY - 1);
      st.history[0] = level;
    }
  }
  const phase = (t % 8) / 8; // the wave repeats every 8 s
  const tau = (n) => phase * n * TAU;
  const bottom = h - 2;
  const ref = Math.min(h, 96);
  const drive = Math.min(1, Math.max(0, 0.1 * st.energy + 0.9 * level));

  if (mode === 'speaking') {
    const bars = Math.max(16, Math.floor(w / 7));
    const step = w / bars;
    const half = (bars - 1) / 2;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1.5, step * 0.3);
    const maxBar = 0.2 * ref;
    for (let i = 0; i < bars; i++) {
      const d = Math.abs(i - half) / half;
      const v = st.history[Math.min(HISTORY - 1, Math.round(d * (HISTORY - 1)))] ** 1.4;
      const fade = 1 - d * d;
      const bh = 1.5 + maxBar * v * fade;
      ctx.strokeStyle = rgba(m.core, 0.18 + 0.55 * v * fade);
      const x = step * (i + 0.5);
      ctx.beginPath();
      ctx.moveTo(x, bottom);
      ctx.lineTo(x, bottom - bh);
      ctx.stroke();
    }
  }

  const maxAmp = ref * (AMPLITUDE[mode] ?? 0.12);
  const steady = mode === 'listening';
  const amp = maxAmp * (steady ? 0.85 + 0.15 * drive : 0.07 + 0.93 * drive);
  const layers = 3;
  for (let k = layers - 1; k >= 0; k--) {
    const f = 1.8 + k;
    const dir = k % 2 === 0 ? 1 : -1;
    const speed = 2 + 2 * k;
    const a = amp * (0.45 + (0.55 * (layers - k)) / layers);
    const base = bottom - h * 0.02 - k * h * 0.006;
    const c = TONES[k] ? mix(m.core, TONES[k][0], TONES[k][1]) : m.core;
    const bright = mix(c, '#ffffff', 0.5);
    const dx = Math.max(3, w / 140);
    ctx.save();
    // Fill under the crest, fading down.
    const fill = ctx.createLinearGradient(0, base - a * 1.2, 0, h);
    fill.addColorStop(0, rgba(c, 0.3 - 0.07 * k));
    fill.addColorStop(0.55, rgba(m.glow, 0.1));
    fill.addColorStop(1, rgba(m.glow, 0));
    const outline = new Path2D();
    for (let x = 0, first = true; x <= w + dx; x += dx) {
      const u = Math.min(x / w, 1);
      const env = 0.25 + 0.75 * Math.sin(Math.PI * u) ** 2;
      const y = base - a * env * (0.5 + 0.5 * Math.sin(TAU * f * u + dir * tau(speed))) - a * 0.25 * env * Math.sin(TAU * f * 2.3 * u - dir * tau(speed + 1));
      if (first) {
        outline.moveTo(x, y);
        first = false;
      } else outline.lineTo(x, y);
    }
    const area = new Path2D(outline);
    area.lineTo(w + dx, h);
    area.lineTo(0, h);
    area.closePath();
    ctx.fillStyle = fill;
    ctx.fill(area);
    const line = ctx.createLinearGradient(0, 0, w, 0);
    line.addColorStop(0, rgba(m.glow, 0));
    line.addColorStop(0.25, rgba(c, 0.95 - 0.2 * k));
    line.addColorStop(0.5, rgba(bright, 1 - 0.2 * k));
    line.addColorStop(0.75, rgba(c, 0.95 - 0.2 * k));
    line.addColorStop(1, rgba(m.glow, 0));
    ctx.strokeStyle = line;
    ctx.lineWidth = 2.4 - 0.5 * k;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke(outline);
    ctx.restore();
  }

  // The ends fade out (DST_IN mask).
  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  const mask = ctx.createLinearGradient(0, 0, w, 0);
  mask.addColorStop(0, 'rgba(0,0,0,0)');
  mask.addColorStop(0.14, '#000');
  mask.addColorStop(0.86, '#000');
  mask.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

/** The voice wave, full width, hugging the bottom edge. Same states as the sphere. */
export function Wave({ mode = 'idle', className = '', label, level }) {
  const state = useRef({ energy: 0, level: 0, speak: 0, lastPush: 0, snap: false, history: new Float32Array(HISTORY) });
  state.current.snap = reduced();
  state.current.read = level;
  const ref = useAnimatedCanvas((ctx, w, h, t) => drawWave(ctx, w, h, t, ORB_MODES[mode] ?? ORB_MODES.idle, state.current, mode), [mode]);
  return <canvas ref={ref} className={className} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;
}
