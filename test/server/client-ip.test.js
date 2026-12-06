import { describe, expect, it } from 'vitest';
import { clientIp } from '../../src/server/client-ip.js';

const req = (xff, peer = '172.18.0.1') => ({ socket: { remoteAddress: peer }, headers: xff === undefined ? {} : { 'x-forwarded-for': xff } });

describe('clientIp', () => {
  it('uses the socket peer when no proxy is trusted, whatever the header says', () => {
    expect(clientIp(req('1.2.3.4'))).toBe('172.18.0.1');
  });
  it('takes the entry the first trusted proxy added, not what the client sent', () => {
    expect(clientIp(req('6.6.6.6, 203.0.113.9'), 1)).toBe('203.0.113.9');
    expect(clientIp(req('203.0.113.9'), 1)).toBe('203.0.113.9');
  });
  it('falls back to the peer when the header is missing or shorter than the trusted chain', () => {
    expect(clientIp(req(undefined), 1)).toBe('172.18.0.1');
    expect(clientIp(req('203.0.113.9'), 2)).toBe('172.18.0.1');
  });
});
