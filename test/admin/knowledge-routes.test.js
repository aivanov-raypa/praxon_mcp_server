import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgAudit } from '../../src/audit/pg.js';
import { createAdmin } from '../../src/admin/index.js';
import { hotp } from '../../src/admin/totp.js';
import { migrate } from '../../src/db/schema.js';
import { FakeEmbedder } from '../../src/knowledge/embedder.js';
import { KnowledgeService } from '../../src/knowledge/service.js';
import { MemoryKnowledgeStore } from '../../src/knowledge/store_memory.js';
import { ToolControl } from '../../src/tools/control.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { createServer } from '../../src/server/server.js';

const config = { ADMIN_ENCRYPTION_KEY: 'ef'.repeat(32), ADMIN_SESSION_MINUTES: 60, ADMIN_IDLE_MINUTES: 15, ADMIN_LOGIN_MAX_FAILURES: 5 };
let db;
let audit;
let knowledge;
let server;
let base;
let headers;
let csrf;

beforeAll(async () => {
  db = new PGlite();
  await migrate(db);
  audit = new PgAudit(db);
  knowledge = new KnowledgeService({ store: new MemoryKnowledgeStore(), embedder: new FakeEmbedder({ dimensions: 64 }) });
  const registry = new ToolRegistry().setControl(new ToolControl(null));
  const admin = createAdmin({ config, db, audit, registry, toolControl: new ToolControl(null), pause: { status: () => ({}) }, budget: { status: () => ({}) }, knowledge });
  const { secret } = await admin.auth.createAdmin({ email: 'ana@raypa.com', password: 'a very long password 123' });
  server = createServer({ config: { PORT: 0, ASSISTANT_NAME: 'Praxon' }, orchestrator: {}, audit, admin: admin.router });
  await new Promise((r) => server.http.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.http.address().port}`;
  const res = await fetch(`${base}/admin/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'ana@raypa.com', password: 'a very long password 123', code: hotp(secret, Math.floor(Date.now() / 30_000)) }) });
  csrf = (await res.json()).csrf;
  headers = { cookie: res.headers.get('set-cookie').split(';')[0] };
});
afterAll(async () => {
  await new Promise((r) => server.http.close(r));
  await db.close();
});

const get = (path) => fetch(`${base}/admin/api${path}`, { headers });
const post = (path, body, extra = {}) => fetch(`${base}/admin/api${path}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, ...extra }, body: JSON.stringify(body) });
const upload = (over = {}) => post('/knowledge/upload', { title: 'Manual SW9000', docType: 'manual', language: 'es', scope: { series: 'SW9000' }, filename: 'manual.txt', dataBase64: Buffer.from('Para rearmar el termostato de seguridad pulse el reset del panel trasero.').toString('base64'), ...over });

describe('knowledge console', () => {
  it('uploads as a draft, shows the text, approves and retires, auditing each change', async () => {
    const up = await upload();
    expect(up.status).toBe(200);
    const { id, chunks } = await up.json();
    expect(chunks).toBe(1);
    expect((await (await get('/knowledge')).json()).documents[0]).toMatchObject({ id, status: 'draft', scope: { series: 'SW9000' } });
    expect((await (await get(`/knowledge/preview?id=${id}`)).json()).passages[0]).toContain('termostato');
    expect(await knowledge.search({ query: 'rearmar termostato', equipment: { series: 'SW9000' } })).toEqual([]);
    expect((await post('/knowledge/approve', { id })).status).toBe(200);
    expect(await knowledge.search({ query: 'rearmar termostato', equipment: { series: 'SW9000' } })).toHaveLength(1);
    expect((await post('/knowledge/supersede', { id })).status).toBe(200);
    expect(await knowledge.search({ query: 'rearmar termostato', equipment: { series: 'SW9000' } })).toEqual([]);
    const events = (await audit.tail({})).map((e) => e.event);
    expect(events).toEqual(expect.arrayContaining(['admin_knowledge_uploaded', 'admin_knowledge_approved', 'admin_knowledge_superseded']));
  });
  it('refuses what is wrong with a clear message: no scope, bad type, unsupported file', async () => {
    expect(await (await upload({ scope: {} })).json()).toMatchObject({ message: expect.stringMatching(/equipo/) });
    expect((await upload({ docType: 'otra-cosa' })).status).toBe(400);
    expect(await (await upload({ filename: 'a.docx', dataBase64: Buffer.from([0x50, 0x4b, 3, 4]).toString('base64') })).json()).toMatchObject({ message: expect.stringMatching(/Formato/) });
    expect((await upload({ dataBase64: 5 })).status).toBe(400);
  });
  it('validates ids (no database error leaks) and answers 404 for an unknown document', async () => {
    expect((await post('/knowledge/approve', { id: "x'; drop table knowledge_documents;--" })).status).toBe(400);
    expect((await get('/knowledge/preview?id=nope')).status).toBe(400);
    expect((await post('/knowledge/approve', { id: '00000000-0000-4000-8000-000000000000' })).status).toBe(404);
  });
  it('refuses a change that goes against the lifecycle', async () => {
    const { id } = await (await upload({ title: 'Ciclo', dataBase64: Buffer.from('Texto del ciclo de vida del documento, suficientemente largo.').toString('base64') })).json();
    expect((await post('/knowledge/supersede', { id })).status).toBe(200);
    expect((await post('/knowledge/approve', { id })).status).toBe(409);
    expect((await audit.tail({})).map((e) => e.event)).toContain('admin_knowledge_change_refused');
  });
  it('needs the session and the CSRF token like every other change', async () => {
    expect((await fetch(`${base}/admin/api/knowledge`)).status).toBe(401);
    const res = await fetch(`${base}/admin/api/knowledge/approve`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(403);
  });
  it('accepts a large upload on this route only; the others keep the small limit', async () => {
    const big = Buffer.alloc(200 * 1024, 'a ').toString('base64');
    expect((await upload({ dataBase64: big })).status).toBe(200);
    expect((await post('/tools/toggle', { name: 'x', enabled: true, pad: 'a'.repeat(20_000) })).status).toBe(413);
  });
});
