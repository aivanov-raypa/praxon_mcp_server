import { describe, expect, it } from 'vitest';
import { setup } from '../support/helpers.js';

const ctx = { session: { id: 's1', user: 'alex', email: 'alex@raypa.com' } };

describe('editar_ticket', () => {
  it('it is a write tool: asks for confirmation and is not a direct one', () => {
    const { registry } = setup();
    expect(registry.get('myraypa_editar_ticket').risk).toBe('write');
  });

  it('requires a new title or text to append', () => {
    const t = setup().registry.get('myraypa_editar_ticket');
    expect(t.input.safeParse({ ticketId: '214' }).success).toBe(false);
    expect(t.input.safeParse({ ticketId: '214', titulo: 'Nuevo título' }).success).toBe(true);
  });

  it('changes the title and says so before executing it', async () => {
    const { registry, myraypa } = setup();
    const t = registry.get('myraypa_editar_ticket');
    const resumen = await t.summarize({ ticketId: '214', titulo: 'Título corregido' }, ctx);
    expect(resumen).toContain('cambiar el título');
    expect(resumen).toContain('Título corregido');
    await t.execute({ ticketId: '214', titulo: 'Título corregido' }, ctx);
    expect((await myraypa.getTicket('214')).titulo).toBe('Título corregido');
  });

  it('appends to the description without deleting what was there', async () => {
    const { registry, myraypa } = setup();
    const t = registry.get('myraypa_editar_ticket');
    const antes = (await myraypa.getTicket('214')).descripcion ?? '';
    await t.execute({ ticketId: '214', anadirDescripcion: 'Criterio de aceptación: debe exportar a PDF.' }, ctx);
    const despues = (await myraypa.getTicket('214')).descripcion;
    expect(despues.startsWith(antes)).toBe(true);
    expect(despues).toContain('Criterio de aceptación');
  });

  it('if the title is already that and nothing is appended, reports that there are no changes', async () => {
    const { registry, myraypa } = setup();
    const t = registry.get('myraypa_editar_ticket');
    const tk = await myraypa.getTicket('214');
    await expect(t.summarize({ ticketId: '214', titulo: tk.titulo }, ctx)).rejects.toThrow(/nada que cambiar/);
  });
});
