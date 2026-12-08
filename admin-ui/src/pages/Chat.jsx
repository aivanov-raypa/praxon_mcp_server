import { useEffect, useRef, useState } from 'react';
import { ArrowUp, History, Mic, Plus, RotateCcw, Square, Volume2, VolumeX, X } from 'lucide-react';
import { useChatContext } from '../chat-context.jsx';
import { duration } from '../format.js';
import { useStatus } from '../status.jsx';
import { Sphere, Wave } from '../aura.jsx';
import { Blocks, LinkedText, ProposalEditor, RichText } from '../Blocks.jsx';

const SUGGESTIONS = ['¿Qué tengo pendiente hoy?', '¿Qué tickets tengo abiertos?', '¿En qué estado están los agentes?'];
const STATUS = { offline: 'Sin conexión', idle: 'En reposo', wake: 'Te escucho', listening: 'Escuchando', thinking: 'Pensando', speaking: 'Respondiendo', paused: 'Esperando tu confirmación', alert: 'Algo ha fallado' };
const LABEL = { open: 'Conectado', connecting: 'Conectando', closed: 'Sin conexión' };

const day = (iso) => new Date(iso).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });

/** The administrator's saved conversations: pick one to continue it, or delete it. */
function Conversations({ chat }) {
  return (
    <div>
      <button type="button" onClick={chat.reset} className="label mb-3 inline-flex w-full items-center justify-center gap-2 rounded-full border border-line py-2 text-ink transition-colors hover:border-accent">
        <Plus className="size-3.5" aria-hidden />
        Nueva conversación
      </button>
      {chat.items.length === 0 ? (
        <p className="px-1 text-xs text-muted">Aquí aparecerán tus conversaciones para retomarlas.</p>
      ) : (
        <ul className="space-y-1">
          {chat.items.map((c) => (
            <li key={c.sessionId} className={`group flex items-center gap-1 rounded-lg ${c.sessionId === chat.active ? 'bg-accent/10' : 'hover:bg-raised/60'}`}>
              <button type="button" onClick={() => chat.open(c.sessionId)} aria-current={c.sessionId === chat.active ? 'true' : undefined} className="min-w-0 flex-1 px-3 py-2 text-left">
                <span className="block truncate text-sm">{c.title}</span>
                <span className="label !text-[0.625rem]">{day(c.updatedAt)}</span>
              </button>
              <button type="button" onClick={() => chat.remove(c.sessionId)} aria-label={`Borrar la conversación «${c.title}»`} className="mr-2 shrink-0 text-muted opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 hover:text-alert">
                <X className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Praxon's live state, next to the conversation (the same reading as the header). */
function Now({ mode }) {
  const { data } = useStatus();
  const Row = ({ label, value }) => (
    <div className="flex items-baseline justify-between gap-3 border-b border-line/60 py-2 text-sm last:border-0">
      <dt className="label !text-[0.625rem]">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
  return (
    <dl>
      <Row label="Estado" value={STATUS[mode]} />
      <Row label="Praxon" value={data ? (data.pause ? 'En pausa' : 'En marcha') : '–'} />
      <Row label="Herramientas" value={data?.tools ? `${data.tools.total - data.tools.disabled} de ${data.tools.total} activas` : '–'} />
      <Row label="Activo desde hace" value={data ? duration(data.uptimeSeconds) : '–'} />
    </dl>
  );
}

/**
 * Chat with Praxon from the console. No box: the orb of the app is the stage (large when the conversation is empty, small above it
 * afterwards), the answers flow under it and the message field floats at the bottom. Same engine and confirmations as the app.
 */
export default function Chat() {
  const chat = useChatContext();
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(false);
  const [edit, setEdit] = useState(null); // corrections to the proposal waiting for confirmation (see ProposalEditor)
  const end = useRef(null);
  const { stopVoice, activate } = chat;
  useEffect(() => activate(), [activate]);
  const proposalId = chat.pending?.actionId;
  useEffect(() => setEdit(null), [proposalId]);
  useEffect(() => () => stopVoice(), [stopVoice]); // leaving the page closes the microphone and silences Praxon
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end', behavior: 'smooth' });
  }, [chat.messages, chat.pending, chat.busy]);

  const submit = (e) => {
    e?.preventDefault();
    if (chat.say(text)) setText('');
  };
  const empty = chat.messages.length === 0 && !chat.pending;
  const mode = chat.mode === 'idle' && focused && text ? 'wake' : chat.mode; // the page adds one nuance: you are typing
  const ready = chat.state === 'open';

  const sphereLabel = `Praxon: ${LABEL[chat.state].toLowerCase()}`;
  return (
    <div className="relative h-[calc(100dvh-8.5rem)] w-full">
      {/* The sphere is the backdrop: full strength while the conversation is empty, dimmed behind the text afterwards. */}
      <div className="pointer-events-none absolute inset-0 grid place-items-start justify-center overflow-hidden">
        <div className={`flex aspect-square h-[78%] max-h-[56rem] max-w-full flex-col items-center justify-center transition-opacity duration-1000 ${empty ? 'opacity-60' : 'opacity-20'}`}>
          <Sphere mode={mode} className="size-full" label={sphereLabel} level={chat.level} />
        </div>
      </div>
      <Wave mode={mode} className="pointer-events-none absolute inset-x-0 -bottom-10 h-28 w-full" level={chat.level} />

      <div className="relative z-10 grid h-full xl:grid-cols-[minmax(13rem,19rem)_minmax(0,1fr)_minmax(13rem,19rem)] xl:gap-8 2xl:gap-12">
      <aside className="hidden min-h-0 overflow-y-auto xl:block" aria-label="Conversaciones guardadas">
        <p className="label mb-3">Conversaciones</p>
        <Conversations chat={chat} />
      </aside>
      <section className="relative mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col pb-12 2xl:max-w-4xl">
      <div className="flex shrink-0 items-center justify-between pb-2">
        <h1 className="sr-only">Asistente</h1>
        <p className={`label flex items-center gap-2 ${ready ? 'text-ok' : chat.state === 'connecting' ? 'text-muted' : 'text-alert'}`} role="status">
          <span aria-hidden>●</span>
          {LABEL[chat.state]}
          {chat.handsFree && <span className="text-accent">· Conversación continua</span>}
        </p>
        <details className="relative xl:hidden">
          <summary className="label inline-flex cursor-pointer list-none items-center gap-2 text-muted transition-colors hover:text-ink">
            <History className="size-3.5" aria-hidden />
            Conversaciones
          </summary>
          <div className="absolute right-0 z-20 mt-2 max-h-96 w-72 overflow-y-auto rounded-2xl border border-line bg-panel p-3 shadow-xl">
            <Conversations chat={chat} />
          </div>
        </details>
        {!empty && (
          <button type="button" onClick={chat.reset} className="label hidden items-center gap-2 text-muted transition-colors hover:text-ink xl:inline-flex">
            <RotateCcw className="size-3.5" aria-hidden />
            Nueva conversación
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="log" aria-live="polite" aria-label="Conversación">
        {empty ? (
          <div className="animate-rise flex min-h-full flex-col justify-end pb-6 text-center">
            <p className="font-display text-2xl font-light tracking-wide">¿En qué te ayudo?</p>
            <p className="label mt-3 text-ink">{STATUS[mode]}</p>
            <p className="mt-2 text-sm text-muted">Pruébame como lo haría un agente. Lo que cambie algo te lo pido confirmar aquí.</p>
            <div className="mt-6 flex flex-wrap justify-center gap-2">
              {SUGGESTIONS.map((s) => (
                <button key={s} type="button" disabled={!ready} onClick={() => chat.say(s)} className="rounded-full border border-line px-4 py-2 text-sm text-muted transition-colors hover:border-accent hover:text-ink disabled:opacity-40">
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-2.5 pt-1 pb-4">
            {chat.messages.map((m) =>
              m.role === 'card' ? (
                <div key={m.id} className="hud animate-rise max-w-md p-3">
                  <p className="label mb-2">{m.titulo}</p>
                  <dl className="space-y-1 text-sm">
                    {m.filas.map((f, i) => (
                      <div key={i} className="flex justify-between gap-4">
                        <dt className="text-muted">{f.etiqueta}</dt>
                        <dd>{f.valor}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ) : m.role === 'blocks' ? (
                <Blocks key={m.id} blocks={m.blocks} />
              ) : m.role === 'user' ? (
                <div key={m.id} className="animate-rise flex justify-end">
                  <p className="max-w-[85%] rounded-2xl rounded-br-md bg-raised px-3.5 py-1.5 text-sm leading-snug whitespace-pre-wrap">{m.text}</p>
                </div>
              ) : (
                <p key={m.id} className={`animate-rise max-w-[85%] rounded-r-xl border-l-2 py-1.5 pr-3.5 pl-3 text-sm leading-snug ${m.role === 'error' ? 'border-alert bg-alert/10 text-alert' : 'border-warn/80 bg-gradient-to-r from-warn/20 to-ink/[0.07]'}`}>
                  {m.role === 'assistant' ? <RichText text={m.text} links={chat.links} /> : <LinkedText text={m.text} links={m.links} />}
                </p>
              ),
            )}
            {chat.pending && (
              <div className={`animate-rise rounded-r-xl border-l-2 border-warn bg-gradient-to-r from-warn/20 to-ink/[0.07] py-1.5 pr-3.5 pl-3 text-sm leading-snug ${chat.pending.block ? 'max-w-xl' : 'max-w-[85%]'}`} role="alertdialog" aria-label="Confirmación pendiente">
                <p className="whitespace-pre-wrap">{chat.pending.summary}</p>
                {chat.pending.block && (
                  <div className="mt-2">
                    <ProposalEditor key={chat.pending.actionId} block={chat.pending.block} editable={chat.pending.editable} onChange={setEdit} />
                  </div>
                )}
                {chat.pending.items && (
                  <ul className="mt-2 list-disc pl-5 text-muted">
                    {chat.pending.items.map((it, i) => (
                      <li key={i}>{typeof it === 'string' ? it : (it.summary ?? JSON.stringify(it))}</li>
                    ))}
                  </ul>
                )}
                <div className="mt-2.5 flex gap-2">
                  <button type="button" onClick={() => chat.confirm(true, edit)} className="rounded-full bg-accent px-4 py-1 text-sm font-medium text-deep hover:bg-accent/85">Confirmar</button>
                  <button type="button" onClick={() => chat.confirm(false)} className="rounded-full border border-line px-4 py-1 text-sm hover:border-accent">Rechazar</button>
                </div>
              </div>
            )}
            {chat.busy && <p className="label animate-pulse text-muted">Praxon está trabajando…</p>}
          </div>
        )}
        <div ref={end} />
      </div>

      {chat.state === 'closed' && (
        <p className="shrink-0 pb-2 text-center text-sm text-alert" role="alert">
          {chat.error || 'La conversación se ha cerrado.'}{' '}
          <button type="button" className="underline" onClick={chat.reconnect}>Volver a conectar</button>
        </p>
      )}

      <form onSubmit={submit} className="shrink-0">
        <div className="flex items-end gap-2 rounded-3xl border border-line bg-panel/80 p-1.5 pl-4 shadow-[0_0_40px_rgb(0_0_0/0.4)] backdrop-blur transition-colors focus-within:border-accent/60">
          <label htmlFor="chat-text" className="sr-only">Mensaje para Praxon</label>
          <textarea
            id="chat-text"
            rows={1}
            maxLength={2000}
            value={text}
            disabled={!ready}
            onChange={(e) => {
              setText(e.target.value);
              e.target.style.height = 'auto';
              e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
            }}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) submit(e);
            }}
            placeholder={chat.listening ? chat.heard || 'Te escucho…' : chat.handsFree ? 'Conversación continua: habla cuando quieras' : 'Escribe a Praxon…'}
            className="max-h-40 min-h-9 flex-1 resize-none bg-transparent py-2 text-[0.9375rem] outline-none placeholder:text-muted/60"
          />
          <button
            type="button"
            onClick={() => chat.setSpeak(!chat.speak)}
            aria-pressed={chat.speak}
            aria-label="Respuestas en voz alta"
            title={chat.speak ? 'Praxon responde en voz alta. Pulsa para solo escribir.' : 'Pulsa para oír las respuestas.'}
            className={`grid size-10 shrink-0 place-items-center rounded-full border transition-colors ${chat.speak ? 'border-accent/60 text-accent' : 'border-line text-muted hover:text-ink'}`}
          >
            {chat.speak ? <Volume2 className="size-5" aria-hidden /> : <VolumeX className="size-5" aria-hidden />}
          </button>
          {chat.canTalk && (
            <button
              type="button"
              onClick={chat.listen}
              onDoubleClick={chat.startHandsFree}
              disabled={!ready || Boolean(chat.pending)}
              aria-pressed={chat.listening || chat.handsFree}
              aria-label={chat.handsFree ? 'Salir de la conversación continua' : chat.listening ? 'Terminar de hablar' : 'Hablar'}
              title={chat.handsFree ? 'Conversación continua: pulsa para salir' : chat.listening ? 'Pulsa cuando termines de hablar' : 'Habla con Praxon. Doble clic: conversación continua.'}
              className={`grid size-10 shrink-0 place-items-center rounded-full border transition-colors disabled:opacity-30 ${chat.listening ? 'animate-pulse border-accent bg-accent text-deep' : chat.handsFree ? 'border-accent bg-accent/15 text-accent' : 'border-line text-muted hover:border-accent hover:text-ink'}`}
            >
              <Mic className="size-5" aria-hidden />
            </button>
          )}
          {chat.busy || chat.pending ? (
            <button type="button" onClick={chat.cancel} aria-label="Detener" className="grid size-10 shrink-0 place-items-center rounded-full bg-warn text-deep hover:bg-warn/85">
              <Square className="size-4 fill-current" aria-hidden />
            </button>
          ) : (
            <button type="submit" aria-label="Enviar" disabled={!ready || !text.trim()} className="grid size-10 shrink-0 place-items-center rounded-full bg-accent text-deep transition-opacity hover:bg-accent/85 disabled:opacity-30">
              <ArrowUp className="size-5" aria-hidden />
            </button>
          )}
        </div>
      </form>
      </section>
      <aside className="hidden min-h-0 xl:block" aria-label="Estado de Praxon">
        <div className="hud p-4">
          <p className="label mb-2">Praxon ahora</p>
          <Now mode={mode} />
        </div>
      </aside>
      </div>
    </div>
  );
}
