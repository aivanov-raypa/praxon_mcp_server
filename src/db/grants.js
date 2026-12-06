/**
 * Tables the application role cannot read. A new version that adds tables needs its GRANTs (docs/despliegue.md, section 4):
 * without them the health check (`select 1`) still passes while the new features fail with "permission denied".
 * Returns [] when the role does not exist (development, tests).
 */
export async function missingGrants(db, role = 'praxon_app') {
  const { rows: roles } = await db.query('select 1 from pg_roles where rolname = $1', [role]);
  if (!roles.length) return [];
  const { rows } = await db.query(
    `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and not has_table_privilege($1, c.oid, 'select') order by c.relname`,
    [role],
  );
  return rows.map((r) => r.relname);
}
