import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../../src/server/server.js';

let server;
afterEach(async () => {
  await new Promise((r) => server.http.close(r));
});

async function start(healthCheck) {
  server = createServer({ config: { PORT: 0, HOST: '127.0.0.1', ASSISTANT_NAME: 'Praxon' }, orchestrator: {}, audit: { record: async () => {} }, healthCheck });
  await new Promise((r) => server.http.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${server.http.address().port}/health`;
}

describe('/health', () => {
  it('answers ok without a check', async () => {
    const res = await fetch(await start(null));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });
  it('answers ok when the check passes', async () => {
    expect((await fetch(await start(async () => {}))).status).toBe(200);
  });
  it('answers 503 without details when the check fails (e.g. PostgreSQL down)', async () => {
    const res = await fetch(await start(async () => { throw new Error('connection refused to 10.0.0.5'); }));
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('{"status":"unavailable"}');
  });
});
