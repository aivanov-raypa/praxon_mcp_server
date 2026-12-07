/**
 * Knowledge base administration from the server terminal (PDF with a text layer, text and markdown files):
 *   node src/cli/knowledge.js ingest manual.md --title "Manual SW9000" --type manual --family STERILIZATION --series SW9000 [--model SW9000-250]
 *                                              [--group AUTOCLAVES] [--subgroup EQUIPMENT] [--language es] [--version 2.1] [--url https://...]
 *   node src/cli/knowledge.js list
 *   node src/cli/knowledge.js approve <id>      # only approved documents are searched
 *   node src/cli/knowledge.js approve-drafts --type historico --yes   # batch approval, after sampling a few
 *   node src/cli/knowledge.js supersede <id>    # the document is replaced by a newer one: it is no longer searched
 *   node src/cli/knowledge.js check             # self-test of pgvector on the real database (writes nothing: rolls back)
 * Scope values are the Salesforce picklist values of the product (Product2): SubgroupSales__c, FamilySales__c, GroupSales__c, Serie__c, ProductCode.
 */
import { readFile } from 'node:fs/promises';
import { extractText } from '../knowledge/extract.js';
import { parseArgs } from 'node:util';
import { userInfo } from 'node:os';
import { PgAudit } from '../audit/pg.js';
import { loadConfig } from '../config.js';
import { createPool } from '../db/pool.js';
import { createKnowledge } from '../knowledge/index.js';
import { toVector } from '../knowledge/store_pg.js';

const config = loadConfig();
if (!config.DATABASE_URL) {
  console.error('Falta DATABASE_URL.');
  process.exit(1);
}
const db = createPool(config);
const who = `terminal:${userInfo().username}`;
const audit = new PgAudit(db, { textMax: config.AUDIT_TEXT_MAX_CHARS ?? 200 });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validId = (id) => {
  if (!UUID.test(String(id))) throw new Error('El id no es válido (se espera el uuid que muestra `list`).');
  return id;
};
try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { title: { type: 'string' }, type: { type: 'string' }, subgroup: { type: 'string' }, family: { type: 'string' }, group: { type: 'string' }, series: { type: 'string' }, model: { type: 'string' }, language: { type: 'string', default: 'es' }, version: { type: 'string' }, url: { type: 'string' }, yes: { type: 'boolean' } },
  });
  const [command, arg] = positionals;
  if (command === 'check') {
    await check(db, config);
  } else {
    const knowledge = createKnowledge({ db, config });
    if (command === 'ingest') {
      if (!arg) throw new Error('Indica el fichero de texto a ingerir.');
      const { text } = await extractText({ data: await readFile(arg), filename: arg });
      const r = await knowledge.ingest({ title: values.title, docType: values.type, language: values.language, version: values.version, sourceUrl: values.url, scope: { subgroup: values.subgroup, family: values.family, group: values.group, series: values.series, model: values.model }, text, createdBy: who });
      await audit.record({ event: 'knowledge_ingested', target: r.id, docType: values.type, duplicate: r.duplicate, by: who });
      console.log(r.duplicate ? `Ya estaba ingerido (${r.id}).` : `Ingerido como BORRADOR: ${r.id} (${r.chunks} fragmentos). Revísalo y apruébalo con: approve ${r.id}`);
    } else if (command === 'approve') {
      await audit.record({ event: 'knowledge_approved', target: validId(arg), by: who });
      console.log((await knowledge.approve(arg, who)) ? 'Aprobado: ya se usa en las búsquedas.' : 'No existe ese documento.');
    } else if (command === 'approve-drafts') {
      // Batch approval, meant for history indexed in bulk AFTER sampling a few with `list` / the console. Needs --type and --yes.
      if (!values.type || !values.yes) throw new Error('Uso: approve-drafts --type historico --yes (revisa antes una muestra en la consola).');
      await audit.record({ event: 'knowledge_approved_batch', docType: values.type, by: who });
      console.log(`Aprobados ${await knowledge.approveDrafts(values.type, who)} borradores de tipo ${values.type}.`);
    } else if (command === 'supersede') {
      await audit.record({ event: 'knowledge_superseded', target: validId(arg), by: who });
      console.log((await knowledge.supersede(arg)) ? 'Marcado como sustituido: ya no se usa.' : 'No existe ese documento.');
    } else if (command === 'list') {
      for (const d of await knowledge.list()) console.log(`${d.id}  ${d.status.padEnd(10)}  ${d.docType}  ${d.title}  v${d.version ?? '-'}  [${Object.entries(d.scope).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(' ')}]`);
    } else {
      throw new Error('Uso: ingest <fichero> | list | approve <id> | approve-drafts --type <tipo> --yes | supersede <id> | check');
    }
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await db.end();
}

/** Creates a document, a chunk and a search inside a transaction and rolls everything back: proves the extension, the tables, the grants and the query. */
async function check(pool, cfg) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const vec = toVector(Array.from({ length: cfg.EMBEDDING_DIMENSIONS }, (_, i) => (i === 0 ? 1 : 0)));
    const { rows } = await client.query("insert into knowledge_documents (title, doc_type, family, status, content_hash) values ('check', 'check', 'CHECK', 'approved', $1) returning id", [`check-${Date.now()}`]);
    await client.query("insert into knowledge_chunks (document_id, chunk_index, content, embedding) values ($1, 0, 'prueba de busqueda', $2::vector)", [rows[0].id, vec]);
    const found = await client.query("select c.id from knowledge_chunks c join knowledge_documents d on d.id = c.document_id where d.family = 'CHECK' order by c.embedding <=> $1::vector limit 1", [vec]);
    if (found.rows.length !== 1) throw new Error('La búsqueda por similitud no ha devuelto el fragmento de prueba.');
    console.log('pgvector funciona: extensión, tablas, permisos y búsqueda por similitud correctos (no se ha guardado nada).');
  } finally {
    await client.query('rollback').catch(() => {});
    client.release();
  }
}
