import { HttpError } from '../../http/helpers.js';
import { extractText, MAX_FILE_BYTES } from '../../knowledge/extract.js';
import { normalizeScope } from '../../knowledge/scope.js';
import { DOC_TYPES, KnowledgeError } from '../../knowledge/service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The file travels as base64 inside the JSON: 4/3 of the maximum plus the metadata. */
const MAX_BODY = Math.ceil((MAX_FILE_BYTES * 4) / 3) + 64 * 1024;

const text = (v, max) => (v == null || v === '' ? null : String(v).trim().slice(0, max) || null);
const validId = (id) => {
  if (typeof id !== 'string' || !UUID.test(id)) throw new HttpError(400, 'Petición no válida.');
  return id;
};
/** Knowledge errors are messages for the administrator; the rest (database, embeddings provider) are not shown as they are. */
const guarded = async (fn) => {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof KnowledgeError) throw new HttpError(400, err.message);
    throw err;
  }
};

/**
 * GET  /admin/api/knowledge                 documents (draft, approved, superseded) and the allowed types.
 * GET  /admin/api/knowledge/preview?id=     first passages, to review the extracted text before approving.
 * POST /admin/api/knowledge/upload          { title, docType, language, version, sourceUrl, scope, filename, dataBase64 } -> draft.
 * POST /admin/api/knowledge/approve|supersede { id }
 * A new document is ALWAYS a draft: only an explicit approval makes it searchable. Every change is audited.
 */
export function knowledgeRoutes({ knowledge, audit }) {
  if (!knowledge) return [];
  return [
    { method: 'GET', path: '/admin/api/knowledge', handler: async () => ({ docTypes: DOC_TYPES, documents: await knowledge.list() }) },
    {
      method: 'GET',
      path: '/admin/api/knowledge/preview',
      async handler({ query }) {
        const id = validId(query.get('id'));
        const passages = await knowledge.preview(id);
        if (!passages) throw new HttpError(404, 'No existe ese documento.');
        return { passages: passages.map((p) => p.slice(0, 1500)) };
      },
    },
    {
      method: 'POST',
      path: '/admin/api/knowledge/upload',
      maxBody: MAX_BODY,
      async handler({ session, body }) {
        if (typeof body.dataBase64 !== 'string' || body.dataBase64.length > MAX_BODY || typeof body.scope !== 'object' || body.scope === null) throw new HttpError(400, 'Petición no válida.');
        const data = Buffer.from(body.dataBase64, 'base64');
        const scope = normalizeScope(body.scope);
        return guarded(async () => {
          const { text: extracted, format } = await extractText({ data, filename: String(body.filename ?? '').slice(0, 200) });
          const r = await knowledge.ingest({ title: text(body.title, 200), docType: body.docType, language: text(body.language, 2) ?? 'es', version: text(body.version, 40), sourceUrl: text(body.sourceUrl, 500), scope, text: extracted, createdBy: session.email });
          // Audited after the fact because the id exists only now; the result is a DRAFT, which nothing searches until it is approved.
          await audit.record({ event: 'admin_knowledge_uploaded', admin: session.email, target: r.id, docType: body.docType, format, duplicate: r.duplicate, chunks: r.chunks });
          return { id: r.id, duplicate: r.duplicate, chunks: r.chunks, format, characters: extracted.length };
        });
      },
    },
    ...['approve', 'supersede'].map((action) => ({
      method: 'POST',
      path: `/admin/api/knowledge/${action}`,
      async handler({ session, body }) {
        const id = validId(body.id);
        if (!(await knowledge.preview(id))) throw new HttpError(404, 'No existe ese documento.');
        // Audit first: a change is never applied without its record.
        await audit.record({ event: `admin_knowledge_${action === 'approve' ? 'approved' : 'superseded'}`, admin: session.email, target: id });
        const ok = action === 'approve' ? await knowledge.approve(id, session.email) : await knowledge.supersede(id);
        if (!ok) {
          await audit.record({ event: 'admin_knowledge_change_refused', admin: session.email, target: id, action }); // the event above was written first: this says it did not apply
          throw new HttpError(409, 'El documento no está en un estado que permita ese cambio (borrador → aprobado → retirado).');
        }
        return { id, status: action === 'approve' ? 'approved' : 'superseded' };
      },
    })),
  ];
}
