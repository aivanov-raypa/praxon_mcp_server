import { SF_ID } from '../../lib/salesforce.js';
import { SalesforceError } from './errors.js';
import { cut, stripUnsafe } from './text.js';

/**
 * Helpers for the future HTTP client: everything that goes into a SOQL query is validated or escaped here,
 * never concatenated as received (the values come from the model, which can be steered by customer emails).
 */

/** Salesforce record id (15 or 18 characters): the single definition, reused by the tool inputs. */
export { SF_ID };

/** A Salesforce record id (15 or 18 characters). Anything else is rejected, so it can be put in a query safely. */
export function soqlId(value) {
  const id = String(value ?? '').trim();
  if (!SF_ID.test(id)) throw new SalesforceError('El identificador no es válido.', 400);
  return id;
}

/** A string literal for SOQL: escapes the backslash and the quote, drops control characters and cuts it. */
export function soqlString(value, max = 100) {
  const s = cut(stripUnsafe(value), max);
  return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** The content of a LIKE: like soqlString, and `%` and `_` are escaped so the user cannot widen the search. */
export function soqlLike(value, max = 80) {
  const s = cut(stripUnsafe(value), max);
  return `'%${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[%_]/g, (c) => `\\${c}`)}%'`;
}

/** A value from a closed list (picklists, orderings): anything outside it is rejected. */
export function soqlOneOf(value, allowed) {
  if (!allowed.includes(value)) throw new SalesforceError('Valor no permitido.', 400);
  return value;
}
