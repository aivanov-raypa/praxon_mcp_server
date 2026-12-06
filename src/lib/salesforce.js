/** Salesforce identifiers and hosts, defined once: ticket, OAuth, audit, SOQL and configuration all use these. */

/** Id of 15 characters (case sensitive) or 18 (the same plus a 3-character case checksum). 16 and 17 do not exist. */
export const SF_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** The canonical form used for keys and comparisons: the 15 characters (the 18-character form only adds a checksum). */
export const id15 = (id) => String(id ?? '').slice(0, 15);

export const sameSfId = (a, b) => SF_ID.test(String(a ?? '')) && SF_ID.test(String(b ?? '')) && id15(a) === id15(b);

/** Login host: login/test or a My Domain. Where the client secret is sent, so it is as narrow as possible. */
export const LOGIN_HOST = /^(?:(?:login|test)\.salesforce\.com|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.my\.salesforce\.com)$/;

/** Instance host Salesforce answers with after authorizing (My Domain or classic instance). */
export const INSTANCE_HOST = /(?:^|\.)salesforce\.com$/;

/** https, no credentials, no explicit port, and the host matches. Returns the origin or null. */
export function safeOrigin(url, hostPattern) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !hostPattern.test(u.hostname)) return null;
  return u.origin;
}
