/**
 * What of a tool call goes into the audit. For Salesforce the arguments are chosen by the model from customer text,
 * so only ids and counters are kept (ids must look like Salesforce ids); everything else is listed by name only.
 * Errors of a Salesforce tool are logged only when they are our own controlled messages.
 */
import { SF_ID } from '../lib/salesforce.js';

const SF_ARGS = new Set(['caseId', 'assetId', 'limit', 'quoteId', 'opportunityId', 'ownerId', 'workOrderId', 'parentLineId', 'productId']);

export function auditArgs(tool, args) {
  if (tool?.connector !== 'salesforce' || !args || typeof args !== 'object') return args;
  const kept = {};
  const omitted = [];
  for (const [key, value] of Object.entries(args)) {
    const safe = SF_ARGS.has(key) && (Number.isInteger(value) || (typeof value === 'string' && SF_ID.test(value)));
    if (safe) kept[key] = value;
    else omitted.push(String(key).slice(0, 40));
  }
  return omitted.length ? { ...kept, omitted } : kept;
}

/** What the model (and through it the user) sees when a tool fails: for Salesforce only our own controlled messages. */
export function toolErrorMessage(tool, err) {
  if (tool?.connector === 'salesforce' && err?.name !== 'SalesforceError') return 'La herramienta no ha podido completar la consulta. Inténtalo de nuevo en un momento.';
  return err.message;
}

/** Business refusals carry text written by Salesforce rules (addresses, field values): only the code is logged. */
const BUSINESS_CODES = new Set(['requirements', 'rule', 'conflict', 'not_allowed', 'invalid']);

export function auditError(tool, err) {
  if (tool?.connector === 'salesforce' && err?.name !== 'SalesforceError') return 'error de la herramienta';
  if (tool?.connector === 'salesforce' && BUSINESS_CODES.has(err.code)) return `rechazado por Salesforce (${err.code}${err.status ? `, ${err.status}` : ''})`;
  return err.message;
}
