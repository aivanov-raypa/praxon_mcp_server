import { z } from 'zod';
import { defineTool } from '../../tools/registry.js';
import { recorta } from '../myraypa/tools/shared.js';

const trimestre = z
  .string()
  .regex(/^\d{4}-Q[1-4]$/, 'Usa el formato AAAA-Qn, por ejemplo 2027-Q1')
  .optional()
  .describe('Trimestre en formato AAAA-Qn (por ejemplo 2027-Q1). Si no se indica, el trimestre en curso.');

const PREVISION = { en_camino: 'on_track', en_riesgo: 'at_risk', no_se_alcanzara: 'off_track' };
const PREVISION_TEXTO = { en_camino: 'va en camino', en_riesgo: 'en riesgo', no_se_alcanzara: 'no se alcanzará' };

/** Mes en curso (AAAA-MM) en la hora de Madrid. */
export const mesActual = (now = new Date()) => {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit' }).formatToParts(now);
  return `${p.find((x) => x.type === 'year').value}-${p.find((x) => x.type === 'month').value}`;
};

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const mesTexto = (m) => `${MESES[Number(m.slice(5)) - 1]} de ${m.slice(0, 4)}`;
const cifra = (v, unit) => `${String(v).replace('.', ',')}${unit ? (unit === '%' ? ' %' : ` ${unit}`) : ''}`;

/** Localiza el KR dentro del objetivo: así el texto de la confirmación describe exactamente lo que se va a modificar. */
async function resolver(client, objetivoId, krId) {
  const obj = await client.okrObjective(objetivoId);
  const kr = (obj.krs ?? []).find((k) => k.id === krId);
  if (!kr) throw new Error('Ese KR no pertenece a ese objetivo. Abre el detalle del objetivo para ver sus KR y usa el id de uno de ellos.');
  if (obj.status !== 'aprobado') throw new Error('El objetivo todavía no está aprobado, así que no admite seguimiento. No se ha hecho nada.');
  return { obj, kr };
}

const ids = {
  objetivoId: z.string().min(1).describe('Identificador del objetivo (campo id de mis_objetivos)'),
  krId: z.string().min(1).describe('Identificador del KR dentro de ese objetivo (campo id de cada KR en detalle_objetivo)'),
};

/**
 * OKR (objetivos trimestrales).
 *  - Lectura: ninguna confirmación.
 *  - Escritura (check-in y hito): siempre con confirmación explícita, solo sobre los objetivos que MyRAYPA permite a esa persona,
 *    y queda anotado como hecho por el asistente de voz. La gestión (crear, aprobar, cerrar…) está en tools-gestion.js.
 *
 * MyRAYPA aplica los permisos del módulo con el usuario que habla:
 * cada persona solo ve sus objetivos (como responsable o colaborador), nunca los de otras.
 */
