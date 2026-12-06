import { SalesforceError } from './errors.js';
import { soqlId } from './soql.js';

/**
 * Real Salesforce client (REST API) that acts as the signed-in user: every call uses that user's own OAuth token, so their profile,
 * permission sets and sharing decide what they see. Contract (the same the fake follows, see fake.js):
 *   - the actor { org, user } comes first; there is never a shared integration credential;
 *   - a timeout on every call; a rejected token (401) is refreshed once;
 *   - Salesforce error bodies are never passed on: 401/403/404/429/5xx become short Spanish messages;
 *   - lists are cut with LIMIT in the query (first page only) and `total` is the count of that query.
 * The tools' data methods (getCaseContext, ...) need RAYPA's field and object names: until `mapping` provides them they answer 501.
 */
const MESSAGES = {
  403: 'No tienes acceso a ese dato en Salesforce.',
  404: 'No existe ese registro (o no tienes acceso a él).',
  429: 'Salesforce está limitando las consultas. Prueba de nuevo en un minuto.',
};

export class HttpSalesforce {
  #oauth;
  #version;
  #fetch;
  #timeoutMs;

  constructor({ oauth, apiVersion = '63.0', fetchImpl = fetch, timeoutMs = 10_000 }) {
    this.#oauth = oauth;
    this.#version = apiVersion;
    this.#fetch = fetchImpl;
    this.#timeoutMs = timeoutMs;
  }

  /** GET on the data API as this user. `path` starts with `/` (e.g. `/query`). Returns the parsed JSON. */
  get(actor, path, params = {}) {
    return this.#get(actor, path, params, true);
  }

  async #get(actor, path, params, retry) {
    const { token, instanceUrl } = await this.#oauth.accessToken(actor);
    const qs = new URLSearchParams(params).toString();
    let res;
    try {
      res = await this.#fetch(`${instanceUrl}/services/data/v${this.#version}${path}${qs ? `?${qs}` : ''}`, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch {
      throw new SalesforceError('Salesforce no responde ahora mismo. Inténtalo de nuevo en un momento.', 503);
    }
    if (!res.ok) res.body?.cancel().catch(() => {}); // the body of an error is never read: do not hold the socket
    if (res.status === 401 && retry) {
      this.#oauth.invalidate(actor);
      return this.#get(actor, path, params, false);
    }
    if (res.status === 401) throw new SalesforceError('Salesforce ha rechazado la conexión. Vuelve a conectar tu cuenta desde el panel.', 401);
    if (res.status >= 500) throw new SalesforceError('Salesforce no responde ahora mismo. Inténtalo de nuevo en un momento.', 503);
    if (!res.ok) throw new SalesforceError(MESSAGES[res.status] ?? 'Salesforce no ha podido atender la consulta.', res.status);
    return res.json().catch(() => {
      throw new SalesforceError('Salesforce ha devuelto una respuesta que no se entiende.', 502);
    });
  }

  /** Runs a SOQL query (built only with the helpers of soql.js). Returns { total, records } with the first page. */
  async query(actor, soql) {
    const body = await this.get(actor, '/query', { q: soql });
    return { total: body.totalSize ?? body.records?.length ?? 0, records: body.records ?? [] };
  }

  /**
   * Scope of the case's equipment, from the product hierarchy of its asset (Case -> Asset -> Product2). The field names come from RAYPA's Apex
   * (SubgroupSales__c, FamilySales__c, GroupSales__c, Serie__c) and still have to be checked against the real org.
   */
  async getCaseEquipment(actor, { caseId }) {
    const { records } = await this.query(
      actor,
      `SELECT Asset.Product2.SubgroupSales__c, Asset.Product2.FamilySales__c, Asset.Product2.GroupSales__c, Asset.Product2.Serie__c, Asset.Product2.ProductCode FROM Case WHERE Id = '${soqlId(caseId)}' LIMIT 1`,
    );
    if (!records.length) throw new SalesforceError('No existe ese caso (o no tienes acceso a él).', 404);
    const p = records[0].Asset?.Product2;
    if (!p) return { found: false };
    return { found: true, subgroup: p.SubgroupSales__c ?? null, family: p.FamilySales__c ?? null, group: p.GroupSales__c ?? null, series: p.Serie__c ?? null, model: p.ProductCode ?? null };
  }

  #pending() {
    throw new SalesforceError('La consulta a Salesforce todavía no está configurada (faltan los nombres de objetos y campos de RAYPA).', 501);
  }

  getCaseContext() { return this.#pending(); }
  getCaseEmails() { return this.#pending(); }
  getStageAssistant() { return this.#pending(); }
  getStageHistory() { return this.#pending(); }
  getAssetHistory() { return this.#pending(); }
  searchCases() { return this.#pending(); }
  listMyQueue() { return this.#pending(); }
  findContactsAndAssets() { return this.#pending(); }
}
