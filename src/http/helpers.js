/** HTTP helpers shared by the admin routes. */

export const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...headers }).end(JSON.stringify(body));
}

export function sendFile(res, contentType, content) {
  res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': contentType }).end(content);
}

/** Reads a JSON body (max `max` bytes). Requires the JSON content type, which a cross-site form cannot send. */
export function readJsonBody(req, max = 8 * 1024, { requireJsonType = true } = {}) {
  if (requireJsonType && !String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) return Promise.reject(new HttpError(415, 'Se esperaba application/json.'));
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooBig = false;
    const chunks = [];
    // On overflow the rest is read and discarded (not destroyed) so that the client receives the 413.
    req.on('data', (c) => {
      if (tooBig) return;
      size += c.length;
      if (size > max) {
        tooBig = true;
        chunks.length = 0;
        reject(new HttpError(413, 'Petición demasiado grande.'));
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (tooBig) return;
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
        resolve(body);
      } catch {
        reject(new HttpError(400, 'Petición no válida.'));
      }
    });
    req.on('error', reject);
  });
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
