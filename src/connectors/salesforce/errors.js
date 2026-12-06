/** Error of a Salesforce operation. `status` follows HTTP (400 bad input, 403 no access, 404 not found). The message is shown to the user. */
export class SalesforceError extends Error {
  constructor(message, status = 500) {
    super(message);
    this.name = 'SalesforceError';
    this.status = status;
  }
}
