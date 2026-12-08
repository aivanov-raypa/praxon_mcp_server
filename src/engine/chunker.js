/**
 * Cuts streaming text into complete sentences so the app can start speaking right away.
 * Merges very short sentences into the next one and strips markdown formatting that the voice would read badly
 * (the sentence is also given as it was written, so the screen can show its lists and bold text).
 */
const BOUNDARY = /(?:[.!?…]+["')\]]*\s+|\n+\s*)(?=\S)/g;

export function cleanForSpeech(text) {
  return text
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/[*_`#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export class SentenceChunker {
  #buffer = '';
  #onSentence;
  #minLength;

  constructor(onSentence, { minLength = 12 } = {}) {
    this.#onSentence = onSentence;
    this.#minLength = minLength;
  }

  push(text) {
    this.#buffer += text;
    for (;;) {
      BOUNDARY.lastIndex = 0;
      let end = -1;
      for (let m = BOUNDARY.exec(this.#buffer); m; m = BOUNDARY.exec(this.#buffer)) {
        if (cleanForSpeech(this.#buffer.slice(0, m.index + m[0].length)).length >= this.#minLength) {
          end = m.index + m[0].length;
          break;
        }
      }
      if (end < 0) return;
      this.#emit(this.#buffer.slice(0, end));
      this.#buffer = this.#buffer.slice(end);
    }
  }

  /** Emits whatever is left when the message ends. */
  flush() {
    const rest = this.#buffer;
    this.#buffer = '';
    this.#emit(rest);
  }

  #emit(raw) {
    const clean = cleanForSpeech(raw);
    if (clean) this.#onSentence(clean, raw);
  }
}
