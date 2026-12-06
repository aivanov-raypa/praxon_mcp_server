/**
 * Text coming from Salesforce (or going into a query) is cleaned in one place:
 * control, format (zero-width, bidi, Unicode tags), private-use and unassigned characters and line/paragraph separators are replaced,
 * and cutting never leaves half a surrogate pair (it would make the model request invalid).
 */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu;

/** Replaces unsafe characters with a space (new lines and tabs are kept when `keepLines` is set). */
export function stripUnsafe(value, { keepLines = false } = {}) {
  const s = String(value ?? '').toWellFormed();
  return s.replace(UNSAFE, (c) => (keepLines && (c === '\n' || c === '\t') ? c : ' '));
}

/** Cuts to `max` UTF-16 units (ellipsis included when `ellipsis`) without splitting a character. */
export function cut(text, max, { ellipsis = false } = {}) {
  if (text.length <= max) return text;
  const end = ellipsis ? max - 1 : max;
  let s = text.slice(0, end);
  if (/[\ud800-\udbff]$/.test(s)) s = s.slice(0, -1);
  return ellipsis ? `${s}…` : s;
}
