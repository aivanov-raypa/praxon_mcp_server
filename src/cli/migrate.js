/**
 * Applies the database schema with the owner role (DATABASE_MIGRATE_URL). In production this runs as its own step
 * (deploy/tools.sh), before the application starts, so the running container never holds the owner credentials.
 * Usage (server):  bash deploy/tools.sh node src/cli/migrate.js
 */
import { loadConfig } from '../config.js';
import { createPool } from '../db/pool.js';
import { missingGrants } from '../db/grants.js';
import { migrateAll } from '../db/migrate_all.js';

const config = loadConfig();
if (!config.DATABASE_MIGRATE_URL) {
  console.error('Falta DATABASE_MIGRATE_URL (la cadena de praxon_owner). En el servidor va en .env.migrate; usa: bash deploy/tools.sh node src/cli/migrate.js');
  process.exit(1);
}
const db = createPool(config, config.DATABASE_MIGRATE_URL);
try {
  await migrateAll(db, config);
  console.log('Esquema de la base de datos al día.');
  const missing = await missingGrants(db);
  if (missing.length) {
    // Exit code 3: the schema is fine but the application role cannot use these tables yet (deploy/update.sh stops before replacing the running version).
    console.error(`Faltan permisos de praxon_app sobre: ${missing.join(', ')}. Aplica los GRANT de la sección 4 de docs/despliegue.md y vuelve a ejecutar la actualización.`);
    process.exitCode = 3;
  }
} catch (err) {
  console.error(`No se pudo aplicar el esquema: ${err.message}`);
  process.exitCode = 1;
} finally {
  await db.end();
}
