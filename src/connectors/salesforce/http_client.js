import { SalesforceError } from './errors.js';
import { soqlId, soqlLike, soqlString } from './soql.js';

/**
 * Real Salesforce client (REST API) that acts as the signed-in user: every call uses that user's own OAuth token, so their profile,
 * permission sets and sharing decide what they see. Contract (the same the fake follows, see fake.js):
 *   - the actor { org, user } comes first; there is never a shared integration credential;
 *   - a timeout on every call; a rejected token (401) is refreshed once;
 *   - Salesforce error bodies are never passed on: 401/403/404/429/5xx become short Spanish messages;
 *   - lists are cut with LIMIT in the query (first page only) and `total` is the count of that query.
 * Field and object names are RAYPA's (Case_Stage_History__c, Priority_Score__c, Solution__c...), read from the org metadata; verify them against the sandbox.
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
  #userId;

  /** `userId` (development only) replaces the actor's user in queries about "my" cases: the console admin is not a Salesforce user. */
  constructor({ oauth, apiVersion = '63.0', fetchImpl = fetch, timeoutMs = 10_000, userId = null }) {
    this.#userId = userId;
    this.#oauth = oauth;
    this.#version = apiVersion;
    this.#fetch = fetchImpl;
    this.#timeoutMs = timeoutMs;
  }

  /** GET on the data API as this user. `path` starts with `/` (e.g. `/query`). Returns the parsed JSON. */
  get(actor, path, params = {}) {
    return this.#get(actor, path, params, true);
  }

  async #get(actor, path, params, retry, base = `/services/data/v${this.#version}`) {
    const { token, instanceUrl } = await this.#oauth.accessToken(actor);
    const qs = new URLSearchParams(params).toString();
    let res;
    try {
      res = await this.#fetch(`${instanceUrl}${base}${path}${qs ? `?${qs}` : ''}`, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch {
      throw new SalesforceError('Salesforce no responde ahora mismo. Inténtalo de nuevo en un momento.', 503);
    }
    if (!res.ok) res.body?.cancel().catch(() => {}); // the body of an error is never read: do not hold the socket
    if (res.status === 401 && retry) {
      this.#oauth.invalidate(actor);
      return this.#get(actor, path, params, false, base);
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

  /** Whether this user can see the case (Salesforce sharing applies to the user's own token: no record = no access). */
  async canReadCase(actor, { caseId }) {
    const { records } = await this.query(actor, `SELECT Id FROM Case WHERE Id = '${soqlId(caseId)}' LIMIT 1`);
    return records.length > 0;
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

  /** GET on a custom Apex REST endpoint (`/services/apexrest/...`) as this user. `path` starts with `/`. */
  getApex(actor, path) {
    return this.#get(actor, path, {}, true, '/services/apexrest');
  }

  async #count(actor, from) {
    const { total } = await this.query(actor, `SELECT COUNT() FROM ${from}`);
    return total;
  }

  async getCaseContext(actor, { caseId }) {
    const id = soqlId(caseId);
    const [{ records }, emailCount] = await Promise.all([
      this.query(
        actor,
        `SELECT Id, CaseNumber, Subject, Status, Priority, Origin, Description, CreatedDate, LastModifiedDate, OwnerId, Owner.Name, Account.Name, Contact.Id, Contact.Name, Contact.Email, Contact.Phone, Asset.Id, Asset.Name, Asset.SerialNumber FROM Case WHERE Id = '${id}' LIMIT 1`,
      ),
      this.#count(actor, `EmailMessage WHERE ParentId = '${id}'`),
    ]);
    if (!records.length) throw new SalesforceError('No existe ese caso (o no tienes acceso a él).', 404);
    const c = records[0];
    return {
      ...summaryOf(c),
      origin: c.Origin ?? null,
      description: c.Description ?? null,
      contact: c.Contact && { id: c.Contact.Id, name: c.Contact.Name, email: c.Contact.Email ?? null, phone: c.Contact.Phone ?? null },
      asset: c.Asset && { id: c.Asset.Id, name: c.Asset.Name, serialNumber: c.Asset.SerialNumber ?? null },
      emailCount,
      ageDays: ageDays(c.CreatedDate),
    };
  }

  async getCaseEmails(actor, { caseId, limit }) {
    const id = soqlId(caseId);
    const [{ records }, total] = await Promise.all([
      this.query(actor, `SELECT Id, Incoming, FromAddress, ToAddress, Subject, MessageDate, TextBody FROM EmailMessage WHERE ParentId = '${id}' ORDER BY MessageDate DESC LIMIT ${soqlLimit(limit)}`),
      this.#count(actor, `EmailMessage WHERE ParentId = '${id}'`),
    ]);
    return {
      total,
      emails: records.map((e) => ({ id: e.Id, direction: e.Incoming ? 'incoming' : 'outgoing', from: e.FromAddress ?? null, to: e.ToAddress ?? null, subject: e.Subject ?? null, sentAt: dayOf(e.MessageDate), text: e.TextBody ?? '' })),
    };
  }

  /**
   * The stage assistant is RAYPA's own logic (CaseProcessService.getStageInfo, only callable from Lightning), so it is read through the
   * thin Apex REST class PraxonStageAssistant instead of being copied here: Praxon always says what the case's assistant says.
   */
  async getStageAssistant(actor, { caseId }) {
    const info = await this.getApex(actor, `/praxon/stage/${soqlId(caseId)}`);
    const options = (info.options ?? []).map((o) => ({ status: o.status, label: o.label ?? o.status, missing: o.missing ?? [], ready: Boolean(o.ready) }));
    const missing = info.classification ? info.classificationMissing ?? [] : [...new Set(options.flatMap((o) => o.missing))];
    const ready = options.filter((o) => o.ready);
    return {
      stage: info.statusLabel ?? info.status ?? null,
      managed: Boolean(info.managed),
      guidance: info.guidance ?? null,
      keyFields: info.keyFields ?? [],
      options,
      missing,
      canAdvance: ready.length > 0,
      sla: { dueAt: dayOf(info.slaDue), hours: info.slaHours ?? null, breached: Boolean(info.slaBreached) },
      priorityLevel: info.priorityLevel ?? null,
      suggestions: !info.managed
        ? ['Este caso no usa el proceso de etapas nuevo.']
        : ready.length
          ? [`Puedes avanzar el caso a: ${ready.map((o) => `«${o.label}»`).join(', ')}.`]
          : missing.length
            ? [`Para avanzar falta: ${missing.join(' · ')}.`]
            : ['Desde esta etapa no hay transiciones configuradas.'],
    };
  }

  async getStageHistory(actor, { caseId }) {
    const id = soqlId(caseId);
    const { records } = await this.query(actor, `SELECT Status__c, Entry_Date__c, Exit_Date__c FROM Case_Stage_History__c WHERE Case__c = '${id}' ORDER BY Entry_Date__c ASC LIMIT 100`);
    return {
      stages: records.map((s) => ({
        stage: s.Status__c,
        enteredAt: dayOf(s.Entry_Date__c),
        leftAt: dayOf(s.Exit_Date__c),
        days: Math.max(0, Math.floor(((s.Exit_Date__c ? Date.parse(s.Exit_Date__c) : Date.now()) - Date.parse(s.Entry_Date__c)) / DAY)),
      })),
    };
  }

  async getAssetHistory(actor, { assetId, serialNumber, limit }) {
    const where = assetId ? `Id = '${soqlId(assetId)}'` : `SerialNumber = ${soqlString(serialNumber, 40)}`;
    const { records: assets } = await this.query(actor, `SELECT Id, Name, SerialNumber, InstallDate, Account.Name FROM Asset WHERE ${where} LIMIT 1`);
    if (!assets.length) throw new SalesforceError('No existe ese equipo (o no tienes acceso a él).', 404);
    const a = assets[0];
    const [{ records }, total] = await Promise.all([
      this.query(actor, `SELECT Id, CaseNumber, Subject, Status, CreatedDate, Solution__c FROM Case WHERE AssetId = '${soqlId(a.Id)}' ORDER BY CreatedDate DESC LIMIT ${soqlLimit(limit)}`),
      this.#count(actor, `Case WHERE AssetId = '${soqlId(a.Id)}'`),
    ]);
    return {
      asset: { id: a.Id, name: a.Name, serialNumber: a.SerialNumber ?? null, installedAt: dayOf(a.InstallDate), account: a.Account?.Name ?? null },
      total,
      cases: records.map((c) => ({ id: c.Id, number: c.CaseNumber, subject: c.Subject ?? null, status: c.Status, createdAt: dayOf(c.CreatedDate), resolution: c.Solution__c ?? null })),
    };
  }

  /** Case numbers and subjects only: Description is a long text area, which Salesforce cannot filter on. */
  async searchCases(actor, { text, status, limit }) {
    const where = [`(CaseNumber LIKE ${soqlLike(text)} OR Subject LIKE ${soqlLike(text)})`, ...(status ? [`Status = ${soqlString(status, 40)}`] : [])].join(' AND ');
    const [{ records }, total] = await Promise.all([
      this.query(actor, `SELECT ${CASE_SUMMARY} FROM Case WHERE ${where} ORDER BY LastModifiedDate DESC LIMIT ${soqlLimit(limit)}`),
      this.#count(actor, `Case WHERE ${where}`),
    ]);
    return { total, cases: records.map(summaryOf) };
  }

  /** Open cases owned by the user or by a queue they are a DIRECT member of (queues that contain a public group or role are not followed), ordered by RAYPA's priority score (oldest first on ties). */
  async listMyQueue(actor, { limit }) {
    const user = soqlId(this.#userId ?? actor.user);
    const where = `IsClosed = false AND (OwnerId = '${user}' OR OwnerId IN (SELECT GroupId FROM GroupMember WHERE UserOrGroupId = '${user}'))`;
    const [{ records }, total] = await Promise.all([
      this.query(actor, `SELECT ${CASE_SUMMARY} FROM Case WHERE ${where} ORDER BY Priority_Score__c DESC NULLS LAST, CreatedDate ASC LIMIT ${soqlLimit(limit)}`),
      this.#count(actor, `Case WHERE ${where}`),
    ]);
    return { total, cases: records.map((c) => ({ ...summaryOf(c), mine: String(c.OwnerId).slice(0, 15) === user.slice(0, 15), ageDays: ageDays(c.CreatedDate) })) };
  }

  async findContactsAndAssets(actor, { text, limit }) {
    const [contacts, assets] = await Promise.all([
      this.query(actor, `SELECT Id, Name, Email, Phone, Account.Name FROM Contact WHERE Name LIKE ${soqlLike(text)} OR Email LIKE ${soqlLike(text)} ORDER BY Name LIMIT ${soqlLimit(limit)}`),
      this.query(actor, `SELECT Id, Name, SerialNumber, Account.Name FROM Asset WHERE Name LIKE ${soqlLike(text)} OR SerialNumber LIKE ${soqlLike(text)} ORDER BY Name LIMIT ${soqlLimit(limit)}`),
    ]);
    return {
      contacts: contacts.records.map((c) => ({ id: c.Id, name: c.Name, email: c.Email ?? null, phone: c.Phone ?? null, account: c.Account?.Name ?? null })),
      assets: assets.records.map((a) => ({ id: a.Id, name: a.Name, serialNumber: a.SerialNumber ?? null, account: a.Account?.Name ?? null })),
    };
  }
}

const DAY = 86_400_000;
const CASE_SUMMARY = 'Id, CaseNumber, Subject, Status, Priority, OwnerId, Owner.Name, Account.Name, CreatedDate, LastModifiedDate';

const dayOf = (iso) => (iso ? String(iso).slice(0, 10) : null);
const ageDays = (iso) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / DAY));
/** A number that goes into a query: only a small positive integer. */
const soqlLimit = (n) => Math.min(Math.max(Math.trunc(Number(n)) || 5, 1), 200);

/** The case's stage is its Status (the process of RAYPA moves the case through Status values). Queues own cases with a 00G id. */
function summaryOf(c) {
  const queue = String(c.OwnerId ?? '').startsWith('00G');
  return {
    id: c.Id,
    number: c.CaseNumber,
    subject: c.Subject ?? null,
    status: c.Status,
    priority: c.Priority ?? null,
    stage: c.Status,
    owner: queue ? { queue: c.Owner?.Name ?? null } : { userId: c.OwnerId },
    account: c.Account?.Name ?? null,
    createdAt: dayOf(c.CreatedDate),
    updatedAt: dayOf(c.LastModifiedDate),
  };
}
