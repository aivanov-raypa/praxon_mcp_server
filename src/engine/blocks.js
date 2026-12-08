import { z } from 'zod';

/**
 * Typed blocks: what Praxon shows besides text (a citation of the source document, a table of lines, an email draft, a report,
 * a Salesforce record). The model never writes them freely: tools return them under `_bloques`, the orchestrator validates them
 * here and sends them to the app as `{ type: 'blocks', blocks }`. Anything that does not fit the schema is dropped, and links
 * must be https: the apps render them as clickable, so no other scheme ever reaches the screen.
 */
const text = (max) => z.string().trim().max(max);

/** Only absolute https links (no javascript:, data:, http:, relative paths). */
export const safeLink = (v) => {
  try {
    return new URL(v).protocol === 'https:';
  } catch {
    return false;
  }
};
const addr = z.string().trim().max(120).email();
const link = z.string().trim().max(500).refine(safeLink, 'Solo se admiten enlaces https');

const cita = z.object({
  tipo: z.literal('cita'),
  n: z.number().int().min(1).max(9999).optional(),
  titulo: text(200).min(1),
  version: text(40).optional(),
  fragmento: text(600).min(1),
  enlace: link.optional(),
});

const tabla = z
  .object({
    tipo: z.literal('tabla'),
    titulo: text(80).min(1),
    columnas: z.array(text(40).min(1)).min(1).max(8),
    filas: z.array(z.array(text(120)).max(8)).max(50),
    nota: text(200).optional(),
  })
  .refine((t) => t.filas.every((f) => f.length === t.columnas.length), { message: 'Cada fila debe tener una celda por columna' });

const borrador = z.object({
  tipo: z.literal('borrador'),
  canal: z.literal('email'),
  para: z.array(addr).max(10),
  /** Copy recipients (optional): the person confirming must see everyone who will receive the email. */
  cc: z.array(addr).max(10).optional(),
  asunto: text(200),
  cuerpo: text(6000).min(1),
});

const informe = z.object({ tipo: z.literal('informe'), titulo: text(120).min(1), resumen: text(400), enlace: link.optional() });

// `ancla`: text of the answer the app turns into the link (e.g. the case number); if the answer does not contain it, the app shows the record as a card.
const registro = z.object({ tipo: z.literal('registro'), objeto: text(40).min(1), titulo: text(120).min(1), enlace: link.optional(), ancla: text(60).min(2).optional() });

export const BLOCK_TYPES = ['cita', 'tabla', 'borrador', 'informe', 'registro'];
export const blockSchema = z.discriminatedUnion('tipo', [cita, tabla, borrador, informe, registro]);
/** What the model may compose itself. Citations are not in the list: they only come from a search, never from the model's pen. */
/** Links are not in them either (`enlace` is dropped): a link the model writes could be planted by a customer's email, so only tools put links in. */
export const modelBlockSchema = z.discriminatedUnion('tipo', [tabla, borrador, informe.omit({ enlace: true }), registro.omit({ enlace: true, ancla: true })]);

/** Valid blocks (at most `max`) and how many were rejected. Never throws: a bad block must not break the answer. */
export function parseBlocks(list, max = 8) {
  const input = Array.isArray(list) ? list : [];
  const blocks = [];
  let rejected = 0;
  for (const raw of input.slice(0, max * 2)) {
    const r = blockSchema.safeParse(raw);
    if (r.success && blocks.length < max) blocks.push(r.data);
    else rejected++;
  }
  return { blocks, rejected: rejected + Math.max(0, input.length - max * 2) };
}

/**
 * Changes the user can make to a proposal before confirming it (see `applyEdit` in a tool). It is deliberately small and fixed:
 * what a draft or a table allows to change, nothing else.
 */
export const editSchema = z
  .object({
    para: z.array(addr).max(10).optional(),
    cc: z.array(addr).max(10).optional(),
    asunto: text(200).optional(),
    cuerpo: text(6000).min(1).optional(),
    quitar: z.array(z.number().int().min(0).max(49)).max(50).optional(),
  })
  .strict();
