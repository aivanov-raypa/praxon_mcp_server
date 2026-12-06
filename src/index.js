import { networkInterfaces } from 'node:os';
import { createApp } from './app.js';
import { Heartbeat } from './alerts/heartbeat.js';
import { loadConfig } from './config.js';
import { migrateAll } from './db/migrate_all.js';
import { createPool } from './db/pool.js';
import { pairingUri, pairingUrls, qrTerminal } from './server/pairing.js';

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

const { alerts, server, registry, scheduler, watcher, agents, tracker, audit, reminders, db, conversations } = createApp(config);
if (db && !config.MIGRATE_ON_START) {
  if (config.DATABASE_MIGRATE_URL) console.warn('Aviso: DATABASE_MIGRATE_URL está en el entorno del servidor. Debe vivir solo en .env.migrate (ver docs/despliegue.md).');
} else if (db) {
  // With DATABASE_MIGRATE_URL the schema is applied with the owner role and the application needs no DDL or delete permissions.
  if (config.DATABASE_MIGRATE_URL) {
    const owner = createPool(config, config.DATABASE_MIGRATE_URL);
    await migrateAll(owner, config).finally(() => owner.end());
  } else {
    await migrateAll(db, config);
  }
}
const port = await server.listen();
reminders.start();
alerts.notice('start', 'Praxon arrancado', `${config.ASSISTANT_NAME} se ha iniciado (puerto ${port}). Si recibes este aviso sin haber actualizado ni reiniciado nada, el servidor se está reiniciando solo: revisa docker compose logs praxon.`);
new Heartbeat({ url: config.HEARTBEAT_URL, check: db ? () => db.query('select 1') : undefined, intervalMinutes: config.HEARTBEAT_MINUTES }).start();
// Retention: at startup and every day (the process may stay up for weeks).
async function runRetention() {
  const jobs = [
    ['Auditoría', config.AUDIT_RETENTION_DAYS, () => audit.prune?.(config.AUDIT_RETENTION_DAYS)],
    ['Conversaciones', conversations && config.CONVERSATION_RETENTION_DAYS, () => conversations.prune(config.CONVERSATION_RETENTION_DAYS)],
  ];
  for (const [name, days, run] of jobs) {
    if (!days) continue;
    const n = await run().catch((e) => (console.error('[retención]', e.message), 0));
    if (n) console.log(`${name}: ${n} anteriores a ${days} días eliminados.`);
  }
}
await runRetention();
setInterval(runRetention, 24 * 3_600_000).unref();
if (config.HOST === '0.0.0.0' && !config.PRAXON_PUBLIC_URL?.startsWith('wss://')) {
  console.warn('Aviso: el servidor escucha en todas las interfaces sin TLS. Pon HOST a la IP interna concreta o publícalo detrás de un proxy con wss://.');
}

console.log(`${config.ASSISTANT_NAME}: servidor escuchando en el puerto ${port}`);
console.log(`Modelo: ${config.MODEL_PROVIDER} | MyRAYPA: ${config.MYRAYPA_MODE} | GitHub: ${config.GITHUB_MODE} | Voz: ${config.VOICE_PROVIDER}`);
if (config.VOICE_PROVIDER === 'elevenlabs') console.log('Aviso: el texto de las respuestas se envía a ElevenLabs para sintetizar la voz.');
console.log(`Herramientas registradas: ${registry.list().length}`);
console.log('Direcciones para la app:');
for (const list of Object.values(networkInterfaces())) {
  for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal) console.log(`  ws://${i.address}:${port}/ws`);
}
const pairUrls = pairingUrls(config, port);
if (!config.ALLOW_LEGACY_TOKEN) {
  console.log('\nToken compartido desactivado. Empareja los móviles desde MyRAYPA: Configuración > Asistente de voz > Dispositivos.');
} else if (pairUrls.length) {
  console.log(`\nEmparejar la app (solo desarrollo; en producción usa MyRAYPA > Configuración > Asistente de voz): escanea este código (o abre http://localhost:${port}/pair en este equipo).`);
  console.log(await qrTerminal(pairingUri({ url: pairUrls[0], token: config.PRAXON_TOKEN, name: config.ASSISTANT_NAME })));
  console.log('El código contiene el acceso al asistente: no lo compartas.');
}
if (config.TRIAGE_ENABLED) {
  scheduler.start();
  console.log(`Revisión automática: cada día a las ${config.TRIAGE_TIMES.join(', ')} (hora de Madrid). Las acciones solo se ejecutan si las apruebas.`);
  if (config.TRIAGE_WATCH) {
    watcher.start();
    console.log(`Tickets nuevos: se revisan solos, mirando MyRAYPA cada ${config.TRIAGE_WATCH_MINUTES} min (un ticket se revisa tras ${config.TRIAGE_WATCH_SETTLE_MINUTES} min desde su creación).`);
  }
} else {
  console.log('Revisión automática desactivada (TRIAGE_ENABLED=true para activarla; también se puede lanzar a mano desde la app).');
}
if (agents && config.AGENTS_WATCH) {
  agents.start();
  console.log(`Agentes de desarrollo: se siguen en GitHub cada ${config.AGENTS_WATCH_SECONDS} s.${agents.canMerge ? '' : ' Fusión desactivada (falta GITHUB_MERGE_TOKEN).'}`);
}
if (config.MODEL_PROVIDER === 'scripted') console.log('Aviso: modelo guionizado (solo pruebas). Pon MODEL_PROVIDER=anthropic para el real.');

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    scheduler.stop();
    reminders.stop();
    watcher.stop();
    agents?.stop();
    await tracker.save().catch(() => {});
    await server.close();
    process.exit(0);
  });
}
