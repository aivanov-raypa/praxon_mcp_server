import { JsonlAudit } from './audit/log.js';
import { ownerKey } from './engine/identity.js';
import { PgAudit } from './audit/pg.js';
import { withIdentityContext } from './audit/context.js';
import { AlertService, withAlerts } from './alerts/alerts.js';
import { createConnections } from './admin/connections.js';
import { createMailer } from './admin/mailer.js';
import { createPool } from './db/pool.js';
import { createAdmin } from './admin/index.js';
import { createSalesforceConnector } from './connectors/salesforce/index.js';
import { createKnowledge } from './knowledge/index.js';
import { FakeSalesforce } from './connectors/salesforce/fake.js';
import { HttpSalesforce } from './connectors/salesforce/http_client.js';
import { SalesforceOAuth } from './connectors/salesforce/oauth.js';
import { StaticTokenOAuth } from './connectors/salesforce/dev_token.js';
import { PgOAuthStore } from './connectors/salesforce/oauth_store.js';
import { createOAuthHandler } from './connectors/salesforce/oauth_routes.js';
import { RateLimiter } from './server/rate_limiter.js';
import { clientIp } from './server/client-ip.js';
import { PgConversationStore } from './conversation/pg.js';
import { PgTicketStore, TicketVerifier } from './auth/ticket.js';
import { buildSystemPrompt } from './engine/prompts.js';
import { buildServicePrompt } from './engine/service_prompt.js';
import { hasGroup, isSalesforce } from './tools/groups.js';
import { HttpMyraypaClient } from './connectors/myraypa/client.js';
import { FakeMyraypa } from './connectors/myraypa/fake.js';
import { createMyraypaConnector } from './connectors/myraypa/index.js';
import { createOkrConnector } from './connectors/okr/index.js';
import { FakeGithub, HttpGithub } from './integrations/github.js';
import { HttpGithubReader } from './integrations/github-read.js';
import { createGithubConnector } from './connectors/github/index.js';
import { createGoogleConnector } from './connectors/google/index.js';
import { FakeGoogle, HttpGoogle } from './integrations/google.js';
import { ElevenLabsVoice } from './voice/elevenlabs.js';
import { ElevenLabsScribe } from './voice/stt.js';
import { AnthropicModel } from './model/anthropic.js';
import { ScriptedModel } from './model/scripted.js';
import { Orchestrator } from './engine/orchestrator.js';
import { createServer } from './server/server.js';
import { ToolRegistry } from './tools/registry.js';
import { ToolControl } from './tools/control.js';
import { createPanels } from './server/panels.js';
import { PauseSwitch } from './safety/pause.js';
import { BudgetGuard, GuardedModel } from './safety/budget.js';
import { ProposalStore } from './proposals/store.js';
import { ContinuityStore, summarizeSession } from './companion/continuity.js';
import { UndoStore, installUndo, undoTools } from './companion/undo.js';
import { ReminderService, ReminderStore, reminderTools } from './companion/reminders.js';
import { screenTools } from './tools/screen.js';
import { TicketLog } from './proposals/ticketlog.js';
import { Triage } from './proposals/triage.js';
import { TriageScheduler } from './proposals/scheduler.js';
import { ReviewedStore } from './proposals/reviewed.js';
import { TicketWatcher } from './proposals/watcher.js';
import { AgentService } from './agents/service.js';
import { UsageTracker } from './usage/tracker.js';
import { UsageService } from './usage/service.js';
import { anthropicUsage, elevenLabsUsage, githubUsage } from './usage/providers.js';
import { HttpGithubMerger } from './integrations/github-merge.js';
import { proposalTools } from './proposals/tools.js';
import { ReviewScope } from './proposals/scope.js';
import { contextoTools } from './agents/contexto.js';
import { MemoryStore } from './memory/store.js';
import { memoryTools } from './memory/tools.js';

