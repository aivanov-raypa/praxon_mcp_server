import { z } from 'zod';
import { defineTool } from '../../../tools/registry.js';
import { WRITE_RULES, actorOf, caseId, clip, guard, linkOf, sfId, writeResult } from './shared.js';

const connector = 'salesforce';
const quoteId = sfId.describe('Id de la oferta (get_case_quotes)');
const lineId = sfId.describe('Id de línea de get_quote_lines');
const quantity = z.number().int().min(1).max(9999);
const discount = z.number().min(0).max(100).describe('Descuento en %; el servidor rechaza el que supere el máximo de la cuenta o el de productos sin descuento');
const name = z.string().trim().min(1).max(120).refine((v) => !/[\r\n]/.test(v), 'Una sola línea');
const q = (s) => `«${clip(String(s), 80)}»`;
const reg = (objeto, titulo, enlace, ancla) => ({ objeto, titulo, enlace, ancla });

const QUOTE_RULES =
  ' Orden obligatorio: primero Oportunidad, después Oferta (nunca una oferta sin oportunidad). Praxon solo prepara: nunca envía, aprueba, convierte a pedido ni cambia el estado de una oferta, y no debes prometerle nada de eso al cliente. No tocan precios: solo cantidad y descuento.';

/** Commercial write tools (opportunity -> quote -> lines) started from a case. Group sf-write; all of them need human confirmation. */
export function quoteTools(client) {
  const w = (def) => {
    const { run, ...rest } = def;
    return defineTool({
      connector,
      risk: 'write',
      ...rest,
      description: rest.description + QUOTE_RULES + WRITE_RULES,
      execute: (args, ctx) => guard(async () => run(args, actorOf(ctx))),
    });
  };
  return [
    w({
      name: 'create_case_opportunity',
      description: 'Crea la oportunidad (tipo SAT, etapa consulta) de la cuenta del caso, a nombre del usuario. Mira antes get_case_quotes por si ya existe una abierta. Marca opcional RAYPA o TERRA y nombre opcional; el caso necesita cuenta.',
      input: z.object({ caseId, brand: z.enum(['RAYPA', 'TERRA']).optional(), name: name.optional() }),
      summarize: ({ caseId: id, brand, name: n }) => `Crear una oportunidad SAT desde el caso ${id}${brand ? ` (marca ${brand})` : ''}${n ? ` con nombre ${q(n)}` : ''}`,
      run: async ({ caseId: id, brand, name: n }, actor) => {
        const r = await client.createCaseOpportunity(actor, { caseId: id, brand, name: n });
        return writeResult(r, reg('Oportunidad', r?.name ?? `Oportunidad del caso ${id}`, await linkOf(client, actor, 'Opportunity', r?.id)));
      },
    }),
    w({
      name: 'create_case_quote',
      description: 'Crea una oferta (estado Abierta) para una oportunidad abierta de la misma cuenta que el caso (opportunityId de get_case_quotes o de create_case_opportunity). Marca el caso con oferta y puede cambiar su estado como el flujo estándar. No la envía.',
      input: z.object({ caseId, opportunityId: sfId.describe('Id de la oportunidad'), name: name.optional() }),
      summarize: ({ caseId: id, opportunityId, name: n }) => `Crear una oferta en la oportunidad ${opportunityId} desde el caso ${id}${n ? ` con nombre ${q(n)}` : ''}. El estado del caso puede cambiar como en el flujo estándar.`,
      run: async ({ caseId: id, opportunityId, name: n }, actor) => {
        const r = await client.createCaseQuote(actor, { caseId: id, opportunityId, name: n });
        return writeResult(r, reg('Oferta', `Oferta ${r?.number ?? ''} del caso ${id}`, await linkOf(client, actor, 'Quote', r?.id), r?.number ? String(r.number) : undefined));
      },
    }),
    w({
      name: 'add_quote_line',
      description: 'Añade un producto a una oferta editable (estado Abierta), con cantidad (1 por defecto) y descuento opcionales. El productId sale de search_quote_products; sin tarifa activa el servidor lo rechaza.',
      input: z.object({ quoteId, productId: sfId.describe('Id del producto (search_quote_products)'), quantity: quantity.optional(), discount: discount.optional() }),
      summarize: ({ quoteId: id, productId, quantity: n, discount: d }) => `Añadir el producto ${productId} a la oferta ${id}${n ? `, cantidad ${n}` : ''}${d !== undefined ? `, descuento ${d} %` : ''}`,
      run: async ({ quoteId: id, productId, quantity: n, discount: d }, actor) => writeResult(await client.addQuoteLine(actor, { quoteId: id, productId, quantity: n, discount: d })),
    }),
    w({
      name: 'update_quote_line',
      description: 'Cambia la cantidad y/o el descuento de una línea de la oferta (lineId de get_quote_lines). Nunca el precio.',
      input: z
        .object({ quoteId, lineId, quantity: quantity.optional(), discount: discount.optional() })
        .refine((v) => v.quantity !== undefined || v.discount !== undefined, 'Indica cantidad o descuento'),
      summarize: ({ quoteId: id, lineId: l, quantity: n, discount: d }) => `Modificar la línea ${l} de la oferta ${id}:${n ? ` cantidad ${n}` : ''}${d !== undefined ? ` descuento ${d} %` : ''}`,
      run: async ({ quoteId: id, lineId: l, quantity: n, discount: d }, actor) => writeResult(await client.updateQuoteLine(actor, { quoteId: id, lineId: l, quantity: n, discount: d })),
    }),
    w({
      name: 'remove_quote_lines',
      description: 'Quita líneas de una oferta editable (ids de get_quote_lines, máximo 20). Es destructivo: confirma con el humano cuáles.',
      input: z.object({ quoteId, lineIds: z.array(lineId).min(1).max(20) }),
      summarize: ({ quoteId: id, lineIds }) => `Quitar ${lineIds.length} línea(s) de la oferta ${id}: ${lineIds.join(', ')}`,
      run: async ({ quoteId: id, lineIds }, actor) => writeResult(await client.removeQuoteLines(actor, { quoteId: id, lineIds })),
    }),
    w({
      name: 'add_quote_accessories',
      description: 'Añade accesorios (productIds de get_quote_accessories, máximo 20) colgando de una línea de la oferta (parentLineId de get_quote_lines).',
      input: z.object({ quoteId, parentLineId: lineId, productIds: z.array(sfId).min(1).max(20) }),
      summarize: ({ quoteId: id, parentLineId, productIds }) => `Añadir ${productIds.length} accesorio(s) a la línea ${parentLineId} de la oferta ${id}`,
      run: async ({ quoteId: id, parentLineId, productIds }, actor) => writeResult(await client.addQuoteAccessories(actor, { quoteId: id, parentLineId, productIds })),
    }),
  ];
}
