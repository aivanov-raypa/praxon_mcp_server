/**
 * Equipment scope of a knowledge document, taken from the Salesforce product hierarchy (Asset -> Product2):
 * subgroup (SubgroupSales__c) > family (FamilySales__c) > group (GroupSales__c) > series (Serie__c) > model (ProductCode).
 * A document applies to the equipment when EVERY field it sets equals the equipment's. A field it leaves empty means "any".
 * So a document with only a family applies to the whole family, and one with a model only to that model.
 */
export const SCOPE_FIELDS = ['subgroup', 'family', 'group', 'series', 'model'];

/** Ranking: reciprocal rank fusion of the vector order and the text order, plus a small boost for the more specific document. */
export const RRF_K = 60;
export const SPECIFICITY_WEIGHT = 0.003;

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : null);

export function normalizeScope(input) {
  return Object.fromEntries(SCOPE_FIELDS.map((f) => [f, clean(input?.[f])]));
}

/** A document (or a lookup) needs at least one field: a document without scope would apply to every equipment. */
export const hasScope = (scope) => SCOPE_FIELDS.some((f) => scope?.[f]);

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/** Does a document with this scope apply to this equipment? */
export function applies(docScope, equipment) {
  return SCOPE_FIELDS.every((f) => !docScope[f] || (equipment[f] && same(docScope[f], equipment[f])));
}

/** 1 (subgroup) to 5 (model): how specific the document is. A model manual outranks a family guide of similar relevance. */
export function specificity(docScope) {
  for (let i = SCOPE_FIELDS.length - 1; i >= 0; i--) if (docScope[SCOPE_FIELDS[i]]) return i + 1;
  return 0;
}

export const levelName = (docScope) => SCOPE_FIELDS[specificity(docScope) - 1] ?? null;
