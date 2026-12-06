import { describe, expect, it } from 'vitest';
import { SlidingWindow } from '../../src/server/sliding_window.js';

describe('SlidingWindow', () => {
  it('lets max events in the window and frees room as they age out', () => {
    let t = 0;
    const w = new SlidingWindow({ max: 2, windowMs: 1000, now: () => t });
    expect(w.take()).toBe(true);
    expect(w.take()).toBe(true);
    expect(w.full()).toBe(true);
    expect(w.take()).toBe(false);
    t = 1000;
    expect(w.full()).toBe(false);
    expect(w.take()).toBe(true);
  });
  it('is idle once everything aged out', () => {
    let t = 0;
    const w = new SlidingWindow({ max: 1, windowMs: 100, now: () => t });
    w.take();
    expect(w.idle()).toBe(false);
    t = 100;
    expect(w.idle()).toBe(true);
  });
});
