import { createServer as createHttpServer } from 'node:http';
import { prepararContextoPR } from '../agents/contexto.js';
import { WebSocketServer } from 'ws';
import { clientMessage } from './protocol.js';
import { SessionStore } from '../engine/session.js';
import { isLoopback, pairPage } from './pairing.js';
import { DeviceAuth } from '../auth/devices.js';
import { RateLimiter } from './rate_limiter.js';
import { SlidingWindow } from './sliding_window.js';
import { HttpError, readJsonBody, sendJson } from '../http/helpers.js';
import { MessageThrottle } from './throttle.js';
import { clientIp } from './client-ip.js';
import { isSalesforceIdentity, ownerKey, runAsUser } from '../engine/identity.js';
import { canUse, hasGroup } from '../tools/groups.js';
import { auditArgs, auditError, toolErrorMessage } from '../audit/args.js';
import { TicketError, ticketFromProtocols } from '../auth/ticket.js';
import { isAdminTicket } from '../admin/ws-tickets.js';

/** Restricted entries: text conversation only. Everything else (panels, agents, proposals, usage, dictation, voice) is out. */
const RESTRICTED_KINDS = new Set(['gateway', 'salesforce']);
/** Messages a restricted connection accepts. */
const WEB_MESSAGES = new Set(['user_text', 'confirm', 'cancel']);

const SESSION_MAX_IDLE_MS = 12 * 60 * 60 * 1000;

const REVERIFY_MS = 60_000;
export const ADMIN_ORG = 'admin';

/**
 * WebSocket server (/ws) + /health. Authentication happens in the handshake (HTTP 401):
 * without a valid token the WebSocket is never opened.
 */
