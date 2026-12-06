import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Praxon's own consumption counters: what this server spends on Anthropic (tokens per model) and on ElevenLabs
 * (voice characters and dictation seconds), aggregated per day. It is fed with what the calls themselves return, so
 * it needs no admin credentials. It does not include what the GitHub agents spend (another key).
 * Saved to disk (path) and keeps KEEP_DAYS days.
 */
const KEEP_DAYS = 90;
//  Madrid day (en-CA gives YYYY-MM-DD): the daily cap resets at Madrid midnight, not UTC.
const FECHA_MADRID = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayOf = (ms) => FECHA_MADRID.format(new Date(ms));

export class UsageTracker {
  #path;
  #now;
  #days = {};
  #timer = null;

  constructor(path = null, { now = Date.now } = {}) {
    this.#path = path;
    this.#now = now;
    if (path && existsSync(path)) {
      try {
        const data = JSON.parse(readFileSync(path, 'utf8'));
        if (data && typeof data.days === 'object') this.#days = data.days;
      } catch (err) {
        console.error('[consumo] no se ha podido leer el historial:', err.message);
      }
    }
  }

  #today() {
    const k = dayOf(this.#now());
    return (this.#days[k] ??= { anthropic: {}, elevenlabs: { ttsChars: 0, ttsCalls: 0, sttSeconds: 0, sttCalls: 0 } });
  }

  /** Today's tokens per model ({ modelo: {input, output, cacheRead, cacheWrite} }), for everything or only one usage ('revision', 'resumen'...). */
  todayTokens(uso = null) {
    const d = this.#days[dayOf(this.#now())];
    if (!d) return {};
    return uso ? { ...(d.uso?.[uso] ?? {}) } : { ...d.anthropic };
  }

  /** A model call: input, output and cache tokens. `uso` says what it was for (conversacion, revision, resumen). */
  recordModel({ model, input = 0, output = 0, cacheRead = 0, cacheWrite = 0, uso = 'conversacion' }) {
    const u = (((this.#today().uso ??= {})[uso] ??= {})[model || 'desconocido'] ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 });
    u.input += input;
    u.output += output;
    u.cacheRead += cacheRead;
    u.cacheWrite += cacheWrite;
    u.calls += 1;
    const m = ((this.#today().anthropic[model || 'desconocido'] ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 }));
    m.input += input;
    m.output += output;
    m.cacheRead += cacheRead;
    m.cacheWrite += cacheWrite;
    m.calls += 1;
    this.#schedule();
  }

  recordTts(chars) {
    const e = this.#today().elevenlabs;
    e.ttsChars += chars;
    e.ttsCalls += 1;
    this.#schedule();
  }

  recordStt(seconds) {
    const e = this.#today().elevenlabs;
    e.sttSeconds += seconds;
    e.sttCalls += 1;
    this.#schedule();
  }

  /** Daily series of the last `days` days (days with no activity come out as zero) and totals for the period. */
  summary(days = 14) {
    const now = this.#now();
    const serie = [];
    const modelos = {};
    const tot = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0, ttsChars: 0, ttsCalls: 0, sttSeconds: 0, sttCalls: 0 };
    for (let i = days - 1; i >= 0; i--) {
      const fecha = dayOf(now - i * 86_400_000);
      const d = this.#days[fecha];
      const dia = { fecha, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0, ttsChars: 0, sttSeconds: 0 };
      if (d) {
        for (const [model, m] of Object.entries(d.anthropic)) {
          for (const k of ['input', 'output', 'cacheRead', 'cacheWrite', 'calls']) {
            dia[k] += m[k];
            tot[k] += m[k];
          }
          const acc = (modelos[model] ??= { modelo: model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 });
          for (const k of ['input', 'output', 'cacheRead', 'cacheWrite', 'calls']) acc[k] += m[k];
        }
        dia.ttsChars = d.elevenlabs.ttsChars;
        dia.sttSeconds = Math.round(d.elevenlabs.sttSeconds);
        tot.ttsChars += d.elevenlabs.ttsChars;
        tot.ttsCalls += d.elevenlabs.ttsCalls;
        tot.sttSeconds += d.elevenlabs.sttSeconds;
        tot.sttCalls += d.elevenlabs.sttCalls;
      }
      serie.push(dia);
    }
    tot.sttSeconds = Math.round(tot.sttSeconds);
    return {
      dias: days,
      serie,
      totales: tot,
      modelos: Object.values(modelos).sort((a, b) => b.input + b.output - (a.input + a.output)),
    };
  }

  #schedule() {
    if (!this.#path || this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.save().catch((err) => console.error('[consumo]', err.message));
    }, 5_000);
    this.#timer.unref?.();
  }

  async save() {
    if (!this.#path) return;
    const limit = dayOf(this.#now() - KEEP_DAYS * 86_400_000);
    for (const k of Object.keys(this.#days)) if (k < limit) delete this.#days[k];
    await mkdir(dirname(this.#path), { recursive: true });
    const tmp = `${this.#path}.tmp`;
    await writeFile(tmp, JSON.stringify({ days: this.#days }), 'utf8');
    await rename(tmp, this.#path);
  }
}
