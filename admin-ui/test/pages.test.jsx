import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const voiceMock = vi.hoisted(() => ({
  mic: { stop: vi.fn(), level: () => 0.3 },
  player: { enqueue: vi.fn(), stop: vi.fn(), dispose: vi.fn(), unlock: vi.fn(), playing: () => false, level: () => 0 },
  speech: { say: vi.fn(), stop: vi.fn() },
  startMic: vi.fn(),
  supported: true,
}));
vi.mock('../src/voice.js', () => ({
  micSupported: () => voiceMock.supported,
  speechSupported: () => true,
  startMic: (...a) => voiceMock.startMic(...a),
  createPlayer: () => voiceMock.player,
  createSpeech: () => voiceMock.speech,
}));

const routes = {};
vi.mock('../src/api.js', () => {
  const miss = () => Promise.reject({ response: { status: 404, data: { message: 'No existe.' } } });
  const api = { get: vi.fn((url) => routes[`GET ${url}`]?.() ?? miss()), post: vi.fn((url, body) => routes[`POST ${url}`]?.(body) ?? miss()) };
  return { api, setCsrf: vi.fn(), onUnauthorized: () => () => {}, errorMessage: (e) => e?.response?.data?.message ?? 'No se puede contactar con el servidor.', statusOf: (e) => e?.response?.status ?? 0 };
});
const { api } = await import('../src/api.js');
const { AuthProvider } = await import('../src/auth.jsx');
const { ToastProvider } = await import('../src/toast.jsx');
const { default: App } = await import('../src/App.jsx');

const ok = (data) => () => Promise.resolve({ data });
const session = { email: 'ana@raypa.com', csrf: 'c', expiresAt: Date.now() + 1000 };
const mount = (path) => render(<MemoryRouter initialEntries={[path]}><ToastProvider><AuthProvider><App /></AuthProvider></ToastProvider></MemoryRouter>);

class FakeSocket {
  static OPEN = 1;
  static last = null;
  constructor(url, protocols) {
    this.url = url;
    this.protocols = protocols;
    this.readyState = 1;
    this.sent = [];
    FakeSocket.last = this;
    setTimeout(() => this.onopen?.(), 0);
  }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.onclose?.(); }
  push(msg) { this.onmessage?.({ data: JSON.stringify(msg) }); }
}

