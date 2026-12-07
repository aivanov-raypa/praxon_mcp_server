// Administrator accounts of the console (at most 10). Run it on the server:
//   npm run admin -- create ana@raypa.com   creates one (asks for the password; prints the QR to enrol the authenticator app)
//   npm run admin -- list                   lists them
//   npm run admin -- unlock ana@raypa.com   removes a lockout
//   npm run admin -- remove ana@raypa.com   deletes one and closes their sessions
// It uses DATABASE_MIGRATE_URL (owner role) if there is one, because the application role cannot delete.
import { userInfo } from 'node:os';
import qrcode from 'qrcode';
import { loadConfig } from '../config.js';
import { createPool } from '../db/pool.js';
import { migrate } from '../db/schema.js';
import { PgAudit } from '../audit/pg.js';
import { AdminAuth } from '../admin/auth.js';
import { PgAdminStore } from '../admin/store.js';

/** Reads a line from the terminal without showing what is typed. */
function readSecret(prompt) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) return reject(new Error('The password is typed in an interactive terminal.'));
    process.stdout.write(prompt);
    let value = '';
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\u0003') process.exit(130);
        if (ch === '\r' || ch === '\n') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off('data', onData);
          process.stdout.write('\n');
          return resolve(value);
        }
        value = ch === '\u007f' ? value.slice(0, -1) : value + ch;
      }
    };
    process.stdin.on('data', onData);
  });
}

const config = loadConfig();
if (!config.DATABASE_URL || !config.ADMIN_ENCRYPTION_KEY) {
  console.error('DATABASE_URL and ADMIN_ENCRYPTION_KEY are required (generate the key with: openssl rand -hex 32).');
  process.exit(1);
}
const db = createPool(config, config.DATABASE_MIGRATE_URL ?? config.DATABASE_URL);
const audit = new PgAudit(db, { textMax: config.AUDIT_TEXT_MAX_CHARS ?? 200 });
const store = new PgAdminStore(db);
const auth = new AdminAuth({ store, audit, encryptionKey: config.ADMIN_ENCRYPTION_KEY, secondFactor: config.ADMIN_2FA });
const who = `terminal:${userInfo().username}`;

try {
  await migrate(db);
  const [action, email] = process.argv.slice(2);
  if (action === 'create' && email) {
    if (!/^[^\s@]{1,64}@[^\s@]{1,190}$/.test(email)) throw new Error('Invalid email.');
    const password = await readSecret('Password (at least 14 characters): ');
    if (password !== (await readSecret('Repeat the password: '))) throw new Error('The passwords do not match.');
    const out = await auth.createAdmin({ email, password });
    console.log(`\nAdministrator ${out.email} created.`);
    if (out.otpauth) {
      console.log('Scan this QR with your authenticator app (or type the key by hand):\n');
      console.log(await qrcode.toString(out.otpauth, { type: 'terminal', small: true }));
      console.log(`Key: ${out.secret}\n(It is shown only once.)`);
    } else console.log('The second factor is a code sent to that email address at every login (ADMIN_2FA=email).');
  } else if (action === 'list') {
    for (const a of await store.list()) console.log(`${a.email}  created ${new Date(a.created_at).toISOString()}${a.locked_until && new Date(a.locked_until) > new Date() ? '  LOCKED' : ''}`);
  } else if (action === 'unlock' && email) {
    if (await store.getByEmail(email.toLowerCase())) {
      await store.unlock(email.toLowerCase());
      await audit.record({ event: 'admin_unlocked', admin: email.toLowerCase(), by: who });
      console.log('Unlocked.');
    } else console.log('There is no such administrator.');
  } else if (action === 'remove' && email) {
    const n = await store.remove(email.toLowerCase());
    if (n) await audit.record({ event: 'admin_removed', admin: email.toLowerCase(), by: who });
    console.log(n ? 'Removed (their sessions were closed).' : 'There is no such administrator.');
  } else {
    console.log('Usage: npm run admin -- create|list|unlock|remove [email]');
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
