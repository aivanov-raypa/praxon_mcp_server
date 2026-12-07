import { useEffect, useRef } from 'react';

/*
 * Visual pieces of the Praxon mobile app (OrbView, RadarView, ScanBarView, TickRuleView), drawn on a canvas or with CSS.
 * They only animate while visible, and show one still frame when the person asks for reduced motion.
 */

const TAU = Math.PI * 2;
const rgba = (hex, a) => `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',')},${Math.max(0, Math.min(1, a))})`;

/** Mode colours are the app's OrbView.Mode (core, glow, energy); `fast` is its "thinking" spin. */
export const ORB_MODES = {
  offline: { core: '#55534f', glow: '#1e1e20', energy: 0 },
  idle: { core: '#9a978e', glow: '#2c2b28', energy: 0.15 },
  wake: { core: '#c4bfb0', glow: '#3a3834', energy: 0.35 },
  listening: { core: '#e8e4da', glow: '#5a574f', energy: 1 },
  thinking: { core: '#c9a66b', glow: '#4a3c22', energy: 0.45, fast: true },
  speaking: { core: '#f3f0e8', glow: '#6a665c', energy: 0.9 },
  paused: { core: '#c9a66b', glow: '#4a3c22', energy: 0.2 },
  alert: { core: '#c46a5e', glow: '#3a1f1b', energy: 0.45 },
};

/** Runs `draw(ctx, width, height, seconds)` every frame while the canvas is on screen. Without a 2D context it does nothing. */
/** `paused` draws one still frame and stops the animation loop (nothing runs until it is false again). */
export function useAnimatedCanvas(draw, deps = [], { maxFps = 0, paused = false } = {}) {
  const ref = useRef(null);
  const latest = useRef(draw);
  const still = useRef(null); // repaints the single frame of reduced motion
  const mounted = useRef(false);
  const idle = useRef(false);
  const kick = useRef(null); // restarts the loop, or repaints the still frame, after `paused` or what is drawn changed
  latest.current = draw;
  idle.current = paused;
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext?.('2d');
    if (!ctx) return undefined;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    const started = performance.now();
    let raf = 0;
    let visible = true;
    let w = 0;
    let h = 0;
    const paint = (seconds) => {
      ctx.clearRect(0, 0, w, h);
      if (w > 0 && h > 0) latest.current(ctx, w, h, seconds);
    };
    const schedule = () => {
      if (!raf && visible && !document.hidden && !reduce && !idle.current) raf = requestAnimationFrame(frame);
    };
    const gap = maxFps ? 1000 / maxFps - 2 : 0; // small, always-on canvases (the side-menu sphere) do not need 60 frames a second
    let lastPaint = -Infinity;
    function frame(now) {
      raf = 0;
      if (idle.current) return; // paused while this frame was already queued: leave the still picture as it is
      if (now - lastPaint >= gap) {
        lastPaint = now;
        paint((now - started) / 1000);
      }
      schedule();
    }
    const resize = () => {
      const box = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      w = box.width;
      h = box.height;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (reduce || idle.current) paint(3);
    };
    still.current = reduce ? () => paint(3) : null;
    kick.current = () => (idle.current ? paint(3) : schedule());
    resize();
    schedule();
    const sizeWatcher = window.ResizeObserver ? new ResizeObserver(resize) : null;
    sizeWatcher?.observe(canvas);
    const seen = window.IntersectionObserver
      ? new IntersectionObserver(([entry]) => {
          visible = entry.isIntersecting;
          schedule();
        })
      : null;
    seen?.observe(canvas);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      cancelAnimationFrame(raf);
      sizeWatcher?.disconnect();
      seen?.disconnect();
      document.removeEventListener('visibilitychange', schedule);
    };
  }, []);
  // With reduced motion nothing repaints by itself, so a change of what is drawn repaints the still frame.
  useEffect(() => {
    if (mounted.current) (still.current ?? kick.current)?.();
    mounted.current = true;
  }, deps);
  useEffect(() => {
    kick.current?.();
  }, [paused]);
  return ref;
}

function segments(ctx, cx, cy, radius, count, sweepDeg, rotDeg) {
  for (let k = 0; k < count; k++) {
    const from = ((rotDeg + (k * 360) / count) * Math.PI) / 180;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, from, from + (sweepDeg * Math.PI) / 180);
    ctx.stroke();
  }
}

const TICKS = 96;

