import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { JsonlAudit, MemoryAudit } from '../../src/audit/log.js';
import { RateLimiter } from '../../src/server/rate_limiter.js';
import { loadConfig } from '../../src/config.js';
import { createServer } from '../../src/server/server.js';

let server;
afterEach(async () => server?.close());

const SHA = 'a'.repeat(40);

function fakeAgents() {
  const calls = [];
  return {
    calls,
    canMerge: true,
    canRequestChanges: true,
    list: async () => [],
    merge: async (a) => (calls.push(['merge', a]), { ok: true }),
    requestChanges: async (a) => (calls.push(['changes', a]), { ok: true }),
  };
}

async function start(env = {}, { agents = fakeAgents(), authLimiter } = {}) {
  const config = loadConfig({ PRAXON_TOKEN: 'token-largo-123456', PORT: '0', HOST: '127.0.0.1', PRAXON_USER: 'alex', ...env });
  const audit = new MemoryAudit();
  const identities = {
    maria: { kind: 'device', user: 'maria', email: 'maria@raypa.com', deviceId: 'd1', key: 'device:d1', groups: ['base', 'tickets', 'agentes'] },
    pepe: { kind: 'device', user: 'pepe', email: 'pepe@raypa.com', deviceId: 'd2', key: 'device:d2', groups: ['base', 'tickets', 'agentes'] },
  };
  const auth = { authenticate: async (h) => identities[String(h ?? '').replace('Bearer ', '')] ?? null };
  server = createServer({ config, orchestrator: {}, audit, agents, auth, authLimiter });
  return { port: await server.listen(), audit, agents };
}

const open = (port, token) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Authorization: `Bearer ${token}` } });
    ws.messages = [];
    ws.on('message', (m) => ws.messages.push(JSON.parse(m)));
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
    ws.on('unexpected-response', (_q, res) => reject(Object.assign(new Error('rechazado'), { status: res.statusCode })));
  });
const waitFor = async (ws, pred) => {
  for (let i = 0; i < 300; i++) {
    const m = ws.messages.find(pred);
    if (m) return m;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`no llego: ${JSON.stringify(ws.messages)}`);
};

describe('secure default configuration', () => {
  it('the shared token comes disabled and MERGE_ALLOWED_USERS is normalized', () => {
    const c = loadConfig({ PRAXON_TOKEN: 'token-largo-123456', MERGE_ALLOWED_USERS: ' Maria@Raypa.com , ,pepe@raypa.com' });
    expect(c.ALLOW_LEGACY_TOKEN).toBe(false);
    expect(c.MERGE_ALLOWED_USERS).toEqual(['maria@raypa.com', 'pepe@raypa.com']);
  });
});

describe('failed-attempt limit in the handshake', () => {
  it('after N failures the IP gets 429, even with a valid token', async () => {
    const { port } = await start({}, { authLimiter: new RateLimiter({ max: 3, windowMs: 60_000 }) });
    for (let i = 0; i < 3; i++) await expect(open(port, 'malo')).rejects.toMatchObject({ status: 401 });
    await expect(open(port, 'malo')).rejects.toMatchObject({ status: 429 });
    await expect(open(port, 'maria')).rejects.toMatchObject({ status: 429 });
  });
  it('successful attempts do not count', async () => {
    const { port } = await start({}, { authLimiter: new RateLimiter({ max: 2, windowMs: 60_000 }) });
    for (let i = 0; i < 5; i++) (await open(port, 'maria')).close();
  });
});

describe('/pair', () => {
  it('without a shared token the pairing page does not exist, not even from localhost', async () => {
    const { port } = await start({ ALLOW_LEGACY_TOKEN: 'false' });
    expect((await fetch(`http://127.0.0.1:${port}/pair`)).status).toBe(404);
  });
  it('with a shared token it is served from localhost', async () => {
    const { port } = await start({ ALLOW_LEGACY_TOKEN: 'true' });
    expect((await fetch(`http://127.0.0.1:${port}/pair`)).status).toBe(200);
  });
});

