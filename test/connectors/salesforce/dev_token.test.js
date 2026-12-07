import { describe, it, expect } from 'vitest';
import { StaticTokenOAuth, SANDBOX_URL } from '../../../src/connectors/salesforce/dev_token.js';

describe('StaticTokenOAuth (development only)', () => {
  it('gives the fixed token and the instance without a trailing slash, whoever asks', async () => {
    const o = new StaticTokenOAuth({ token: 'T', instanceUrl: 'https://a--b.sandbox.my.salesforce.com/' });
    expect(await o.accessToken({ org: 'admin', user: 'x' })).toEqual({ token: 'T', instanceUrl: 'https://a--b.sandbox.my.salesforce.com' });
    expect(await o.isConnected()).toBe(true);
  });
  it('only sandbox instances match', () => {
    expect(SANDBOX_URL.test('https://raypa--dev4.sandbox.my.salesforce.com')).toBe(true);
    for (const u of ['https://raypa.my.salesforce.com', 'https://x.sandbox.my.salesforce.com.evil.io', 'https://evil.io/x.sandbox.my.salesforce.com']) expect(SANDBOX_URL.test(u)).toBe(false);
  });
});
