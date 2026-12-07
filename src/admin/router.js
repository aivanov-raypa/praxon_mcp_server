import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { clientIp as clientIpOf } from '../server/client-ip.js';
import { AdminAuthError } from './auth.js';
import { HttpError, SECURITY_HEADERS, parseCookies, readJsonBody, sendJson } from '../http/helpers.js';

export const COOKIE = 'praxon_admin';
/** The compiled interface (admin-ui/, built with `npm run admin-ui:build`). */
const DEFAULT_UI_DIR = fileURLToPath(new URL('../../admin-ui/dist/', import.meta.url));

/**
 * Router of the admin console, on Express. `routes` are the API endpoints of each section (audit, tools, status...):
 *   { method, path, maxBody?, handler: async ({ session, body, query, req }) => body | { status, body } }
 * Every route requires a valid session; state-changing ones also the CSRF token. Only login is public.
 * The interface is a single-page app (React) served from `uiDir`; any other file or unknown API path is a 404.
 * Returns an async function (req, res) => boolean: true if the request was for the console (the plain `http` server calls it first).
 */
export function createAdminRouter({ auth, routes = [], secureCookie = true, trustProxy = 0, maxLoginBody = 1024, uiDir = DEFAULT_UI_DIR }) {
  const clientIp = (req) => clientIpOf(req, trustProxy);
  const cookie = (token, maxAgeSeconds) => `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=${maxAgeSeconds}${secureCookie ? '; Secure' : ''}`;
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  app.set('env', 'production');
  app.set('strict routing', true);

  // --- Public: login ---
  /** Runs a login step; a failure is a generic AdminAuthError. A session is answered with its cookie, a challenge as it is. */
  async function loginStep(req, res, step) {
    const body = await readJsonBody(req, maxLoginBody);
    try {
      const out = await step(body, clientIp(req));
      if (!out.token) return sendJson(res, 200, out);
      sendJson(res, 200, { email: out.email, csrf: out.csrf, expiresAt: out.expiresAt }, { 'Set-Cookie': cookie(out.token, out.ttlSeconds) });
    } catch (err) {
      if (err instanceof AdminAuthError) return sendJson(res, err.status, { message: err.message });
      if (err?.name === 'BusyError') return sendJson(res, 503, { message: 'El servidor está ocupado. Inténtalo de nuevo en un momento.' });
      throw err;
    }
  }
  const email = auth.secondFactor === 'email';
  app.get('/admin/api/mode', (req, res) => sendJson(res, 200, { secondFactor: auth.secondFactor }));
  app.post('/admin/api/login', wrap((req, res) => loginStep(req, res, (b, ip) => (email ? auth.startLogin({ email: b.email, password: b.password, ip }) : auth.login({ email: b.email, password: b.password, code: b.code, ip })))));
  app.post('/admin/api/login/verify', wrap((req, res) => (email ? loginStep(req, res, (b, ip) => auth.finishLogin({ challenge: b.challenge, code: b.code, ip })) : sendJson(res, 404, { message: 'No existe.' }))));

  // --- Everything else under /admin/api needs a session (and the CSRF token to change anything) ---
  app.use('/admin/api', async (req, res, next) => {
    try {
      const token = parseCookies(req.headers.cookie)[COOKIE];
      const session = await auth.session(token);
      if (!session) return sendJson(res, 401, { message: 'Sesión no válida o caducada.' }, { 'Set-Cookie': cookie('', 0) });
      if (req.method !== 'GET' && !auth.csrfOk(session, req.headers['x-csrf-token'])) return sendJson(res, 403, { message: 'Token CSRF no válido.' });
      req.adminToken = token;
      req.adminSession = session;
      next();
    } catch (err) {
      next(err);
    }
  });
  const authed = wrap;

  app.get('/admin/api/me', authed((req, res) => sendJson(res, 200, { email: req.adminSession.email, csrf: req.adminSession.csrf, expiresAt: req.adminSession.expiresAt })));
  app.post('/admin/api/logout', authed(async (req, res) => {
    await auth.logout(req.adminToken, req.adminSession);
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie('', 0) });
  }));
  for (const route of routes) {
    app[route.method.toLowerCase()](route.path, authed(async (req, res) => {
      const mutating = req.method !== 'GET';
      const body = mutating ? await readJsonBody(req, route.maxBody) : {};
      const query = new URL(req.url, 'http://admin.local').searchParams;
      const out = await route.handler({ session: req.adminSession, body, query, req });
      if (out && typeof out === 'object' && 'status' in out && 'body' in out) return sendJson(res, out.status, out.body);
      return sendJson(res, 200, out ?? { ok: true });
    }));
  }
  app.use('/admin/api', (req, res) => sendJson(res, 404, { message: 'No existe.' }));

  // --- The interface: compiled assets (immutable, hashed names) and the single page for client-side routes ---
  app.use('/admin/assets', express.static(join(uiDir, 'assets'), { index: false, redirect: false, dotfiles: 'ignore', fallthrough: false, immutable: true, maxAge: '1y', setHeaders: (res) => res.set({ ...SECURITY_HEADERS, 'Cache-Control': 'public, max-age=31536000, immutable' }) }));
  const page = (req, res) => {
    // Client routes have no file extension: /admin/audit is the app, /admin/store.js or /admin/../x is not.
    if (req.method !== 'GET' || /\.[A-Za-z0-9]+$/.test(req.path)) return sendJson(res, 404, { message: 'No existe.' });
    if (!existsSync(join(uiDir, 'index.html'))) return sendJson(res, 503, { message: 'Praxon: la interfaz de administración no está compilada (npm run admin-ui:build).' });
    res.set(SECURITY_HEADERS).type('html').sendFile('index.html', { root: uiDir, dotfiles: 'deny' });
  };
  app.get(['/admin', '/admin/', '/admin/*splat'], page);
  app.use((req, res) => sendJson(res, 404, { message: 'No existe.' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return;
    if (err instanceof HttpError) return sendJson(res, err.status, { message: err.message });
    // Bad URLs (malformed escapes, traversal attempts) are the client's fault: no 500, no log line, nothing to alert on.
    if (err?.status === 400 || err?.status === 414) return sendJson(res, 400, { message: 'Petición no válida.' });
    if (err?.status === 403 || err?.status === 404 || err?.code === 'ENOENT') return sendJson(res, 404, { message: 'No existe.' });
    console.error('[admin]', err.message);
    sendJson(res, 500, { message: 'Error interno.' });
  });

  return function handle(req, res) {
    const path = String(req.url ?? '').split('?')[0];
    if (path !== '/admin' && !path.startsWith('/admin/')) return Promise.resolve(false);
    return new Promise((resolve) => {
      res.once('close', () => resolve(true));
      app(req, res);
    });
  };
}
