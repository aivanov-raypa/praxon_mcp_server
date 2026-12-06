import { AdminAuth } from './auth.js';
import { createMailer } from './mailer.js';
import { createAdminRouter } from './router.js';
import { PgAdminStore } from './store.js';
import { auditRoutes } from './routes/audit.js';
import { statusRoutes } from './routes/status.js';
import { toolRoutes } from './routes/tools.js';

/**
 * Composition root of the admin console. Returns null if it is not configured (needs PostgreSQL and ADMIN_ENCRYPTION_KEY),
 * so that the /admin routes simply do not exist.
 */
export function createAdmin({ config, db, audit, registry, toolControl, pause, budget, routes = [], now, mailer = createMailer(config) }) {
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
  const sections = registry ? [...auditRoutes({ audit }), ...toolRoutes({ registry, toolControl, audit }), ...statusRoutes({ pause, budget, registry })] : [];
  const router = createAdminRouter({ auth, routes: [...sections, ...routes], secureCookie: !config.ADMIN_INSECURE_COOKIE, trustProxy: config.ADMIN_TRUST_PROXY ?? 0 });
  return { store, auth, router };
}
