import { AdminAuth } from './auth.js';
import { createMailer } from './mailer.js';
import { createAdminRouter } from './router.js';
import { PgAdminStore } from './store.js';
import { WsTickets } from './ws-tickets.js';
import { adminRoutes } from './routes/admins.js';
import { assistantRoutes } from './routes/assistant.js';
import { conversationRoutes } from './routes/conversations.js';
import { auditRoutes } from './routes/audit.js';
import { alertRoutes } from './routes/alerts.js';
import { connectionRoutes } from './routes/connections.js';
import { mapRoutes } from './routes/map.js';
import { knowledgeRoutes } from './routes/knowledge.js';
import { statusRoutes } from './routes/status.js';
import { toolRoutes } from './routes/tools.js';

/**
 * Composition root of the admin console. Returns null if it is not configured (needs PostgreSQL and ADMIN_ENCRYPTION_KEY),
 * so that the /admin routes simply do not exist.
 */
export function createAdmin({ config, db, audit, registry, toolControl, pause, budget, knowledge = null, conversations = null, panels = null, usage = null, agents = null, triage = null, alerts = null, connections = null, routes = [], uiDir, now, mailer = createMailer(config) }) {
  if (!db || !config.ADMIN_ENCRYPTION_KEY) {
    if (config.ADMIN_ENCRYPTION_KEY) console.warn('[admin] ADMIN_ENCRYPTION_KEY is set but there is no DATABASE_URL: the admin console is disabled.');
    return null;
  }
  const store = new PgAdminStore(db);
  const auth = new AdminAuth({
    store,
    audit,
    encryptionKey: config.ADMIN_ENCRYPTION_KEY,
    mailer,
    secondFactor: config.ADMIN_2FA ?? 'totp',
    now,
    sessionMinutes: config.ADMIN_SESSION_MINUTES,
    idleMinutes: config.ADMIN_IDLE_MINUTES,
    maxFailures: config.ADMIN_LOGIN_MAX_FAILURES,
  });
  const tickets = new WsTickets({ now });
  const sections = registry ? [...auditRoutes({ audit }), ...toolRoutes({ registry, toolControl, audit }), ...statusRoutes({ pause, budget, registry, alerts }), ...connectionRoutes({ connections }), ...mapRoutes({ registry, toolControl, audit, connections, pause, budget }), ...alertRoutes({ audit, alerts }), ...knowledgeRoutes({ knowledge, audit }), ...assistantRoutes({ panels, usage, agents, triage, tickets, groups: config.ADMIN_CHAT_GROUPS }), ...conversationRoutes({ conversations })] : [];
  // Administrators are managed even when the rest of the sections are not wired (they only need the store and the audit).
  const accounts = adminRoutes({ auth, store, audit });
  const router = createAdminRouter({ auth, routes: [...sections, ...accounts, ...routes], secureCookie: !config.ADMIN_INSECURE_COOKIE, trustProxy: config.ADMIN_TRUST_PROXY ?? 0, ...(uiDir && { uiDir }) });
  return { store, auth, router, tickets };
}