beforeEach(() => {
  for (const k of Object.keys(routes)) delete routes[k];
  routes['GET /me'] = ok(session);
  routes['GET /status'] = ok({ pause: null, budget: null, tools: { total: 3, disabled: 0 }, uptimeSeconds: 1 });
  FakeSocket.last = null; // a socket left by the previous test must not be mistaken for this one's
  vi.stubGlobal('WebSocket', FakeSocket);
  api.get.mockClear();
  api.post.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('side nav', () => {
  it('offers the same sections as the mobile menu', async () => {
    mount('/');
    const nav = await screen.findByRole('navigation', { name: 'Secciones' });
    expect(screen.getByRole('img', { name: 'Praxon' })).toBeTruthy(); // the icon of the MyRAYPA navbar, next to the name
    for (const name of ['Asistente', 'Hoy', 'Trabajo', 'Agentes', 'Consumos', 'Auditoría', 'Móviles', 'Herramientas', 'Memoria', 'Estado', 'Admins']) expect(within(nav).getByText(name)).toBeTruthy();
  });
});

describe('side menu names', () => {
  it('are hidden until the pointer or the keyboard reaches an icon', async () => {
    mount('/');
    const nav = await screen.findByRole('navigation', { name: 'Secciones' });
    expect(document.querySelector('[data-rail-tip]')).toBeNull();
    await userEvent.hover(within(nav).getByRole('link', { name: 'Consumos' }));
    expect(document.querySelector('[data-rail-tip]').textContent).toBe('Consumos');
    await userEvent.unhover(within(nav).getByRole('link', { name: 'Consumos' }));
    expect(document.querySelector('[data-rail-tip]')).toBeNull();
    await userEvent.tab(); // keyboard users get it too
    act(() => within(nav).getAllByRole('link')[0].focus());
    expect(document.querySelector('[data-rail-tip]')).toBeTruthy();
  });
});

describe('chat', () => {
  it('opens the socket with a one-time ticket as subprotocol (never in the URL) and talks', async () => {
    routes['POST /ws-ticket'] = ok({ ticket: 'admin.abc' });
    mount('/asistente');
    await waitFor(() => expect(FakeSocket.last).toBeTruthy());
    expect(api.post).toHaveBeenCalledWith('/ws-ticket', {}); // a JSON body: the server answers 415 to a POST without Content-Type
    expect(FakeSocket.last.protocols).toEqual(['praxon.v1', 'admin.abc']);
    expect(FakeSocket.last.url).not.toContain('admin.abc');
    await userEvent.type(await screen.findByLabelText('Mensaje para Praxon'), 'hola');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(FakeSocket.last.sent[0]).toMatchObject({ type: 'user_text', text: 'hola' });
    FakeSocket.last.push({ type: 'assistant_chunk', text: 'Buenas.' });
    FakeSocket.last.push({ type: 'assistant_done' });
    expect(await screen.findByText('Buenas.')).toBeTruthy();
  });

  it('shows a single sphere as the backdrop, with the greeting while the conversation is empty', async () => {
    routes['POST /ws-ticket'] = ok({ ticket: 'admin.abc' });
    mount('/asistente');
    expect(await screen.findByText('¿En qué te ayudo?')).toBeTruthy();
    expect(screen.getAllByRole('img', { name: /^Praxon:/ })).toHaveLength(1);
    const box = await screen.findByLabelText('Mensaje para Praxon');
    await waitFor(() => expect(box.disabled).toBe(false)); // typed once the socket is open
    await userEvent.type(box, 'hola{enter}');
    await waitFor(() => expect(FakeSocket.last.sent[0]).toMatchObject({ type: 'user_text', text: 'hola' }));
    expect(screen.queryByText('¿En qué te ayudo?')).toBeNull();
    expect(screen.getAllByRole('img', { name: /^Praxon:/ })).toHaveLength(1);
  });

  it('resumes the latest saved conversation, lets you open another one and delete it', async () => {
    routes['POST /ws-ticket'] = ok({ ticket: 'admin.abc' });
    routes['GET /conversations'] = ok({ items: [{ sessionId: 'sesion-nueva', title: 'Tickets de hoy', updatedAt: '2026-12-07T10:00:00Z' }, { sessionId: 'sesion-vieja', title: 'Estado de agentes', updatedAt: '2026-12-01T10:00:00Z' }] });
    routes['GET /conversations/open'] = () => Promise.resolve({ data: { messages: [{ role: 'user', text: 'pregunta guardada' }, { role: 'assistant', text: 'respuesta guardada' }] } });
    routes['POST /conversations/delete'] = ok({ ok: true });
    mount('/asistente');
    expect(await screen.findByText('respuesta guardada')).toBeTruthy(); // the latest one is picked up without asking
    expect(api.get).toHaveBeenCalledWith('/conversations/open', { params: { sessionId: 'sesion-nueva' } });
    const [first] = await screen.findAllByRole('button', { name: /Estado de agentes/ });
    await userEvent.click(first);
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/conversations/open', { params: { sessionId: 'sesion-vieja' } }));
    await userEvent.click(screen.getAllByRole('button', { name: /Borrar la conversación «Estado de agentes»/ })[0]);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/conversations/delete', { sessionId: 'sesion-vieja' }));
  });

  it('asks for confirmation and answers it', async () => {
    routes['POST /ws-ticket'] = ok({ ticket: 'admin.abc' });
    mount('/asistente');
    await waitFor(() => expect(FakeSocket.last).toBeTruthy());
    await screen.findByLabelText('Mensaje para Praxon');
    FakeSocket.last.push({ type: 'confirm_request', actionId: 'a1', summary: 'Voy a cerrar el ticket 12' });
    expect(await screen.findByText('Voy a cerrar el ticket 12')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
    expect(FakeSocket.last.sent.at(-1)).toMatchObject({ type: 'confirm', actionId: 'a1', accepted: true });
  });

  describe('typed blocks', () => {
    const abrir = async () => {
      routes['POST /ws-ticket'] = ok({ ticket: 'admin.abc' });
      mount('/asistente');
      await waitFor(() => expect(FakeSocket.last).toBeTruthy());
      await screen.findByLabelText('Mensaje para Praxon');
    };
    const borrador = { tipo: 'borrador', canal: 'email', para: ['cliente@ejemplo.com'], asunto: 'Oferta', cuerpo: 'Hola, adjunto la oferta.' };

    it('shows the cited sources with a link only when it is https, and ignores unknown types', async () => {
      await abrir();
      FakeSocket.last.push({
        type: 'blocks',
        blocks: [
          { tipo: 'cita', n: 1, titulo: 'Manual SW9000', version: '1.0', fragmento: 'Rearmar el termostato', enlace: 'https://docs.raypa.example/m.pdf' },
          { tipo: 'cita', n: 2, titulo: 'Guía de servicio', fragmento: 'Otro fragmento', enlace: 'javascript:alert(1)' },
          { tipo: 'desconocido', x: 1 },
        ],
      });
      expect(await screen.findByText('Manual SW9000')).toBeTruthy();
      expect(screen.getByText('Guía de servicio')).toBeTruthy();
      const links = screen.getAllByRole('link', { name: /Abrir documento/ });
      expect(links).toHaveLength(1);
      expect(links[0].getAttribute('href')).toBe('https://docs.raypa.example/m.pdf');
      expect(links[0].getAttribute('rel')).toContain('noopener');
    });

    it('shows a table and an email draft with its buttons', async () => {
      await abrir();
      FakeSocket.last.push({ type: 'blocks', blocks: [{ tipo: 'tabla', titulo: 'Oferta SW9000', columnas: ['Producto', 'Cantidad'], filas: [['SW9000', '2']] }, borrador] });
      expect(await screen.findByText('Oferta SW9000')).toBeTruthy();
      expect(screen.getByText('SW9000')).toBeTruthy();
      expect(screen.getByRole('button', { name: /Copiar/ })).toBeTruthy();
      expect(screen.getByRole('link', { name: /Abrir en el correo/ }).getAttribute('href')).toMatch(/^mailto:cliente%40ejemplo\.com\?subject=Oferta/);
    });

    it('lets the person correct an editable draft and confirms exactly those changes', async () => {
      await abrir();
      FakeSocket.last.push({ type: 'confirm_request', actionId: 'a1', summary: 'Voy a enviar un correo', block: borrador, editable: true });
      const asunto = await screen.findByLabelText(/Asunto/);
      await userEvent.clear(asunto);
      await userEvent.type(asunto, 'Oferta revisada');
      await userEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
      expect(FakeSocket.last.sent.at(-1)).toMatchObject({ type: 'confirm', actionId: 'a1', accepted: true, edicion: { asunto: 'Oferta revisada' } });
      expect(FakeSocket.last.sent.at(-1).edicion).not.toHaveProperty('cuerpo'); // untouched fields do not travel
    });

    it('lines unchecked in a table go back as removed', async () => {
      await abrir();
      FakeSocket.last.push({ type: 'confirm_request', actionId: 'a2', summary: 'Voy a crear la oferta', block: { tipo: 'tabla', titulo: 'Líneas', columnas: ['Producto'], filas: [['A'], ['B'], ['C']] }, editable: true });
      await userEvent.click(await screen.findByLabelText('Incluir la línea 2'));
      await userEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
      expect(FakeSocket.last.sent.at(-1)).toMatchObject({ accepted: true, edicion: { quitar: [1] } });
    });

    it('a proposal that is not editable shows its content and sends no corrections', async () => {
      await abrir();
      FakeSocket.last.push({ type: 'confirm_request', actionId: 'a3', summary: 'Voy a enviar', block: borrador, editable: false });
      expect(await screen.findByText('Hola, adjunto la oferta.')).toBeTruthy();
      expect(screen.queryByLabelText(/Asunto/)).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
      expect(FakeSocket.last.sent.at(-1)).not.toHaveProperty('edicion');
    });

    it('when the server rejects the corrections the proposal comes back to be fixed', async () => {
      await abrir();
      FakeSocket.last.push({ type: 'confirm_request', actionId: 'a4', summary: 'Voy a crear la oferta', block: { tipo: 'tabla', titulo: 'Líneas', columnas: ['Producto'], filas: [['A']] }, editable: true });
      await userEvent.click(await screen.findByLabelText('Incluir la línea 1'));
      await userEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
      FakeSocket.last.push({ type: 'error', code: 'edicion_rechazada', message: 'Los cambios no son válidos: sin líneas' });
      expect(await screen.findByText(/Los cambios no son válidos/)).toBeTruthy();
      expect(await screen.findByRole('button', { name: 'Confirmar' })).toBeTruthy();
    });
  });

  it('shows the server message when the ticket cannot be obtained', async () => {
    routes['POST /ws-ticket'] = () => Promise.reject({ response: { status: 501, data: { message: 'El chat no está disponible.' } } });
    mount('/asistente');
    expect(await screen.findByText(/El chat no está disponible/)).toBeTruthy();
  });
});

describe('chat voice', () => {
  const open = async (caps = { stt: true, voice: true }) => {
    routes['POST /ws-ticket'] = ok({ ticket: 'admin.abc' });
    voiceMock.startMic.mockResolvedValue(voiceMock.mic);
    mount('/asistente');
    await waitFor(() => expect(FakeSocket.last).toBeTruthy());
    const box = await screen.findByLabelText('Mensaje para Praxon');
    await waitFor(() => expect(box.disabled).toBe(false));
    FakeSocket.last.push({ type: 'capabilities', ...caps });
    return box;
  };
  beforeEach(() => {
    for (const f of [voiceMock.mic.stop, voiceMock.player.enqueue, voiceMock.player.stop, voiceMock.speech.say, voiceMock.speech.stop, voiceMock.startMic]) f.mockClear();
    voiceMock.supported = true;
    localStorage.clear();
  });

  it('talks with the microphone: streams to the server, then sends what was understood and asks for the voice', async () => {
    await open();
    await userEvent.click(await screen.findByRole('button', { name: 'Hablar' }));
    expect(FakeSocket.last.sent.at(-1)).toMatchObject({ type: 'stt_start' });
    await waitFor(() => expect(voiceMock.startMic).toHaveBeenCalled());
    FakeSocket.last.push({ type: 'stt_partial', text: 'qué tengo' });
    expect((await screen.findByLabelText('Mensaje para Praxon')).getAttribute('placeholder')).toBe('qué tengo');
    FakeSocket.last.push({ type: 'stt_final', text: 'qué tengo pendiente' });
    await waitFor(() => expect(FakeSocket.last.sent.at(-1)).toMatchObject({ type: 'user_text', text: 'qué tengo pendiente', audio: 'mp3' }));
    expect(voiceMock.mic.stop).toHaveBeenCalled();
    FakeSocket.last.push({ type: 'assistant_audio', text: 'Tienes dos tickets.', format: 'mp3', data: 'AAAA' });
    expect(await screen.findByText('Tienes dos tickets.')).toBeTruthy();
    expect(voiceMock.player.enqueue).toHaveBeenCalledWith('AAAA');
  });

  it('only writes when the speaker is off: no audio asked for, none played, and the browser voice stays quiet', async () => {
    const box = await open();
    await userEvent.click(screen.getByRole('button', { name: 'Respuestas en voz alta' })); // on
    await userEvent.click(screen.getByRole('button', { name: 'Respuestas en voz alta' })); // off
    expect(voiceMock.player.stop).toHaveBeenCalled();
    await userEvent.type(box, 'hola');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(FakeSocket.last.sent.at(-1)).not.toHaveProperty('audio');
    FakeSocket.last.push({ type: 'assistant_chunk', text: 'Buenas.' });
    expect(await screen.findByText('Buenas.')).toBeTruthy();
    expect(voiceMock.speech.say).not.toHaveBeenCalled();
    expect(voiceMock.player.enqueue).not.toHaveBeenCalled();
  });

  it('reads the answer with the browser voice when the server has none', async () => {
    const box = await open({ stt: false, voice: false });
    expect(screen.queryByRole('button', { name: 'Hablar' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Respuestas en voz alta' }));
    await userEvent.type(box, 'hola');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(FakeSocket.last.sent.at(-1)).not.toHaveProperty('audio');
    FakeSocket.last.push({ type: 'assistant_chunk', text: 'Buenas.' });
    await waitFor(() => expect(voiceMock.speech.say).toHaveBeenCalledWith('Buenas.'));
  });

  it('explains when the microphone cannot be opened and cancels the dictation', async () => {
    await open();
    voiceMock.startMic.mockRejectedValue(new Error('denied'));
    await userEvent.click(await screen.findByRole('button', { name: 'Hablar' }));
    expect(await screen.findByText(/No he podido abrir el micrófono/)).toBeTruthy();
    expect(FakeSocket.last.sent.map((m) => m.type)).toEqual(expect.arrayContaining(['stt_start', 'stt_cancel']));
    expect(screen.getByRole('button', { name: 'Hablar' })).toBeTruthy();
  });

  it('does not speak audio that arrives after the turn was stopped', async () => {
    const box = await open();
    await userEvent.click(screen.getByRole('button', { name: 'Respuestas en voz alta' }));
    await userEvent.type(box, 'hola');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Detener' }));
    FakeSocket.last.push({ type: 'assistant_audio', text: 'Tarde.', format: 'mp3', data: 'AAAA' });
    await screen.findByText('Tarde.');
    expect(voiceMock.player.enqueue).not.toHaveBeenCalled();
  });

  it('double click keeps the conversation going: listens again after each answer until one press leaves it', async () => {
    await open();
    const mic = await screen.findByRole('button', { name: 'Hablar' });
    await userEvent.dblClick(mic);
    const starts = () => FakeSocket.last.sent.filter((m) => m.type === 'stt_start').length;
    await waitFor(() => expect(starts()).toBe(2)); // the first click, and the one the continuous conversation opens by itself
    expect(await screen.findByText('· Conversación continua')).toBeTruthy();
    FakeSocket.last.push({ type: 'stt_final', text: 'qué tengo pendiente' });
    await waitFor(() => expect(FakeSocket.last.sent.at(-1)).toMatchObject({ type: 'user_text', text: 'qué tengo pendiente' }));
    FakeSocket.last.push({ type: 'assistant_audio', text: 'Dos tickets.', format: 'mp3', data: 'AAAA' });
    FakeSocket.last.push({ type: 'assistant_done' });
    await waitFor(() => expect(starts()).toBe(3), { timeout: 2000 }); // it listens again without pressing anything
    await userEvent.click(screen.getByRole('button', { name: 'Salir de la conversación continua' }));
    expect(FakeSocket.last.sent.at(-1)).toMatchObject({ type: 'stt_cancel' });
    expect(screen.queryByText('· Conversación continua')).toBeNull();
    await new Promise((r) => setTimeout(r, 700));
    expect(starts()).toBe(3); // and it stays quiet
  });

  it('leaves the continuous conversation when nothing is heard twice in a row', async () => {
    await open();
    await userEvent.dblClick(await screen.findByRole('button', { name: 'Hablar' }));
    const starts = () => FakeSocket.last.sent.filter((m) => m.type === 'stt_start').length;
    await waitFor(() => expect(starts()).toBe(2));
    FakeSocket.last.push({ type: 'stt_ended' });
    await waitFor(() => expect(starts()).toBe(3), { timeout: 2000 });
    FakeSocket.last.push({ type: 'stt_ended' });
    expect(await screen.findByText(/dejo de escuchar/)).toBeTruthy();
    expect(screen.queryByText('· Conversación continua')).toBeNull();
  });

  it('leaving the assistant page closes the microphone and ends the continuous conversation', async () => {
    await open();
    await userEvent.dblClick(await screen.findByRole('button', { name: 'Hablar' }));
    await waitFor(() => expect(FakeSocket.last.sent.filter((m) => m.type === 'stt_start').length).toBe(2));
    const socket = FakeSocket.last;
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Secciones' })).getByText('Hoy'));
    await waitFor(() => expect(screen.queryByLabelText('Mensaje para Praxon')).toBeNull());
    expect(socket.sent.at(-1)).toMatchObject({ type: 'stt_cancel' });
    expect(voiceMock.mic.stop).toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 700));
    expect(socket.sent.filter((m) => m.type === 'stt_start').length).toBe(2); // and it does not reopen from another page
  });

  it('does not read a running answer aloud once the page is left, and reconnects when you come back after a drop', async () => {
    const box = await open();
    await userEvent.click(screen.getByRole('button', { name: 'Respuestas en voz alta' }));
    await userEvent.type(box, 'hola');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    const first = FakeSocket.last;
    const nav = () => within(screen.getByRole('navigation', { name: 'Secciones' }));
    await userEvent.click(nav().getByText('Hoy'));
    await waitFor(() => expect(screen.queryByLabelText('Mensaje para Praxon')).toBeNull());
    first.push({ type: 'assistant_audio', text: 'Tarde.', format: 'mp3', data: 'AAAA' });
    first.push({ type: 'assistant_chunk', text: 'Más.' });
    expect(voiceMock.player.enqueue).not.toHaveBeenCalled();
    expect(voiceMock.speech.say).not.toHaveBeenCalled();
    first.close(); // the connection drops while the person is on another page
    await userEvent.click(nav().getByText('Asistente'));
    await waitFor(() => expect(FakeSocket.last).not.toBe(first)); // a new socket without pressing "Volver a conectar"
  });

  it('hides the microphone button when the browser cannot capture audio', async () => {
    voiceMock.supported = false;
    await open();
    expect(screen.queryByRole('button', { name: 'Hablar' })).toBeNull();
  });
});

describe('administrators', () => {
  const list = { max: 10, secondFactor: 'totp', admins: [{ email: 'ana@raypa.com', you: true, locked: false }, { email: 'bea@raypa.com', you: false, locked: true }] };
  it('lists them and shows the generated password and QR once after adding', async () => {
    routes['GET /admins'] = ok(list);
    routes['POST /admins/create'] = ok({ email: 'new@raypa.com', password: 'Gen3rada-Segura-2026', secret: 'ABC', qr: 'data:image/png;base64,AAA' });
    mount('/administradores');
    expect(await screen.findByText('bea@raypa.com')).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Correo'), 'new@raypa.com');
    await userEvent.click(screen.getByRole('button', { name: 'Añadir administrador' }));
    expect(await screen.findByText('Gen3rada-Segura-2026')).toBeTruthy();
    expect(screen.getByAltText('Código QR del segundo factor')).toBeTruthy();
    expect(api.post).toHaveBeenCalledWith('/admins/create', { email: 'new@raypa.com' });
  });

  it('asks before removing and cannot remove yourself', async () => {
    routes['GET /admins'] = ok(list);
    routes['POST /admins/remove'] = ok({ ok: true });
    mount('/administradores');
    await screen.findByText('bea@raypa.com');
    expect(screen.queryByRole('button', { name: 'Quitar a ana@raypa.com' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Quitar a bea@raypa.com' }));
    expect(api.post).not.toHaveBeenCalledWith('/admins/remove', expect.anything());
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Quitar administrador' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/admins/remove', { email: 'bea@raypa.com' }));
  });
});

describe('agents', () => {
  const run = { runId: 'r1', ticketId: 't1', ticket: 'Arreglar login', repo: 'raypa/app', estado: 'pendiente_revision', fusionable: true, pr: { numero: 42, base: 'develop', sha: 'a'.repeat(40), archivos: 3, adiciones: 10, borrados: 2 }, checks: { fallando: 0, pendientes: 0 } };
  it('only merges after typing the PR number, with the reviewed SHA', async () => {
    routes['GET /agents'] = ok({ canMerge: true, canRequestChanges: true, canCancel: true, canClosePull: true, items: [run] });
    routes['GET /agents/history'] = ok({ items: [] });
    routes['POST /agents/merge'] = ok({ ok: true });
    mount('/agentes');
    await userEvent.click(await screen.findByRole('button', { name: 'Fusionar' }));
    const dialog = screen.getByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Fusionar' });
    expect(confirm.disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText(/número del PR/), '41');
    expect(confirm.disabled).toBe(true);
    await userEvent.clear(within(dialog).getByLabelText(/número del PR/));
    await userEvent.type(within(dialog).getByLabelText(/número del PR/), '42');
    await userEvent.click(confirm);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/agents/merge', { runId: 'r1', sha: 'a'.repeat(40), numero: 42 }));
  });

  it('explains when the agents are not configured', async () => {
    routes['GET /agents'] = () => Promise.reject({ response: { status: 501, data: { message: 'El seguimiento de agentes no está configurado (falta GITHUB_READ_TOKEN).' } } });
    routes['GET /agents/history'] = () => Promise.reject({ response: { status: 501, data: { message: 'x' } } });
    mount('/agentes');
    expect(await screen.findByText(/falta GITHUB_READ_TOKEN/)).toBeTruthy();
  });
});

describe('generic panel', () => {
  it('renders sections and runs a row action', async () => {
    routes['GET /panel'] = ok({ titulo: 'Móviles', resumen: '1 dispositivo', secciones: [{ titulo: 'Emparejados', filas: [{ id: 'd1', titulo: 'Pixel de Ana', detalle: 'Visto hoy', estado: 'ok', acciones: [{ id: 'revocar', etiqueta: 'Revocar', peligro: true, confirmar: 'Se cerrará la sesión de ese móvil.' }] }] }] });
    routes['POST /panel/action'] = ok({ mensaje: 'Revocado.' });
    mount('/moviles');
    expect(await screen.findByText('Pixel de Ana')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Revocar/ }));
    expect(api.post).not.toHaveBeenCalledWith('/panel/action', expect.anything()); // asks first, like the app
    expect(screen.getByText('Se cerrará la sesión de ese móvil.')).toBeTruthy();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revocar' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/panel/action', { panel: 'devices', accion: 'revocar', id: 'd1' }));
  });

  it('shows an error, not a success, when the server answers ok:false', async () => {
    routes['GET /panel'] = ok({ titulo: 'Memoria', secciones: [{ titulo: 'Notas', filas: [{ id: 'n1', titulo: 'Nota', acciones: [{ id: 'borrar', etiqueta: 'Borrar' }] }] }] });
    routes['POST /panel/action'] = ok({ ok: false, mensaje: 'No existe esa nota.' });
    mount('/memoria');
    await userEvent.click(await screen.findByRole('button', { name: /Borrar/ }));
    expect(await screen.findByText('No existe esa nota.')).toBeTruthy();
    expect(screen.queryByText('Hecho.')).toBeNull();
  });
});

describe('usage', () => {
  it('shows the providers as readable figures, never as raw JSON', async () => {
    routes['GET /usage'] = ok({
      praxon: { dias: 14, serie: [], totales: { calls: 0, input: 0, output: 0, cacheRead: 0, ttsChars: 0, sttSeconds: 0 }, modelos: [] },
      anthropic: { estado: 'sin_configurar', mensaje: 'Falta ANTHROPIC_ADMIN_KEY.' },
      elevenlabs: { estado: 'ok', plan: 'starter', estadoPlan: 'active', usados: 3686, limite: 42975, reinicio: '2026-12-22T16:46:03.000Z' },
      github: { estado: 'ok', organizacion: 'raypa-it', mes: '2026-12', minutosActions: 2, totalBruto: 0.01, totalFacturado: 0, items: [{ producto: 'Actions', sku: 'Linux', unidad: 'Minutes', cantidad: 2, bruto: 0.01 }] },
    });
    mount('/consumos');
    expect(await screen.findByText('raypa-it')).toBeTruthy();
    expect(screen.getByText(/3\.?686 de 42\.975/)).toBeTruthy();
    expect(screen.getByText('Falta ANTHROPIC_ADMIN_KEY.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('"estado"');
  });
});

describe('connections block on Estado', () => {
  const conexiones = {
    comprobado: '2026-12-07T10:00:00.000Z',
    conexiones: [
      { id: 'myraypa', nombre: 'MyRAYPA', estado: 'ok', detalle: 'Consulta de proyectos correcta.', ms: 42 },
      { id: 'github', nombre: 'GitHub', estado: 'error', detalle: 'No responde: tiempo agotado.' },
      { id: 'model', nombre: 'Modelo de IA', estado: 'configurado', detalle: 'Clave presente; no se prueba para no gastar.' },
      { id: 'google', nombre: 'Google (agenda y correo)', estado: 'sin_configurar', detalle: 'GOOGLE_MODE=off.' },
    ],
  };

  it('lists every system with its state, and tells a response from a mere configuration', async () => {
    routes['GET /connections'] = ok(conexiones);
    mount('/');
    expect(await screen.findByText('Conexiones con sistemas')).toBeTruthy();
    expect(await screen.findByText('MyRAYPA')).toBeTruthy();
    expect(screen.getByText('Responde')).toBeTruthy();
    expect(screen.getByText('Con fallo')).toBeTruthy();
    expect(screen.getByText('Configurado')).toBeTruthy();
    expect(screen.getByText('No configurado')).toBeTruthy();
    expect(screen.getByText(/42 ms/)).toBeTruthy();
    expect(screen.getByText(/1 con fallo/)).toBeTruthy();
  });

  it('"Comprobar ahora" asks the server for a fresh reading', async () => {
    routes['GET /connections'] = ok(conexiones);
    mount('/');
    await screen.findByText('MyRAYPA');
    await userEvent.click(screen.getByRole('button', { name: /Comprobar ahora/ }));
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/connections', { params: { refresh: 1 } }));
  });

  it('a failure to read them is said, and the rest of the page keeps working', async () => {
    routes['GET /connections'] = () => Promise.reject({ response: { status: 500, data: { message: 'Error interno.' } } });
    mount('/');
    expect(await screen.findByText('Error interno.')).toBeTruthy();
    expect(screen.getByText('Interruptor de emergencia')).toBeTruthy();
  });
});

describe('alerts bell', () => {
  const recientes = [
    { ts: new Date(Date.now() - 60_000).toISOString(), regla: 'pause', titulo: 'Se ha activado o desactivado la pausa de emergencia', veces: 1, ventanaMin: 1, omitidos: 0, enviado: true, ultimo: { event: 'pause_on', user: 'admin:ana@raypa.com' } },
    { ts: new Date(Date.now() - 3_600_000).toISOString(), regla: 'auth_failed', titulo: 'Intentos de acceso fallidos al WebSocket', veces: 10, ventanaMin: 10, omitidos: 3, enviado: false, ultimo: { event: 'auth_failed', remote: '198.51.100.7' } },
  ];
  const alertas = { correo: { activo: false, destinos: 0 }, reglas: [{ id: 'pause', title: 'Pausa de emergencia', count: 1, windowMinutes: 1 }, { id: 'auth_failed', title: 'Accesos fallidos', count: 10, windowMinutes: 10 }], recientes };

  beforeEach(() => {
    try {
      localStorage.removeItem('praxon.avisos.visto');
    } catch {
      /* no storage */
    }
  });

  it('counts what was raised since it was last opened, and clears when the list is closed', async () => {
    routes['GET /alerts'] = ok(alertas);
    mount('/');
    const bell = await screen.findByRole('button', { name: 'Avisos: 2 sin ver' });
    await userEvent.click(bell);
    const dialog = await screen.findByRole('dialog', { name: 'Avisos de Praxon' });
    expect(within(dialog).getByText('Se ha activado o desactivado la pausa de emergencia')).toBeTruthy();
    expect(within(dialog).getByText(/10 eventos en 10 minutos/)).toBeTruthy();
    expect(within(dialog).getByText(/Se omitieron 3 iguales/)).toBeTruthy();
    expect(within(dialog).getByText(/El correo de avisos no está configurado/)).toBeTruthy();
    expect(within(dialog).getByText('Qué avisa Praxon')).toBeTruthy();
    await userEvent.click(within(dialog).getAllByRole('button', { name: 'Cerrar' }).at(-1));
    expect(await screen.findByRole('button', { name: 'Avisos' })).toBeTruthy(); // no badge any more
  });

  it('says so when nothing has been raised', async () => {
    routes['GET /alerts'] = ok({ ...alertas, recientes: [] });
    mount('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Avisos' }));
    expect(await screen.findByText('No ha saltado ningún aviso.')).toBeTruthy();
  });

  it('a failure to read the alerts does not break the bar, and the error is shown when opened', async () => {
    routes['GET /alerts'] = () => Promise.reject({ response: { status: 500, data: { message: 'No se pueden leer los avisos.' } } });
    mount('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Avisos' }));
    expect(await screen.findByText('No se pueden leer los avisos.')).toBeTruthy();
  });
});

