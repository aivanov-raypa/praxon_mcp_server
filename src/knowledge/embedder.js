import { createHash } from 'node:crypto';

/** Turns texts into vectors. The same model must be used to index and to search, so changing it means re-indexing. */
export class OpenAIEmbedder {
  #apiKey;
  #model;
  #dimensions;
  #fetch;

  constructor({ apiKey, model = 'text-embedding-3-small', dimensions = 1536, fetchImpl = fetch }) {
    this.#apiKey = apiKey;
    this.#model = model;
    this.#dimensions = dimensions;
    this.#fetch = fetchImpl;
  }

  get dimensions() {
    return this.#dimensions;
  }

  async embed(texts) {
    const out = [];
    for (let i = 0; i < texts.length; i += 64) {
      let res;
      try {
        res = await this.#fetch('https://api.openai.com/v1/embeddings', {
          method: 'POST',
          headers: { authorization: `Bearer ${this.#apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({ model: this.#model, input: texts.slice(i, i + 64), dimensions: this.#dimensions }),
          signal: AbortSignal.timeout(30_000),
        });
      } catch {
        throw new Error('El servicio de embeddings no responde.');
      }
      if (!res.ok) throw new Error(`El servicio de embeddings ha respondido ${res.status}.`); // the body is never passed on
      const json = await res.json().catch(() => ({}));
      const rows = json.data;
      if (!Array.isArray(rows) || rows.length !== Math.min(64, texts.length - i)) throw new Error('El servicio de embeddings ha devuelto una respuesta inesperada.');
      for (const r of rows.sort((a, b) => a.index - b.index)) {
        if (!Array.isArray(r.embedding) || r.embedding.length !== this.#dimensions) throw new Error('El servicio de embeddings ha devuelto vectores de otra dimensión.');
        out.push(r.embedding);
      }
    }
    return out;
  }
}

/** Deterministic stand-in for development and tests: word hashing, so texts that share words are close. Not a real model. */
export class FakeEmbedder {
  #dimensions;

  constructor({ dimensions = 1536 } = {}) {
    this.#dimensions = dimensions;
  }

  get dimensions() {
    return this.#dimensions;
  }

  async embed(texts) {
    return texts.map((t) => {
      const v = new Array(this.#dimensions).fill(0);
      for (const w of String(t).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9]+/g) ?? []) {
        v[createHash('sha1').update(w).digest().readUInt32BE(0) % this.#dimensions] += 1;
      }
      const norm = Math.hypot(...v) || 1;
      return v.map((x) => x / norm);
    });
  }
}
