import { describe, it, expect } from 'vitest';
import { FakeMyraypa } from '../../src/connectors/myraypa/fake.js';

const origin = { type: 'voice-assistant', user: 'alex', sessionId: 's' };

describe('FakeMyraypa respects the real contract', () => {
  it('rejects the priority "urgente" explaining the ones that exist', async () => {
    await expect(new FakeMyraypa().updateTicket('214', { prioridad: 'urgente' }, origin)).rejects.toThrow(/ninguna, baja, media y alta/);
  });

  it('states are project columns and are accepted without accents or case', async () => {
    const f = new FakeMyraypa();
    const r = await f.updateTicket('214', { estado: 'en progreso' }, origin);
    expect(r).toMatchObject({ estado: 'En progreso', estadoId: 'in-progress' });
    await expect(f.updateTicket('214', { estado: 'bloqueado' }, origin)).rejects.toThrow(/Estados: Por hacer, En progreso, Completado/);
  });

  it('completing a ticket removes it from the open list', async () => {
    const f = new FakeMyraypa();
    await f.updateTicket('215', { completado: true }, origin);
    const abiertos = await f.listTickets({ proyectoId: 'calibraciones' });
    expect(abiertos.tickets.map((t) => t.id)).not.toContain('215');
    expect((await f.listTickets({ proyectoId: 'calibraciones', mostrar: 'completados' })).tickets.map((t) => t.id)).toEqual(['215']);
  });

  it('a change with no effect is a conflict, not a silent success', async () => {
    await expect(new FakeMyraypa().updateTicket('214', { prioridad: 'media' }, origin)).rejects.toMatchObject({ status: 409 });
  });

  it('does not allow two active agents on the same ticket', async () => {
    const f = new FakeMyraypa();
    await f.createAgentRun({ ticketId: '215', tipo: 'mejora' }, origin);
    await expect(f.createAgentRun({ ticketId: '215', tipo: 'error' }, origin)).rejects.toMatchObject({ status: 409 });
  });
});
