import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Sphere, Wave } from '../src/aura.jsx';
import { ORB_MODES } from '../src/hud.jsx';

/** A canvas context that accepts every call, so the drawing code runs end to end. */
function fakeContext() {
  const calls = [];
  const gradient = { addColorStop: () => {} };
  const target = { createRadialGradient: () => gradient, createLinearGradient: () => gradient };
  return {
    calls,
    ctx: new Proxy(target, {
      get: (t, key) => (key in t ? t[key] : (...args) => calls.push([key, ...args])),
      set: () => true,
    }),
  };
}
class FakePath {
  moveTo() {}
  lineTo() {}
  closePath() {}
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup() {
  const { ctx, calls } = fakeContext();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 320, height: 320 });
  vi.stubGlobal('matchMedia', () => ({ matches: true })); // reduced motion: one still frame, drawn synchronously
  vi.stubGlobal('Path2D', FakePath);
  return calls;
}

describe('the app look: particle sphere and voice wave', () => {
  it.each(Object.keys(ORB_MODES))('draws the sphere in %s mode (particles, mesh and core)', (mode) => {
    const calls = setup();
    render(<Sphere mode={mode} label="Esfera" />);
    expect(calls.filter(([name]) => name === 'arc').length).toBeGreaterThan(280); // 280 particles + halo + core
    expect(calls.some(([name]) => name === 'stroke')).toBe(true); // the mesh
  });

  it.each(Object.keys(ORB_MODES))('draws the wave in %s mode (three layers and the fading ends)', (mode) => {
    const calls = setup();
    render(<Wave mode={mode} label="Onda" />);
    expect(calls.filter(([name]) => name === 'fill').length).toBeGreaterThanOrEqual(3);
    expect(calls.some(([name]) => name === 'fillRect')).toBe(true);
  });

  it('a still sphere draws one frame and never asks for another', () => {
    const { ctx, calls } = fakeContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 40, height: 40 });
    vi.stubGlobal('matchMedia', () => ({ matches: false })); // normal motion, so only `still` can stop the loop
    vi.stubGlobal('Path2D', FakePath);
    const raf = vi.fn(() => 1);
    vi.stubGlobal('requestAnimationFrame', raf);
    const { rerender } = render(<Sphere mode="idle" still />);
    expect(calls.filter(([name]) => name === 'arc').length).toBeGreaterThan(280); // the picture is there
    expect(raf).not.toHaveBeenCalled(); // and nothing runs after it
    rerender(<Sphere mode="speaking" still={false} />);
    expect(raf).toHaveBeenCalled(); // it moves again as soon as Praxon speaks
  });
});
