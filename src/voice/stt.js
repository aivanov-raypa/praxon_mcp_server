import WebSocket from 'ws';

/**
 * Live transcription with ElevenLabs Scribe (realtime). The app sends 16 kHz PCM audio to the server and the server
 * forwards it to Scribe; the key lives only here. Each "stream" transcribes ONE user utterance: it ends when
 * the first confirmed text arrives (Scribe detects silence with its VAD) or when finish()/close() is called.
 *
 * Transcription provider interface:
 *   open({ onPartial(text), onFinal(text), onError(message), onClose() }) -> { send(pcm: Buffer), finish(), close() }
 *
 * API: wss://api.elevenlabs.io/v1/speech-to-text/realtime (xi-api-key header). Messages: input_audio_chunk
 * {audio_base_64, commit, sample_rate} and, coming back, partial_transcript / committed_transcript {text}.
 * Privacy: the audio of what you say goes out to ElevenLabs while the app is listening.
 */
export const SAMPLE_RATE = 16_000;

const ERROR_TEXT = {
  auth_error: 'La clave de ElevenLabs no es válida.',
  quota_exceeded: 'Se ha agotado la cuota de transcripción de ElevenLabs.',
  rate_limited: 'ElevenLabs está limitando las peticiones.',
  insufficient_audio_activity: null, // prolonged silence: not a failure
};

export class ElevenLabsScribe {
  #cfg;

  constructor({ apiKey, baseUrl = 'wss://api.elevenlabs.io', language = 'es', silenceSecs = 1.2, maxSeconds = 45, WebSocketImpl = WebSocket, onUsage = null }) {
    this.#cfg = { onUsage, apiKey, baseUrl: baseUrl.replace(/\/+$/, ''), language, silenceSecs, maxSeconds, WebSocketImpl };
  }

  open({ onPartial = () => {}, onFinal = () => {}, onError = () => {}, onClose = () => {} }) {
    const { apiKey, baseUrl, language, silenceSecs, maxSeconds, WebSocketImpl, onUsage } = this.#cfg;
    let sentBytes = 0;
    const q = new URLSearchParams({
      model_id: 'scribe_v2_realtime',
      audio_format: `pcm_${SAMPLE_RATE}`,
      language_code: language,
      commit_strategy: 'vad',
      vad_silence_threshold_secs: String(silenceSecs),
    });
    const ws = new WebSocketImpl(`${baseUrl}/v1/speech-to-text/realtime?${q}`, { headers: { 'xi-api-key': apiKey } });
    let opened = false;
    let closed = false;
    let delivered = false;
    const queue = [];

    const chunk = (pcm, commit) =>
      JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: pcm.toString('base64'), commit, sample_rate: SAMPLE_RATE });

    const end = () => {
      if (closed) return;
      closed = true;
      clearTimeout(cap);
      if (sentBytes > 0) {
        try {
          onUsage?.({ seconds: sentBytes / (SAMPLE_RATE * 2) });
        } catch {
          /* the counter must never break dictation */
        }
      }
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      onClose();
    };
    const cap = setTimeout(end, maxSeconds * 1000);
    cap.unref?.();

    ws.on('open', () => {
      opened = true;
      for (const m of queue.splice(0)) ws.send(m);
    });
    ws.on('message', (raw) => {
      let m;
      try {
        m = JSON.parse(raw);
      } catch {
        return;
      }
      const type = m.message_type;
      if (type === 'partial_transcript') {
        if (m.text) onPartial(m.text);
      } else if (type === 'committed_transcript') {
        const text = String(m.text ?? '').trim();
        if (text && !delivered) {
          delivered = true;
          onFinal(text);
          end();
        }
      } else if (type && type !== 'session_started' && (m.error || m.warning)) {
        if (type === 'warning') return;
        const known = ERROR_TEXT[type];
        if (known === null) return;
        console.error('[stt]', type, m.error);
        onError(known ?? 'No he podido transcribir el audio.');
        end();
      }
    });
    ws.on('error', (err) => {
      if (closed) return;
      console.error('[stt]', err.message);
      onError('No he podido conectar con el servicio de transcripción.');
      end();
    });
    ws.on('close', end);

    const push = (m) => (opened ? ws.send(m) : queue.push(m));
    return {
      send(pcm) {
        if (!closed && pcm.length) {
          sentBytes += pcm.length;
          push(chunk(pcm, false));
        }
      },
      /** End of what the user wanted to say (tapped to stop): confirms what has been transcribed so far. */
      finish() {
        if (closed) return;
        push(chunk(Buffer.alloc(SAMPLE_RATE * 0.2 * 2), true)); // 200 ms of silence with commit
        const t = setTimeout(end, 3000); // if no text arrives, it closes
        t.unref?.();
      },
      close: end,
    };
  }
}
