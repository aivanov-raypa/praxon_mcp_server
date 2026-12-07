import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Orb, ORB_MODES, Radar } from '../src/hud.jsx';

/** A canvas context that accepts every call, so the drawing code runs end to end. */
function fakeContext() {
  const calls = [];
  const gradient = { addColorStop: () => {} };
  const target = { createRadialGradient: () => gradient, createConicGradient: () => gradient };
  return {
    calls,
    ctx: new Proxy(target, {
      get: (t, key) => (key in t ? t[key] : (...args) => calls.push([key, ...args])),
      set: () => true,
    }),
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('animated pieces', () => {
  it.each(Object.keys(ORB_MODES))('draws the orb in %s mode', (mode) => {
    const { ctx, calls } = fakeContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 200, height: 200 });
    vi.stubGlobal('matchMedia', () => ({ matches: true })); // reduced motion: one still frame, drawn synchronously
    render(<Orb mode={mode} label="Orbe" />);
    expect(calls.some(([name]) => name === 'arc')).toBe(true);
  });
  it('repaints the still frame when the mode changes under reduced motion', () => {
    const { ctx, calls } = fakeContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 200, height: 200 });
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const view = render(<Orb mode="offline" />);
    const before = calls.length;
    view.rerender(<Orb mode="wake" />);
    expect(calls.length).toBeGreaterThan(before);
  });
  it('draws the radar with one satellite per blip', () => {
    const { ctx, calls } = fakeContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 120, height: 120 });
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const few = render(<Radar blips={0} />);
    const base = calls.filter(([name]) => name === 'fill').length;
    few.unmount();
    calls.length = 0;
    render(<Radar blips={3} />);
    expect(calls.filter(([name]) => name === 'fill').length).toBe(base + 3);
  });
});
