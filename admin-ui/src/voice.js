import workletUrl from './pcm-worklet.js?url';

/**
 * Voice in the browser, with the same server path as the app: the microphone goes out as 16 kHz PCM (stt_start ... stt_stop) and
 * the answers come back as mp3 per sentence (assistant_audio). The real sound level feeds the sphere and the wave.
 * The pieces are independent of React so they can be replaced in tests.
 */
const AudioCtx = () => globalThis.AudioContext ?? globalThis.webkitAudioContext;

export const micSupported = () => Boolean(navigator.mediaDevices?.getUserMedia && AudioCtx() && globalThis.AudioWorkletNode);
export const speechSupported = () => Boolean(globalThis.speechSynthesis && globalThis.SpeechSynthesisUtterance);

/** 0..1 loudness of what an AnalyserNode hears (RMS, with a small gate so room noise leaves the wave still). */
function loudness(analyser, buf) {
  analyser.getByteTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = (buf[i] - 128) / 128;
    sum += v * v;
  }
  const rms = Math.sqrt(sum / buf.length);
  return rms < 0.015 ? 0 : Math.min(1, rms * 5);
}

/** Opens the microphone and calls onAudio(ArrayBuffer of PCM16) every 100 ms. Resolves to { level(), stop() }. */
export async function startMic(onAudio) {
  // Created and resumed before the permission prompt, while the click still counts (Safari keeps it suspended otherwise).
  const ctx = new (AudioCtx())();
  ctx.resume?.().catch(() => {});
  let stream = null;
  const release = () => {
    stream?.getTracks().forEach((t) => t.stop());
    ctx.close?.().catch(() => {});
  };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    await ctx.audioWorklet.addModule(workletUrl);
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'praxon-pcm');
    node.port.onmessage = (e) => onAudio(e.data);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    const mute = ctx.createGain(); // the worklet only runs while connected to the output; muted, so the microphone is never heard back
    mute.gain.value = 0;
    source.connect(analyser);
    source.connect(node);
    node.connect(mute);
    mute.connect(ctx.destination);
    const buf = new Uint8Array(analyser.fftSize);
    return { level: () => loudness(analyser, buf), stop: release };
  } catch (err) {
    release();
    throw err;
  }
}

/** Plays the mp3 clips of the answer in order. enqueue(base64) / stop(); onChange(isPlaying) tells the page when it starts and ends. */
export function createPlayer({ onChange = () => {} } = {}) {
  let ctx = null;
  let analyser = null;
  let buf = null;
  let chain = Promise.resolve();
  let generation = 0;
  let pending = 0;
  const sources = new Set();

  const ensure = () => {
    if (!ctx) {
      ctx = new (AudioCtx())();
      analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      buf = new Uint8Array(analyser.fftSize);
      analyser.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  };
  const decode = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
  const settle = () => {
    pending--;
    if (pending === 0) onChange(false);
  };

  return {
    /** Call from a click: browsers only start sound after the person has interacted with the page. */
    unlock() {
      if (AudioCtx()) ensure();
    },
    enqueue(b64) {
      const mine = generation;
      let c;
      try {
        c = ensure();
      } catch {
        return;
      }
      if (pending++ === 0) onChange(true);
      chain = chain.then(async () => {
        try {
          if (mine !== generation) return;
          const clip = await c.decodeAudioData(decode(b64));
          if (mine !== generation) return;
          await new Promise((resolve) => {
            const s = c.createBufferSource();
            s.buffer = clip;
            s.connect(analyser);
            sources.add(s);
            s.onended = () => {
              sources.delete(s);
              resolve();
            };
            s.start();
          });
        } catch {
          /* a clip that cannot be decoded is skipped: the text is already on screen */
        } finally {
          settle();
        }
      });
    },
    stop() {
      generation++;
      for (const s of sources) {
        try {
          s.stop();
        } catch {
          /* already ended */
        }
      }
    },
    /** Leaving the page: stops the sound and frees the audio context (browsers allow only a few). */
    dispose() {
      this.stop();
      ctx?.close?.().catch(() => {});
      ctx = null;
      analyser = null;
    },
    playing: () => pending > 0,
    level: () => (analyser ? loudness(analyser, buf) : 0),
  };
}

/** The browser's own voice, for when the server has no voice (or it fails): same role as the Android voice in the app. */
export function createSpeech({ onChange = () => {} } = {}) {
  let pending = 0;
  return {
    say(text) {
      if (!speechSupported() || !text) return;
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'es-ES';
      const done = () => {
        pending = Math.max(0, pending - 1);
        if (pending === 0) onChange(false);
      };
      u.onend = done;
      u.onerror = done;
      if (pending++ === 0) onChange(true);
      globalThis.speechSynthesis.speak(u);
    },
    stop() {
      if (!speechSupported()) return;
      pending = 0;
      globalThis.speechSynthesis.cancel();
      onChange(false);
    },
  };
}
