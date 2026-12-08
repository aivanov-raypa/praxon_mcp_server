import { HttpError } from '../../http/helpers.js';
import { userText } from '../../conversation/pg.js';
import { ADMIN_ORG } from '../../server/server.js';

/**
 * The console chat's saved conversations, one set per administrator (nobody reads another's):
 *   GET  /admin/api/conversations                  the list, most recent first
 *   GET  /admin/api/conversations/open?sessionId   one conversation as messages to show
 *   POST /admin/api/conversations/delete {sessionId}
 * The model's history is what is stored: what is shown is its text (tool calls and their results are not).
 */
const owner = (session) => ({ org: ADMIN_ORG, user: `admin:${session.email}` });
const id = (v) => {
  if (typeof v !== 'string' || v.length < 8 || v.length > 100) throw new HttpError(400, 'La conversación no es válida.');
  return v;
};
const off = () => new HttpError(501, 'El historial de conversaciones no está disponible.');

/** Record links a tool result kept (`enlaces_guardados`), so that a reopened conversation shows them again. */
function savedLinks(m) {
  if (m.role !== 'user' || !Array.isArray(m.content)) return [];
  const out = [];
  for (const b of m.content) {
    if (b?.type !== 'tool_result') continue;
    const raw = typeof b.content === 'string' ? b.content : (b.content ?? []).map((c) => c?.text ?? '').join('');
    if (!raw.includes('enlaces_guardados')) continue;
    try {
      for (const l of JSON.parse(raw).enlaces_guardados ?? []) {
        if (typeof l?.texto === 'string' && typeof l?.url === 'string' && /^https:\/\//.test(l.url)) out.push({ texto: l.texto, url: l.url, titulo: typeof l.titulo === 'string' ? l.titulo : '' });
      }
    } catch {
      /* a result that is not JSON has no links */
    }
  }
  return out;
}

export function toMessages(history) {
  const out = [];
  let links = [];
  for (const m of history) {
    if (m.role === 'user') {
      const text = userText(m);
      if (text) out.push({ role: 'user', text });
      links.push(...savedLinks(m));
    } else if (m.role === 'assistant') {
      const text = typeof m.content === 'string' ? m.content : (m.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join(' ');
      if (text.trim()) {
        const mine = links.filter((l) => text.includes(l.texto));
        out.push({ role: 'assistant', text: text.trim(), ...(mine.length && { links: mine }) });
        links = [];
      }
    }
  }
  return out;
}

export function conversationRoutes({ conversations = null }) {
  return [
    {
      method: 'GET',
      path: '/admin/api/conversations',
      async handler({ session }) {
        if (!conversations) throw off();
        return { items: await conversations.list(owner(session)) };
      },
    },
    {
      method: 'GET',
      path: '/admin/api/conversations/open',
      async handler({ session, query }) {
        if (!conversations) throw off();
        return { messages: toMessages(await conversations.load({ ...owner(session), sessionId: id(query.get('sessionId')) })) };
      },
    },
    {
      method: 'POST',
      path: '/admin/api/conversations/delete',
      async handler({ session, body }) {
        if (!conversations) throw off();
        if (!(await conversations.remove({ ...owner(session), sessionId: id(body.sessionId) }))) throw new HttpError(404, 'Esa conversación no existe.');
        return { ok: true };
      },
    },
  ];
}
