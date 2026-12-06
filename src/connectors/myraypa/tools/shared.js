import { z } from 'zod';

/** MyRAYPA ticket priorities. There is no "urgente": the highest is "alta". */
export const PRIORIDADES = ['ninguna', 'baja', 'media', 'alta'];

export const ticketId = z.string().min(1).describe('Identificador del ticket (campo id que devuelven listar_tickets y detalle_ticket)');
export const proyectoId = z.string().min(1).describe('Identificador del proyecto (ver listar_proyectos)');
export const estado = z.string().min(1).max(60).describe('Estado del ticket: título de una columna del proyecto, por ejemplo "En progreso" (los estados de cada proyecto salen en listar_proyectos)');

/** Who originates the change, so MyRAYPA records it in the ticket history. */
export const originOf = (session) => ({ type: 'voice-assistant', user: session.user, sessionId: session.id });

/**
 * Explicit-order flag: the model sets it to true ONLY if the user has just clearly asked for that change on a
 * specific ticket ("añade un comentario…", "pon la fecha…"). The server decides with it (and with other checks)
 * whether to execute it without asking for confirmation; if it is the model's own proposal, it must leave it unset.
 */
export const ordenExplicita = z.boolean().optional().describe('true solo si el usuario ha ordenado este cambio de forma explícita en su último mensaje; no la pongas si lo propones tú');

export const recorta = (texto, n = 80) => (texto.length > n ? `${texto.slice(0, n - 1)}…` : texto);