export function okrTools(client) {
  const connector = 'okr';
  return [
    defineTool({
      connector,
      name: 'mis_objetivos',
      risk: 'read',
      description:
        'Lista los objetivos trimestrales (OKR) del usuario, como responsable o colaborador, con su estado (pendiente de aprobación o aprobado), el cumplimiento y la salud (verde, ámbar o rojo) del objetivo y de cada resultado clave (KR), con su valor actual y su meta. Úsala para "cómo van mis OKR", "qué objetivos tengo" o "cómo voy este trimestre". Devuelve también la media de cumplimiento. Para ver los check-ins mensuales de un objetivo concreto usa detalle_objetivo.',
      input: z.object({ trimestre }),
      execute: async ({ trimestre: quarter }) => client.okrObjectives({ quarter }),
    }),
    defineTool({
      connector,
      name: 'detalle_objetivo',
      risk: 'read',
      description:
        'Devuelve el detalle de un objetivo: descripción, KR con su serie mensual (valor, comentario y próxima acción de cada check-in), quién lo aprueba y quién ya lo ha aprobado, el objetivo superior, los objetivos derivados, las ediciones de trimestres anteriores y los últimos movimientos. Ábrelo antes de hablar de un objetivo concreto. El id sale de mis_objetivos.',
      input: z.object({ objetivoId: z.string().min(1).describe('Identificador del objetivo (campo id de mis_objetivos)') }),
      execute: async ({ objetivoId }) => client.okrObjective(objetivoId),
    }),
    defineTool({
      connector,
      name: 'estado_planificacion',
      risk: 'read',
      description:
        'Dice si la planificación de un trimestre está abierta (se pueden crear y editar objetivos), hasta qué fecha dura la ventana de planificación, los límites de objetivos y KR por persona y cuántos objetivos tiene el usuario en cada estado. Úsala para "puedo todavía crear objetivos" o "hasta cuándo puedo planificar".',
      input: z.object({ trimestre }),
      execute: async ({ trimestre: quarter }) => client.okrPlanning({ quarter }),
    }),
    defineTool({
      connector,
      name: 'resultados_cierre',
      risk: 'read',
      description:
        'Resultados de los trimestres ya cerrados del usuario: por objetivo, el cumplimiento final y, por KR, la meta y el valor con que cerró. Úsala para "cómo me fue el trimestre pasado" o la evolución entre trimestres. Los marcados como provisionales tenían KR sin dato al cerrar.',
      input: z.object({ limite: z.number().int().min(1).max(12).default(4).describe('Cuántos objetivos cerrados devolver, los más recientes primero') }),
      execute: async ({ limite }) => client.okrClosed({ limit: limite }),
    }),
    defineTool({
      connector,
      name: 'directorio_okr',
      risk: 'read',
      description:
        'Busca personas de la organización por nombre, correo, cargo o departamento y devuelve su id, su responsable y cuántas personas tienen a su cargo. Úsala SIEMPRE para convertir un nombre ("Marta") en el id que piden las demás herramientas (objetivos_persona, evolucion_okr, equipo_okr, crear/asignar objetivos). Si hay varias coincidencias, pregunta cuál.',
      input: z.object({ texto: z.string().max(80).optional().describe('Parte del nombre, correo, cargo o departamento. Vacío = todas las personas visibles.') }),
      execute: async ({ texto }) => client.okrDirectory({ q: texto }),
    }),
    defineTool({
      connector,
      name: 'equipo_okr',
      risk: 'read',
      description:
        'Estado de los OKR del equipo (las personas que reportan directamente al usuario, o a otra persona de su rama si se indica personaId): por miembro, objetivos por estado, cumplimiento, salud, KR sin actualizar y si su planificación está pendiente de aprobar. Úsala para "cómo va mi equipo", "quién no tiene objetivos" o "qué está pendiente en mi equipo".',
      input: z.object({ trimestre, personaId: z.string().min(1).optional().describe('Id de la persona cuyo equipo se quiere ver (de directorio_okr). Por defecto, el propio usuario.') }),
      execute: async ({ trimestre: quarter, personaId }) => client.okrTeam({ quarter, userId: personaId }),
    }),
    defineTool({
      connector,
      name: 'objetivos_persona',
      risk: 'read',
      description:
        'Objetivos de una persona concreta en un trimestre (como responsable o colaborador), con KR, cumplimiento y salud. Solo funciona con personas de la rama del usuario o si tiene visibilidad global; si no, MyRAYPA lo deniega. El id de la persona sale de directorio_okr.',
      input: z.object({ personaId: z.string().min(1), trimestre }),
      execute: async ({ personaId, trimestre: quarter }) => client.okrPersonObjectives(personaId, { quarter }),
    }),
    defineTool({
      connector,
      name: 'aprobaciones_okr',
      risk: 'read',
      description:
        'Bandeja de aprobaciones: los objetivos que el usuario debe aprobar como responsable directo (N1) o como segundo nivel (N2), con sus KR y metas, y los que ya aprobó. Administración ve además todo lo abierto. Úsala para "qué tengo pendiente de aprobar". El id de cada objetivo sirve para aprobar_objetivo o devolver_objetivo.',
      input: z.object({ trimestre }),
      execute: async ({ trimestre: quarter }) => client.okrApprovals({ quarter }),
    }),
    defineTool({
      connector,
      name: 'panel_okr',
      risk: 'read',
      description: 'Panel de OKR del trimestre: mis objetivos y los de mi equipo (incluidos los compartidos), de un vistazo, con estado y cumplimiento. Para el detalle usa detalle_objetivo.',
      input: z.object({ trimestre }),
      execute: async ({ trimestre: quarter }) => client.okrPanel({ quarter }),
    }),
    defineTool({
      connector,
      name: 'resumen_okr',
      risk: 'read',
      description: 'Resumen del trimestre de la parte de la organización que el usuario puede ver: adopción (quién tiene objetivos), objetivos por estado, cumplimiento medio, reparto verde/ámbar/rojo y cumplimiento por persona.',
      input: z.object({ trimestre }),
      execute: async ({ trimestre: quarter }) => client.okrSummary({ quarter }),
    }),
    defineTool({
      connector,
      name: 'evolucion_okr',
      risk: 'read',
      description: 'Evolución trimestre a trimestre del cumplimiento de una persona (el propio usuario si no se indica), con los objetivos de cada trimestre cerrado. Solo para personas que el usuario puede ver. Rango opcional de trimestres (por defecto los últimos ocho).',
      input: z.object({ personaId: z.string().min(1).optional(), desde: trimestre, hasta: trimestre }),
      execute: async ({ personaId, desde, hasta }) => client.okrPersonEvolution(personaId ?? 'me', { from: desde, to: hasta }),
    }),
    defineTool({
      connector,
      name: 'trimestres_okr',
      risk: 'read',
      description: 'Trimestres con objetivos visibles para el usuario (con el número de objetivos) y cuál es el actual.',
      input: z.object({}),
      execute: async () => client.okrQuarters(),
    }),
    defineTool({
      connector,
      name: 'proyectos_okr',
      risk: 'read',
      description: 'Proyectos a los que el usuario puede vincular un objetivo (los suyos no archivados). Devuelve id y nombre.',
      input: z.object({}),
      execute: async () => client.okrProjects(),
    }),
    defineTool({
      connector,
      name: 'kpis_okr',
      risk: 'read',
      description: 'KPIs activos del BI que se pueden usar en un KR de tipo BI: id, nombre, unidad, sentido y dimensiones por las que se puede filtrar. Úsala antes de crear un KR de tipo BI.',
      input: z.object({}),
      execute: async () => client.okrKpis(),
    }),
    defineTool({
      connector,
      name: 'registrar_checkin',
      risk: 'write',
      description:
        'Registra el check-in mensual de un KR de un objetivo aprobado del usuario: el valor observado del mes (solo KR manuales; en los KR del BI el valor lo calcula el BI), la previsión (va en camino, en riesgo o no se alcanzará), un comentario y la próxima acción. Si no se indica el mes, el mes en curso. Indica al menos un dato. Necesita objetivoId y krId (de detalle_objetivo). No sirve para hitos (usa marcar_hito). Pide confirmación al usuario. Registra solo lo que el usuario ha dicho: no inventes valores ni comentarios.',
      input: z.object({
        ...ids,
        mes: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Usa AAAA-MM, por ejemplo 2027-02').optional().describe('Mes del check-in (AAAA-MM). Por defecto, el mes en curso.'),
        valor: z.number().finite().optional().describe('Valor observado del mes, en la unidad del KR'),
        prevision: z.enum(['en_camino', 'en_riesgo', 'no_se_alcanzara']).optional(),
        comentario: z.string().max(500).optional(),
        proximaAccion: z.string().max(300).optional(),
      }),
      summarize: async (a) => {
        if ([a.valor, a.prevision, a.comentario, a.proximaAccion].every((v) => v === undefined)) throw new Error('Falta qué registrar: un valor, la previsión, un comentario o la próxima acción.');
        const { obj, kr } = await resolver(client, a.objetivoId, a.krId);
        if (kr.type === 'milestone') throw new Error('Ese KR es un hito: se marca como cumplido con marcar_hito, no con un check-in.');
        if (kr.type === 'bi' && a.valor !== undefined) throw new Error('El valor de un KR del BI lo calcula el BI y no se puede fijar. Solo puedes registrar la previsión y un comentario.');
        const partes = [
          a.valor !== undefined && `valor ${cifra(a.valor, kr.unit)}`,
          a.prevision && `previsión: ${PREVISION_TEXTO[a.prevision]}`,
          a.comentario && `comentario «${recorta(a.comentario, 120)}»`,
          a.proximaAccion && `próxima acción «${recorta(a.proximaAccion, 100)}»`,
        ].filter(Boolean);
        return `Voy a registrar el check-in de ${mesTexto(a.mes ?? mesActual())} del KR «${recorta(kr.title, 90)}» del objetivo «${recorta(obj.title, 90)}»: ${partes.join(', ')}`;
      },
      execute: async (a) => {
        const r = await client.okrCheckin(a.krId, {
          period: a.mes ?? mesActual(),
          ...(a.valor !== undefined ? { value: a.valor } : {}),
          ...(a.prevision ? { forecastStatus: PREVISION[a.prevision] } : {}),
          ...(a.comentario ? { comment: a.comentario } : {}),
          ...(a.proximaAccion ? { nextAction: a.proximaAccion } : {}),
        });
        const kr = r.objective?.krs?.find((k) => k.id === a.krId);
        return { ok: true, mes: r.period, kr: kr ?? null, objetivo: { titulo: r.objective?.title, cumplimientoPct: r.objective?.achievementPct, salud: r.objective?.health } };
      },
    }),
    defineTool({
      connector,
      name: 'marcar_hito',
      risk: 'write',
      description:
        'Marca como cumplido (o reabre) un KR de tipo hito de un objetivo aprobado del usuario, con una evidencia opcional. Si la organización exige verificación, el hito no cuenta hasta que su responsable lo verifique. Necesita objetivoId y krId (de detalle_objetivo). No sirve para KR con valor (usa registrar_checkin). Pide confirmación al usuario.',
      input: z.object({ ...ids, cumplido: z.boolean().describe('true = cumplido; false = reabrir'), evidencia: z.string().max(300).optional() }),
      summarize: async (a) => {
        const { obj, kr } = await resolver(client, a.objetivoId, a.krId);
        if (kr.type !== 'milestone') throw new Error('Ese KR no es un hito: se actualiza con registrar_checkin.');
        return `Voy a ${a.cumplido ? 'marcar como cumplido' : 'reabrir'} el hito «${recorta(kr.title, 90)}» del objetivo «${recorta(obj.title, 90)}»${a.evidencia ? `, con la evidencia «${recorta(a.evidencia, 100)}»` : ''}`;
      },
      execute: async (a) => {
        const r = await client.okrMilestone(a.krId, { done: a.cumplido, ...(a.evidencia ? { evidence: a.evidencia } : {}) });
        const kr = r.objective?.krs?.find((k) => k.id === a.krId);
        return { ok: true, kr: kr ?? null, objetivo: { titulo: r.objective?.title, cumplimientoPct: r.objective?.achievementPct, salud: r.objective?.health } };
      },
    }),
  ];
}
