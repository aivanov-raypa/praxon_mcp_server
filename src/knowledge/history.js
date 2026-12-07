import { anonymize } from './anonymize.js';
import { hasScope } from './scope.js';

/**
 * Indexes the history of CLOSED cases as knowledge ("what was done last time with this equipment").
 * `source` is any async iterable of records already read from Salesforce by an integration user:
 *   { caseId, number, subject, description, diagnosis, resolution, emails: [text], reports: [text], scope, names: [strings] }
 * Only cases with a resolution and a known equipment enter; everything is anonymized first and stored as DRAFT
 * (type `historico`, `sourceRef` = case id) for an administrator to sample and approve.
 */
export async function indexCases({ source, knowledge, createdBy = 'history-indexer' }) {
  const result = { indexed: 0, duplicates: 0, skipped: 0, failed: 0 };
  for await (const c of source) {
    if (!c?.caseId || !String(c.resolution ?? '').trim() || !hasScope(c.scope ?? {})) {
      result.skipped++;
      continue;
    }
    const part = (title, body) => (String(body ?? '').trim() ? `${title}:\n${anonymize(body, { names: c.names })}` : null);
    // Every field is capped inside anonymize(); the count of emails and reports is capped here.
    const text = [part('Problema', `${c.subject ?? ''}\n${c.description ?? ''}`), part('Diagnóstico', c.diagnosis), part('Solución aplicada', c.resolution), ...(c.reports ?? []).slice(0, 5).map((r) => part('Informe de reparación', r)), ...(c.emails ?? []).slice(0, 10).map((e) => part('Correo', e))]
      .filter(Boolean)
      .join('\n\n');
    try {
      const r = await knowledge.ingest({ title: `Caso ${String(c.number ?? c.caseId).slice(0, 30)}: ${anonymize(c.subject ?? 'sin asunto', { names: c.names }).slice(0, 120)}`, docType: 'historico', sourceRef: c.caseId, scope: c.scope, text, createdBy });
      if (r.duplicate) result.duplicates++;
      else result.indexed++;
    } catch {
      result.failed++; // one bad case must not stop the batch; the counts tell how many
    }
  }
  return result;
}
