import { z } from 'zod';
import { LOGIN_HOST, SF_ID, safeOrigin } from './lib/salesforce.js';
import { SANDBOX_URL } from './connectors/salesforce/dev_token.js';

const DEV_ENVS = ['development', 'test'];

// Small building blocks used by the schema below.
const bool = (def) => z.enum(['true', 'false']).default(def).transform((v) => v === 'true');
/** An empty variable (`NAME=` in .env) counts as not set. */
const blank = (inner) => z.preprocess((v) => (v === '' ? undefined : v), inner);
const hexKey = z.string().regex(/^[0-9a-fA-F]{64}$/, 'deben ser 64 caracteres hexadecimales').optional();
const csv = (v) => v.split(',').map((x) => x.trim()).filter(Boolean);
const csvLower = (v) => csv(v).map((x) => x.toLowerCase());

const schema = z
  .object({
    PORT: z.coerce.number().int().min(0).max(65535).default(8080),
    HOST: z.string().default('0.0.0.0'),
    PRAXON_TOKEN: z.string().min(12, 'PRAXON_TOKEN debe tener al menos 12 caracteres'),
    // Shared development token: DISABLED by default. Phones are paired from MyRAYPA (per-device, revocable token).
    ALLOW_LEGACY_TOKEN: bool('false'),
    PRAXON_USER: z.string().min(1).default('desconocido'),
    // Web gateway: MyRAYPA forwards the browser chat here with this secret and the speaker's email (X-Praxon-User header).
    // If undefined, the gateway is disabled. Must be the same value as ASSISTANT_GATEWAY_TOKEN in MyRAYPA.
    GATEWAY_TOKEN: blank(z.string().min(32, 'GATEWAY_TOKEN debe tener al menos 32 caracteres').optional()),
    PRAXON_PUBLIC_URL: z.string().regex(/^wss?:\/\/.+/, 'debe empezar por ws:// o wss://').optional(),
    ASSISTANT_NAME: z.string().min(1).default('Praxon'),

    MODEL_PROVIDER: z.enum(['scripted', 'anthropic']).default('scripted'),
    ANTHROPIC_API_KEY: z.string().optional(),
    MODEL_DEFAULT: z.string().default('claude-sonnet-5-5'),
    MAX_TOKENS: z.coerce.number().int().positive().default(1024),

    MYRAYPA_MODE: z.enum(['fake', 'http']).default('fake'),
    MYRAYPA_API_URL: z.string().url().optional(),
    MYRAYPA_API_TOKEN: z.string().optional(),
    // Browser address of a MyRAYPA ticket, with {id} where the ticket id goes (e.g. https://myraypa.example.com/tickets/{id}). Without it Praxon does not offer ticket links.
    MYRAYPA_TICKET_URL: blank(z.string().url().refine((v) => v.startsWith('https://') && v.includes('{id}'), 'debe ser https y contener {id}').optional()),

    GITHUB_MODE: z.enum(['fake', 'http']).default('fake'),
    // Google Calendar and Mail (read-only, a single user). off = disabled. See docs/google.md.
    GOOGLE_MODE: z.enum(['off', 'fake', 'http']).default('off'),
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    GOOGLE_REFRESH_TOKEN: z.string().optional(),
    GOOGLE_OWNER_EMAIL: z.string().email().optional(),
    GOOGLE_TIMEZONE: z.string().default('Europe/Madrid'),
    GOOGLE_WORK_START: z.coerce.number().int().min(0).max(23).default(9),
    GOOGLE_WORK_END: z.coerce.number().int().min(1).max(24).default(18),
    GOOGLE_MAIL_BODY_MAX: z.coerce.number().int().min(200).max(20000).default(3000),
    GITHUB_TOKEN: z.string().optional(),
    // Readable attachments larger than this many KB are not read unless the user confirms (0 = no limit). Skipped in the automatic review.
    ATTACH_CONFIRM_KB: z.coerce.number().int().min(0).default(300),
    GITHUB_WORKFLOW_FILE: z.string().default('praxon-agent.yml'),
    // Reading project code (review and conversation). Fine-grained READ-ONLY token
    // (Contents, Pull requests, Metadata), distinct from GITHUB_TOKEN. Without it, the assistant does not consult code.
    GITHUB_READ_TOKEN: z.string().optional(),
    // Usage panel (everything optional; without a credential, that card shows "not configured").
    USAGE_PATH: z.string().default('./data/usage.json'),
    USAGE_CACHE_MINUTES: z.coerce.number().min(1).default(10),
    GITHUB_ORG: z.string().default('raypa-it'),
    // Fine-grained token with read-only organization billing permission.
    GITHUB_BILLING_TOKEN: z.string().optional(),
    // Anthropic admin key (sk-ant-admin...). Sensitive: it manages keys and organization members.
    ANTHROPIC_ADMIN_KEY: z.string().optional(),
    // Pull request merging from the app. Its OWN fine-grained token (Pull requests and Contents with write access). Without it, merging is not possible.
    GITHUB_MERGE_TOKEN: z.string().optional(),
    // Emails (comma-separated) of those who can merge PRs or ask the agent for changes. Empty = any paired device.
    MERGE_ALLOWED_USERS: z
      .string()
      .default('')
      .transform(csvLower),
    // Tool groups the console's chat gives to administrators (comma-separated; see tools/groups.js). sf-* groups only make sense with Salesforce data.
    ADMIN_CHAT_GROUPS: z
      .string()
      .default('base,tickets,agentes')
      .transform(csv)
      .refine((l) => l.every((g) => ['base', 'tickets', 'agentes', 'google', 'okr-consulta', 'okr-escritura', 'sf-read', 'sf-write', 'sf-supervisor'].includes(g)), 'grupo no válido'),
    ADMIN_MAX_CONNECTIONS: z.coerce.number().int().positive().max(20).default(5),
    // Failed connection attempts per IP before temporarily blocking it.
    AUTH_FAIL_MAX: z.coerce.number().int().positive().default(20),
    AUTH_FAIL_WINDOW_MINUTES: z.coerce.number().positive().default(10),
    // Model spend cap (see safety/budget.js). Estimate in euros from the tokens and these prices (USD per million
    // tokens, those of Claude Sonnet 5.5; if you use another model, adjust them). 0 disables each limit.
    BUDGET_DAILY_EUR: z.coerce.number().min(0).default(5),
    BUDGET_TRIAGE_DAILY_EUR: z.coerce.number().min(0).default(1.5),
    // Per-person model call limit (0 = no limit): prevents a single person from exhausting the global cap.
    BUDGET_USER_MAX_CALLS_PER_MIN: z.coerce.number().int().min(0).default(12),
    BUDGET_USER_MAX_CALLS_PER_HOUR: z.coerce.number().int().min(0).default(400),
    BUDGET_USER_MAX_CALLS_PER_DAY: z.coerce.number().int().min(0).default(1500),
    BUDGET_WARN_PCT: z.coerce.number().min(1).max(100).default(70),
    BUDGET_TRIM_PCT: z.coerce.number().min(1).max(100).default(90),
    BUDGET_MAX_CALLS_PER_MIN: z.coerce.number().int().min(0).default(120),
    BUDGET_MAX_CALLS_PER_HOUR: z.coerce.number().int().min(0).default(600),
    COST_INPUT_USD_MTOK: z.coerce.number().min(0).default(2),
    COST_OUTPUT_USD_MTOK: z.coerce.number().min(0).default(10),
    COST_CACHE_WRITE_USD_MTOK: z.coerce.number().min(0).default(2.5),
    COST_CACHE_READ_USD_MTOK: z.coerce.number().min(0).default(0.2),
    COST_EUR_PER_USD: z.coerce.number().positive().default(0.9),
    // Emergency switch file: if it exists, Praxon is paused (see safety/pause.js).
    PAUSE_PATH: z.string().default('./data/pausa.json'),
    GITHUB_MERGE_METHOD: z.enum(['squash', 'merge', 'rebase']).default('squash'),
    // Target branches Praxon may merge into (comma-separated). By default only develop: never main or production.
    // "*" disables the restriction (not recommended). Checked when listing, when merging and again right before calling GitHub.
    MERGE_ALLOWED_BASES: z
      .string()
      .default('develop')
      .transform(csv),
    // Agent tracking: polling GitHub (needs GITHUB_READ_TOKEN with Actions and Checks read access).
    AGENTS_WATCH: bool('true'),
    AGENTS_WATCH_SECONDS: z.coerce.number().min(15).default(60),
    AGENTS_QUEUE_TIMEOUT_MINUTES: z.coerce.number().min(2).default(10),

    VOICE_PROVIDER: z.enum(['none', 'elevenlabs']).default('none'),
    ELEVENLABS_API_KEY: z.string().optional(),
    ELEVENLABS_VOICE_ID: z.string().optional(),
    ELEVENLABS_MODEL: z.string().default('eleven_flash_v2_5'),
    ELEVENLABS_OUTPUT_FORMAT: z.string().regex(/^mp3_/, 'la app solo reproduce mp3 (mp3_*)').default('mp3_44100_128'),
    ELEVENLABS_BASE_URL: z.string().url().default('https://api.elevenlabs.io'),
    ELEVENLABS_LANGUAGE: z.string().default('es'),

    // Dictation: the app sends microphone audio and the server transcribes it live (uses ELEVENLABS_API_KEY).
    STT_PROVIDER: z.enum(['none', 'elevenlabs']).default('none'),
    STT_LANGUAGE: z.string().default('es'),
    STT_SILENCE_SECS: z.coerce.number().min(0.3).max(3).default(1.2),
    STT_MAX_SECONDS: z.coerce.number().positive().default(45),
    ELEVENLABS_STT_URL: z.string().regex(/^wss?:\/\/.+/, 'debe empezar por ws:// o wss://').default('wss://api.elevenlabs.io'),

    // Automatic review: the assistant analyzes tickets on its own and leaves proposals that the user approves.
    TRIAGE_ENABLED: bool('false'),
    TRIAGE_TIMES: z
      .string()
      .default('08:30')
      .transform(csv)
      .refine((l) => l.every((x) => /^([01]\d|2[0-3]):[0-5]\d$/.test(x)), 'horas HH:MM separadas por comas (hora de Madrid)'),
    TRIAGE_ALLOWED_TOOLS: z
      .string()
      .default('myraypa_actualizar_ticket,myraypa_comentar_ticket,myraypa_cambiar_fechas_ticket,myraypa_cambiar_etiquetas_ticket,myraypa_cambiar_participantes_ticket,myraypa_crear_subtarea')
      .transform(csv),
    // Model for the automatic review (it analyzes many tickets: the most capable is advisable). The conversation uses MODEL_DEFAULT.
    TRIAGE_MODEL: z.string().default('claude-sonnet-5-5'),
    // New-ticket watcher: polls MyRAYPA and reviews only those created since the last time (with TRIAGE_ENABLED=true).
    TRIAGE_WATCH: bool('true'),
    TRIAGE_WATCH_MINUTES: z.coerce.number().min(1).default(5),
    // A ticket is reviewed once it has been created for this long (in case it is edited right after creation).
    TRIAGE_WATCH_SETTLE_MINUTES: z.coerce.number().min(0).default(3),
    TRIAGE_WATCH_BATCH: z.coerce.number().int().positive().default(5),
    // ISO date from which to review the first time (otherwise, from the first startup).
    TRIAGE_WATCH_FROM: z.string().optional(),
    REVIEWED_PATH: z.string().default('./data/reviewed.json'),
    // Images an automatic review may open (each one costs vision tokens).
    TRIAGE_MAX_IMAGES: z.coerce.number().int().min(0).default(3),
    // New comment on an already reviewed ticket: it is reviewed again, at most every X minutes and N times per ticket.
    TRIAGE_REREVIEW: bool('true'),
    TRIAGE_REREVIEW_COOLDOWN_MINUTES: z.coerce.number().min(0).default(30),
    TRIAGE_MAX_REREVIEWS: z.coerce.number().int().min(0).default(3),
    // Maximum tickets in a manual/scheduled review or one requested by voice (the whole backlog is never traversed).
    TRIAGE_MAX_TICKETS: z.coerce.number().int().positive().default(6),
    // Changes Praxon runs without asking for confirmation when you give an explicit order about ONE ticket (they can be undone).
    DIRECT_WRITE: bool('true'),
    DIRECT_WRITE_TOOLS: z
      .string()
      .default('myraypa_actualizar_ticket,myraypa_comentar_ticket,myraypa_cambiar_fechas_ticket')
      .transform(csv),
    TRIAGE_MAX_STEPS: z.coerce.number().int().positive().default(24),
    // Code queries (search, read, commits, PRs) the review may make on each pass.
    TRIAGE_CODE_MAX_CALLS: z.coerce.number().int().min(0).default(12),
    TRIAGE_MAX_ACTIONS: z.coerce.number().int().positive().default(10),
    TRIAGE_TIMEOUT_MS: z.coerce.number().int().positive().default(180_000),
    // Per-ticket memory to avoid nagging: days without proposing after a ticket's proposal was dismissed, and after any proposal (0 = disabled).
    TICKETLOG_PATH: z.string().default('./data/tickets-propuestos.json'),
    TRIAGE_DISMISS_DAYS: z.coerce.number().int().min(0).default(90),
    TRIAGE_COOLDOWN_DAYS: z.coerce.number().int().min(0).default(14),
    PROPOSAL_TTL_HOURS: z.coerce.number().positive().default(48),
    PROPOSALS_PATH: z.string().default('./data/proposals.json'),
    CONTINUITY_PATH: z.string().default('./data/continuidad.json'),
    CONTINUITY_ENABLED: bool('true'),
    REMINDERS_PATH: z.string().default('./data/recordatorios.json'),
    MEMORY_PATH: z.string().default('./data/memoria.json'),
    TOOLS_DISABLED_PATH: z.string().default('./data/herramientas-desactivadas.json'),

    CONFIRM_TTL_MS: z.coerce.number().int().positive().default(180_000),
    MAX_TOOL_ITERATIONS: z.coerce.number().int().positive().default(6),
    MAX_HISTORY_MESSAGES: z.coerce.number().int().min(4).default(40),
    // PostgreSQL (append-only audit, persistent conversation and used tickets). Without DATABASE_URL: audit in JSONL and no persistence.
    DATABASE_URL: blank(z.string().regex(/^postgres(ql)?:\/\/.+/, 'debe empezar por postgres://').optional()),
    // Schema owner role (migrations). If set, the schema is applied with it and the application runs with a role without DELETE/UPDATE.
    DATABASE_MIGRATE_URL: blank(z.string().regex(/^postgres(ql)?:\/\/.+/).optional()),
    DATABASE_SSL_CA: z.string().optional(),
    DATABASE_SSL: bool('true'),
    DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
    CONVERSATION_RETENTION_DAYS: z.coerce.number().int().min(0).default(15),
    // Entry with a ticket signed by Salesforce (JWT RS256). Praxon only stores the PUBLIC key (PEM of the key or the certificate).
    // Without SF_TICKET_PUBLIC_KEY this entry is disabled.
    SF_TICKET_PUBLIC_KEY: z.preprocess((v) => (v === '' || v === undefined ? undefined : String(v).replace(/\\n/g, '\n')), z.string().optional()),
    SF_TICKET_AUDIENCE: z.string().optional(),
    SF_TICKET_ISSUER: z.string().optional(),
    SF_ORG_ID: z.string().optional(),
    SF_TICKET_MAX_LIFETIME_SECONDS: z.coerce.number().int().positive().default(120),
    // Minutes a connection lasts; when it ends it is closed with 4401 and the LWC requests a new ticket.
    SF_SESSION_MAX_MINUTES: z.coerce.number().positive().max(1440).default(30),
    SF_TICKET_FAIL_MAX: z.coerce.number().int().positive().default(300),
    SF_MAX_MESSAGES_PER_10S: z.coerce.number().int().positive().default(30),
    SF_MAX_SESSIONS_PER_USER: z.coerce.number().int().positive().default(20),
    SF_NEXT_STEP_PER_MINUTE: z.coerce.number().int().positive().default(12),
    // Email alerts (needs the EMAIL_* variables): comma-separated recipients. Empty = no alerts.
    ALERT_EMAIL_TO: z.string().default('').transform(csv),
    // Minutes a rule stays quiet after alerting (it says how many it skipped)
    ALERT_COOLDOWN_MINUTES: z.coerce.number().int().min(1).default(30),
    // Heartbeat: URL pinged every HEARTBEAT_MINUTES while Praxon is healthy; the external service alerts when pings stop.
    HEARTBEAT_URL: blank(z.string().url().optional()),
    HEARTBEAT_MINUTES: z.coerce.number().int().min(1).max(60).default(1),
    // Apply the schema when the process starts. In production it is false: migrations run as their own step (deploy/tools.sh)
    // with the owner role, so this process never holds that credential.
    MIGRATE_ON_START: bool('true'),
    // Text messages allowed per connection every 10 seconds (flood guard; audio frames are not counted)
    WS_MESSAGES_PER_10S: z.coerce.number().int().positive().default(60),
    SF_MAX_CONNECTIONS_PER_USER: z.coerce.number().int().positive().default(5),
    // Origins allowed to open the connection (Origin header), comma-separated: e.g. https://miempresa.lightning.force.com
    SF_ALLOWED_ORIGINS: z.string().default('').transform(csvLower),
    // Salesforce data for the tools: 'off' (no tools) or 'fake' (sample data, never in production). The real client comes later.
    SALESFORCE_MODE: z.enum(['off', 'fake', 'http', 'dev']).default('off'),
    // SALESFORCE_MODE=dev (development only): a fixed sandbox token and the Salesforce user it acts as. See docs/salesforce-oauth.md.
    SF_DEV_ACCESS_TOKEN: blank(z.string().optional()),
    SF_DEV_INSTANCE_URL: blank(z.string().optional()),
    SF_DEV_USER_ID: blank(z.string().optional()),
    // Real Salesforce (SALESFORCE_MODE=http): OAuth per user. The connected app, its callback, and a key (64 hex) used only to encrypt the refresh tokens.
    SF_OAUTH_CLIENT_ID: z.string().optional(),
    SF_OAUTH_CLIENT_SECRET: z.string().optional(),
    SF_OAUTH_REDIRECT_URI: z.string().optional(),
    SF_LOGIN_URL: z.string().default('https://login.salesforce.com'),
    SF_API_VERSION: z.string().regex(/^\d{2}\.0$/, 'formato 63.0').default('63.0'),
    SF_TOKEN_ENCRYPTION_KEY: blank(hexKey),
    // Technical knowledge base (RAG) in PostgreSQL with pgvector. See docs/rag.md.
    RAG_ENABLED: bool('false'),
    EMBEDDINGS_PROVIDER: z.enum(['openai', 'fake']).default('openai'),
    OPENAI_API_KEY: blank(z.string().optional()),
    EMBEDDING_MODEL: z.string().default('text-embedding-3-small'),
    EMBEDDING_DIMENSIONS: z.coerce.number().int().min(8).max(2000).default(1536),
    NODE_ENV: z.string().optional(),
    // Admin console (/admin). Needs PostgreSQL and a 256-bit key (64 hex characters) that encrypts the TOTP secrets: openssl rand -hex 32
    ADMIN_ENCRYPTION_KEY: blank(hexKey),
    // Second factor of the admin console: 'totp' (authenticator app) or 'email' (6-digit code sent by SMTP; needs the EMAIL_* variables).
    ADMIN_2FA: z.enum(['totp', 'email']).default('totp'),
    EMAIL_SMTP: blank(z.string().optional()),
    EMAIL_SMTP_PORT: z.coerce.number().int().positive().default(587),
    EMAIL_SMTP_SECURE: bool('false'),
    EMAIL_USER: z.string().optional(),
    EMAIL_PASS: z.string().optional(),
    EMAIL_FROM: z.string().optional(),
    // Reverse proxies in front of Praxon (hops of X-Forwarded-For to trust; 0 = none). Without it every client looks like the proxy.
    ADMIN_TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
    // Only for local development over http: the session cookie is sent without `Secure`.
    ADMIN_INSECURE_COOKIE: bool('false'),
    ADMIN_SESSION_MINUTES: z.coerce.number().positive().max(720).default(60),
    ADMIN_IDLE_MINUTES: z.coerce.number().positive().max(240).default(15),
    ADMIN_LOGIN_MAX_FAILURES: z.coerce.number().int().positive().default(5),
    AUDIT_LOG_PATH: z.string().default('./logs/audit.jsonl'),
    // Log privacy: characters stored of what you say (0 = do not store the text) and days it is kept.
    AUDIT_TEXT_MAX_CHARS: z.coerce.number().int().min(0).default(200),
    AUDIT_RETENTION_DAYS: z.coerce.number().int().min(0).default(90),
  })
  .superRefine((c, ctx) => {
    const need = (cond, path, message) => cond || ctx.addIssue({ code: 'custom', path: [path], message });
    if (c.MODEL_PROVIDER === 'anthropic') need(c.ANTHROPIC_API_KEY, 'ANTHROPIC_API_KEY', 'obligatoria con MODEL_PROVIDER=anthropic');
    if (c.MYRAYPA_MODE === 'http') {
      need(c.MYRAYPA_API_URL, 'MYRAYPA_API_URL', 'obligatoria con MYRAYPA_MODE=http');
      need(c.MYRAYPA_API_TOKEN, 'MYRAYPA_API_TOKEN', 'obligatoria con MYRAYPA_MODE=http');
    }
    need(
      !(c.SALESFORCE_MODE === 'fake' && !['development', 'test'].includes(String(c.NODE_ENV ?? '').trim().toLowerCase())),
      'SALESFORCE_MODE',
      'fake solo se admite con NODE_ENV=development o test (son datos de ejemplo)',
    );
    need(
      !(c.SALESFORCE_MODE === 'dev' && !DEV_ENVS.includes(String(c.NODE_ENV ?? '').trim().toLowerCase())),
      'SALESFORCE_MODE',
      'dev solo se admite con NODE_ENV=development o test (usa un token fijo de sandbox)',
    );
    if (c.SALESFORCE_MODE === 'dev') {
      for (const k of ['SF_DEV_ACCESS_TOKEN', 'SF_DEV_INSTANCE_URL', 'SF_DEV_USER_ID']) need(c[k], k, 'obligatoria con SALESFORCE_MODE=dev');
      need(!c.SF_DEV_INSTANCE_URL || SANDBOX_URL.test(c.SF_DEV_INSTANCE_URL), 'SF_DEV_INSTANCE_URL', 'debe ser una sandbox: https://<nombre>.sandbox.my.salesforce.com');
      need(!c.SF_DEV_USER_ID || SF_ID.test(c.SF_DEV_USER_ID), 'SF_DEV_USER_ID', 'debe ser un Id de usuario de Salesforce (005...)');
    }
    if (c.RAG_ENABLED) {
      need(c.DATABASE_URL, 'DATABASE_URL', 'obligatoria con RAG_ENABLED=true (la base de conocimiento vive en PostgreSQL)');
      if (c.EMBEDDINGS_PROVIDER === 'openai') need(c.OPENAI_API_KEY, 'OPENAI_API_KEY', 'obligatoria con EMBEDDINGS_PROVIDER=openai');
      need(c.EMBEDDINGS_PROVIDER !== 'fake' || ['development', 'test'].includes(String(c.NODE_ENV ?? '').trim().toLowerCase()), 'EMBEDDINGS_PROVIDER', 'fake solo se admite con NODE_ENV=development o test (no es un modelo real)');
    }
    if (c.ADMIN_2FA === 'email') {
      for (const k of ['EMAIL_SMTP', 'EMAIL_USER', 'EMAIL_PASS']) need(c[k], k, 'obligatoria con ADMIN_2FA=email');
    }
    if (c.VOICE_PROVIDER === 'elevenlabs') {
      need(c.ELEVENLABS_API_KEY, 'ELEVENLABS_API_KEY', 'obligatoria con VOICE_PROVIDER=elevenlabs');
      need(c.ELEVENLABS_VOICE_ID, 'ELEVENLABS_VOICE_ID', 'obligatoria con VOICE_PROVIDER=elevenlabs');
    }
    if (c.STT_PROVIDER === 'elevenlabs') need(c.ELEVENLABS_API_KEY, 'ELEVENLABS_API_KEY', 'obligatoria con STT_PROVIDER=elevenlabs');
    if (c.GOOGLE_MODE !== 'off') need(c.GOOGLE_OWNER_EMAIL, 'GOOGLE_OWNER_EMAIL', 'obligatoria con GOOGLE_MODE: los datos de Google pertenecen a un solo usuario');
    if (c.GOOGLE_MODE === 'http') {
      need(c.GOOGLE_CLIENT_ID, 'GOOGLE_CLIENT_ID', 'obligatoria con GOOGLE_MODE=http');
      need(c.GOOGLE_CLIENT_SECRET, 'GOOGLE_CLIENT_SECRET', 'obligatoria con GOOGLE_MODE=http');
      need(c.GOOGLE_REFRESH_TOKEN, 'GOOGLE_REFRESH_TOKEN', 'obligatoria con GOOGLE_MODE=http (npm run google:auth)');
    }
    if (c.SALESFORCE_MODE === 'http') {
      for (const k of ['SF_OAUTH_CLIENT_ID', 'SF_OAUTH_CLIENT_SECRET', 'SF_OAUTH_REDIRECT_URI', 'SF_TOKEN_ENCRYPTION_KEY', 'DATABASE_URL', 'SF_TICKET_PUBLIC_KEY']) need(c[k], k, 'obligatoria con SALESFORCE_MODE=http');
      need(!c.SF_OAUTH_REDIRECT_URI || /^https:\/\/[^/?#]+\/sf\/oauth\/callback$/.test(c.SF_OAUTH_REDIRECT_URI), 'SF_OAUTH_REDIRECT_URI', 'debe ser https y terminar en /sf/oauth/callback (la única ruta que existe)');
      need(safeOrigin(c.SF_LOGIN_URL, LOGIN_HOST) === c.SF_LOGIN_URL.replace(/\/+$/, ''), 'SF_LOGIN_URL', 'debe ser https://login.salesforce.com, https://test.salesforce.com o el dominio propio (https://tu-dominio.my.salesforce.com), sin puerto ni ruta');
      need(!c.SF_TOKEN_ENCRYPTION_KEY || c.SF_TOKEN_ENCRYPTION_KEY.toLowerCase() !== String(c.ADMIN_ENCRYPTION_KEY ?? '').toLowerCase(), 'SF_TOKEN_ENCRYPTION_KEY', 'debe ser distinta de ADMIN_ENCRYPTION_KEY');
    }
    if (c.ALERT_EMAIL_TO.length) for (const k of ['EMAIL_SMTP', 'EMAIL_USER', 'EMAIL_PASS']) need(c[k], k, 'obligatoria con ALERT_EMAIL_TO (los avisos se envían por correo)');
    if (c.SF_TICKET_PUBLIC_KEY) {
      need(c.SF_TICKET_AUDIENCE, 'SF_TICKET_AUDIENCE', 'obligatoria con SF_TICKET_PUBLIC_KEY (identifica esta instancia)');
      need(c.SF_TICKET_ISSUER, 'SF_TICKET_ISSUER', 'obligatoria con SF_TICKET_PUBLIC_KEY');
      need(c.SF_ORG_ID, 'SF_ORG_ID', 'obligatoria con SF_TICKET_PUBLIC_KEY (solo se acepta esa org)');
      need(c.SF_ALLOWED_ORIGINS.length, 'SF_ALLOWED_ORIGINS', 'obligatoria con SF_TICKET_PUBLIC_KEY');
    }
    if (c.GITHUB_MODE === 'http') need(c.GITHUB_TOKEN, 'GITHUB_TOKEN', 'obligatoria con GITHUB_MODE=http');
  });

/** Validates the environment variables. Throws a readable Error if something is missing. */
export function loadConfig(env = process.env) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.') || '(general)'}: ${i.message}`);
    throw new Error(`Configuracion no valida:\n${lines.join('\n')}`);
  }
  return parsed.data;
}
