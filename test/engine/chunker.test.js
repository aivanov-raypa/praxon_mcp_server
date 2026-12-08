import { describe, expect, it } from 'vitest';
import { SentenceChunker, cleanForSpeech } from '../../src/engine/chunker.js';

const run = (parts, opts) => {
  const out = [];
  const c = new SentenceChunker((s) => out.push(s), opts);
  parts.forEach((p) => c.push(p));
  c.flush();
  return out;
};

describe('SentenceChunker', () => {
  it('emits complete sentences as they arrive', () => {
    expect(run(['Hay tres tickets urgentes. ', 'El primero es el 214. ', '¿Quieres el detalle?'])).toEqual([
      'Hay tres tickets urgentes.',
      'El primero es el 214.',
      '¿Quieres el detalle?',
    ]);
  });
  it('joins very short sentences with the next one', () => {
    expect(run(['Hecho. ', 'El ticket 214 ya es urgente.'])).toEqual(['Hecho. El ticket 214 ya es urgente.']);
  });
  it('does not split decimals or figures', () => {
    expect(run(['Son 3.5 horas de trabajo en el módulo. ', 'Fin de la lista de tareas.'])).toEqual([
      'Son 3.5 horas de trabajo en el módulo.',
      'Fin de la lista de tareas.',
    ]);
  });
  it('flushes the remainder and works with chunks split in the middle', () => {
    expect(run(['Hay tres tick', 'ets abiertos', ' en total'])).toEqual(['Hay tres tickets abiertos en total']);
  });
  it('strips markdown', () => {
    expect(cleanForSpeech('**Hola** `mundo`\n- uno\n- dos')).toBe('Hola mundo uno dos');
  });

  it('also hands over each sentence as it was written, so the screen can keep lists and bold text', () => {
    const got = [];
    const c = new SentenceChunker((clean, raw) => got.push({ clean, raw }), { minLength: 5 });
    c.push('Haz esto:\n1. **Primero** abre el caso.\n2. Luego ci');
    c.push('érralo.');
    c.flush();
    expect(got.map((g) => g.raw).join('')).toBe('Haz esto:\n1. **Primero** abre el caso.\n2. Luego cierralo.'.replace('cierralo', 'ciérralo'));
    expect(got.every((g) => !/[*]/.test(g.clean))).toBe(true);
  });
});
