import Anthropic from '@anthropic-ai/sdk';

/**
 * Model provider: Anthropic API. Alternatives with the same interface (Bedrock or Vertex in an EU region)
 * remain an open project decision: only this file would need to change.
 *
 * Provider interface:
 *   stream({ system, messages, tools, model, signal }) -> async iterable of
 *     { type: 'text', text }                         (streaming text)
 *     { type: 'message', content, stopReason }       (complete message, at the end)
 */
export const isThinkingBindingError = (err) =>
  err?.status === 400 && /thinking/i.test(String(err.message)) && /(signature|bound|binding)/i.test(String(err.message));

/** Copy of the messages without reasoning blocks (and without assistant messages that end up empty). */
export function withoutThinking(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role === 'assistant' && Array.isArray(m.content)) {
      const content = m.content.filter((b) => b.type !== 'thinking' && b.type !== 'redacted_thinking');
      if (content.length) out.push({ ...m, content });
    } else {
      out.push(m);
    }
  }
  return out;
}

/**
 * Copy of the messages with a cache point on the last block: the history already sent is reused at a reduced price in the
 * next step (each call resends everything before). With the instructions and tools that makes 2 of the 4 allowed points.
 * It does not touch the original nor mark reasoning blocks or empty text (the API rejects them).
 */
export function withCacheBreakpoint(messages) {
  if (!messages?.length) return messages;
  const last = messages[messages.length - 1];
  const marca = { cache_control: { type: 'ephemeral' } };
  let content;
  if (typeof last.content === 'string') {
    if (!last.content) return messages;
    content = [{ type: 'text', text: last.content, ...marca }];
  } else if (Array.isArray(last.content) && last.content.length) {
    const i = last.content.length - 1;
    const b = last.content[i];
    if (!b || b.type === 'thinking' || b.type === 'redacted_thinking' || (b.type === 'text' && !b.text)) return messages;
    content = [...last.content.slice(0, i), { ...b, ...marca }];
  } else {
    return messages;
  }
  return [...messages.slice(0, -1), { ...last, content }];
}

export class AnthropicModel {
  #client;
  #maxTokens;
  #onUsage;

  constructor({ apiKey, maxTokens = 1024, client, onUsage = null }) {
    this.#onUsage = onUsage;
    this.#client = client ?? new Anthropic({ apiKey });
    this.#maxTokens = maxTokens;
  }

  async *stream({ system, messages, tools, model, signal, uso }) {
    try {
      yield* this.#run({ system, messages, tools, model, signal, uso });
    } catch (err) {
      // The history's reasoning blocks are tied to the prompt they were created with. If it no longer matches (e.g. the
      // day changed in the middle of a conversation), the API rejects them with a 400: it retries once without them instead of failing.
      if (!isThinkingBindingError(err)) throw err;
      yield* this.#run({ system, messages: withoutThinking(messages), tools, model, signal, uso });
    }
  }

  async *#run({ system, messages, tools, model, signal, uso }) {
    const stream = this.#client.messages.stream(
      {
        model,
        max_tokens: this.#maxTokens,
        // The instructions and tools repeat on every call: they are cached.
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        tools,
        messages: withCacheBreakpoint(messages),
      },
      { signal },
    );
    for await (const event of stream) {
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        yield { type: 'text', text: event.delta.text };
      }
    }
    const final = await stream.finalMessage();
    const u = final.usage;
    if (u && this.#onUsage) {
      try {
        this.#onUsage({
          model: final.model ?? model,
          input: u.input_tokens ?? 0,
          output: u.output_tokens ?? 0,
          cacheRead: u.cache_read_input_tokens ?? 0,
          cacheWrite: u.cache_creation_input_tokens ?? 0,
          uso,
        });
      } catch {
        /* the counter must never break a response */
      }
    }
    yield { type: 'message', content: final.content, stopReason: final.stop_reason };
  }
}
