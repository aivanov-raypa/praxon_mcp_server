/**
 * State of Praxon's connections with the systems it works with, for the console's Estado page.
 *
 * Where a cheap, read-only call exists it is made (MyRAYPA, GitHub, the database): the state is then `ok` or `error`. Where a
 * call would spend money or touch someone's data (the model, voice, Google, Salesforce), only the configuration is read and the state
 * says so: `configurado` is NOT a proof that it answers. `simulado` is a fake client (development), `sin_configurar` has no credentials.
 * Errors never carry the raw message (it could include addresses or tokens): that goes to the server log.
 */
const TIMEOUT_MS = 5_000;
const FRESH_MS = 15_000; // what a reading is reused for: several administrators opening the page do not multiply the calls
const MIN_REFRESH_MS = 3_000;

const withTimeout = (work) =>
  Promise.race([
    Promise.resolve().then(work),
    new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), TIMEOUT_MS).unref?.()),
  ]);

const failure = (err) => {
  if (err?.name === 'TimeoutError') return 'No responde: tiempo agotado.';
  if (err?.network) return 'No se puede conectar.'; // nothing answered: the 503 of the client is not a reply
  const status = Number(err?.status ?? err?.statusCode);
  if (status >= 400 && status < 600) return `Responde con un error (${status}).`;
  return 'No se puede conectar.';
};

export function createConnections({ config, db = null, myraypa = null, githubReader = null, alerts = null, now = Date.now }) {
  const fixed = (estado, detalle) => async () => ({ estado, detalle });
  const probe = (work, detalle) => async () => {
    await work();
    return { estado: 'ok', detalle };
  };

  const checks = [
    {
      id: 'myraypa',
      nombre: 'MyRAYPA',
      run: config.MYRAYPA_MODE === 'http' && myraypa ? probe(() => myraypa.listProjects(), 'Consulta de proyectos correcta.') : fixed('simulado', 'Datos de prueba (MYRAYPA_MODE=fake).'),
    },
    {
      id: 'github',
      nombre: 'GitHub',
      run: !githubReader ? fixed('sin_configurar', 'Sin GITHUB_READ_TOKEN: Praxon no consulta código ni agentes.') : typeof githubReader.ping === 'function' ? probe(() => githubReader.ping(), 'API accesible con el token de lectura.') : fixed('simulado', 'Datos de prueba.'),
    },
    {
      id: 'database',
      nombre: 'Base de datos',
      run: db ? probe(() => db.query('select 1'), 'PostgreSQL responde.') : fixed('sin_configurar', 'Sin DATABASE_URL: se usan ficheros locales.'),
    },
    {
      id: 'salesforce',
      nombre: 'Salesforce',
      run: config.SF_TICKET_PUBLIC_KEY ? fixed('configurado', 'Verifica los tickets del LWC; no se prueba para no tocar datos.') : fixed('sin_configurar', 'Sin SF_TICKET_PUBLIC_KEY: el LWC no puede conectar.'),
    },
    {
      id: 'model',
      nombre: 'Modelo de IA',
      run: config.MODEL_PROVIDER === 'anthropic' && config.ANTHROPIC_API_KEY ? fixed('configurado', 'Clave presente; no se prueba para no gastar (npm run check-model lo comprueba).') : config.MODEL_PROVIDER === 'anthropic' ? fixed('sin_configurar', 'Falta ANTHROPIC_API_KEY.') : fixed('simulado', 'Modelo de prueba (MODEL_PROVIDER=scripted).'),
    },
    {
      id: 'voice',
      nombre: 'Voz (ElevenLabs)',
      run: config.ELEVENLABS_API_KEY ? fixed('configurado', 'Clave presente; no se prueba para no gastar.') : fixed('sin_configurar', 'Sin ELEVENLABS_API_KEY: sin dictado ni voz.'),
    },
    {
      id: 'google',
      nombre: 'Google (agenda y correo)',
      run: config.GOOGLE_MODE === 'http' ? fixed('configurado', 'Credenciales presentes; no se prueba para no leer correo.') : config.GOOGLE_MODE === 'fake' ? fixed('simulado', 'Datos de prueba.') : fixed('sin_configurar', 'GOOGLE_MODE=off.'),
    },
    {
      id: 'rag',
      nombre: 'Base de conocimiento (RAG)',
      run: config.RAG_ENABLED ? fixed('configurado', 'Activa (RAG_ENABLED=true).') : fixed('sin_configurar', 'RAG_ENABLED=false.'),
    },
    {
      id: 'alerts',
      nombre: 'Correo de avisos',
      run: alerts?.enabled ? fixed('configurado', `Avisos a ${alerts.recipients} dirección(es).`) : fixed('sin_configurar', 'Sin ALERT_EMAIL_TO: los avisos solo se ven en la campana.'),
    },
  ];

  let cache = null;
  let inflight = null;

  async function read() {
    const items = await Promise.all(
      checks.map(async ({ id, nombre, run }) => {
        const started = now();
        try {
          const r = await withTimeout(run);
          return { id, nombre, estado: r.estado, detalle: r.detalle, ...(r.estado === 'ok' && { ms: now() - started }) };
        } catch (err) {
          console.error('[conexiones]', id, err?.message ?? err);
          return { id, nombre, estado: 'error', detalle: failure(err) };
        }
      }),
    );
    cache = { at: now(), conexiones: items };
    return cache;
  }

  return {
    /** `force`: the person pressed "Comprobar ahora"; even then a reading under 3 s old is reused. */
    async check({ force = false } = {}) {
      const age = cache ? now() - cache.at : Infinity;
      if (cache && age < (force ? MIN_REFRESH_MS : FRESH_MS)) return cache;
      inflight ??= read().finally(() => {
        inflight = null;
      });
      return inflight;
    },
  };
}