describe('inline record links', () => {
  it('splitAnchors turns a registro with ancla into a link only if the answer contains it', async () => {
    const { splitAnchors } = await import('../src/Blocks.jsx');
    const reg = (ancla, enlace = 'https://x.my.salesforce.com/lightning/r/Case/500/view') => ({ tipo: 'registro', objeto: 'Caso', titulo: 'Caso', enlace, ancla });
    const { links, rest } = splitAnchors([reg('00036958'), reg('99999999'), reg('00036958', 'javascript:alert(1)'), { tipo: 'tabla', titulo: 't', columnas: [], filas: [] }], 'El caso 00036958 sigue abierto');
    expect(links).toHaveLength(1);
    expect(links[0].url).toMatch(/^https:/);
    expect(rest).toHaveLength(3);
  });

  it('parseRich groups paragraphs, numbered and dashed lists and keeps continuation lines', async () => {
    const { parseRich } = await import('../src/Blocks.jsx');
    const blocks = parseRich('Te propongo:\n1. Escribir el diagnóstico\n   y los recambios\n2. Escalar el caso\n\n- uno\n- dos\nFin');
    expect(blocks).toEqual([
      { kind: 'p', lines: ['Te propongo:'] },
      { kind: 'ol', items: ['Escribir el diagnóstico y los recambios', 'Escalar el caso'] },
      { kind: 'ul', items: ['uno', 'dos'] },
      { kind: 'p', lines: ['Fin'] },
    ]);
    expect(parseRich('**negrita** no es una lista')).toEqual([{ kind: 'p', lines: ['**negrita** no es una lista'] }]);
  });
});
