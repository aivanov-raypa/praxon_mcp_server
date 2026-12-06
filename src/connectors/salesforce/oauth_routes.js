import { HttpError, SECURITY_HEADERS, sendJson } from '../../http/helpers.js';
import { TicketError } from '../../auth/ticket.js';
import { OAuthError } from './oauth.js';

/**
 * HTTP endpoints of the Salesforce connection of each user (/sf/oauth/*):
 *   POST /sf/oauth/start       -> { url }          the panel opens it in a new window
 *   GET  /sf/oauth/status      -> { connected }
 *   POST /sf/oauth/disconnect  -> { disconnected }
 *   GET  /sf/oauth/callback    -> small page, where Salesforce sends the browser after the user authorizes
 * The first three come from the panel (cross-origin) and are authenticated with a Salesforce ticket in `Authorization: Bearer`
 * (single use, so each call needs a fresh one) and an allowed Origin. The callback has no ticket: the single-use `state` binds it to the
 * user that started the flow, and the token is only accepted if it belongs to that same Salesforce user.
 */
const PAGE = (title, text) =>
  `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body><h1>${title}</h1><p>${text}</p></body></html>`;

export function createOAuthHandler({ oauth, ticketVerifier, allowedOrigins = [], audit, limiter, ipOf }) {
  if (typeof ipOf !== 'function') throw new TypeError('createOAuthHandler needs ipOf: the client address depends on the proxy setting'); // a default would ignore the proxy and share one bucket
  const log = (event) => audit?.record(event).catch(() => {});

  function page(res, status, title, text) {
    res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' }).end(PAGE(title, text));
  }

  async function callback(req, res, url, ip) {
    if (url.searchParams.has('error')) {
      log({ event: 'sf_oauth_failed', reason: 'rechazado por el usuario o por Salesforce', remote: ip });
      return page(res, 400, 'No se ha conectado', 'La conexión con Salesforce no se ha completado. Cierra esta ventana y vuelve a intentarlo desde Praxon.');
    }
    try {
      const actor = await oauth.handleCallback({ code: url.searchParams.get('code'), state: url.searchParams.get('state') });
      log({ event: 'sf_oauth_connected', org: actor.org, user: actor.user, remote: ip });
      return page(res, 200, 'Salesforce conectado', 'Ya puedes cerrar esta ventana y volver a Praxon.');
    } catch (err) {
      log({ event: 'sf_oauth_failed', reason: err instanceof OAuthError ? err.reason : 'error interno', remote: ip });
      return page(res, 400, 'No se ha conectado', 'La conexión con Salesforce no se ha completado. Cierra esta ventana y vuelve a intentarlo desde Praxon.');
    }
  }

  async function authenticate(req, origin) {
    const m = String(req.headers.authorization ?? '').match(/^Bearer ([^\s]+)$/);
    if (!m) throw new HttpError(401, 'No autorizado.');
    try {
      return await ticketVerifier.verify(m[1], { origin });
    } catch (err) {
      if (err instanceof TicketError) throw new HttpError(401, 'No autorizado.');
      throw err;
    }
  }

  return async function handle(req, res) {
    const ip = ipOf(req);
    const url = new URL(req.url, 'http://praxon');
    const origin = String(req.headers.origin ?? '').toLowerCase();
    const originOk = Boolean(ticketVerifier) && allowedOrigins.includes(origin);
    // The panel must be able to read a 429 (otherwise the browser reports an opaque CORS error), so it gets the CORS headers too.
    const cors = originOk && {
      'Access-Control-Allow-Origin': origin,
      Vary: 'Origin',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Max-Age': '600',
    };
    if (!limiter.take(ip)) return sendJson(res, 429, { message: 'Demasiados intentos. Espera unos minutos.' }, cors || {});
    if (url.pathname === '/sf/oauth/callback' && req.method === 'GET') return callback(req, res, url, ip);
    if (!originOk) return sendJson(res, 403, { message: 'Origen no permitido.' });
    if (req.method === 'OPTIONS') return void res.writeHead(204, { ...SECURITY_HEADERS, ...cors }).end();

    const routes = { 'POST /sf/oauth/start': 'start', 'GET /sf/oauth/status': 'status', 'POST /sf/oauth/disconnect': 'disconnect' };
    const action = routes[`${req.method} ${url.pathname}`];
    if (!action) return sendJson(res, 404, { message: 'No encontrado.' }, cors);
    let identity;
    try {
      identity = await authenticate(req, origin);
    } catch (err) {
      return sendJson(res, err.status ?? 500, { message: err.status ? err.message : 'Error interno.' }, cors);
    }
    const actor = { org: identity.org, user: identity.user };
    if (action === 'start') {
      const authorizeUrl = await oauth.startUrl(actor);
      log({ event: 'sf_oauth_started', ...actor, remote: ip });
      return sendJson(res, 200, { url: authorizeUrl }, cors);
    }
    if (action === 'status') return sendJson(res, 200, { connected: await oauth.isConnected(actor) }, cors);
    const done = await oauth.disconnect(actor);
    log({ event: 'sf_oauth_disconnected', ...actor, remote: ip });
    return sendJson(res, 200, { disconnected: done }, cors);
  };
}
