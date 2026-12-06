import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { missingGrants } from '../../src/db/grants.js';
import { migrate } from '../../src/db/schema.js';

let db;
beforeEach(async () => {
  db = new PGlite();
  await migrate(db);
});
afterEach(() => db.close());

describe('missingGrants', () => {
  it('is empty when the application role does not exist (development)', async () => {
    expect(await missingGrants(db)).toEqual([]);
  });
  it('lists the tables the application role cannot read, and nothing once it can', async () => {
    await db.exec('create role praxon_app');
    const missing = await missingGrants(db);
    expect(missing).toEqual(expect.arrayContaining(['sf_oauth_tokens', 'sf_oauth_states', 'audit_events']));
    await db.exec('grant select on all tables in schema public to praxon_app');
    expect(await missingGrants(db)).toEqual([]);
  });
});
