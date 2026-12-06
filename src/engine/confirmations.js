import { randomUUID } from 'node:crypto';

/**
 * Server-controlled confirmation. A write action (or several from the same step, in a batch) stays pending and only
 * runs if a `confirm` arrives with the correct actionId, from the same session, not expired and only once.
 * The model never sees or generates the confirmation.
 */
export function createPending({ actions, summary, items, ttlMs, now = Date.now(), turn }) {
  // `actions`: what runs if the user confirms ({ index, toolName, args, summary }). One or several: they are confirmed together.
  return { actionId: randomUUID(), actions, summary, items, expiresAt: now + ttlMs, turn };
}

/** @returns {{ok: true} | {ok: false, reason: 'none'|'mismatch'|'expired'}} */
export function checkConfirmation(pending, actionId, now = Date.now()) {
  if (!pending) return { ok: false, reason: 'none' };
  if (pending.actionId !== actionId) return { ok: false, reason: 'mismatch' };
  if (now > pending.expiresAt) return { ok: false, reason: 'expired' };
  return { ok: true };
}

export const CONFIRMATION_ERRORS = {
  none: 'No hay ninguna acción pendiente de confirmar.',
  mismatch: 'No hay ninguna acción pendiente con ese identificador.',
  expired: 'La confirmación ha caducado. No se ha hecho ningún cambio; vuelve a pedirlo.',
};
