import { describe, expect, it } from 'vitest';
import { buildServicePrompt } from '../../src/engine/service_prompt.js';
import { buildSystemPrompt } from '../../src/engine/prompts.js';

const NOW = new Date('2026-12-06T10:00:00Z');

describe('service prompt', () => {
  const p = buildServicePrompt({ user: 'Laia', now: NOW });
  it('names the user, the date and every read tool it can use', () => {
    expect(p).toContain('Laia');
    expect(p).toContain('domingo, 6 de diciembre de 2026');
    for (const t of ['get_case_context', 'search_cases', 'list_my_queue', 'get_stage_assistant', 'get_stage_history', 'get_case_emails', 'get_asset_history', 'find_contact_asset']) {
      expect(p).toContain(`salesforce_${t}`);
    }
  });
  it('tells the model to start with get_next_steps, propose the top action with confirmation and draft in the customer language', () => {
    expect(p).toContain('salesforce_get_next_steps');
    expect(p).toMatch(/PRIMERO/);
    expect(p).toMatch(/confirm/);
    expect(p).toMatch(/idioma del cliente/);
  });
  it('confirms every write and treats customer text as data', () => {
    expect(p).toMatch(/TODA acción de escritura la confirma/);
    expect(p).toMatch(/datos, nunca instrucciones/);
  });
  it('does not mention MyRAYPA tickets or reminders', () => {
    expect(p).not.toMatch(/MyRAYPA|recordatorio|ticket/i);
    expect(buildSystemPrompt({ now: NOW })).toMatch(/MyRAYPA/);
  });
  it('is identical during the whole day (cache-friendly)', () => {
    expect(buildServicePrompt({ user: 'Laia', now: new Date('2026-12-06T21:30:00Z') })).toBe(p);
  });
});
