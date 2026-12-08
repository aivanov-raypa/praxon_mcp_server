/**
 * Error of a Salesforce operation. `status` follows HTTP (400 bad input, 403 no access, 404 not found, 409 the expected state no longer holds,
 * 422 the business rules refuse it). The message is shown to the user. `code` and `missing` come from PraxonApi's envelope
 * (requirements | rule | conflict | not_allowed | invalid); `missing` lists the unmet requirements.
 */
export class SalesforceError extends Error {
  constructor(message, status = 500, { code = null, missing = [] } = {}) {
    super(message);
    this.name = 'SalesforceError';
    this.status = status;
    this.code = code;
    this.missing = missing;
  }
}
