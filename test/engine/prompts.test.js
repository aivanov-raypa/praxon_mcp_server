import { describe, it, expect } from 'vitest';
import { buildSystemPrompt } from '../../src/engine/prompts.js';

describe('buildSystemPrompt', () => {
  const p = buildSystemPrompt({ name: 'Praxon', user: 'alex', now: new Date('2026-10-23T09:30:00Z') });

  it('includes the current date and the user to resolve "el viernes" or "esta semana"', () => {
    expect(p).toContain('viernes, 23 de octubre de 2026');
    expect(p).toContain('de alex');
  });

  it('allows general conversation and limits tools to what concerns MyRAYPA', () => {
    expect(p).toMatch(/cualquier tema/);
    expect(p).toMatch(/solo cuando lo que te piden trate de eso/);
  });

  it('requires asking a single question when in doubt and not inventing priorities', () => {
    expect(p).toMatch(/una sola pregunta/);
    expect(p).toMatch(/no existe "urgente"/);
  });

  it('keeps that the system asks for confirmation and that nothing critical is done by voice', () => {
    expect(p).toMatch(/el sistema pide la confirmación/);
    expect(p).toMatch(/no puedes mergear, desplegar, borrar/i);
  });
});

describe('what do I have today: MyRAYPA first', () => {
  it('without Google active the prompt does not mention Google calendar or mail', () => {
    const p = buildSystemPrompt({ user: 'alex' });
    expect(p).not.toMatch(/google_agenda|google_correo/);
    expect(p).toMatch(/Empieza SIEMPRE por MyRAYPA/);
  });
  it('with Google active it still explains calendar and mail, but MyRAYPA comes first', () => {
    const p = buildSystemPrompt({ user: 'alex', google: true });
    expect(p).toMatch(/google_agenda_eventos/);
    expect(p).toMatch(/solo ofrece mirar la agenda/);
    expect(p.indexOf('Empieza SIEMPRE por MyRAYPA')).toBeLessThan(p.indexOf('google_agenda_eventos'));
  });
});
