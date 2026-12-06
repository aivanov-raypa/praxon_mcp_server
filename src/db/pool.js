import pg from 'pg';

/**
 * PostgreSQL pool. TLS mandatory and verified: the URL's `sslmode` is ignored (it could disable verification) and an explicit
 * `ssl` is passed. DATABASE_SSL=false is only allowed outside production. DATABASE_SSL_CA: certificate of the own CA (PEM).
 */
export function createPool(config, url = config.DATABASE_URL) {
  const u = new URL(url);
  for (const p of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'ssl']) u.searchParams.delete(p);
  if (config.DATABASE_SSL === false && process.env.NODE_ENV === 'production') throw new Error('DATABASE_SSL=false no se admite en producción');
  const ca = config.DATABASE_SSL_CA ? String(config.DATABASE_SSL_CA).replace(/\\n/g, '\n') : undefined;
  const pool = new pg.Pool({
    connectionString: u.toString(),
    max: config.DATABASE_POOL_MAX ?? 10,
    statement_timeout: 15_000,
    idle_in_transaction_session_timeout: 15_000,
    ssl: config.DATABASE_SSL === false ? false : { rejectUnauthorized: true, ...(ca && { ca }) },
  });
  pool.on('error', (err) => console.error('[postgres]', err.message));
  return pool;
}