describe('who can merge or request changes', () => {
  it('with MERGE_ALLOWED_USERS only those listed; the rest get an error, the service is not called and it is audited', async () => {
    const { port, audit, agents } = await start({ MERGE_ALLOWED_USERS: 'maria@raypa.com' });
    const pepe = await open(port, 'pepe');
    pepe.send(JSON.stringify({ type: 'agent_merge', runId: 'r1', sha: SHA, numero: 3 }));
    const r = await waitFor(pepe, (m) => m.type === 'agent_merge_result');
    expect(r).toMatchObject({ ok: false });
    pepe.send(JSON.stringify({ type: 'agent_request_changes', runId: 'r1', feedback: 'cambia esto' }));
    expect(await waitFor(pepe, (m) => m.type === 'agent_changes_result')).toMatchObject({ ok: false });
    expect(agents.calls).toEqual([]);
    expect(audit.of('approval_denied')).toHaveLength(2);
    pepe.send(JSON.stringify({ type: 'agents_list' }));
    expect(await waitFor(pepe, (m) => m.type === 'agents')).toMatchObject({ canMerge: false, canRequestChanges: false });

    const maria = await open(port, 'maria');
    maria.send(JSON.stringify({ type: 'agent_merge', runId: 'r1', sha: SHA, numero: 3 }));
    expect(await waitFor(maria, (m) => m.type === 'agent_merge_result')).toMatchObject({ ok: true });
    expect(agents.calls[0][0]).toBe('merge');
    maria.send(JSON.stringify({ type: 'agents_list' }));
    expect(await waitFor(maria, (m) => m.type === 'agents')).toMatchObject({ canMerge: true });
    pepe.close();
    maria.close();
  });
  it('without a list, any paired device can (previous behavior)', async () => {
    const { port, agents } = await start();
    const pepe = await open(port, 'pepe');
    pepe.send(JSON.stringify({ type: 'agent_merge', runId: 'r1', sha: SHA, numero: 3 }));
    expect(await waitFor(pepe, (m) => m.type === 'agent_merge_result')).toMatchObject({ ok: true });
    expect(agents.calls).toHaveLength(1);
    pepe.close();
  });
});

describe('audit log', () => {
  it('truncates what the user says and stores its length', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'px-audit-'));
    const file = join(dir, 'audit.jsonl');
    const audit = new JsonlAudit(file, { textMax: 10 });
    await audit.record({ event: 'user_text', text: 'x'.repeat(50) });
    await audit.record({ event: 'user_text', text: 'corto' });
    const [a, b] = (await readFile(file, 'utf8')).trim().split('\n').map(JSON.parse);
    expect(a.text).toBe(`${'x'.repeat(10)}…`);
    expect(a.textLength).toBe(50);
    expect(b.text).toBe('corto');
  });
  it('with textMax 0 it does not store the text', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'px-audit-'));
    const file = join(dir, 'audit.jsonl');
    await new JsonlAudit(file, { textMax: 0 }).record({ event: 'user_text', text: 'secreto' });
    const l = JSON.parse((await readFile(file, 'utf8')).trim());
    expect(l.text).toBe('[omitido]');
    expect(l.textLength).toBe(7);
  });
  it('prune removes anything older than N days and keeps recent entries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'px-audit-'));
    const file = join(dir, 'audit.jsonl');
    const old = new Date(Date.now() - 100 * 86_400_000).toISOString();
    await writeFile(file, `${JSON.stringify({ ts: old, event: 'viejo' })}\n${JSON.stringify({ ts: new Date().toISOString(), event: 'nuevo' })}\n`);
    expect(await new JsonlAudit(file).prune(90)).toBe(1);
    const left = (await readFile(file, 'utf8')).trim().split('\n').map(JSON.parse);
    expect(left.map((e) => e.event)).toEqual(['nuevo']);
  });
});