/** Wires up all the pieces according to the config. `overrides` lets tests replace them. */
export function createApp(config, overrides = {}) {
  const db = overrides.db ?? (config.DATABASE_URL ? createPool(config) : null);
  // Email alerts watch the audit as it is written (and a failed write is itself an alert). Without ALERT_EMAIL_TO nothing changes.
  const mailer = overrides.alertMailer ?? createMailer(config);
  const alerts = new AlertService({ mailer, to: config.ALERT_EMAIL_TO, cooldownMinutes: config.ALERT_COOLDOWN_MINUTES, name: config.ASSISTANT_NAME, now: overrides.now });
  const baseAudit = withIdentityContext(overrides.audit ?? (db ? new PgAudit(db, { textMax: config.AUDIT_TEXT_MAX_CHARS ?? 200 }) : new JsonlAudit(config.AUDIT_LOG_PATH, { textMax: config.AUDIT_TEXT_MAX_CHARS ?? 200 })));
  const audit = withAlerts(baseAudit, alerts);
  const conversations = overrides.conversations ?? (db ? new PgConversationStore(db, { maxMessages: config.MAX_HISTORY_MESSAGES ?? 40 }) : null);
  const ticketVerifier =
    overrides.ticketVerifier ??
    (config.SF_TICKET_PUBLIC_KEY
      ? new TicketVerifier({
          publicKey: config.SF_TICKET_PUBLIC_KEY,
          audience: config.SF_TICKET_AUDIENCE,
          issuer: config.SF_TICKET_ISSUER,
          orgId: config.SF_ORG_ID,
          maxLifetimeSeconds: config.SF_TICKET_MAX_LIFETIME_SECONDS,
          sessionSeconds: config.SF_SESSION_MAX_MINUTES * 60,
          allowedOrigins: config.SF_ALLOWED_ORIGINS,
          store: db ? new PgTicketStore(db) : undefined,
        })
      : null);
  // Emergency switch: while paused, no changes are made (see safety/pause.js).
  const pause = overrides.pause ?? new PauseSwitch(config.PAUSE_PATH, { audit, now: overrides.now });

  const myraypa =
    overrides.myraypa ??
    (config.MYRAYPA_MODE === 'http'
      ? new HttpMyraypaClient({ baseUrl: config.MYRAYPA_API_URL, token: config.MYRAYPA_API_TOKEN })
      : new FakeMyraypa());
  const github =
    overrides.github ??
    (config.GITHUB_MODE === 'http' ? new HttpGithub({ token: config.GITHUB_TOKEN, workflowFile: config.GITHUB_WORKFLOW_FILE }) : new FakeGithub());
  const githubReader = overrides.githubReader ?? (config.GITHUB_READ_TOKEN ? new HttpGithubReader({ token: config.GITHUB_READ_TOKEN }) : null);
  const merger = overrides.merger ?? (config.GITHUB_MERGE_TOKEN ? new HttpGithubMerger({ token: config.GITHUB_MERGE_TOKEN, method: config.GITHUB_MERGE_METHOD }) : null);
  const tracker = overrides.usageTracker ?? new UsageTracker(config.USAGE_PATH, { now: overrides.now });
  // Daily spend cap and call limit (see safety/budget.js): all model access goes through this guard.
  const budget = overrides.budget ?? new BudgetGuard({ tracker, config, audit, now: overrides.now });
  const baseModel =
    overrides.model ??
    (config.MODEL_PROVIDER === 'anthropic'
      ? new AnthropicModel({ apiKey: config.ANTHROPIC_API_KEY, maxTokens: config.MAX_TOKENS, onUsage: (u) => tracker.recordModel(u) })
      : new ScriptedModel());
  const model = new GuardedModel(baseModel, budget);

  const voice =
    overrides.voice ??
    (config.VOICE_PROVIDER === 'elevenlabs'
      ? new ElevenLabsVoice({
          apiKey: config.ELEVENLABS_API_KEY,
          voiceId: config.ELEVENLABS_VOICE_ID,
          model: config.ELEVENLABS_MODEL,
          outputFormat: config.ELEVENLABS_OUTPUT_FORMAT,
          baseUrl: config.ELEVENLABS_BASE_URL,
          languageCode: config.ELEVENLABS_LANGUAGE,
          onUsage: ({ chars }) => tracker.recordTts(chars),
        })
      : null);

  const stt =
    overrides.stt ??
    (config.STT_PROVIDER === 'elevenlabs'
      ? new ElevenLabsScribe({
          apiKey: config.ELEVENLABS_API_KEY,
          baseUrl: config.ELEVENLABS_STT_URL,
          language: config.STT_LANGUAGE,
          silenceSecs: config.STT_SILENCE_SECS,
          maxSeconds: config.STT_MAX_SECONDS,
          onUsage: ({ seconds }) => tracker.recordStt(seconds),
        })
      : null);

  // Every new system (Salesforce, SAP B1, Google Workspace...) will be another connector registered here,
  // with the same risk, confirmation and audit rules.
  const toolControl = overrides.toolControl ?? new ToolControl(config.TOOLS_DISABLED_PATH);
  const registry = new ToolRegistry().setControl(toolControl).registerConnector(createMyraypaConnector({ client: myraypa, github, config }));
  registry.registerConnector(createOkrConnector({ client: myraypa }));
  // Salesforce (service agents): the tools run as the signed-in Salesforce user. Without a mode, they do not exist.
  // With SALESFORCE_MODE=http each user connects their own Salesforce (OAuth); the client then acts with that user's token.
  const sfOAuth =
    config.SALESFORCE_MODE === 'http' && db
      ? (overrides.sfOAuth ??
        new SalesforceOAuth({
          cfg: { clientId: config.SF_OAUTH_CLIENT_ID, clientSecret: config.SF_OAUTH_CLIENT_SECRET, redirectUri: config.SF_OAUTH_REDIRECT_URI, loginUrl: config.SF_LOGIN_URL.replace(/\/+$/, '') },
          store: new PgOAuthStore(db),
          encryptionKey: config.SF_TOKEN_ENCRYPTION_KEY,
          now: overrides.now,
        }))
      : null;
  // SALESFORCE_MODE=dev (development only): a fixed sandbox token, acting as one Salesforce user, for the admin console chat.
  const devOAuth = config.SALESFORCE_MODE === 'dev' ? new StaticTokenOAuth({ token: config.SF_DEV_ACCESS_TOKEN, instanceUrl: config.SF_DEV_INSTANCE_URL }) : null;
  const salesforce = overrides.salesforce ?? (config.SALESFORCE_MODE === 'fake' ? new FakeSalesforce({ now: overrides.now }) : devOAuth ? new HttpSalesforce({ oauth: devOAuth, apiVersion: config.SF_API_VERSION, userId: config.SF_DEV_USER_ID, debug: true }) : sfOAuth ? new HttpSalesforce({ oauth: sfOAuth, apiVersion: config.SF_API_VERSION }) : null);
  // Technical knowledge base (RAG): searched only from Salesforce tools, always limited to the case's equipment. See docs/rag.md.
  const knowledge = overrides.knowledge ?? (config.RAG_ENABLED && db ? createKnowledge({ db, config }) : null);
  if (salesforce) registry.registerConnector(createSalesforceConnector({ client: salesforce, knowledge }));
  if (githubReader) registry.registerConnector(createGithubConnector({ client: myraypa, reader: githubReader }));
  // Google (calendar and mail): read-only and only for GOOGLE_OWNER_EMAIL. Never offered to the automatic review.
  const google =
    overrides.google ??
    (config.GOOGLE_MODE === 'http'
      ? new HttpGoogle({ clientId: config.GOOGLE_CLIENT_ID, clientSecret: config.GOOGLE_CLIENT_SECRET, refreshToken: config.GOOGLE_REFRESH_TOKEN, timeZone: config.GOOGLE_TIMEZONE, bodyMax: config.GOOGLE_MAIL_BODY_MAX })
      : config.GOOGLE_MODE === 'fake'
        ? new FakeGoogle({ now: overrides.now })
        : null);
  if (google) registry.registerConnector(createGoogleConnector({ client: google, config, now: overrides.now }));

  // Automatic review: the assistant analyzes on its own and leaves proposals; they only run if the user approves them.
  const store = overrides.proposalStore ?? new ProposalStore(config.PROPOSALS_PATH);
  const memory = overrides.memory ?? new MemoryStore(config.MEMORY_PATH);
  const ticketLog = overrides.ticketLog ?? new TicketLog(config.TICKETLOG_PATH, { now: overrides.now });
  const continuity = overrides.continuity ?? new ContinuityStore(config.CONTINUITY_PATH, { now: overrides.now });
  const undo = overrides.undo ?? new UndoStore({ now: overrides.now });
  const reminderStore = overrides.reminderStore ?? new ReminderStore(config.REMINDERS_PATH, { now: overrides.now });
  const reviewed = overrides.reviewed ?? new ReviewedStore(config.REVIEWED_PATH, { from: config.TRIAGE_WATCH_FROM, now: overrides.now });
  const scope = new ReviewScope({ myraypa, reviewed, config, now: overrides.now });
  const triage = new Triage({ model, registry, audit, store, config, pause, budget, now: overrides.now, memory, ticketLog, scope });
  registry.registerConnector({ name: 'praxon', tools: [...proposalTools({ store, triage, client: myraypa, scope, config, onReviewed: (b, owner) => { server?.broadcast(triage.view()); if (owner) server?.notify(owner, { type: 'reminder', id: `revision-${b.id}`, texto: b.acciones?.length ? `Revisión terminada. Tienes ${b.acciones.length} ${b.acciones.length === 1 ? 'propuesta' : 'propuestas'} pendientes en Trabajo.` : 'Revisión terminada. No propongo ningún cambio.' }); } }), ...contextoTools(), ...screenTools(), ...reminderTools({ store: reminderStore }), ...memoryTools({ memory })] });
  installUndo({ registry, client: myraypa, undo });
  registry.registerConnector({ name: 'praxon', tools: undoTools({ undo, client: myraypa }) });

  const orchestrator = new Orchestrator({
    model,
    pause,
    registry,
    audit,
    config,
    // Rebuilt on every model call: it carries the current date and user.
    // Continuity is fixed when the session starts: changing the prompt mid-conversation would invalidate the cache and the earlier reasoning.
    systemPrompt: (session) => {
      // Service agents in Salesforce get their own prompt: no MyRAYPA notes, continuity or tools.
      if (isSalesforce(session.groups)) return buildServicePrompt({ name: config.ASSISTANT_NAME, user: session.user });
      if (session.continuidad === undefined) session.continuidad = config.CONTINUITY_ENABLED ? continuity.render(ownerKey(session), { excludeSessionId: session.id }) : null;
      return buildSystemPrompt({ name: config.ASSISTANT_NAME, user: session.user, contexto: session.contextoPR?.texto, memoria: hasGroup({ groups: session.groups }, 'agentes') ? memory.render() : null, continuidad: session.continuidad, google: config.GOOGLE_MODE !== 'off' && hasGroup({ groups: session.groups }, 'google'), okr: hasGroup({ groups: session.groups }, 'okr-consulta') });
    },
    voice,
    now: overrides.now,
  });
  const usage =
    overrides.usage ??
    new UsageService({
      tracker,
      cacheMs: config.USAGE_CACHE_MINUTES * 60_000,
      now: overrides.now,
      providers: {
        elevenlabs: elevenLabsUsage({ apiKey: config.ELEVENLABS_API_KEY, baseUrl: config.ELEVENLABS_BASE_URL }),
        github: githubUsage({ token: config.GITHUB_BILLING_TOKEN, org: config.GITHUB_ORG, now: overrides.now }),
        anthropic: anthropicUsage({ adminKey: config.ANTHROPIC_ADMIN_KEY, now: overrides.now }),
      },
    });
  let server;
  let reminders = null;
  const agents = githubReader
    ? new AgentService({ myraypa, reader: githubReader, merger, dispatcher: github, audit, config, pause, now: overrides.now, onChange: () => { server?.broadcast({ type: 'agents_changed' }); server?.broadcast(triage.view()); } })
    : null;
  const panels = createPanels({ config, pause, budget, google, myraypa, audit, registry, toolControl, triage, agents, reminderStore, memory, context: { count: (owner) => continuity.count(owner), list: (owner) => continuity.list(owner), forget: async (owner) => { const n = await continuity.clear(owner); server.sessions.forget(owner); return n; } }, connections: () => server?.connections() ?? [], isOwner: (identity) => server.canApprove(identity), now: overrides.now });
  const connections = createConnections({ config, db, myraypa, githubReader, alerts, now: overrides.now });
  const admin = createAdmin({ config, db, audit, registry, toolControl, pause, budget, knowledge, conversations, panels, usage, agents, triage, alerts, connections, mailer: overrides.mailer ?? mailer, now: overrides.now });
  const sfOAuthRoutes = sfOAuth && createOAuthHandler({ oauth: sfOAuth, ticketVerifier, allowedOrigins: config.SF_ALLOWED_ORIGINS, audit, limiter: new RateLimiter({ max: 60, windowMs: 60_000 }), ipOf: (req) => clientIp(req, config.ADMIN_TRUST_PROXY) });
  server = createServer({ config, sfOAuth: sfOAuthRoutes, orchestrator, admin: admin?.router, adminTickets: admin?.tickets, adminSessionAlive: admin && ((token) => admin.auth.sessionAlive(token)), healthCheck: db && (() => db.query('select 1')), audit, ticketVerifier, conversations, triage, myraypa, auth: overrides.auth, authLimiter: overrides.authLimiter, stt, voice, agents, usage, panels, registry, onSessionEnd: (session) => !isSalesforce(session.groups) && config.CONTINUITY_ENABLED && summarizeSession({ model, config, store: continuity, session, owner: ownerKey(session) }), onConnection: (identity, emit) => reminders?.flush(ownerKey(identity), emit) });
  reminders = new ReminderService({ store: reminderStore, deliver: (owner, msg) => server.notify(owner, msg) });
  // Started from index.js (start); nothing is scheduled in tests.
  const scheduler = new TriageScheduler({
    times: config.TRIAGE_TIMES,
    now: overrides.now,
    run: async () => {
      await triage.run({ user: config.PRAXON_USER, trigger: 'schedule' });
      server.broadcast(triage.view());
    },
  });
  // New tickets: periodic polling of MyRAYPA (started from index.js). The cutoff mark is created when it is built.
  const watcher = new TicketWatcher({ myraypa, triage, reviewed, scope, config, now: overrides.now, onBriefing: () => server.broadcast(triage.view()) });
  return { db, knowledge, alerts, admin, salesforce, conversations, ticketVerifier, server, pause, budget, google, panels, toolControl, memory, continuity, reminders, reminderStore, orchestrator, registry, audit, myraypa, github, githubReader, model, voice, stt, store, triage, scheduler, watcher, reviewed, agents, merger, usage, tracker };
}
