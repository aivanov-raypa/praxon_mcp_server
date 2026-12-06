/** A conversation. Identified by the app's sessionId, which survives reconnections. */
export class Session {
  constructor(id, user) {
    this.id = id;
    this.user = user;
    /** History in the model's message format. Always consistent: tool_use and tool_result go together. */
    this.history = [];
    /** Write action pending confirmation (at most one). */
    this.pending = null;
    /** Turn in progress, so it can be interrupted. */
    this.currentTurn = null;
    this.connection = null;
    /** Tool groups of the speaker (set by the server on each message from their identity). Without them, only `base`. */
    this.groups = null;
    this.lastSeen = Date.now();
    /** Salesforce org (null outside the ticket entry) and whether the history has already been loaded from the database. */
    this.org = null;
    /** Session owner key (identity.key): with Salesforce, `sf:org:user`. */
    this.key = null;
    this.hydrated = false;
    this.#lock = Promise.resolve();
  }

  #lock;

  /** Runs fn serially with the rest of this session's messages. */
  runExclusive(fn) {
    const run = this.#lock.then(fn);
    this.#lock = run.catch(() => {});
    return run;
  }
}

export class SessionStore {
  #sessions = new Map();

  /** `owner` separates each device's conversations even if the sessionId coincides. */
  get(id, user, owner = user, email = null) {
    const key = `${owner}\u0000${id}`;
    let s = this.#sessions.get(key);
    if (!s) {
      s = new Session(id, user);
      s.email = email;
      s.key = owner;
      this.#sessions.set(key, s);
    }
    s.lastSeen = Date.now();
    return s;
  }

  /** Removes inactive sessions. Returns how many it deleted. */
  sweep(maxIdleMs, now = Date.now()) {
    let n = 0;
    for (const [key, s] of this.#sessions) {
      if (now - s.lastSeen > maxIdleMs && !s.connection) {
        this.#sessions.delete(key);
        n++;
      }
    }
    return n;
  }

  /**
   * Forgets a user's context (email or name): empties the history of their open conversations and removes the summary
   * of previous sessions they carried in the prompt. The next ones start from scratch. Returns how many sessions it touched.
   */
  forget(owner) {
    let n = 0;
    for (const s of this.#sessions.values()) {
      if (s.email !== owner && s.user !== owner && s.key !== owner) continue;
      s.history.length = 0;
      s.pending = null;
      s.continuidad = null;
      s.summarizedAtTurns = 0;
      n++;
    }
    return n;
  }

  /** Open conversations of an owner (to limit how many it can create). */
  countFor(owner) {
    let n = 0;
    for (const s of this.#sessions.values()) if (s.key === owner) n++;
    return n;
  }

  has(id, owner) {
    return this.#sessions.has(`${owner}\u0000${id}`);
  }

  get size() {
    return this.#sessions.size;
  }
}

/**
 * Trims the history leaving at most `max` messages, always starting at a user message
 * with text (never between a tool_use and its tool_result).
 */
export function trimHistory(history, max) {
  // Besides the number of messages, the total size: the oldest are discarded (always at a user message with text).
  while (history.length > 1 && JSON.stringify(history).length > MAX_HISTORY_CHARS) {
    const i = history.findIndex((m, k) => k > 0 && m.role === 'user' && (typeof m.content === 'string' || m.content.every((b) => b.type === 'text')));
    if (i < 0) break;
    history.splice(0, i);
  }
  if (history.length <= max) return;
  for (let i = history.length - max; i < history.length; i++) {
    const m = history[i];
    const isUserText = m.role === 'user' && (typeof m.content === 'string' || m.content.every((b) => b.type === 'text'));
    if (isUserText) {
      history.splice(0, i);
      return;
    }
  }
}

/** Adds a user message without leaving two consecutive user messages. */
/** Character cap of a merged user message (when the model did not get to respond) and of the whole history. */
export const MAX_MERGED_CHARS = 8000;
export const MAX_HISTORY_CHARS = 200_000;

export function appendUserText(history, text) {
  const last = history.at(-1);
  if (last?.role === 'user') {
    if (typeof last.content === 'string') last.content = `${last.content}\n${text}`.slice(-MAX_MERGED_CHARS);
    else last.content.push({ type: 'text', text });
  } else {
    history.push({ role: 'user', content: text });
  }
}
