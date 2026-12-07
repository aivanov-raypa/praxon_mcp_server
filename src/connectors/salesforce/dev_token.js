/**
 * DEVELOPMENT ONLY (SALESFORCE_MODE=dev): one fixed access token of a sandbox (e.g. from `sf org display --target-org <alias> --verbose`)
 * stands in for the per-user OAuth, so the read tools can be tried from the admin console's chat without the LWC.
 * Config refuses it outside NODE_ENV=development|test and for any instance that is not a sandbox. The token is never logged or shown.
 */
export class StaticTokenOAuth {
  #token;
  #instanceUrl;

  constructor({ token, instanceUrl }) {
    this.#token = token;
    this.#instanceUrl = instanceUrl.replace(/\/+$/, '');
  }

  async accessToken() {
    return { token: this.#token, instanceUrl: this.#instanceUrl };
  }

  /** A fixed token cannot be refreshed: when it expires (about 2 hours) the call fails with the usual "reconnect" message. */
  invalidate() {}

  async isConnected() {
    return true;
  }
}

/** Sandbox instances only: https://<name>.sandbox.my.salesforce.com */
export const SANDBOX_URL = /^https:\/\/[a-z0-9-]+\.sandbox\.my\.salesforce\.com\/?$/i;
