import { z } from 'zod';
import { defineTool } from '../../../tools/registry.js';
import { actorOf, caseId, withNotice } from './shared.js';
import { hasScope } from '../../../knowledge/scope.js';
import { KnowledgeError } from '../../../knowledge/service.js';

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
        'Busca en la documentación técnica interna (manuales, guías de instalación y de servicio, recambios, tablas de errores, informes) lo que aplica al equipo concreto del caso. Úsala para procedimientos, códigos de error o recambios. Solo devuelve documentos de ese equipo, de su serie o de su familia, y dice a qué nivel aplica cada uno; cita siempre el título y la versión. Si el caso no tiene equipo, lo dice y hay que preguntarle al agente de qué equipo se trata.',
      input: z.object({ caseId, query: z.string().min(3).max(300).describe('Qué se quiere saber, con las palabras del problema o el código de error'), limit: z.number().int().min(1).max(8).default(5) }),
      execute: async ({ caseId: id, query, limit }, ctx) => {
        const equipment = await client.getCaseEquipment(actorOf(ctx), { caseId: id });
        if (!equipment?.found || !hasScope(equipment)) {
          return { results: [], message: 'El caso no tiene un equipo con familia, serie o modelo. Pregunta al agente de qué equipo se trata antes de dar un procedimiento.' };
        }
        let passages;
        try {
          passages = await knowledge.search({ query, equipment, limit });
        } catch (err) {
          if (err instanceof KnowledgeError) return { results: [], message: err.message };
          throw err;
        }
        const results = passages.map((p) => ({ title: p.title, type: p.docType, version: p.version, language: p.language, appliesTo: p.level, content: p.content }));
        return withNotice({ equipment: { family: equipment.family, group: equipment.group, series: equipment.series, model: equipment.model }, total: results.length, results }, LIMITS);
      },
    }),
  ];
}
