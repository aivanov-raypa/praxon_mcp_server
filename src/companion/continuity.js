import { readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const DAY = 86_400_000;
export const MAX_PER_OWNER = 5;
export const TTL_DAYS = 14;
const MAX_CHARS = 420;
const SECRETO = /(sk-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{10,}|github_pat_\w+|xox[abprs]-[\w-]{10,}|Bearer\s+[A-Za-z0-9._~+/-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY)/;

/**
 * Continuity between sessions: when a conversation closes, a short summary is saved (what was discussed, decided and what was
 * left pending) and the same user's next conversation receives it as context ("seguimos con lo de ayer").
 * Summaries expire after 14 days and only each user's latest ones are kept.
 */
export class ContinuityStore {
  #path;
  #now;
  #items = []; //  { owner, sessionId, ts, resumen }
  #queue = Promise.resolve();

  constructor(path = null, { now = Date.now } = {}) {
    this.#path = path;
    this.#now = now;
    if (path) {
      try {
        const d = JSON.parse(readFileSync(path, 'utf8'));
        if (Array.isArray(d)) this.#items = d;
      } catch {
        /*  first time or unreadable */
      }
    }
  }

  /** Saves (or replaces the same session's) summary. Returns false if it is not saved. */
  async add(owner, sessionId, resumen) {
    const r = String(resumen ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS);
    if (r.length < 15 || /^SIN_RESUMEN/i.test(r) || SECRETO.test(r)) return false;
    this.#items = this.#items.filter((x) => !(x.owner === owner && x.sessionId === sessionId));
    this.#items.push({ owner, sessionId, ts: new Date(this.#now()).toISOString(), resumen: r });
    this.#prune();
    await this.#save();
    return true;
  }

  /** A user's saved summaries. */
  count(owner) {
    this.#prune();
    return this.#items.filter((x) => x.owner === owner).length;
  }

  /** A user's summaries, from newest to oldest. */
  list(owner) {
    this.#prune();
    return this.#items.filter((x) => x.owner === owner).sort((a, b) => b.ts.localeCompare(a.ts)).map((x) => ({ ts: x.ts, resumen: x.resumen }));
  }

  /** Deletes all of a user's summaries. Returns how many. */
  async clear(owner) {
    const antes = this.#items.length;
    this.#items = this.#items.filter((x) => x.owner !== owner);
    const n = antes - this.#items.length;
    if (n) await this.#save();
    return n;
  }

  #prune() {
    const limit = this.#now() - TTL_DAYS * DAY;
    this.#items = this.#items.filter((x) => Date.parse(x.ts) >= limit);
    const por = new Map();
    for (const x of [...this.#items].sort((a, b) => b.ts.localeCompare(a.ts))) {
      const n = (por.get(x.owner) ?? 0) + 1;
      por.set(x.owner, n);
      if (n > MAX_PER_OWNER) this.#items = this.#items.filter((y) => y !== x);
    }
  }

  /** Text for the prompt: most recent first, excluding the session itself. null if there is nothing. */
  render(owner, { excludeSessionId = null } = {}) {
    this.#prune();
    const list = this.#items
      .filter((x) => x.owner === owner && x.sessionId !== excludeSessionId)
      .sort((a, b) => b.ts.localeCompare(a.ts));
    if (!list.length) return null;
    const dia = (iso) => new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Madrid' }).format(new Date(iso));
    return list.map((x) => `- ${dia(x.ts)}: ${x.resumen}`).join('\n');
  }

  #save() {
    if (!this.#path) return Promise.resolve();
    const snap = JSON.stringify(this.#items);
    const w = this.#queue.then(async () => {
      await mkdir(dirname(this.#path), { recursive: true });
      const tmp = `${this.#path}.tmp`;
      await writeFile(tmp, snap, 'utf8');
      await rename(tmp, this.#path);
    });
    this.#queue = w.catch(() => {});
    return w;
  }
}

/** Only the spoken text of the conversation: without tool results (ticket data) or calls. */
export function spokenTurns(history) {
  const out = [];
  for (const m of history) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content ?? [];
    const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join(' ').trim();
    if (text) out.push({ role: m.role, text });
  }
  return out;
}

const PROMPT = `Resume esta conversación entre un usuario y su asistente de voz en MÁXIMO tres frases en español: de qué trataron, qué se decidió o hizo, y qué quedó pendiente. Sin ids, sin cifras sueltas, sin datos personales ni credenciales. Si solo fue charla trivial o no hay nada que valga la pena retomar, responde exactamente SIN_RESUMEN.`;

/**
 * Asks the model for a session's summary and saves it. Called when the connection closes. Never throws: continuity is
 * an extra and must not break anything. Returns true if it saved a summary.
 */
export async function summarizeSession({ model, config, store, session, owner, minUserTurns = 2, timeoutMs = 20_000 }) {
  try {
    const turns = spokenTurns(session.history);
    const userTurns = turns.filter((t) => t.role === 'user').length;
    const done = session.summarizedAtTurns ?? 0;
    if (userTurns < minUserTurns || userTurns - done < minUserTurns) return false;
    session.summarizedAtTurns = userTurns;
    const transcript = turns.map((t) => `${t.role === 'user' ? 'Usuario' : 'Asistente'}: ${t.text}`).join('\n').slice(-6000);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let message;
    try {
      for await (const ev of model.stream({
        uso: 'resumen',
        system: PROMPT,
        messages: [{ role: 'user', content: transcript }],
        tools: [],
        model: config.MODEL_DEFAULT,
        signal: controller.signal,
      })) {
        if (ev.type === 'message') message = ev;
      }
    } finally {
      clearTimeout(timer);
    }
    const text = (message?.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join(' ');
    return await store.add(owner, session.id, text);
  } catch (err) {
    console.error('[continuidad]', err.message);
    return false;
  }
}
