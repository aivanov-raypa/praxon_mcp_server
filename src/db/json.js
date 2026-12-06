/**
 * JSON suitable for PostgreSQL jsonb: strips NUL (\u0000, which jsonb rejects) and repairs lone Unicode surrogates
 * (e.g. an emoji split when trimming text). Without this, a single character can make auditing or saving fail.
 */
/** Text that jsonb/text columns accept: no NUL characters and no lone surrogates. */
export function cleanText(s) {
  // eslint-disable-next-line no-control-regex -- the NUL character is exactly what must be stripped
  return s.replace(/\u0000/g, '').toWellFormed();
}

export function safeJson(value) {
  return JSON.stringify(value, (_k, v) => (typeof v === 'string' ? cleanText(v) : v));
}
