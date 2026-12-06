import { readFile } from 'node:fs/promises';
import { clientIp as clientIpOf } from '../server/client-ip.js';
import { fileURLToPath } from 'node:url';
import { AdminAuthError } from './auth.js';
import { HttpError, parseCookies, readJsonBody, sendFile, sendJson } from '../http/helpers.js';

export const COOKIE = 'praxon_admin';
const UI_DIR = new URL('./ui/', import.meta.url);
/** Fixed list of files of the page (nothing is served by path). */
const STATIC = new Map([
  ['/admin', ['index.html', 'text/html; charset=utf-8']],
  ['/admin/app.css', ['app.css', 'text/css; charset=utf-8']],
  ...['app', 'lib', 'status', 'audit', 'tools'].map((name) => [`/admin/${name}.js`, [`${name}.js`, 'text/javascript; charset=utf-8']]),
]);

/**
 * Router of the admin console. `routes` are the API endpoints of each section (audit, tools, status...):
 *   { method, path, handler: async ({ session, body, query, req }) => body | { status, body } }
 * Every route requires a valid session; state-changing ones also the CSRF token. Only login is public.
 * Returns an async function (req, res) => boolean: true if the request was for the console.
 */
export function createAdminRouter({ auth, routes = [], secureCookie = true, trustProxy = 0, maxLoginBody = 1024 }) {
  const table = new Map(routes.map((r) => [`${r.method} ${r.path}`, r]));
  const staticCache = new Map();

  const cookie = (token, maxAgeSeconds) => `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=${maxAgeSeconds}${secureCookie ? '; Secure' : ''}`;
  const clientIp = (req) => clientIpOf(req, trustProxy);

  async function serveStatic(res, [file, type]) {
    if (!staticCache.has(file)) staticCache.set(file, await readFile(fileURLToPath(new URL(file, UI_DIR))));
    sendFile(res, type, staticCache.get(file));
  }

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
  const steps = {
    '/admin/api/login': (b, ip) => (email ? auth.startLogin({ email: b.email, password: b.password, ip }) : auth.login({ email: b.email, password: b.password, code: b.code, ip })),
    '/admin/api/login/verify': (b, ip) => (email ? auth.finishLogin({ challenge: b.challenge, code: b.code, ip }) : Promise.reject(new HttpError(404, 'No existe.'))),
  };

  async function authenticated(req, res, url, token) {
    const session = await auth.session(token);
    if (!session) return sendJson(res, 401, { message: 'Sesión no válida o caducada.' }, { 'Set-Cookie': cookie('', 0) });
    const mutating = req.method !== 'GET';
    if (mutating && !auth.csrfOk(session, req.headers['x-csrf-token'])) return sendJson(res, 403, { message: 'Token CSRF no válido.' });

    if (req.method === 'GET' && url.pathname === '/admin/api/me') return sendJson(res, 200, { email: session.email, csrf: session.csrf, expiresAt: session.expiresAt });
    if (req.method === 'POST' && url.pathname === '/admin/api/logout') {
      await auth.logout(token, session);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie('', 0) });
    }

    const route = table.get(`${req.method} ${url.pathname}`);
    if (!route) return sendJson(res, 404, { message: 'No existe.' });
    const body = mutating ? await readJsonBody(req) : {};
    const out = await route.handler({ session, body, query: url.searchParams, req });
    if (out && typeof out === 'object' && 'status' in out && 'body' in out) return sendJson(res, out.status, out.body);
    return sendJson(res, 200, out ?? { ok: true });
  }

  return async function handle(req, res) {
    const url = new URL(req.url, 'http://admin.local');
    if (url.pathname !== '/admin' && !url.pathname.startsWith('/admin/')) return false;
    try {
      if (req.method === 'GET' && STATIC.has(url.pathname)) await serveStatic(res, STATIC.get(url.pathname));
      else if (req.method === 'GET' && url.pathname === '/admin/api/mode') sendJson(res, 200, { secondFactor: auth.secondFactor });
      else if (req.method === 'POST' && steps[url.pathname]) await loginStep(req, res, steps[url.pathname]);
      else if (url.pathname.startsWith('/admin/api/')) await authenticated(req, res, url, parseCookies(req.headers.cookie)[COOKIE]);
      else sendJson(res, 404, { message: 'No existe.' });
    } catch (err) {
      if (err instanceof HttpError) return res.headersSent || sendJson(res, err.status, { message: err.message });
      console.error('[admin]', err.message);
      if (!res.headersSent) sendJson(res, 500, { message: 'Error interno.' });
    }
    return true;
  };
}
