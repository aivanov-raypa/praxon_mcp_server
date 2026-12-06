import { describe, expect, it } from 'vitest';
import { MessageThrottle } from '../../src/server/throttle.js';

describe('MessageThrottle', () => {
  it('lets the normal rate through and drops the excess', () => {
    let t = 0;
    const th = new MessageThrottle({ max: 3, windowMs: 1000, strikes: 5, now: () => t });
    expect([th.check(), th.check(), th.check(), th.check()]).toEqual(['ok', 'ok', 'ok', 'drop']);
    t = 1000;
    expect(th.check()).toBe('ok');
  });
  it('closes a connection that keeps flooding, and forgives one that backs off', () => {
    let t = 0;
    const th = new MessageThrottle({ max: 1, windowMs: 1000, strikes: 3, now: () => t });
    th.check();
    expect([th.check(), th.check(), th.check()]).toEqual(['drop', 'drop', 'close']);
    t = 5000;
    expect(th.check()).toBe('ok');
    expect(th.check()).toBe('drop');
  });
});

describe('MessageThrottle excess', () => {
  it('counts consecutive excesses and resets when a message is accepted', () => {
    let t = 0;
    const th = new MessageThrottle({ max: 1, windowMs: 1000, strikes: 5, now: () => t });
    expect(th.check()).toBe('ok');
    expect(th.check()).toBe('drop');
    expect(th.excess).toBe(1);
    expect(th.check()).toBe('drop');
    expect(th.excess).toBe(2);
    t = 2000;
    expect(th.check()).toBe('ok');
    expect(th.excess).toBe(0);
  });
});
