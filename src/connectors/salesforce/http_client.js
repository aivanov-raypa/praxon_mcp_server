import { SalesforceError } from './errors.js';
import { LINK_OBJECTS } from './links.js';
import { soqlId, soqlLike, soqlString } from './soql.js';
import { cut, stripUnsafe } from './text.js';

/**
 * Real Salesforce client (REST API) that acts as the signed-in user: every call uses that user's own OAuth token, so their profile,
 * permission sets and sharing decide what they see. Contract (the same the fake follows, see fake.js):
 *   - the actor { org, user } comes first; there is never a shared integration credential;
 *   - a timeout on every call; a rejected token (401) is refreshed once;
 *   - Salesforce error bodies are never passed on: 401/403/404/429/5xx become short Spanish messages;
 *   - lists are cut with LIMIT in the query (first page only) and `total` is the count of that query.
 * Field and object names are RAYPA's (Case_Stage_History__c, Priority_Score__c, Solution__c...), read from the org metadata; verify them against the sandbox.
 */
const APEX = '/services/apexrest';
const API = '/praxon/v1';
const UNCONFIRMED = 'Salesforce no ha confirmado la operación. Comprueba el estado antes de repetirla.';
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
  #debug;

  /** `userId` (development only) replaces the actor's user in queries about "my" cases: the console admin is not a Salesforce user. */
  constructor({ oauth, apiVersion = '63.0', fetchImpl = fetch, timeoutMs = 10_000, userId = null, debug = false }) {
    this.#userId = userId;
    this.#debug = debug;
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
    return this.#request(actor, { method: 'GET', base, path, params, retry });
  }

  /**
   * One HTTP call as this user. Only a rejected token (401) is repeated, once and with a fresh token: Salesforce refused it before doing
   * anything. A 5xx or a network error is never repeated here, because a POST may already have been applied.
   */
  async #request(actor, { method, base, path, params = {}, body, retry }) {
    const { token, instanceUrl } = await this.#oauth.accessToken(actor);
    const qs = new URLSearchParams(params).toString();
    const write = method !== 'GET';
    const headers = { authorization: `Bearer ${token}`, accept: 'application/json', ...(write ? { 'content-type': 'application/json' } : {}) };
    let res;
    try {
      res = await this.#fetch(`${instanceUrl}${base}${path}${qs ? `?${qs}` : ''}`, { method, headers, ...(write ? { body: JSON.stringify(body ?? {}) } : {}), signal: AbortSignal.timeout(this.#timeoutMs) });
    } catch {
      throw new SalesforceError(write ? UNCONFIRMED : 'Salesforce no responde ahora mismo. Inténtalo de nuevo en un momento.', 503);
    }
    let detail = '';
    if (!res.ok && (this.#debug || (base === APEX && res.status === 400))) detail = await res.text().catch(() => '');
    if (!res.ok && this.#debug) {
      // Development only: the real reason goes to the server's terminal (never to the model or the chat), cut and without the token.
      console.error('[salesforce:dev]', res.status, decodeURIComponent(`${path}${qs ? `?${qs}` : ''}`).slice(0, 600), detail.slice(0, 600));
    } else if (!res.ok && !detail) res.body?.cancel().catch(() => {}); // the body of an error is never read: do not hold the socket
    if (res.status === 401 && retry) {
      this.#oauth.invalidate(actor);
      return this.#request(actor, { method, base, path, params, body, retry: false });
    }
    if (res.status === 401) throw new SalesforceError('Salesforce ha rechazado la conexión. Vuelve a conectar tu cuenta desde el panel.', 401);
    if (res.status >= 500) throw new SalesforceError(write ? UNCONFIRMED : 'Salesforce no responde ahora mismo. Inténtalo de nuevo en un momento.', 503);
    if (base === APEX && res.status === 400 && /invalid_id/.test(detail)) throw new SalesforceError('El identificador no es válido.', 400, { code: 'invalid_id' });
    if (!res.ok) throw new SalesforceError(MESSAGES[res.status] ?? 'Salesforce no ha podido atender la consulta.', res.status);
    return res.json().catch(() => {
      throw new SalesforceError('Salesforce ha devuelto una respuesta que no se entiende.', 502);
    });
  }

  /**
   * Call to PraxonApi (`/services/apexrest/praxon/v1`) and its envelope: `{ok:true,data}` gives `data`; `{ok:false,code,message,missing}` becomes a
   * SalesforceError (409 conflict, 422 anything else). The Apex message is Spanish and meant for the user; it is cleaned and cut, never the raw body.
   */
  async #api(actor, method, path, { params, body } = {}) {
    const res = await this.#request(actor, { method, base: APEX, path: `${API}${path}`, params, body, retry: true });
    if (res?.ok === true) return res.data ?? {};
    if (res?.ok === false) {
      const code = typeof res.code === 'string' ? res.code.slice(0, 30) : 'rule';
      const message = cut(stripUnsafe(res.message, { keepLines: false }), 500).trim() || 'Salesforce ha rechazado la operación.';
      const missing = Array.isArray(res.missing) ? res.missing.slice(0, 30).map((m) => cut(stripUnsafe(m), 300)) : [];
      throw new SalesforceError(message, code === 'conflict' ? 409 : 422, { code, missing });
    }
    throw new SalesforceError('Salesforce ha devuelto una respuesta que no se entiende.', 502);
  }

  #post(actor, path, body) {
    return this.#api(actor, 'POST', path, { body });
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
    return this.#get(actor, path, {}, true, APEX);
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
   * Apex REST class PraxonApi (`GET /case/{id}/stage`) instead of being copied here: Praxon always says what the case's assistant says.
   */
  async getStageAssistant(actor, { caseId }) {
    const data = await this.#api(actor, 'GET', `/case/${soqlId(caseId)}/stage`);
    const info = data.stage ?? data;
    const options = (info.options ?? []).map((o) => ({ status: o.status, label: o.label ?? o.status, missing: o.missing ?? [], ready: Boolean(o.ready) }));
    const missing = info.classification ? info.classificationMissing ?? [] : [...new Set(options.flatMap((o) => o.missing))];
    const ready = options.filter((o) => o.ready);
    const managed = Boolean(info.managed ?? true);
    return {
      stage: info.statusLabel ?? info.status ?? null,
      managed,
      guidance: info.guidance ?? null,
      keyFields: info.keyFields ?? [],
      options,
      missing,
      canAdvance: ready.length > 0,
      sla: { dueAt: dayOf(info.sla?.dueAt ?? info.slaDue), hours: info.sla?.hours ?? info.slaHours ?? null, breached: Boolean(info.sla?.breached ?? info.slaBreached) },
      priorityLevel: info.priorityLevel ?? null,
      suggestions: !managed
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
    // Salesforce does not allow a semi-join inside an OR: the user's queues are read first and listed as owners.
    const { records: groups } = await this.query(actor, `SELECT GroupId FROM GroupMember WHERE UserOrGroupId = '${user}' AND Group.Type = 'Queue' LIMIT 200`);
    const owners = [user, ...groups.map((g) => soqlId(g.GroupId))];
    const where = `IsClosed = false AND OwnerId IN (${owners.map((o) => `'${o}'`).join(', ')})`;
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
  // ---- Case operations (PraxonApi, CS/SAT). Reads return the envelope's data; writes never retry after a 5xx or a network error. ----

  async getCaseOverview(actor, { caseId }) {
    return this.#api(actor, 'GET', `/case/${soqlId(caseId)}/overview`);
  }

  async getCaseWork(actor, { caseId }) {
    return this.#api(actor, 'GET', `/case/${soqlId(caseId)}/work`);
  }

  /**
   * Browser link (Lightning record page) of a record, built from the instance this user's token belongs to.
   * It makes no Salesforce call: the type is a closed list and the id is validated, so it can never point anywhere else.
   */
  async recordUrl(actor, { objectType, id }) {
    if (!LINK_OBJECTS.has(objectType)) throw new SalesforceError('Ese tipo de registro no tiene enlace.', 422, { code: 'invalid' });
    const rid = soqlId(id);
    const { instanceUrl } = await this.#oauth.accessToken(actor);
    return { url: `${instanceUrl}/lightning/r/${objectType}/${rid}/view` };
  }

  async getRelatedCases(actor, { caseId }) {
    return this.#api(actor, 'GET', `/case/${soqlId(caseId)}/related`);
  }

  async getCaseNotes(actor, { caseId, limit }) {
    return this.#api(actor, 'GET', `/case/${soqlId(caseId)}/notes`, { params: { limit: String(Math.min(Math.max(Math.trunc(Number(limit)) || 10, 1), 50)) } });
  }

  async getCaseFiles(actor, { caseId }) {
    return this.#api(actor, 'GET', `/case/${soqlId(caseId)}/files`);
  }

  async takeCase(actor, { caseId }) {
    return this.#post(actor, `/case/${soqlId(caseId)}/take`, {});
  }

  async assignCase(actor, { caseId, ownerId }) {
    return this.#post(actor, `/case/${soqlId(caseId)}/assign`, { ownerId: ownerRef(ownerId) });
  }

  async changeCaseStatus(actor, { caseId, status, expectedStatus }) {
    return this.#post(actor, `/case/${soqlId(caseId)}/status`, { status: text(status, 80, 'estado'), ...expected(expectedStatus) });
  }

  async classifyCase(actor, { caseId, recordType, fields }) {
    return this.#post(actor, `/case/${soqlId(caseId)}/classify`, { recordType: text(recordType, 80, 'tipo de caso'), ...(fields ? { fields: fieldMap(fields) } : {}) });
  }

  async updateCaseFields(actor, { caseId, fields, expectedStatus }) {
    return this.#post(actor, `/case/${soqlId(caseId)}/fields`, { fields: fieldMap(fields), ...expected(expectedStatus) });
  }

  async addCaseNote(actor, { caseId, body }) {
    return this.#post(actor, `/case/${soqlId(caseId)}/note`, { body: text(body, 4000, 'nota') });
  }

  async sendCaseEmail(actor, { caseId, to, cc, subject, body, attachmentIds }) {
    const toList = emails(to);
    const ccList = emails(cc ?? []);
    if (!toList.length || toList.length + ccList.length > 5) throw invalid('Indica entre 1 y 5 destinatarios.');
    return this.#post(actor, `/case/${soqlId(caseId)}/email`, {
      to: toList,
      ...(ccList.length ? { cc: ccList } : {}),
      subject: oneLineText(subject, 200, 'asunto'),
      body: text(body, 20_000, 'cuerpo'),
      ...(attachmentIds?.length ? { attachmentIds: attachmentIds.map(soqlId) } : {}),
    });
  }

  async createRelatedCase(actor, { caseId, mode, subject, description, reason }) {
    if (!['purchase', 'derived'].includes(mode)) throw invalid('Tipo de caso relacionado no válido.');
    return this.#post(actor, `/case/${soqlId(caseId)}/related`, { mode, subject: text(subject, 255, 'asunto'), ...optText({ description }, 32_000), ...optText({ reason }, 80) });
  }

  async logCaseTime(actor, { caseId, minutes, subject }) {
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 960) throw invalid('Los minutos deben ser un entero entre 1 y 960.');
    return this.#post(actor, `/case/${soqlId(caseId)}/time`, { minutes, subject: text(subject, 255, 'asunto') });
  }

  async createWorkOrder(actor, { caseId, subject, description, workSubtype }) {
    if (!['Taller', 'On-site', 'Videollamada'].includes(workSubtype)) throw invalid('Subtipo de orden de trabajo no válido.');
    return this.#post(actor, `/case/${soqlId(caseId)}/work-order`, { subject: text(subject, 255, 'asunto'), ...optText({ description }, 32_000), workSubtype });
  }

  async createServiceAppointment(actor, { caseId, workOrderId, subject, earliestStart, dueDate, durationMinutes }) {
    if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440) throw invalid('La duración no es válida.');
    return this.#post(actor, `/case/${soqlId(caseId)}/appointment`, {
      ...(workOrderId ? { workOrderId: soqlId(workOrderId) } : {}),
      subject: text(subject, 255, 'asunto'),
      earliestStart: isoDate(earliestStart),
      dueDate: isoDate(dueDate),
      durationMinutes,
    });
  }

  async linkAsset(actor, { caseId, assetId }) {
    return this.#post(actor, `/case/${soqlId(caseId)}/asset`, { assetId: soqlId(assetId) });
  }

  // ---- Commercial part: opportunity -> quote from a case. Praxon never sends, approves or changes the status of a quote. ----

  async getCaseQuotes(actor, { caseId }) {
    return this.#api(actor, 'GET', `/case/${soqlId(caseId)}/quotes`);
  }

  async getAccountOpportunities(actor, { accountId, open = true }) {
    return this.#api(actor, 'GET', `/account/${soqlId(accountId)}/opportunities`, { params: { open: String(open !== false) } });
  }

  async getQuoteLines(actor, { quoteId }) {
    return this.#api(actor, 'GET', `/quote/${soqlId(quoteId)}/lines`);
  }

  async searchQuoteProducts(actor, { quoteId, q }) {
    return this.#api(actor, 'GET', '/products/search', { params: { q: text(q, 80, 'búsqueda', 2), quoteId: soqlId(quoteId) } });
  }

  async getQuoteAccessories(actor, { quoteId, productId }) {
    return this.#api(actor, 'GET', `/quote/${soqlId(quoteId)}/accessories`, { params: { productId: soqlId(productId) } });
  }

  async getFavoriteQuotes(actor, { opportunityId, group, lang }) {
    return this.#api(actor, 'GET', `/opportunity/${soqlId(opportunityId)}/favorites`, { params: { ...(group ? { group: text(group, 80, 'grupo') } : {}), ...(lang ? { lang: text(lang, 10, 'idioma') } : {}) } });
  }

  async getQuotePdfLink(actor, { quoteId, mode = 'quote' }) {
    if (!['quote', 'quoteacc', 'proforma'].includes(mode)) throw invalid('Modo de PDF no válido.');
    return this.#api(actor, 'GET', `/quote/${soqlId(quoteId)}/pdf-link`, { params: { mode } });
  }

  async createCaseOpportunity(actor, { caseId, brand, name }) {
    if (brand != null && !['RAYPA', 'TERRA'].includes(brand)) throw invalid('Marca no válida.');
    return this.#post(actor, `/case/${soqlId(caseId)}/opportunity`, { ...(brand ? { brand } : {}), ...optText({ name }, 120) });
  }

  async createCaseQuote(actor, { caseId, opportunityId, name, reopen }) {
    return this.#post(actor, `/case/${soqlId(caseId)}/quote`, { opportunityId: soqlId(opportunityId), ...optText({ name }, 120), ...(reopen === false ? { reopen: false } : {}) });
  }

  async addQuoteLine(actor, { quoteId, productId, quantity, discount }) {
    return this.#post(actor, `/quote/${soqlId(quoteId)}/line`, { productId: soqlId(productId), ...amounts({ quantity, discount }) });
  }

  async updateQuoteLine(actor, { quoteId, lineId, quantity, discount }) {
    const a = amounts({ quantity, discount });
    if (!Object.keys(a).length) throw invalid('Indica la cantidad o el descuento.');
    return this.#post(actor, `/quote/${soqlId(quoteId)}/line/${soqlId(lineId)}`, a);
  }

  async removeQuoteLines(actor, { quoteId, lineIds }) {
    if (!Array.isArray(lineIds) || !lineIds.length || lineIds.length > 50) throw invalid('Indica entre 1 y 50 líneas.');
    return this.#post(actor, `/quote/${soqlId(quoteId)}/lines/delete`, { lineIds: lineIds.map(soqlId) });
  }

  async addQuoteAccessories(actor, { quoteId, parentLineId, productIds }) {
    if (!Array.isArray(productIds) || !productIds.length || productIds.length > 50) throw invalid('Indica entre 1 y 50 accesorios.');
    return this.#post(actor, `/quote/${soqlId(quoteId)}/accessories`, { parentLineId: soqlId(parentLineId), productIds: productIds.map(soqlId) });
  }

  async createQuoteFromFavorite(actor, { opportunityId, favoriteQuoteId, name, lineIds, caseId }) {
    return this.#post(actor, `/opportunity/${soqlId(opportunityId)}/from-favorite`, {
      favoriteQuoteId: soqlId(favoriteQuoteId),
      name: text(name, 120, 'nombre'),
      ...(lineIds?.length ? { lineIds: lineIds.map(soqlId) } : {}),
      caseId: soqlId(caseId),
    });
  }
}