function drawOrb(ctx, w, h, t, m, state) {
  const cx = w / 2;
  const cy = h / 2;
  const r = (Math.min(w, h) / 2) * 0.92;
  const phase = (t % 12) / 12; // repeats every 12 s, like the app
  const tau = (n) => phase * n * TAU;
  state.energy += (m.energy - state.energy) * (state.snap ? 1 : 0.08); // reduced motion: no easing, jump to the mode's energy
  const e = state.energy;
  const speedUp = m.fast ? 3 : 1;

  const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  halo.addColorStop(0.2, rgba(m.glow, 0.45 + 0.2 * e));
  halo.addColorStop(0.65, rgba(m.glow, 0.12));
  halo.addColorStop(1, rgba(m.glow, 0));
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.fill();

  // Outer ring of ticks: a radial equaliser.
  const rot = tau(1) * 0.5;
  const inner = r * 0.82;
  ctx.lineCap = 'round';
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = rgba(m.core, 0.35 + 0.5 * e);
  ctx.beginPath();
  for (let i = 0; i < TICKS; i++) {
    const a = (i / TICKS) * TAU + rot;
    const wave = (Math.sin(7 * a + tau(6)) * 0.5 + 0.5) * (Math.sin(3 * a - tau(4)) * 0.5 + 0.5);
    const len = r * (i % 8 === 0 ? 0.07 : 0.035) + r * 0.13 * e * wave;
    ctx.moveTo(cx + inner * Math.cos(a), cy + inner * Math.sin(a));
    ctx.lineTo(cx + (inner + len) * Math.cos(a), cy + (inner + len) * Math.sin(a));
  }
  ctx.stroke();

  // Segmented arcs turning in opposite directions.
  ctx.lineWidth = 3;
  ctx.strokeStyle = rgba(m.core, 0.55 + 0.4 * e);
  segments(ctx, cx, cy, r * 0.74, 3, 70, phase * 360 * speedUp);
  ctx.lineWidth = 2;
  ctx.strokeStyle = rgba(m.core, 0.35 + 0.45 * e);
  segments(ctx, cx, cy, r * 0.64, 4, 38, -phase * 360 * 2 * speedUp);

  ctx.lineWidth = 1;
  ctx.strokeStyle = rgba(m.core, 0.25);
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.55, 0, TAU);
  ctx.stroke();

  // Radar sweep.
  if (e > 0.2 && ctx.createConicGradient) {
    const sweep = ctx.createConicGradient(((phase * 360 * 2 * speedUp) * Math.PI) / 180, cx, cy);
    sweep.addColorStop(0, rgba(m.core, 0));
    sweep.addColorStop(0.7, rgba(m.core, 0));
    sweep.addColorStop(1, rgba(m.core, 0.35 * e));
    ctx.fillStyle = sweep;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.54, 0, TAU);
    ctx.fill();
  }

  // Nodes in orbit.
  ctx.fillStyle = rgba(m.core, 0.9);
  for (let i = 0; i < 4; i++) {
    const a = tau(2) * (i % 2 === 0 ? 1 : -1) + (i * Math.PI) / 2;
    const orbit = r * (0.42 + 0.03 * i);
    ctx.beginPath();
    ctx.arc(cx + orbit * Math.cos(a), cy + orbit * Math.sin(a), 2.2 + (i % 2), 0, TAU);
    ctx.fill();
  }

  // Core that breathes.
  const rc = r * 0.26 * (1 + (0.04 + 0.08 * e) * Math.sin(tau(3)));
  const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, rc * 2.4);
  glow.addColorStop(0.25, rgba(m.core, 0.55));
  glow.addColorStop(0.6, rgba(m.core, 0.12));
  glow.addColorStop(1, rgba(m.core, 0));
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, rc * 2.4, 0, TAU);
  ctx.fill();
  const ball = ctx.createRadialGradient(cx - rc * 0.25, cy - rc * 0.3, 0, cx - rc * 0.25, cy - rc * 0.3, rc * 1.2);
  ball.addColorStop(0, '#ffffff');
  ball.addColorStop(0.5, m.core);
  ball.addColorStop(1, m.glow);
  ctx.fillStyle = ball;
  ctx.beginPath();
  ctx.arc(cx, cy, rc, 0, TAU);
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  ctx.beginPath();
  ctx.arc(cx, cy, rc * 1.15, 0, TAU);
  ctx.stroke();
}

/** The app's HUD orb. `mode` is a key of ORB_MODES. */
export function Orb({ mode = 'idle', className = '', label }) {
  const state = useRef({ energy: 0, snap: false });
  state.current.snap = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  const ref = useAnimatedCanvas((ctx, w, h, t) => drawOrb(ctx, w, h, t, ORB_MODES[mode] ?? ORB_MODES.idle, state.current), [mode]);
  return <canvas ref={ref} className={className} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;
}

