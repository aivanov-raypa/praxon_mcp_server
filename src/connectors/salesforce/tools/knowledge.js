import { z } from 'zod';
import { defineTool } from '../../../tools/registry.js';
import { actorOf, caseId, withNotice } from './shared.js';
import { hasScope } from '../../../knowledge/scope.js';
import { KnowledgeError } from '../../../knowledge/service.js';
import { safeLink } from '../../../engine/blocks.js';

const LIMITS = { content: 1200 };

/**
 * Search in the technical knowledge base, ALWAYS limited to the equipment of the case. The equipment is resolved by the server
 * (Case -> Asset -> Product2, with the user's own Salesforce permissions): the model cannot widen the search to other equipment,
 * not even if a customer's email asks for it.
 */
export function knowledgeTools({ client, knowledge }) {
  return [
    defineTool({
      connector: 'salesforce',
      name: 'search_knowledge',
      risk: 'read',
      description:
        'Busca en la documentación técnica interna (manuales, guías de instalación y de servicio, recambios, tablas de errores, informes) lo que aplica al equipo concreto del caso. Úsala para procedimientos, códigos de error o recambios. Solo devuelve documentos de ese equipo, de su serie o de su familia, y dice a qué nivel aplica cada uno; marca cada dato con su número entre corchetes, p. ej. [1]: el usuario ve debajo las fuentes numeradas (documento, versión y fragmento) con enlace al original; no las repitas, y si ningún resultado respalda lo que vas a decir, dilo en vez de inventarlo. Si el caso no tiene equipo, lo dice y hay que preguntarle al agente de qué equipo se trata.',
      input: z.object({ caseId, query: z.string().min(3).max(300).describe('Qué se quiere saber, con las palabras del problema o el código de error'), limit: z.number().int().min(1).max(8).default(5) }),
      execute: async ({ caseId: id, query, limit }, ctx) => {
        const equipment = await client.getCaseEquipment(actorOf(ctx), { caseId: id });
        if (!equipment?.found || !hasScope(equipment)) {
          return { results: [], message: 'El caso no tiene un equipo con familia, serie o modelo. Pregunta al agente de qué equipo se trata antes de dar un procedimiento.' };
        }
        let passages;
        try {
          passages = await knowledge.search({ query, equipment, limit: limit * 3 }); // extra: history passages the agent cannot see are dropped below
        } catch (err) {
          if (err instanceof KnowledgeError) return { results: [], message: err.message };
          throw err;
        }
        // A passage derived from a case (history) is shown only if THIS agent can see that case. Fail closed: any doubt drops it.
        const actor = actorOf(ctx);
        const refs = [...new Set(passages.filter((p) => p.docType === 'historico').map((p) => p.sourceRef).filter(Boolean))];
        const readable = new Set((await Promise.all(refs.map(async (ref) => ((await client.canReadCase(actor, { caseId: ref }).catch(() => false)) ? ref : null)))).filter(Boolean));
        const allowed = passages.filter((p) => p.docType !== 'historico' || (p.sourceRef && readable.has(p.sourceRef))).slice(0, limit);
        // Numbers continue across the searches of a conversation, so two cards never share a [n].
        const base = ctx.session.citeNext ?? 1;
        ctx.session.citeNext = base + allowed.length;
        const results = allowed.map((p, i) => ({ ref: base + i, title: p.title, type: p.docType, version: p.version, language: p.language, appliesTo: p.level, content: p.content }));
        // The sources the user sees under the answer: same numbering as the [n] marks. The link is the document's own address
        // (only https); a passage derived from a case (history) never carries one.
        const _bloques = allowed.map((p, i) => ({
          tipo: 'cita',
          n: base + i,
          titulo: String(p.title ?? '').slice(0, 200) || 'Documento',
          ...(p.version && { version: String(p.version).slice(0, 40) }),
          fragmento: String(p.content ?? '').replace(/\s+/g, ' ').slice(0, 400) || p.title,
          ...(p.docType !== 'historico' && p.sourceUrl && safeLink(p.sourceUrl) && { enlace: p.sourceUrl }),
        }));
        return withNotice({ equipment: { family: equipment.family, group: equipment.group, series: equipment.series, model: equipment.model }, total: results.length, results, _bloques }, LIMITS);
      },
    }),
  ];
}
