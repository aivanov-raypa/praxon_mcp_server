import { appendFile, mkdir, readFile, writeFile, } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * JSONL audit log: one line per event (who, when, original transcription,
 * tool and parameters, result). It shows whether the transcription or the interpretation failed.
 * record() throws if it cannot write: the orchestrator does not execute writes without audit.
 */
/** Trims the user's text before storing it (textMax=0: only its length). Shared by all audits. */
export function minimizeEvent(event, textMax) {
  if (typeof event.text !== 'string') return event;
  if (textMax === 0) return { ...event, text: '[omitido]', textLength: event.text.length };
  if (event.text.length <= textMax) return event;
  return { ...event, text: `${event.text.slice(0, textMax)}…`, textLength: event.text.length };
}

export class JsonlAudit {
  #path;
  #queue = Promise.resolve();
  #ready = false;

  #textMax;

  /** textMax: characters stored of the `text` field (what the user says); 0 = only its length. */
  constructor(path, { textMax = 200 } = {}) {
    this.#path = path;
    this.#textMax = textMax;
  }

  #minimize(event) {
    return minimizeEvent(event, this.#textMax);
  }

  /** Deletes lines older than `days` days (0 = keep everything). */
  async prune(days) {
    if (!days) return 0;
    let raw;
    try {
      raw = await readFile(this.#path, 'utf8');
    } catch {
      return 0;
    }
    const limit = Date.now() - days * 86_400_000;
    const lines = raw.split('\n').filter(Boolean);
    const keep = lines.filter((l) => {
      try {
        return Date.parse(JSON.parse(l).ts) >= limit;
      } catch {
        return true;
      }
    });
    if (keep.length !== lines.length) await writeFile(this.#path, keep.length ? `${keep.join('\n')}\n` : '', { mode: 0o600 });
    return lines.length - keep.length;
  }

  /**
   * Latest events (most recent first). Filters: `event` (exact type), `texto` (appears in the line),
   * `desde` (ISO). Reads the whole file, which is bounded by retention.
   */
  async tail({ limit = 50, event, texto, desde, tools } = {}) {
    let raw;
    try {
      raw = await readFile(this.#path, 'utf8');
    } catch {
      return [];
    }
    return filterEvents(
      raw.split('\n').filter(Boolean).map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      }),
      { limit, event, texto, desde, tools },
    );
  }

  /** Per-tool figures of the `tool_call` events since `desde` (see aggregateToolStats). Reads the whole file, bounded by retention. */
  async toolStats(opts) {
    let raw;
    try {
      raw = await readFile(this.#path, 'utf8');
    } catch {
      return [];
    }
    return aggregateToolStats(
      raw.split('\n').filter(Boolean).map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      }),
      opts,
    );
  }

  record(event) {
    const line = `${JSON.stringify({ ts: new Date().toISOString(), ...this.#minimize(event) })}\n`;
    const write = this.#queue.then(async () => {
      if (!this.#ready) {
        await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 });
        this.#ready = true;
      }
      await appendFile(this.#path, line, { encoding: 'utf8', mode: 0o600 });
    });
    this.#queue = write.catch(() => {});
    return write;
  }
}

/** Filters and sorts (most recent first) a list of already parsed events. */
export function filterEvents(events, { limit = 50, event, texto, desde, tools } = {}) {
  const toolSet = Array.isArray(tools) ? new Set(tools) : null;
  const needle = texto ? String(texto).toLowerCase() : null;
  const from = desde ? Date.parse(desde) : null;
  const out = [];
  for (let i = events.length - 1; i >= 0 && out.length < limit; i--) {
    const e = events[i];
    if (!e) continue;
    if (event && e.event !== event) continue;
    if (toolSet && !toolSet.has(e.tool)) continue;
    if (from && !(Date.parse(e.ts) >= from)) continue;
    if (needle && !JSON.stringify(e).toLowerCase().includes(needle)) continue;
    out.push(e);
  }
  return out;
}

/**
 * Traffic per tool from already parsed events: only `tool_call` events (the ones that say how a call ended) since `desde`
 * (ms since the epoch). Returns [{ tool, calls, errors, writes, totalMs, timed, users, last, buckets: [{ t, calls, errors }] }] where `t` is the
 * start of each `bucketMs` slice. Shared by the JSONL file, the in-memory audit and the tests; PostgreSQL does the same in SQL.
 */
export function aggregateToolStats(events, { desde = 0, bucketMs = 3_600_000 } = {}) {
  const by = new Map();
  for (const e of events) {
    if (!e || e.event !== 'tool_call' || typeof e.tool !== 'string') continue;
    const at = Date.parse(e.ts);
    if (!(at >= desde)) continue;
    let r = by.get(e.tool);
    if (!r) by.set(e.tool, (r = { tool: e.tool, calls: 0, errors: 0, writes: 0, totalMs: 0, timed: 0, users: new Set(), last: null, buckets: new Map() }));
    const failed = e.ok === false;
    r.calls++;
    if (failed) r.errors++;
    if (e.risk === 'write') r.writes++;
    if (Number.isFinite(e.durationMs)) {
      r.totalMs += e.durationMs;
      r.timed++;
    }
    if (e.user) r.users.add(e.user);
    if (!r.last || at > Date.parse(r.last)) r.last = new Date(at).toISOString();
    const t = Math.floor(at / bucketMs) * bucketMs;
    const b = r.buckets.get(t) ?? { t, calls: 0, errors: 0 };
    b.calls++;
    if (failed) b.errors++;
    r.buckets.set(t, b);
  }
  return [...by.values()].map(({ users, buckets, ...r }) => ({ ...r, users: users.size, buckets: [...buckets.values()].sort((a, b) => a.t - b.t) }));
}

/** For tests. */
export class MemoryAudit {
  events = [];
  failNext = false;

  async record(event) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('auditoria no disponible');
    }
    this.events.push({ ts: new Date().toISOString(), ...event });
  }

  async tail(opts) {
    return filterEvents(this.events, opts);
  }

  async toolStats(opts) {
    return aggregateToolStats(this.events, opts);
  }

  of(type) {
    return this.events.filter((e) => e.event === type);
  }
}