function drawRadar(ctx, w, h, t, blips, accent, blipColor) {
  const cx = w / 2;
  const cy = h / 2;
  const radius = Math.min(w, h) / 2 - 3;
  const angle = (t * 30) % 360;
  const pulse = 0.5 + 0.5 * Math.sin(t * 2.2);
  const core = radius * (0.17 + 0.04 * pulse);
  const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * 0.55);
  glow.addColorStop(0, rgba(accent, (70 + 60 * pulse) / 255));
  glow.addColorStop(1, rgba(accent, 0));
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 0.55, 0, TAU);
  ctx.fill();
  ctx.fillStyle = rgba(accent, 0.92);
  ctx.beginPath();
  ctx.arc(cx, cy, core * 0.45, 0, TAU);
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = rgba(accent, 0.6);
  ctx.beginPath();
  ctx.arc(cx, cy, core, 0, TAU);
  ctx.stroke();

  const radii = [0.42, 0.68, 0.94];
  const dirs = [1, -1.6, 0.7];
  ctx.lineCap = 'round';
  radii.forEach((k, i) => {
    const r = radius * k;
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(46,46,49,0.35)';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TAU);
    ctx.stroke();
    ctx.lineWidth = i === 1 ? 2 : 1.5;
    ctx.strokeStyle = rgba(accent, (120 + 40 * i) / 255);
    const base = ((angle * dirs[i] + i * 70) * Math.PI) / 180;
    ctx.beginPath();
    ctx.arc(cx, cy, r, base, base + ((62 - 8 * i) * Math.PI) / 180);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, r, base + Math.PI, base + Math.PI + ((26 + 10 * i) * Math.PI) / 180);
    ctx.stroke();
    if (i === 2) {
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#8a877f';
      ctx.beginPath();
      for (let n = 0; n < 12; n++) {
        const a = (n * 30 * Math.PI) / 180;
        ctx.moveTo(cx + Math.cos(a) * (r - 4), cy + Math.sin(a) * (r - 4));
        ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      }
      ctx.stroke();
    }
  });
  // One satellite per blip, beating with the core.
  for (let i = 0; i < blips; i++) {
    const orbit = i % 3;
    const dir = dirs[orbit] > 0 ? 1 : -1;
    const a = ((i * 137.5 + angle * 0.9 * dir * (1 + orbit * 0.35)) * Math.PI) / 180;
    const x = cx + Math.cos(a) * radius * radii[orbit];
    const y = cy + Math.sin(a) * radius * radii[orbit];
    const beat = 0.5 + 0.5 * Math.sin(t * 3 + i);
    ctx.lineWidth = 1;
    ctx.strokeStyle = rgba(blipColor, (60 + 120 * beat) / 255);
    ctx.beginPath();
    ctx.arc(x, y, 4 + 3 * beat, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = blipColor;
    ctx.beginPath();
    ctx.arc(x, y, 2.6, 0, TAU);
    ctx.fill();
  }
}

/** Orbital core of the app's Work screen: three orbits and one satellite per item to watch (here, tools switched off). */
export function Radar({ blips = 0, className = '', label }) {
  const ref = useAnimatedCanvas((ctx, w, h, t) => drawRadar(ctx, w, h, t, Math.min(12, blips), '#e8e4da', '#c9a66b'), [blips]);
  return <canvas ref={ref} className={className} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;
}

/** Thin activity bar: at rest, a short amber mark; while `active`, a beam runs along it. */
export function ScanBar({ active = false, className = '' }) {
  return (
    <div className={`relative h-1.5 overflow-hidden ${className}`} aria-hidden>
      <div className="absolute inset-x-0 top-[2.5px] h-px bg-line" />
      <div className="absolute inset-0 opacity-30" style={{ backgroundImage: 'repeating-linear-gradient(90deg, #8a877f 0 1px, transparent 1px 12px)', backgroundSize: '100% 4px', backgroundPosition: 'center', backgroundRepeat: 'no-repeat' }} />
      {active ? <div className="absolute top-[1.5px] left-0 h-[3px] w-1/3 animate-scan bg-gradient-to-r from-transparent to-warn" /> : <div className="absolute top-[1.5px] left-0 h-[3px] w-7 bg-warn/80" />}
    </div>
  );
}

/** Divider with a tick every 6 px and a long one every 30 px. */
export function TickRule({ className = '' }) {
  return <div aria-hidden className={`h-2 ${className}`} style={{ backgroundImage: 'linear-gradient(#2e2e31,#2e2e31), repeating-linear-gradient(90deg,#2e2e31 0 1px,transparent 1px 30px), repeating-linear-gradient(90deg,#2e2e31 0 1px,transparent 1px 6px)', backgroundSize: '100% 1px, 100% 7px, 100% 3px', backgroundRepeat: 'no-repeat', backgroundPosition: 'top' }} />;
}