export function createServer({
  config,
  orchestrator,
  audit,
  triage = null,
  agents = null,
  usage = null,
  panels = null,
  registry = null,
  sessions = new SessionStore(),
  myraypa = null,
  auth = new DeviceAuth({ config, myraypa }),
  redeemLimiter = new RateLimiter(),
  // Ticket SIGNATURE failures per IP: separate, wide limit. Format failures do not count (they are free to forge) and never block other entries.
  ticketLimiter = new RateLimiter({ max: config.SF_TICKET_FAIL_MAX ?? 300, windowMs: 10 * 60_000 }),
  authLimiter = new RateLimiter({ max: config.AUTH_FAIL_MAX ?? 20, windowMs: (config.AUTH_FAIL_WINDOW_MINUTES ?? 10) * 60_000 }),
  stt = null,
  voice = null,
  onConnection = null,
  onSessionEnd = null,
  ticketVerifier = null,
  conversations = null,
  admin = null,
  adminTickets = null,
  adminSessionAlive = null,
  adminLimiter = new RateLimiter({ max: config.AUTH_FAIL_MAX ?? 20, windowMs: (config.AUTH_FAIL_WINDOW_MINUTES ?? 10) * 60_000 }),
  sfOAuth = null,
  healthCheck = null,
}) {
  // The health check result is reused for a few seconds: /health is public and must not turn into database load.
  let health = { at: 0, promise: null };
  const cachedHealth = () => {
    if (!healthCheck) return Promise.resolve();
    if (!health.promise || Date.now() - health.at > 5000) health = { at: Date.now(), promise: Promise.resolve(healthCheck()) };
    return health.promise;
  };
  // Real client address (behind Nginx every socket peer is the proxy): used to limit and to audit.
  const ipOf = (req) => clientIp(req, config.ADMIN_TRUST_PROXY ?? 0);
  // The app's fixed phrases repeat (e.g. "No te he entendido. Di confirmo o cancela."): they are cached to avoid paying for synthesis each time.
  const phrases = new Map();
  async function synthesizePhrase(text) {
    const hit = phrases.get(text);
    if (hit) return hit;
    const audio = await voice.synthesize(text).catch(() => null);
    if (audio && text.length <= 160) {
      phrases.set(text, audio);
      if (phrases.size > 60) phrases.delete(phrases.keys().next().value);
    }
    return audio;
  }

  /** POST /pair/redeem { code, deviceName }: exchanges the MyRAYPA QR code for the device token. */
  async function redeem(req, res) {
    if (!redeemLimiter.take(ipOf(req))) return sendJson(res, 429, { message: 'Demasiados intentos. Espera unos minutos.' });
    let body;
    try {
      // The Android app's redeem call keeps working as before: no content-type requirement on this legacy route.
      body = await readJsonBody(req, 2048, { requireJsonType: false });
    } catch (err) {
      return sendJson(res, err instanceof HttpError ? err.status : 400, { message: err instanceof HttpError && err.status === 413 ? 'Petición demasiado grande.' : 'Petición no válida.' });
    }
    try {
      const out = await myraypa.redeemDevice(String(body.code ?? ''), String(body.deviceName ?? '').slice(0, 80));
      log({ event: 'device_paired', deviceId: out.deviceId, name: out.name, remote: ipOf(req) });
      return sendJson(res, 200, { token: out.token, deviceId: out.deviceId, name: config.ASSISTANT_NAME });
    } catch (err) {
      const status = err.status === 400 || err.status === 401 ? err.status : 502;
      if (status === 502) console.error('[emparejar]', err.message);
      log({ event: 'device_pair_failed', status, remote: ipOf(req) });
      return sendJson(res, status, { message: status === 502 ? 'No he podido contactar con MyRAYPA.' : 'El código no es válido o ha caducado.' });
    }
  }

  const http = createHttpServer((req, res) => {
    if (admin && /^\/admin(?:[/?]|$)/.test(req.url)) {
      admin(req, res).catch(() => res.headersSent || sendJson(res, 500, { message: 'Error interno.' }));
    } else if (sfOAuth && /^\/sf\/oauth\/(?:start|status|disconnect|callback)(?:\?|$)/.test(req.url)) {
      sfOAuth(req, res).catch(() => res.headersSent || sendJson(res, 500, { message: 'Error interno.' }));
    } else if (req.method === 'POST' && req.url === '/pair/redeem' && myraypa) {
      redeem(req, res).catch(() => res.headersSent || sendJson(res, 500, { message: 'Error interno.' }));
    } else if (req.url === '/health') {
      // With a healthCheck (e.g. PostgreSQL answers) a failure is a 503, which the proxy and Docker's HEALTHCHECK can see. No details are given.
      cachedHealth()
        .then(() => res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"ok"}'))
        .catch(() => res.writeHead(503, { 'Content-Type': 'application/json' }).end('{"status":"unavailable"}'));
    } else if (req.url === '/pair' && config.ALLOW_LEGACY_TOKEN && isLoopback(req.socket.remoteAddress) && !req.headers['x-forwarded-for']) {
      // Only from the server's own machine: the page contains the token.
      pairPage({ config, port: http.address()?.port ?? config.PORT })
        .then((html) => res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(html))
        .catch(() => res.writeHead(500).end());
    } else {
      res.writeHead(404).end();
    }
  });

  const wss = new WebSocketServer({
    server: http,
    path: '/ws',
    maxPayload: 16 * 1024,
    // The ticket travels as the second subprotocol; only `praxon.v1` is returned, never the ticket.
    handleProtocols: (protocols) => (protocols.has('praxon.v1') ? 'praxon.v1' : false),
    verifyClient: (info, done) => {
      const ip = ipOf(info.req);
      const offered = ticketFromProtocols(info.req.headers['sec-websocket-protocol']);
      // A console administrator: one-time ticket issued after password + second factor (src/admin/ws-tickets.js).
      if (adminTickets && isAdminTicket(offered)) {
        // Its own limiter: a shared office IP with a few expired tickets must not block the phones (authLimiter).
        if (adminLimiter.blocked(ip)) return done(false, 429, 'Too Many Requests');
        const granted = adminTickets.consume(offered);
        if (!granted) {
          adminLimiter.take(ip);
          log({ event: 'admin_ticket_rejected', remote: ip });
          return done(false, 401, 'Unauthorized');
        }
        const key = `admin:${granted.email}`;
        if ([...wss.clients].filter((c) => c.identity?.key === key).length >= (config.ADMIN_MAX_CONNECTIONS ?? 5)) return done(false, 429, 'Too Many Requests');
        // email stays null: toward MyRAYPA the console acts as the service user, never as whoever an admin's address says (it is not verified).
        const identity = { kind: 'admin', user: key, email: null, displayEmail: granted.email, key, groups: config.ADMIN_CHAT_GROUPS ?? ['base', 'tickets', 'agentes'], deviceId: null, expiresAt: granted.sessionExpiresAt ?? undefined };
        Object.defineProperty(identity, 'adminToken', { value: granted.token, enumerable: false }); // the console session this socket lives and dies with
        info.req.praxonIdentity = identity;
        log({ event: 'admin_chat_open', admin: granted.email, remote: ip });
        return done(true);
      }
      const ticket = ticketVerifier ? offered : null;
      if (ticket && ticketLimiter.blocked(ip)) return done(false, 429, 'Too Many Requests');
      if (!ticket && authLimiter.blocked(ip)) return done(false, 429, 'Too Many Requests');
      if (ticket) {
        ticketVerifier
          .verify(ticket, { origin: info.req.headers.origin })
          .then((identity) => {
            const open = [...wss.clients].filter((c) => c.identity?.key === identity.key).length;
            if (open >= (config.SF_MAX_CONNECTIONS_PER_USER ?? 5)) {
              log({ event: 'connection_cap', org: identity.org, user: identity.user, remote: ip }); // not a ticket_rejected: normal multi-tab use must not look like an attack
              return done(false, 429, 'Too Many Requests');
            }
            info.req.praxonIdentity = identity;
            log({ event: 'ticket_accepted', org: identity.org, user: identity.user, jti: identity.jti, remote: ip });
            done(true);
          })
          .catch((err) => {
            if (err instanceof TicketError) {
              if (err.reason === 'signature') ticketLimiter.take(ip);
              log({ event: 'ticket_rejected', reason: err.reason, remote: ip });
              return done(false, 401, 'Unauthorized');
            }
            console.error('[ticket]', err.message);
            done(false, 503, 'Auth unavailable');
          });
        return;
      }
      auth
        .authenticate(info.req.headers.authorization, { gatewayUser: info.req.headers['x-praxon-user'] })
        .then((identity) => {
          // Legitimate web gateway, but that person has no access: 403 and it does NOT count as a failed attempt
          // (all web connections come from MyRAYPA's IP: blocking it would leave everyone without chat).
          if (identity?.denied) {
            log({ event: 'gateway_denied', remote: ip });
            return done(false, 403, 'Forbidden');
          }
          info.req.praxonIdentity = identity;
          if (!identity) {
            authLimiter.take(ip);
            log({ event: 'auth_failed', remote: ip });
          }
          done(Boolean(identity), 401, 'Unauthorized');
        })
        .catch((err) => {
          console.error('[auth]', err.message);
          done(false, 503, 'Auth unavailable');
        });
    },
  });

  // General notices (automatic review, agents) are for the technical team: they never reach other people's web connections.
  const broadcast = (msg) => {
    // Whitelist: technical team only (paired devices and legacy token). Never web or Salesforce.
    for (const client of wss.clients) if (client.readyState === client.OPEN && (client.identity?.kind === 'device' || client.identity?.kind === 'legacy' || client.identity?.kind === 'admin')) client.send(JSON.stringify(msg));
  };

  async function handleProposals(msg, emit, broadcast, identity) {
    if (!hasGroup(identity, 'agentes') && identity.kind !== 'legacy') {
      log({ event: 'proposals_denied', type: msg.type, user: identity.user, deviceId: identity.deviceId });
      emit({ type: 'error', message: 'Tu usuario no tiene acceso a la revisión automática.' });
    } else if (!triage) {
      emit({ type: 'error', message: 'La revisión automática no está disponible.' });
    } else if (msg.type === 'proposals_list') {
      emit(triage.view());
    } else if (msg.type === 'proposals_run') {
      const r0 = triage.running;
      broadcast({ ...triage.view(), running: true });
      const r = await triage.run({ user: identity.user, trigger: 'manual' }).catch((err) => {
        console.error('[revision]', err.message);
        emit({ type: 'error', message: 'No he podido hacer la revisión. Inténtalo de nuevo.' });
        return null;
      });
      if (r || r0) broadcast(triage.view());
    } else if (msg.type === 'proposal_group_decision') {
      const r = await triage.decideGroup({ briefingId: msg.briefingId, grupo: msg.grupo, aprobar: msg.aprobar, user: identity.user });
      emit({ type: 'proposal_group_result', briefingId: msg.briefingId, grupo: msg.grupo, ...r });
      broadcast(triage.view());
    } else {
      const r = await triage.decide({ briefingId: msg.briefingId, actionId: msg.actionId, accepted: msg.accepted, user: identity.user });
      emit({ type: 'proposal_result', briefingId: msg.briefingId, actionId: msg.actionId, ...r });
      broadcast(triage.view());
    }
  }

  async function handleUsage(msg, emit) {
    if (!usage) {
      emit({ type: 'error', message: 'El panel de consumos no está disponible.' });
      return;
    }
    emit({ type: 'usage', ...(await usage.get({ refresh: msg.refresh === true })) });
  }

  /** Who can merge or request changes: MERGE_ALLOWED_USERS (emails). Empty = any paired device; the shared token never. */
  function canApprove(identity) {
    if (identity.kind === 'admin') {
      // Password + second factor already passed. MERGE_ALLOWED_USERS, if set, restricts them too (by the address they signed in with).
      const list = config.MERGE_ALLOWED_USERS ?? [];
      return !list.length || list.includes(String(identity.displayEmail ?? '').toLowerCase());
    }
    if (isSalesforceIdentity(identity)) return false; // never by default: administration is not opened to whoever enters with a ticket
    if (identity.kind === 'gateway' && !hasGroup(identity, 'agentes')) return false;
    const list = config.MERGE_ALLOWED_USERS ?? [];
    if (!list.length) return identity.kind !== 'legacy' || Boolean(config.ALLOW_LEGACY_TOKEN);
    return Boolean(identity.email) && list.includes(identity.email.toLowerCase());
  }

  async function handlePanel(msg, emit, identity) {
    if (!panels) {
      emit({ type: 'error', message: 'Los paneles no están disponibles.' });
    } else if (msg.type === 'panel_get') {
      try {
        emit(await panels.get(msg, identity));
      } catch (err) {
        if (err.name !== 'PanelError') throw err;
        emit({ type: 'panel_error', panel: msg.panel, message: err.message });
      }
    } else {
      const r = await panels.action(msg, identity);
      emit({ type: 'panel_action_result', panel: msg.panel, accion: msg.accion, id: msg.id, ...r });
    }
  }

  // "Siguiente paso" (Salesforce LWC panel): a direct call of the read tool, with no model. Own per-user limit (not per connection).
  const nextStepWindows = new Map();
  const NEXT_STEP_TOOL = 'salesforce_get_next_steps';
  async function handleNextStep(msg, emit, identity) {
    const fail = (code, message) => emit({ type: 'siguiente_paso_error', caseId: msg.caseId, ...(msg.requestId && { requestId: msg.requestId }), code, message });
    for (const [k, w] of nextStepWindows) if (w.idle()) nextStepWindows.delete(k);
    let win = nextStepWindows.get(identity.key);
    if (!win) nextStepWindows.set(identity.key, (win = new SlidingWindow({ max: config.SF_NEXT_STEP_PER_MINUTE ?? 12, windowMs: 60_000 })));
    if (!win.take()) return fail('rate_limited', 'Demasiadas peticiones seguidas. Espera un momento.');
    const tool = registry?.get(NEXT_STEP_TOOL);
    if (!tool || registry.isDisabled(tool.name)) return fail('unavailable', 'Los siguientes pasos no están disponibles ahora mismo.');
    if (!canUse(identity.groups, tool)) {
      log({ event: 'approval_denied', type: msg.type, org: identity.org, user: identity.user, tool: tool.name });
      return fail('forbidden', 'Tu usuario no tiene acceso a esta función.');
    }
    const args = { caseId: msg.caseId };
    const base = { sessionId: 'direct', org: identity.org, user: identity.user, tool: tool.name, risk: 'read', args: auditArgs(tool, args), via: 'siguiente_paso' };
    const started = Date.now();
    try {
      const out = await runAsUser(identity.email, () => tool.execute(tool.input.parse(args), { session: { id: 'direct', org: identity.org, user: identity.user, groups: identity.groups }, user: identity.user }), { org: identity.org ?? null });
      log({ event: 'tool_call', ...base, ok: true, durationMs: Date.now() - started, result: `[omitido: texto de Salesforce] ${out.actions?.length ?? 0} acciones` });
      emit({ type: 'siguiente_paso', ...(msg.requestId && { requestId: msg.requestId }), ...out });
    } catch (err) {
      log({ event: 'tool_call', ...base, ok: false, durationMs: Date.now() - started, error: auditError(tool, err) });
      const code = err?.status === 404 ? 'not_found' : err?.status === 403 ? 'forbidden' : 'error';
      fail(code, toolErrorMessage(tool, err));
    }
  }

  async function handleAgents(msg, emit, identity) {
    if (!hasGroup(identity, 'agentes')) {
      log({ event: 'agents_denied', type: msg.type, user: identity.user, deviceId: identity.deviceId });
      emit({ type: 'error', message: 'Tu usuario no tiene acceso al seguimiento de agentes.' });
    } else if (!agents) {
      emit({ type: 'error', message: 'El seguimiento de agentes no está configurado (falta GITHUB_READ_TOKEN).' });
    } else if (msg.type === 'agents_list') {
      emit({
        type: 'agents',
        canMerge: agents.canMerge && canApprove(identity),
        canRequestChanges: agents.canRequestChanges && canApprove(identity),
        canCancel: agents.canCancel && canApprove(identity),
        canClosePull: agents.canClosePull && canApprove(identity),
        items: await agents.list(),
      });
    } else if (msg.type === 'agents_history') {
      emit({ type: 'agents_history', items: await agents.history({ limit: msg.limit }) });
    } else if (msg.type === 'agent_diff') {
      const d = await agents.diff(msg.runId).catch((err) => ({ error: err.message }));
      emit({ type: 'agent_diff', runId: msg.runId, ...d });
    } else if ((msg.type === 'agent_request_changes' || msg.type === 'agent_merge' || msg.type === 'agent_cancel') && !canApprove(identity)) {
      log({ event: 'approval_denied', type: msg.type, user: identity.user, deviceId: identity.deviceId, runId: msg.runId });
      const tipo = { agent_merge: 'agent_merge_result', agent_cancel: 'agent_cancel_result' }[msg.type] ?? 'agent_changes_result';
      emit({ type: tipo, runId: msg.runId, ok: false, error: 'Tu usuario no tiene permiso para esta acción.' });
    } else if (msg.type === 'agent_cancel') {
      const r = await agents.cancel({ runId: msg.runId, user: identity.user, numero: msg.numero ?? null, cerrarPr: msg.cerrarPr === true });
      emit({ type: 'agent_cancel_result', runId: msg.runId, ...r });
      broadcast({ type: 'agents_changed' });
    } else if (msg.type === 'agent_request_changes') {
      const r = await agents.requestChanges({ runId: msg.runId, feedback: msg.feedback, user: identity.user });
      emit({ type: 'agent_changes_result', runId: msg.runId, ...r });
      broadcast({ type: 'agents_changed' });
    } else {
      const r = await agents.merge({ runId: msg.runId, sha: msg.sha, numero: msg.numero, user: identity.user });
      emit({ type: 'agent_merge_result', runId: msg.runId, ...r });
      broadcast({ type: 'agents_changed' });
    }
  }

  const log = (event) => audit.record(event).catch((err) => console.error('[auditoria]', err.message));

  /** Revalidates device and gateway connections against MyRAYPA: closes revoked ones and renews the groups of the rest. */
  async function reverifyConnections() {
    await Promise.all([...wss.clients].map(async (ws) => {
      if (ws.identity?.kind === 'admin') {
        // Closes with the console session: logout, expiry, idle, password change or removal of the administrator.
        if (adminSessionAlive && !(await adminSessionAlive(ws.identity.adminToken).catch(() => true))) {
          log({ event: 'admin_chat_closed', admin: ws.identity.displayEmail });
          ws.close(4401, 'session_ended');
        }
        return;
      }
      if (ws.identity?.kind !== 'device' && ws.identity?.kind !== 'gateway') return;
      try {
        const id = await (ws.identity.kind === 'gateway' ? auth.verifyUser(ws.identity.email, { fresh: true }) : auth.verify(ws.identity.token, { fresh: true }));
        if (!id) {
          log({ event: ws.identity.kind === 'gateway' ? 'gateway_revoked' : 'device_revoked', deviceId: ws.identity.deviceId, user: ws.identity.user });
          ws.close(4401, 'revoked');
        } else {
          ws.identity.groups = id.groups; // same object the handlers use: the change applies from the next message
        }
      } catch {
        /* if MyRAYPA does not respond the connection is kept and retried */
      }
    }));
  }

  /** Who keeps a persistent conversation: Salesforce agents (org + user) and console administrators (org 'admin' + their account). */
  const convKey = (identity, session) => (isSalesforceIdentity(identity) ? { org: identity.org, user: identity.user, sessionId: session.id } : identity.kind === 'admin' ? { org: ADMIN_ORG, user: identity.user, sessionId: session.id } : null);

  /** Persistent conversation. Loads the history the first time the session is used. */
  function hydrate(session, identity) {
    if (!conversations || !convKey(identity, session) || session.hydrated) return Promise.resolve();
    // A single shared load: two consecutive messages wait for the same one. If it fails, it is not marked as loaded nor saved over.
    session.hydrating ??= conversations
      .load(convKey(identity, session))
      .then((prev) => {
        if (!session.history.length) session.history.push(...prev);
        session.hydrated = true;
      })
      .catch((err) => console.error('[conversacion]', err.message))
      .finally(() => {
        session.hydrating = null;
      });
    return session.hydrating;
  }

  async function persist(session, identity) {
    if (!conversations || !convKey(identity, session) || !session.hydrated) return;
    try {
      await conversations.save(convKey(identity, session), session.history);
    } catch (err) {
      console.error('[conversacion]', err.message);
    }
  }

  wss.on('connection', (ws, req) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
    const bound = new Set();
    const emit = (msg) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    };
    const identity = req.praxonIdentity;
    ws.identity = identity;
    // Ticket entry: the connection lasts as long as the identity says; when it ends, 4401 and the LWC requests a new ticket.
    const expiry = identity.expiresAt ? setTimeout(() => ws.close(4401, 'ticket_expired'), Math.max(identity.expiresAt - Date.now(), 0)) : null;
    expiry?.unref();
    let dictation = null; // transcription in progress for this connection
    const speakWindow = new SlidingWindow({ max: 20, windowMs: 60_000 }); // per-minute phrase limit for this connection
    const stopDictation = () => {
      const d = dictation;
      dictation = null; // before closing: so onClose does not notify the app of a closure we caused ourselves
      d?.close();
    };
    emit({ type: 'capabilities', stt: Boolean(stt), voice: Boolean(voice) });
    Promise.resolve(onConnection?.(identity, emit)).catch((err) => console.error('[conexion]', err.message));
    log({ event: 'connection_open', org: identity.org, user: identity.user, kind: identity.kind, deviceId: identity.deviceId, remote: ipOf(req) });

    // One message limit per connection; Salesforce connections get the stricter SF_MAX_MESSAGES_PER_10S.
    const throttle = new MessageThrottle({ max: isSalesforceIdentity(identity) ? (config.SF_MAX_MESSAGES_PER_10S ?? 30) : (config.WS_MESSAGES_PER_10S ?? 60) });
    ws.on('message', (raw, isBinary) => {
      if (isBinary) {
        // Dictation audio. Without active dictation it is discarded.
        if (dictation) dictation.send(Buffer.isBuffer(raw) ? raw : Buffer.concat([].concat(raw)));
        return;
      }
      const verdict = throttle.check();
      if (verdict !== 'ok') {
        if (verdict === 'close') {
          log({ event: 'connection_flood', org: identity.org, user: identity.user, remote: ipOf(req) });
          ws.close(1008, 'Too many messages');
        } else if (throttle.excess === 1) {
          emit({ type: 'error', message: 'Demasiados mensajes seguidos. Espera un momento.' }); // once per streak, never one per dropped message
        }
        return;
      }
      let msg;
      try {
        msg = clientMessage.parse(JSON.parse(raw));
      } catch {
        emit({ type: 'error', message: 'Mensaje no válido.' });
        return;
      }
      // From the web there is only text conversation: no panels, agents, automatic review, usage, dictation or voice.
      if (RESTRICTED_KINDS.has(identity.kind)) {
        if (!WEB_MESSAGES.has(msg.type) && !(msg.type === 'siguiente_paso_request' && isSalesforceIdentity(identity))) {
          emit({ type: 'error', message: 'Esa función no está disponible desde la web.' });
          return;
        }
        if (msg.type === 'user_text') {
          delete msg.audio;
          if (isSalesforceIdentity(identity) || !hasGroup(identity, 'agentes')) delete msg.contexto; // the pull request context opens agent data
        }
      }
      if (msg.type === 'stt_start' || msg.type === 'stt_stop' || msg.type === 'stt_cancel') {
        if (msg.type === 'stt_cancel') {
          stopDictation();
        } else if (msg.type === 'stt_stop') {
          dictation?.finish();
        } else if (!stt) {
          emit({ type: 'stt_error', message: 'La transcripción no está configurada en el servidor.' });
        } else {
          stopDictation();
          log({ event: 'stt_start', user: identity.user, deviceId: identity.deviceId });
          const mine = (dictation = stt.open({
            onPartial: (text) => dictation === mine && emit({ type: 'stt_partial', text }),
            onFinal: (text) => dictation === mine && emit({ type: 'stt_final', text }),
            onError: (message) => dictation === mine && emit({ type: 'stt_error', message }),
            onClose: () => {
              if (dictation === mine) {
                dictation = null;
                emit({ type: 'stt_ended' });
              }
            },
          }));
        }
        return;
      }
      if (msg.type === 'speak') {
        // Without voice, or past the limit: it responds without audio and the app uses the Android voice.
        if (!voice || !speakWindow.take()) {
          emit({ type: 'speech', id: msg.id, text: msg.text });
          return;
        }
        synthesizePhrase(msg.text).then((a) => {
          if (ws.readyState === ws.OPEN) emit({ type: 'speech', id: msg.id, text: msg.text, ...(a && { format: a.format, data: a.data }) });
        });
        return;
      }
      if (msg.type === 'usage_get') {
        handleUsage(msg, emit).catch((err) => {
          console.error('[consumos]', err);
          emit({ type: 'error', message: 'No he podido obtener los consumos.' });
        });
        return;
      }
      if (msg.type === 'panel_get' || msg.type === 'panel_action') {
        runAsUser(identity.email, () => handlePanel(msg, emit, identity)).catch((err) => {
          console.error('[panel]', err);
          if (msg.type === 'panel_get') emit({ type: 'panel_error', panel: msg.panel, message: 'No he podido cargar este panel. Mira la consola del servidor.' });
          else emit({ type: 'error', message: 'No he podido abrir ese panel.' });
        });
        return;
      }
      if (msg.type === 'siguiente_paso_request') {
        if (!isSalesforceIdentity(identity)) {
          emit({ type: 'error', message: 'Esa función solo está disponible desde Salesforce.' });
          return;
        }
        handleNextStep(msg, emit, identity).catch((err) => {
          console.error('[siguiente_paso]', err.message);
          emit({ type: 'siguiente_paso_error', caseId: msg.caseId, ...(msg.requestId && { requestId: msg.requestId }), code: 'error', message: 'No he podido calcular los siguientes pasos.' });
        });
        return;
      }
      if (msg.type.startsWith('agent')) {
        handleAgents(msg, emit, identity).catch((err) => {
          console.error('[agentes]', err);
          emit({ type: 'error', message: 'No he podido gestionar los agentes.' });
        });
        return;
      }
      if (msg.type.startsWith('proposal')) {
        handleProposals(msg, emit, broadcast, identity).catch((err) => {
          console.error('[propuestas]', err);
          emit({ type: 'error', message: 'No he podido gestionar las propuestas.' });
        });
        return;
      }
      if (isSalesforceIdentity(identity)) {
        // Salesforce: cap of distinct conversations per person (the message rate is limited per connection above).
        if (!sessions.has(msg.sessionId, identity.key) && sessions.countFor(identity.key) >= (config.SF_MAX_SESSIONS_PER_USER ?? 20)) {
          emit({ type: 'error', message: 'Has abierto demasiadas conversaciones. Cierra alguna e inténtalo de nuevo.' });
          return;
        }
      }
      const session = sessions.get(msg.sessionId, identity.user, identity.key, identity.email);
      session.org = identity.org ?? null;
      session.connection = ws;
      session.groups = identity.groups ?? null; // MyRAYPA renews them on every re-verification (ws.identity)
      bound.add(session);

      let work;
      // Everything this message does against MyRAYPA is done as the device's user.
      work = hydrate(session, identity)
        .then(() =>
          runAsUser(identity.email, () => {
            if (msg.type === 'user_text') {
              return prepararContextoPR(session, msg.contexto, agents).then(() => orchestrator.handleUserText(session, msg, emit));
            }
            if (msg.type === 'confirm') return orchestrator.handleConfirm(session, msg, emit);
            return orchestrator.cancel(session, emit);
          }, { org: identity.org ?? null }),
        )
        .finally(() => persist(session, identity));
      work.catch((err) => {
        console.error('[error]', err);
        log({ event: 'internal_error', sessionId: session.id, message: err.message });
        emit({ type: 'error', message: 'Ha ocurrido un error interno.' });
      });
    });

    ws.on('close', () => {
      if (expiry) clearTimeout(expiry);
      stopDictation();
      // A pending action never survives a connection drop, and spending does not continue on a response nobody hears.
      for (const session of bound) {
        if (session.connection !== ws) continue; // the app has already reconnected with another socket
        session.connection = null;
        orchestrator.abortTurn(session);
        orchestrator.dropPending(session, 'connection_closed');
        // When the conversation closes, a summary is saved for the next one (continuity between sessions).
        Promise.resolve(onSessionEnd?.(session)).catch(() => {});
      }
      log({ event: 'connection_close', org: identity.org, user: identity.user, deviceId: identity.deviceId });
    });
  });

  const timers = [
    setInterval(() => {
      for (const ws of wss.clients) {
        if (!ws.isAlive) ws.terminate();
        else {
          ws.isAlive = false;
          ws.ping();
        }
      }
    }, 30_000),
    setInterval(() => sessions.sweep(SESSION_MAX_IDLE_MS), 10 * 60 * 1000),
    // A revoked device, or a person whose web access is removed, loses the connection as soon as it is detected.
    setInterval(() => void reverifyConnections(), REVERIFY_MS),
  ];
  timers.forEach((t) => t.unref());

  return {
    http,
    wss,
    sessions,
    broadcast,
    canApprove,
    reverify: reverifyConnections,
    /** Connections open now: [{user, deviceId}]. */
    connections: () => [...wss.clients].filter((ws) => ws.readyState === ws.OPEN && ws.identity).map((ws) => ({ user: ws.identity.user, deviceId: ws.identity.deviceId })),
    /** Sends a message to a user's connections (email, or name if they have none). Returns how many it reached. */
    notify: (owner, msg) => {
      let n = 0;
      for (const ws of wss.clients) {
        const id = ws.identity;
        if (ws.readyState === ws.OPEN && id && ownerKey(id) === owner) {
          ws.send(JSON.stringify(msg));
          n++;
        }
      }
      return n;
    },
    listen: () =>
      new Promise((resolve) => {
        http.listen(config.PORT, config.HOST, () => resolve(http.address().port));
      }),
    close: () =>
      new Promise((resolve) => {
        timers.forEach(clearInterval);
        for (const ws of wss.clients) ws.terminate();
        wss.close(() => http.close(() => resolve()));
      }),
  };
}
