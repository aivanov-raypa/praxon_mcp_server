import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from './api.js';
import { safeHref, splitAnchors } from './Blocks.jsx';

const anchorsOf = (blocks) => blocks.filter((b) => b?.tipo === 'registro' && b.ancla && b.enlace);
import { createPlayer, createSpeech, micSupported, startMic } from './voice.js';

const VOICE_KEY = 'praxon.voz';
const readVoice = () => {
  try {
    return localStorage.getItem(VOICE_KEY) === '1';
  } catch {
    return false;
  }
};
const FINISH_MS = 6000; // after telling the server we are done talking, how long to wait for the text before giving up

/**
 * The assistant's WebSocket from the console. The console asks for a one-time ticket (session cookie + CSRF) and sends it as the
 * second subprotocol: it is never put in the URL. A conversation lives in this hook: it is lost when the page is left, as in a
 * new session of the app.
 */
const newId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`).replace(/[^a-zA-Z0-9-]/g, '').padEnd(8, '0');

export function useChat() {
  const [state, setState] = useState('connecting'); // connecting | open | closed
  const [error, setError] = useState('');
  const registry = useRef([]); // record links of this conversation: an anchor repeated in a later answer is linked again
  const [links, setLinks] = useState([]);
  const waiting = useRef([]); // registro blocks with anchor of the turn in progress, decided when the answer is complete
  const [messages, setMessages] = useState([]); // {id, role: 'user'|'assistant', text} | {id, role: 'card', titulo, filas}
  const [pending, setPending] = useState(null); // confirm_request waiting for an answer
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState([]); // saved conversations of this administrator, most recent first
  const [active, setActive] = useState(null);
  const [caps, setCaps] = useState({ stt: false, voice: false }); // what the server can do: dictation, voice for the answers
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState(''); // what the server has understood so far while you talk
  const [speak, setSpeakState] = useState(readVoice); // answers out loud on/off
  const [talking, setTalking] = useState(false);
  const [wanted, setWanted] = useState(false); // the console connects the chat the first time the assistant page opens, not at sign-in
  const [handsFree, setHandsFree] = useState(false); // continuous conversation: the microphone reopens by itself after each answer
  const socket = useRef(null);
  const mic = useRef(null);
  const listeningRef = useRef(false);
  const micGen = useRef(0); // identifies each attempt to open the microphone: a late answer from an older one must not take over
  const turn = useRef(false); // an answer is expected: audio that arrives after cancel / new conversation is not spoken
  const busyRef = useRef(false);
  const away = useRef(false); // the assistant page is not open: nothing that was started there may be spoken
  const wantedRef = useRef(false);
  const stateRef = useRef('connecting');
  const handsFreeRef = useRef(false);
  const quiet = useRef(0); // listening rounds in a row where nothing was understood
  const finishTimer = useRef(null);
  const speakRef = useRef(speak);
  const capsRef = useRef(caps);
  const playing = useRef({ clips: false, browser: false });
  const player = useRef(null);
  const speech = useRef(null);
  const sayRef = useRef(() => false);
  if (!player.current) {
    const flag = (key) => (on) => {
      playing.current[key] = on;
      setTalking(playing.current.clips || playing.current.browser);
    };
    player.current = createPlayer({ onChange: flag('clips') });
    speech.current = createSpeech({ onChange: flag('browser') });
  }
  const silence = () => {
    player.current.stop();
    speech.current.stop();
  };
  const stopMic = useCallback(() => {
    clearTimeout(finishTimer.current);
    micGen.current++;
    mic.current?.stop();
    mic.current = null;
    listeningRef.current = false;
    setListening(false);
    setHeard('');
  }, []);
  const endHandsFree = useCallback((note) => {
    handsFreeRef.current = false;
    setHandsFree(false);
    if (note) setMessages((list) => [...list, { id: `m${Date.now()}`, role: 'error', text: note }]);
  }, []);
  const noteSilence = useCallback(() => {
    if (handsFreeRef.current && ++quiet.current >= 2) endHandsFree('No te he oído, así que dejo de escuchar. Haz doble clic en el micrófono para seguir hablando.');
  }, [endHandsFree]);
  const session = useRef(newId());
  const switchTo = (id) => {
    session.current = id;
    setActive(id);
  };
  const alive = useRef(true);
  const asked = useRef(null); // the proposal last confirmed with corrections, until the server answers
  const counter = useRef(0);
  const nextId = () => `m${++counter.current}`;

  const loadList = useRef(() => {});
  const onMessage = useCallback((msg) => {
    switch (msg.type) {
      case 'assistant_chunk':
      case 'assistant_audio':
        setMessages((list) => {
          const last = list.at(-1);
          // With `markdown` the sentence comes as written (its own spaces and line breaks); without it, the clean text is joined with a space.
          const piece = typeof msg.markdown === 'string' ? msg.markdown : msg.text;
          if (last?.role === 'assistant' && last.open) return [...list.slice(0, -1), { ...last, text: last.text + (typeof msg.markdown !== 'string' && /[.!?:;»)]$/.test(last.text) && !/^\s/.test(msg.text) ? ' ' : '') + piece }];
          return [...list, { id: nextId(), role: 'assistant', text: piece, open: true }];
        });
        // With server voice a sentence arrives as audio; a plain chunk while speaking is on means no server voice (or it failed): the browser reads it.
        if (speakRef.current && turn.current) {
          if (msg.type === 'assistant_audio' && msg.data) player.current.enqueue(msg.data);
          else if (msg.type === 'assistant_chunk') speech.current.say(msg.text);
        }
        break;
      case 'assistant_done':
        turn.current = false;
        setBusy(false);
        loadList.current();
        {
          // The anchors of this turn are resolved against the complete answer (blocks may arrive before or after its text).
          const held = waiting.current;
          waiting.current = [];
          setMessages((list) => {
            const closed = list.map((m) => (m.open ? { ...m, open: false } : m));
            if (!held.length) return closed;
            const at = closed.findLastIndex((m) => m.role === 'assistant');
            const { links: found, rest } = splitAnchors(held, closed[at]?.text);
            if (found.length) {
              registry.current = [...registry.current, ...found];
              setLinks(registry.current);
            }
            return rest.length ? [...closed, { id: nextId(), role: 'blocks', blocks: rest }] : closed;
          });
        }
        break;
      case 'confirm_request':
        setPending({ actionId: msg.actionId, summary: msg.summary, items: msg.items ?? null, block: msg.block ?? null, editable: Boolean(msg.editable) });
        setBusy(false);
        if (speakRef.current && turn.current) {
          if (msg.audio?.data) player.current.enqueue(msg.audio.data);
          else speech.current.say(`${msg.summary}. ¿Confirmas?`);
        }
        break;
      case 'capabilities':
        capsRef.current = { stt: Boolean(msg.stt), voice: Boolean(msg.voice) };
        setCaps(capsRef.current);
        break;
      case 'stt_partial':
        setHeard(msg.text ?? '');
        break;
      case 'stt_final':
        stopMic();
        if (away.current) break; // text that was still being transcribed when the page was left is dropped, not sent from another page
        if (!msg.text?.trim()) noteSilence();
        else quiet.current = 0;
        if (msg.text?.trim() && !sayRef.current(msg.text)) setMessages((list) => [...list, { id: nextId(), role: 'error', text: `No he podido enviar lo que has dicho («${msg.text.trim()}») porque Praxon estaba ocupado. Pulsa Detener y vuelve a intentarlo.` }]);
        break;
      case 'stt_ended': {
        const was = listeningRef.current; // ended on its own (silence, time limit) and not right after a final text
        stopMic();
        if (was) noteSilence();
        break;
      }
      case 'stt_error':
        stopMic();
        endHandsFree();
        setMessages((list) => [...list, { id: nextId(), role: 'error', text: msg.message || 'No he podido transcribir el audio.' }]);
        break;
      case 'blocks':
        if (Array.isArray(msg.blocks) && msg.blocks.length) {
          const anchored = anchorsOf(msg.blocks);
          const plain = msg.blocks.filter((b) => !anchored.includes(b));
          if (anchored.length) {
            if (turn.current) waiting.current = [...waiting.current, ...anchored];
            else plain.push(...anchored); // outside a turn there is no answer to anchor to: cards
          }
          if (plain.length) setMessages((list) => [...list, { id: nextId(), role: 'blocks', blocks: plain }]);
        }
        break;
      case 'card':
        setMessages((list) => [...list, { id: nextId(), role: 'card', titulo: msg.titulo, filas: msg.filas ?? [] }]);
        break;
      case 'error':
        setBusy(false);
        // The server refused the corrections but kept the proposal: it comes back so it can be fixed or confirmed as it was.
        if (msg.code === 'edicion_rechazada' && asked.current) setPending(asked.current);
        asked.current = null;
        setMessages((list) => [...list, { id: nextId(), role: 'error', text: msg.message }]);
        break;
      default:
        break; // reminders and the like: not used in the console
    }
  }, [stopMic, noteSilence, endHandsFree]);

  const attempt = useRef(0);
  const connect = useCallback(async () => {
    const mine = ++attempt.current; // a newer attempt (StrictMode, reconnect) makes the older one give up before opening a socket
    socket.current?.close();
    setState('connecting');
    setError('');
    try {
      const { data } = await api.post('/ws-ticket', {});
      if (!alive.current || mine !== attempt.current) return;
      const url = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`;
      const ws = new WebSocket(url, ['praxon.v1', data.ticket]);
      socket.current = ws;
      ws.onopen = () => alive.current && setState('open');
      ws.onmessage = (e) => {
        try {
          onMessage(JSON.parse(e.data));
        } catch {
          /* a binary or malformed message is ignored */
        }
      };
      ws.onclose = () => {
        const current = socket.current === ws || socket.current === null; // a replaced socket closing late must not cut the new one's mic or turn
        if (socket.current === ws) socket.current = null;
        if (current) {
          endHandsFree();
          stopMic();
          silence();
          turn.current = false;
        }
        if (alive.current && mine === attempt.current) {
          setState('closed');
          setBusy(false);
        }
      };
      ws.onerror = () => alive.current && mine === attempt.current && setError('No se ha podido abrir la conversación. Puede que haya demasiadas pestañas abiertas o que el proxy no permita WebSocket en /ws.');
    } catch (err) {
      if (alive.current) {
        setState('closed');
        setError(errorMessage(err));
      }
    }
  }, [onMessage, stopMic, endHandsFree]);

  useEffect(() => {
    alive.current = true;
    if (wanted) connect();
    return () => {
      alive.current = false;
      attempt.current++;
      socket.current?.close();
      handsFreeRef.current = false;
      micGen.current++;
      clearTimeout(finishTimer.current);
      listeningRef.current = false;
      mic.current?.stop();
      mic.current = null;
      player.current.dispose();
      speech.current.stop();
    };
  }, [connect, wanted]);

  const list = useCallback(async () => {
    try {
      const { data } = await api.get('/conversations');
      if (alive.current) setItems(data.items);
      return data.items;
    } catch {
      return []; // without history (501) or a hiccup: the chat still works, it just is not listed
    }
  }, []);
  loadList.current = list;

  const send = useCallback((payload) => {
    if (socket.current?.readyState !== WebSocket.OPEN) return false;
    socket.current.send(JSON.stringify({ sessionId: session.current, ...payload }));
    return true;
  }, []);

  const open = useCallback(async (id) => {
    endHandsFree();
    if (busyRef.current) send({ type: 'cancel' }); // the old turn must not keep streaming (or speaking) into the other conversation
    turn.current = false;
    try {
      const { data } = await api.get('/conversations/open', { params: { sessionId: id } });
      if (!alive.current) return;
      silence();
      switchTo(id);
      registry.current = data.messages.flatMap((m) => (Array.isArray(m.links) ? m.links.filter((l) => safeHref(l?.url)) : []));
      setLinks(registry.current);
      setMessages(data.messages.map(({ links: _links, ...m }) => ({ ...m, id: nextId() })));
      setPending(null);
      setBusy(false);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [send, endHandsFree]);

  // Coming back to the page (or reloading) picks up the latest conversation instead of an empty one.
  useEffect(() => {
    if (wanted) list().then((all) => all[0] && alive.current && open(all[0].sessionId));
  }, [list, open, wanted]);

  const remove = useCallback(async (id) => {
    try {
      await api.post('/conversations/delete', { sessionId: id });
      if (id === session.current) {
        switchTo(newId());
        registry.current = [];
        setLinks([]);
        setMessages([]);
        setPending(null);
        setBusy(false);
      }
      list();
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [list]);

  const say = useCallback(
    (text) => {
      const clean = text.trim();
      if (!clean || busy || pending) return false;
      player.current.unlock();
      if (!send({ type: 'user_text', text: clean, ...(speakRef.current && capsRef.current.voice && { audio: 'mp3' }) })) return false;
      turn.current = true;
      setMessages((list) => [...list, { id: nextId(), role: 'user', text: clean }]);
      setBusy(true);
      return true;
    },
    [busy, pending, send],
  );
  const confirm = useCallback(
    (accepted, edicion = null) => {
      const changes = accepted && edicion && Object.keys(edicion).length ? edicion : null;
      if (!pending || !send({ type: 'confirm', actionId: pending.actionId, accepted, ...(changes && { edicion: changes }) })) return;
      asked.current = changes ? pending : null;
      turn.current = true;
      setPending(null);
      setBusy(true);
    },
    [pending, send],
  );
  const cancel = useCallback(() => {
    endHandsFree();
    turn.current = false;
    silence();
    send({ type: 'cancel' });
    setPending(null);
    setBusy(false);
  }, [send, endHandsFree]);
  const reset = useCallback(() => {
    endHandsFree();
    if (busyRef.current) send({ type: 'cancel' });
    turn.current = false;
    silence();
    switchTo(newId());
    registry.current = [];
    setLinks([]);
    setMessages([]);
    setPending(null);
    setBusy(false);
  }, [send, endHandsFree]);

  sayRef.current = say;
  stateRef.current = state;
  busyRef.current = busy;
  speakRef.current = speak;

  const setSpeak = useCallback((on, { persist = true } = {}) => {
    speakRef.current = on;
    setSpeakState(on);
    try {
      if (persist) localStorage.setItem(VOICE_KEY, on ? '1' : '0');
    } catch {
      /* without storage the choice only lasts while the page is open */
    }
    if (on) player.current.unlock();
    else silence();
  }, []);

  /** Talk: first press opens the microphone, the next one says "that's all" (the server also notices the silence by itself). */
  const listen = useCallback(async (how) => {
    // `how === 'auto'` is the continuous conversation reopening the microphone; anything else is a person's press (onClick passes the event).
    if (handsFreeRef.current && how !== 'auto') {
      // A press during the continuous conversation leaves it.
      endHandsFree();
      if (listeningRef.current) {
        send({ type: 'stt_cancel' });
        stopMic();
      }
      return;
    }
    if (listeningRef.current) {
      send({ type: 'stt_stop' });
      clearTimeout(finishTimer.current);
      finishTimer.current = setTimeout(() => {
        send({ type: 'stt_cancel' });
        stopMic();
      }, FINISH_MS);
      return;
    }
    if (!capsRef.current.stt || pending) return;
    player.current.unlock();
    silence();
    if (busy) cancel();
    if (!send({ type: 'stt_start' })) return;
    if (how !== 'auto') setSpeak(true, { persist: false }); // spoken to, answered out loud, as in the app (this time only); the speaker button sets it for good
    const gen = ++micGen.current;
    listeningRef.current = true;
    setListening(true);
    setHeard('');
    try {
      const opened = await startMic((pcm) => {
        if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(pcm);
      });
      if (gen !== micGen.current || !listeningRef.current) opened.stop(); // ended or replaced while the browser asked for permission
      else mic.current = opened;
    } catch {
      if (gen !== micGen.current) return;
      endHandsFree();
      send({ type: 'stt_cancel' });
      stopMic();
      setMessages((list) => [...list, { id: nextId(), role: 'error', text: 'No he podido abrir el micrófono. Revisa el permiso del navegador para esta página.' }]);
    }
  }, [busy, pending, send, cancel, setSpeak, stopMic, endHandsFree]);

  /** Double click on the microphone: talk without pressing each time. It listens, Praxon answers, and it listens again until you press once or say nothing twice. */
  const startHandsFree = useCallback(() => {
    if (!capsRef.current.stt || pending) return;
    if (listeningRef.current) {
      send({ type: 'stt_cancel' });
      stopMic();
    }
    quiet.current = 0;
    handsFreeRef.current = true;
    setHandsFree(true);
  }, [pending, send, stopMic]);

  useEffect(() => {
    if (!handsFree || state !== 'open' || busy || pending || listening || talking) return undefined;
    const timer = setTimeout(() => listen('auto'), 500); // a beat after the answer ends, so it does not hear the tail of its own voice
    return () => clearTimeout(timer);
  }, [handsFree, state, busy, pending, listening, talking, listen]);

  /** Real loudness for the sphere and the wave: the microphone while you talk, the audio while Praxon answers; null = nothing real to show. */
  const level = useCallback(() => (listeningRef.current ? (mic.current?.level() ?? 0) : player.current.playing() ? player.current.level() : null), []);

  /** Leaving the page: the microphone closes, the continuous conversation ends and Praxon stops talking. A text answer in progress carries on. */
  const stopVoice = useCallback(() => {
    away.current = true;
    turn.current = false; // a text answer in progress keeps arriving on screen, but it is no longer read aloud
    endHandsFree();
    if (listeningRef.current) {
      send({ type: 'stt_cancel' });
      stopMic();
    }
    silence();
  }, [endHandsFree, send, stopMic]);

  /** The assistant page opened: connects the first time, and reconnects if the socket dropped while it was elsewhere. */
  const activate = useCallback(() => {
    away.current = false;
    if (wantedRef.current && stateRef.current === 'closed') connect();
    wantedRef.current = true;
    setWanted(true);
  }, [connect]);

  const canTalk = caps.stt && micSupported();
  const last = messages.at(-1);
  // The state the spheres show: the same reading everywhere (assistant page and side menu).
  const mode = !wanted ? 'idle' : state !== 'open' ? 'offline' : listening ? 'listening' : talking ? 'speaking' : pending ? 'paused' : busy && last?.role === 'assistant' ? 'speaking' : busy ? 'thinking' : last?.role === 'error' ? 'alert' : 'idle';
  return { state, error, messages, links, pending, busy, items, active, open, remove, say, confirm, cancel, reset, reconnect: connect, caps, canTalk, handsFree, startHandsFree, listening, heard, speak, setSpeak, talking, listen, level, mode, stopVoice, activate };
}