const invalid = (message) => new SalesforceError(message, 422, { code: 'invalid' });
/** A required text of 1..max characters (new lines kept). */
function text(value, max, label, min = 1) {
  const s = stripUnsafe(value, { keepLines: true }).trim();
  if (s.length < min || s.length > max) throw invalid(`El campo «${label}» debe tener entre ${min} y ${max} caracteres.`);
  return s;
}
/** A required text that must fit on one line (the Apex refuses a subject with line breaks). */
function oneLineText(value, max, label) {
  const s = text(value, max, label);
  if (/[\r\n]/.test(s)) throw invalid(`El campo «${label}» debe ir en una sola línea.`);
  return s;
}
function optText(obj, max) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) if (v != null && String(v).trim()) out[k] = text(v, max, k);
  return out;
}
const expected = (status) => (status ? { expected: { status: text(status, 80, 'estado esperado') } } : {});
/** The owner of a case: a user (005) or a queue (00G) only. */
function ownerRef(id) {
  const v = soqlId(id);
  if (!/^(005|00G)/.test(v)) throw invalid('Solo se puede asignar a un usuario o a una cola.');
  return v;
}
/** Field values: names of the API only (letters, digits, underscore); the Apex decides which are writable. */
function fieldMap(fields) {
  const entries = fields && typeof fields === 'object' && !Array.isArray(fields) ? Object.entries(fields) : [];
  if (!entries.length || entries.length > 30) throw invalid('Indica los campos a modificar.');
  return Object.fromEntries(
    entries.map(([k, v]) => {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(k)) throw invalid('Nombre de campo no válido.');
      if (v !== null && !['string', 'number', 'boolean'].includes(typeof v)) throw invalid('Valor de campo no válido.');
      return [k, typeof v === 'string' ? cut(stripUnsafe(v, { keepLines: true }), 32_000) : v];
    }),
  );
}
const EMAIL = /^[^\s@<>,;"]{1,64}@[^\s@<>,;"]{1,190}$/;
function emails(list) {
  if (!Array.isArray(list)) throw invalid('Destinatarios no válidos.');
  return list.map((e) => {
    const v = String(e ?? '').trim();
    if (!EMAIL.test(v)) throw invalid('Hay un correo de destinatario que no es válido.');
    return v;
  });
}
/** The Apex only accepts a full ISO 8601 date-time: any parseable date is sent as UTC (`2026-12-10T08:00:00.000Z`). */
function isoDate(v) {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  if (!Number.isFinite(t)) throw invalid('Fecha no válida.');
  return new Date(t).toISOString();
}
function amounts({ quantity, discount }) {
  const out = {};
  if (quantity != null) {
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 100_000) throw invalid('Cantidad no válida.');
    out.quantity = quantity;
  }
  if (discount != null) {
    if (!Number.isFinite(discount) || discount < 0 || discount > 100) throw invalid('Descuento no válido.');
    out.discount = discount;
  }
  return out;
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
