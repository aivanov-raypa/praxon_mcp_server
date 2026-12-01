import { z } from 'zod';
import { defineTool } from '../../tools/registry.js';
import { recorta } from '../myraypa/tools/shared.js';

const trimestre = z.string().regex(/^\d{4}-Q[1-4]$/, 'Usa el formato AAAA-Qn, por ejemplo 2027-Q1');
const id = (desc) => z.string().min(1).describe(desc);
const objetivoId = id('Identificador del objetivo (campo id de mis_objetivos, equipo_okr, aprobaciones_okr…)');
const krId = id('Identificador del KR dentro del objetivo (campo id de cada KR en detalle_objetivo)');

const TIPO = { manual: 'manual', bi: 'bi', hito: 'milestone' };
const TIPO_TXT = { manual: 'manual', bi: 'del BI', hito: 'hito' };
const SENTIDO = { subir: 'increase', bajar: 'decrease' };
const METODO = { ratio: 'ratio', progreso: 'progress' };

/** KR tal como lo describe el modelo (en español) → forma que acepta MyRAYPA. Solo se envía lo indicado. */
const krCampos = {
  titulo: z.string().min(3).max(200).describe('Qué se mide, en una frase'),
  descripcion: z.string().max(1000).optional(),
  tipo: z.enum(['manual', 'bi', 'hito']).describe('manual: valor que se anota cada mes; bi: lo calcula un KPI del BI (usa kpis_okr); hito: se cumple o no'),
  sentido: z.enum(['subir', 'bajar']).optional().describe('subir (por defecto): más es mejor; bajar: menos es mejor'),
  metodo: z.enum(['ratio', 'progreso']).optional().describe('ratio (por defecto): valor/meta; progreso: avance desde el valor inicial hasta la meta (exige valorInicial)'),
  valorInicial: z.number().finite().optional(),
  meta: z.number().finite().optional().describe('Meta numérica; obligatoria salvo en los hitos'),
  unidad: z.string().max(20).optional().describe('%, u, días, €…'),
  decimales: z.number().int().min(0).max(4).optional(),
  kpiId: z.string().min(1).optional().describe('Solo tipo bi: id del KPI (de kpis_okr)'),
  desglose: z.array(z.object({ dimension: z.string().min(1), valor: z.union([z.string(), z.number()]) })).max(6).optional()
    .describe('Solo tipo bi: filtrar el KPI por dimensiones (por ejemplo línea de negocio). Sin desglose, se usa el total.'),
};

const krApi = (k) => {
  const bi = k.kpiId ? { kpiId: k.kpiId, scope: k.desglose?.length ? 'dimension' : 'total', filters: (k.desglose ?? []).map((d) => ({ dimension: d.dimension, value: d.valor })) } : undefined;
  return Object.fromEntries(Object.entries({
    title: k.titulo, description: k.descripcion, type: k.tipo ? TIPO[k.tipo] : undefined, direction: k.sentido ? SENTIDO[k.sentido] : undefined,
    scoring: k.metodo ? METODO[k.metodo] : undefined, baseline: k.valorInicial, target: k.meta, unit: k.unidad, decimals: k.decimales, bi,
  }).filter(([, v]) => v !== undefined));
};

const krTexto = (k) => {
  if (k.tipo === 'hito') return `«${recorta(k.titulo, 70)}» (hito)`;
  const rango = k.valorInicial !== undefined ? `de ${k.valorInicial} a ${k.meta}` : `meta ${k.meta}`;
  return `«${recorta(k.titulo, 70)}» (${TIPO_TXT[k.tipo]}, ${rango}${k.unidad ? ` ${k.unidad}` : ''})`;
};

const validarKr = (k) => {
  if (k.tipo !== 'hito' && k.meta === undefined) throw new Error(`El KR «${recorta(k.titulo, 60)}» necesita una meta numérica. Pregúntasela al usuario.`);
  if (k.tipo === 'bi' && !k.kpiId) throw new Error(`El KR «${recorta(k.titulo, 60)}» es del BI: elige un KPI con kpis_okr.`);
  if (k.tipo !== 'bi' && k.kpiId) throw new Error(`El KR «${recorta(k.titulo, 60)}» no es del BI: quita el kpiId o cambia el tipo.`);
  if (k.metodo === 'progreso' && k.valorInicial === undefined) throw new Error(`El KR «${recorta(k.titulo, 60)}» usa cumplimiento por progreso: falta el valor inicial.`);
};

const krNuevo = z.object(krCampos);
const krCambio = z.object({ krId, ...Object.fromEntries(Object.entries(krCampos).map(([k, v]) => [k, v.optional()])) });

/** Prefijo común de las acciones delicadas: el texto de confirmación dice con claridad qué se hace y a quién afecta. */
const delicada = (texto) => `Acción delicada · ${texto}`;

const cargar = async (client, objetivo) => client.okrObjective(objetivo);
const ETAPA_BORRADOR = (o) => String(o.status ?? '').startsWith('pendiente');
const quien = (o) => (o.owner ? `de ${o.owner}` : '');

/** Nombres de personas para el texto de confirmación (el modelo maneja ids; el usuario tiene que ver nombres). */
async function nombres(client, ids) {
  const dir = await client.okrDirectory({});
  const by = new Map((dir.people ?? []).map((p) => [p.id, p.name]));
  return ids.map((x) => by.get(x) ?? x);
}

/** Nivel de aprobación que le toca al usuario en ese objetivo, según su bandeja (N2 solo si está en la de segundo nivel). */
async function nivelDe(client, objetivo) {
  const b = await client.okrApprovals({});
  return (b.pendingAsN2 ?? []).some((o) => o.id === objetivo) ? 'n2' : 'n1';
}

const respuesta = (r) => ({
  ok: true,
  ...(r.objective ? { objetivo: { id: r.objective.id, titulo: r.objective.title, estado: r.objective.status, cumplimientoPct: r.objective.achievementPct, krs: r.objective.krs?.map((k) => ({ id: k.id, titulo: k.title })) } } : {}),
  ...(r.warnings?.length ? { avisos: r.warnings } : {}),
  ...(r.reopened ? { avisoReapertura: 'El objetivo estaba aprobado y ha vuelto a Propuesta: hay que aprobarlo de nuevo.' } : {}),
});

/**
 * Gestión de OKR: crear, editar, asignar, aprobar, devolver, cerrar, trasladar y borrar borradores.
 * Todo con confirmación (nunca se ejecuta directo). Las acciones delicadas (aprobar, devolver, cerrar, trasladar, borrar,
 * verificar hitos) llevan la confirmación reforzada: el texto indica exactamente qué objetivo y a quién afecta, y el modelo
 * las propone de una en una. Quién puede hacer qué lo decide MyRAYPA con el usuario que habla.
 * Fuera de alcance, a propósito: administración del módulo (KPIs, ajustes, importación, depuración, responsables, cierre de trimestre).
 */
export function okrGestionTools(client) {
  const connector = 'okr';
  return [
    defineTool({
      connector,
      name: 'crear_objetivo',
      risk: 'write',
      description:
        'Crea un objetivo trimestral (queda en Propuesta hasta que lo aprueben) con sus KR. Por defecto es del propio usuario y del trimestre en curso; con personaId se crea para alguien de su equipo (id de directorio_okr). Con objetivoSuperiorId queda vinculado a otro objetivo al que contribuye. Cada KR necesita título, tipo y meta (los hitos no llevan meta); en los KR del BI elige el KPI con kpis_okr. Mira estado_planificacion si dudas de que la planificación esté abierta. No inventes metas ni KR: si falta algo, pregúntalo. Si el usuario lo pide, antes de crearlo puedes pasar el borrador por revisar_objetivo. Pide confirmación.',
      input: z.object({
        titulo: z.string().min(3).max(200),
        descripcion: z.string().max(3000).optional().describe('Por qué importa y qué cambia si se consigue'),
        trimestre: trimestre.optional().describe('Por defecto, el trimestre en curso'),
        personaId: z.string().min(1).optional().describe('Responsable del objetivo, si no es el propio usuario (de directorio_okr)'),
        objetivoSuperiorId: z.string().min(1).optional().describe('Objetivo al que contribuye (vinculado)'),
        proyectoId: z.string().min(1).optional().describe('Proyecto al que vincularlo (de proyectos_okr)'),
        krs: z.array(krNuevo).min(1).max(8),
      }),
      summarize: async (a) => {
        a.krs.forEach(validarKr);
        const [dueno] = a.personaId ? await nombres(client, [a.personaId]) : [null];
        const sup = a.objetivoSuperiorId ? await cargar(client, a.objetivoSuperiorId) : null;
        return `Voy a crear el objetivo «${recorta(a.titulo, 100)}»${a.trimestre ? ` (${a.trimestre})` : ''}${dueno ? ` para ${dueno}` : ''}${sup ? `, vinculado a «${recorta(sup.title, 80)}»` : ''}, con ${a.krs.length} KR: ${a.krs.map(krTexto).join('; ')}. Quedará en Propuesta pendiente de aprobación`;
      },
      execute: async (a) => respuesta(await client.okrCreate({
        title: a.titulo, ...(a.descripcion ? { description: a.descripcion } : {}), ...(a.trimestre ? { quarter: a.trimestre } : {}),
        ...(a.personaId ? { ownerId: a.personaId } : {}), ...(a.objetivoSuperiorId ? { parentId: a.objetivoSuperiorId } : {}),
        ...(a.proyectoId ? { projectId: a.proyectoId } : {}), krs: a.krs.map(krApi),
      })),
    }),
    defineTool({
      connector,
      name: 'editar_objetivo',
      risk: 'write',
      description:
        'Edita un objetivo: título, descripción, objetivo superior (null lo desvincula) y sus KR (añadir, modificar o quitar; los KR no mencionados se conservan tal cual). Solo permite lo que la persona puede hacer según el estado del objetivo y la ventana de planificación. Si el objetivo ya estaba aprobado, al guardar vuelve a Propuesta y hay que aprobarlo de nuevo: avísalo. Abre antes detalle_objetivo para usar los ids de los KR. No cambies el tipo de un KR con revisiones. Pide confirmación.',
      input: z.object({
        objetivoId,
        titulo: z.string().min(3).max(200).optional(),
        descripcion: z.string().max(3000).optional(),
        objetivoSuperiorId: z.string().min(1).nullable().optional(),
        anadirKrs: z.array(krNuevo).max(8).optional(),
        modificarKrs: z.array(krCambio).max(8).optional(),
        quitarKrIds: z.array(z.string().min(1)).max(8).optional(),
      }),
      summarize: async (a) => {
        const o = await cargar(client, a.objetivoId);
        if (o.status === 'cerrado') throw new Error('El objetivo está cerrado y no se puede editar. Si hace falta, se puede recuperar en el trimestre siguiente con trasladar_objetivo.');
        (a.anadirKrs ?? []).forEach(validarKr);
        const porId = new Map((o.krs ?? []).map((k) => [k.id, k]));
        for (const x of [...(a.modificarKrs ?? []).map((k) => k.krId), ...(a.quitarKrIds ?? [])]) if (!porId.has(x)) throw new Error('Uno de los KR no pertenece a ese objetivo. Abre detalle_objetivo para ver sus ids.');
        const cambios = [
          a.titulo && `título «${recorta(a.titulo, 90)}»`,
          a.descripcion !== undefined && 'descripción',
          a.objetivoSuperiorId === null && 'desvincular del objetivo superior',
          a.objetivoSuperiorId && 'vincular a otro objetivo superior',
          ...(a.anadirKrs ?? []).map((k) => `añadir KR ${krTexto(k)}`),
          ...(a.modificarKrs ?? []).map((k) => `modificar el KR «${recorta(porId.get(k.krId).title, 60)}»${k.titulo ? ` (nuevo título «${recorta(k.titulo, 60)}»)` : ''}${k.meta !== undefined ? ` (meta ${k.meta})` : ''}`),
          ...(a.quitarKrIds ?? []).map((x) => `quitar el KR «${recorta(porId.get(x).title, 60)}»`),
        ].filter(Boolean);
        if (!cambios.length) throw new Error('Falta qué cambiar.');
        return `Voy a editar el objetivo «${recorta(o.title, 90)}» ${quien(o)}: ${cambios.join('; ')}${o.status === 'aprobado' ? '. Está aprobado: al guardar vuelve a Propuesta y habrá que aprobarlo de nuevo' : ''}`;
      },
      execute: async (a) => respuesta(await client.okrUpdate(a.objetivoId, {
        ...(a.titulo ? { title: a.titulo } : {}), ...(a.descripcion !== undefined ? { description: a.descripcion } : {}),
        ...(a.objetivoSuperiorId !== undefined ? { parentId: a.objetivoSuperiorId } : {}),
        ...(a.anadirKrs ? { addKrs: a.anadirKrs.map(krApi) } : {}),
        ...(a.modificarKrs ? { updateKrs: a.modificarKrs.map(({ krId: kid, ...rest }) => ({ id: kid, ...krApi(rest) })) } : {}),
        ...(a.quitarKrIds ? { removeKrIds: a.quitarKrIds } : {}),
      })),
    }),
    defineTool({
      connector,
      name: 'asignar_objetivo',
      risk: 'write',
      description:
        'Asigna un objetivo propio a otras personas (ids de directorio_okr). modo "compartir": todas colaboran sobre el mismo objetivo; modo "desglosar": cada persona recibe su propio objetivo derivado vinculado al origen. Solo quien tiene el objetivo y dentro de la ventana de planificación. Pide confirmación nombrando a las personas.',
      input: z.object({ objetivoId, personasIds: z.array(z.string().min(1)).min(1).max(10), modo: z.enum(['compartir', 'desglosar']).default('compartir') }),
      summarize: async (a) => {
        const o = await cargar(client, a.objetivoId);
        const ns = await nombres(client, a.personasIds);
        return `Voy a ${a.modo === 'compartir' ? 'compartir' : 'desglosar'} el objetivo «${recorta(o.title, 90)}» con ${ns.join(', ')}${a.modo === 'compartir' ? ' (colaborarán sobre el mismo objetivo)' : ' (cada persona recibirá un objetivo derivado propio, en Propuesta)'}`;
      },
      execute: async (a) => {
        const r = await client.okrAssign(a.objetivoId, { recipientIds: a.personasIds, mode: a.modo === 'compartir' ? 'share' : 'split' });
        return { ok: true, modo: a.modo, creados: (r.created ?? []).map((o) => ({ id: o.id, titulo: o.title, responsable: o.owner })) };
      },
    }),
    defineTool({
      connector,
      name: 'vincular_proyecto',
      risk: 'write',
      description: 'Vincula un objetivo a un proyecto (id de proyectos_okr) o lo desvincula (proyectoId vacío). Pide confirmación.',
      input: z.object({ objetivoId, proyectoId: z.string().min(1).nullable().describe('null para desvincular') }),
      summarize: async (a) => {
        const o = await cargar(client, a.objetivoId);
        if (!a.proyectoId) return `Voy a desvincular el objetivo «${recorta(o.title, 90)}» de su proyecto`;
        const ps = await client.okrProjects();
        const p = (ps.projects ?? []).find((x) => x.id === a.proyectoId);
        if (!p) throw new Error('Ese proyecto no está entre los que puede vincular el usuario. Usa proyectos_okr.');
        return `Voy a vincular el objetivo «${recorta(o.title, 90)}» al proyecto «${p.name}»`;
      },
      execute: async (a) => respuesta(await client.okrSetProject(a.objetivoId, a.proyectoId)),
    }),

    // ───────────── acciones delicadas: confirmación reforzada ─────────────
    defineTool({
      connector,
      name: 'aprobar_objetivo',
      risk: 'write',
      description:
        'Aprueba un objetivo en Propuesta como responsable directo (N1) o segundo nivel (N2). Solo puede quien figure como aprobador (o administración OKR); MyRAYPA lo comprueba. Los objetivos pendientes salen en aprobaciones_okr. Si no indicas nivel, se usa el que corresponda al usuario en ese objetivo. Aprueba de uno en uno y solo cuando el usuario lo pida expresamente, tras haberle mostrado el objetivo y sus KR. Confirmación reforzada.',
      input: z.object({ objetivoId, nivel: z.enum(['n1', 'n2']).optional(), comentario: z.string().max(500).optional() }),
      summarize: async (a) => {
        const o = await cargar(client, a.objetivoId);
        if (!ETAPA_BORRADOR(o)) throw new Error(`Este objetivo no está pendiente de aprobación (estado: ${o.status}).`);
        const nivel = a.nivel ?? await nivelDe(client, a.objetivoId);
        return delicada(`Voy a APROBAR (${nivel.toUpperCase()}) el objetivo «${recorta(o.title, 100)}» ${quien(o)}, con ${(o.krs ?? []).length} KR${a.comentario ? ` y el comentario «${recorta(a.comentario, 100)}»` : ''}. Tras la aprobación solo se puede cambiar volviendo a Propuesta`);
      },
      execute: async (a) => respuesta(await client.okrApprove(a.objetivoId, { level: a.nivel ?? await nivelDe(client, a.objetivoId), ...(a.comentario ? { comment: a.comentario } : {}) })),
    }),
    defineTool({
      connector,
      name: 'devolver_objetivo',
      risk: 'write',
      description:
        'Devuelve un objetivo a Propuesta indicando el motivo (obligatorio, el usuario debe dártelo; no lo inventes). Lo pueden hacer los aprobadores N1/N2 y administración OKR. Notifica a su responsable. Confirmación reforzada.',
      input: z.object({ objetivoId, motivo: z.string().min(3).max(1000) }),
      summarize: async (a) => {
        const o = await cargar(client, a.objetivoId);
        if (o.status === 'cerrado') throw new Error('El objetivo está cerrado: no se puede devolver.');
        return delicada(`Voy a DEVOLVER a Propuesta el objetivo «${recorta(o.title, 100)}» ${quien(o)} con el motivo «${recorta(a.motivo, 160)}». Se le notificará a su responsable`);
      },
      execute: async (a) => respuesta(await client.okrReturn(a.objetivoId, { reason: a.motivo })),
    }),
    defineTool({
      connector,
      name: 'cerrar_objetivo',
      risk: 'write',
      description:
        'Cierra un objetivo aprobado y congela su resultado (solo en el último mes del trimestre o después). Es definitivo: después solo se puede recuperar en el trimestre siguiente con trasladar_objetivo. Una nota de cierre opcional. Confirmación reforzada; propón el cierre de uno en uno.',
      input: z.object({ objetivoId, nota: z.string().max(2000).optional() }),
      summarize: async (a) => {
        const o = await cargar(client, a.objetivoId);
        if (o.status === 'cerrado') throw new Error('El objetivo ya está cerrado.');
        if (o.status !== 'aprobado') throw new Error('Solo se cierran objetivos aprobados; este está pendiente de aprobación.');
        return delicada(`Voy a CERRAR el objetivo «${recorta(o.title, 100)}» ${quien(o)} (${o.quarter}) con un cumplimiento actual de ${o.achievementPct ?? 'sin dato'}${o.achievementPct != null ? ' %' : ''}. El resultado queda congelado${a.nota ? `; nota: «${recorta(a.nota, 120)}»` : ''}`);
      },
      execute: async (a) => respuesta(await client.okrClose(a.objetivoId, a.nota ? { note: a.nota } : {})),
    }),
    defineTool({
      connector,
      name: 'trasladar_objetivo',
      risk: 'write',
      description:
        'Recupera un objetivo cerrado en otro trimestre (por defecto el siguiente), creando uno nuevo en Propuesta con los KR elegidos (todos si no indicas krIds). El objetivo original no cambia. Confirmación reforzada.',
      input: z.object({ objetivoId, trimestreDestino: trimestre.optional(), krIds: z.array(z.string().min(1)).max(8).optional() }),
      summarize: async (a) => {
        const o = await cargar(client, a.objetivoId);
        if (o.status !== 'cerrado') throw new Error('Solo se trasladan objetivos cerrados.');
        const sel = a.krIds?.length ? (o.krs ?? []).filter((k) => a.krIds.includes(k.id)) : (o.krs ?? []);
        if (!sel.length) throw new Error('Esos KR no pertenecen al objetivo.');
        return delicada(`Voy a TRASLADAR el objetivo «${recorta(o.title, 100)}» ${quien(o)} a ${a.trimestreDestino ?? 'el trimestre siguiente'}, con los KR: ${sel.map((k) => `«${recorta(k.title, 60)}»`).join(', ')}. Se creará uno nuevo en Propuesta`);
      },
      execute: async (a) => respuesta(await client.okrRollover(a.objetivoId, { ...(a.trimestreDestino ? { targetQuarter: a.trimestreDestino } : {}), ...(a.krIds ? { krIds: a.krIds } : {}) })),
    }),
    defineTool({
      connector,
      name: 'borrar_objetivo',
      risk: 'write',
      description:
        'Borra un objetivo que sigue en Propuesta (nunca uno aprobado o cerrado) y que no tiene objetivos derivados. Es irreversible. Solo si el usuario lo pide expresamente. Confirmación reforzada.',
      input: z.object({ objetivoId }),
      summarize: async (a) => {
        const o = await cargar(client, a.objetivoId);
        if (!ETAPA_BORRADOR(o)) throw new Error(`Solo se pueden borrar objetivos en Propuesta; este está ${o.status}.`);
        if ((o.children ?? []).length) throw new Error('Este objetivo tiene objetivos derivados: primero hay que resolver esos.');
        return delicada(`Voy a BORRAR definitivamente el objetivo «${recorta(o.title, 100)}» ${quien(o)} (${o.quarter}) con sus ${(o.krs ?? []).length} KR. No se puede deshacer`);
      },
      execute: async (a) => { await client.okrDelete(a.objetivoId); return { ok: true }; },
    }),
    defineTool({
      connector,
      name: 'borrar_checkin',
      risk: 'write',
      description: 'Borra el check-in de un mes de un KR (para corregir uno registrado por error). Necesita objetivoId, krId y el mes (AAAA-MM). Confirmación reforzada.',
      input: z.object({ objetivoId, krId, mes: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Usa AAAA-MM') }),
      summarize: async (a) => {
        const o = await cargar(client, a.objetivoId);
        const kr = (o.krs ?? []).find((k) => k.id === a.krId);
        if (!kr) throw new Error('Ese KR no pertenece a ese objetivo.');
        const m = (kr.monthly ?? []).find((x) => x.period === a.mes);
        return delicada(`Voy a BORRAR el check-in de ${a.mes} del KR «${recorta(kr.title, 80)}» del objetivo «${recorta(o.title, 80)}»${m?.value != null ? ` (valor ${m.value})` : ''}${m?.comment ? `, comentario «${recorta(m.comment, 80)}»` : ''}`);
      },
      execute: async (a) => respuesta(await client.okrDeleteCheckin(a.krId, a.mes)),
    }),
    defineTool({
      connector,
      name: 'verificar_hito',
      risk: 'write',
      description: 'Verifica (o quita la verificación de) un hito marcado como cumplido, cuando la organización exige verificación. Solo quien tiene permiso de verificar. Confirmación reforzada.',
      input: z.object({ objetivoId, krId, verificado: z.boolean().default(true) }),
      summarize: async (a) => {
        const o = await cargar(client, a.objetivoId);
        const kr = (o.krs ?? []).find((k) => k.id === a.krId);
        if (!kr) throw new Error('Ese KR no pertenece a ese objetivo.');
        if (kr.type !== 'milestone') throw new Error('Ese KR no es un hito.');
        return delicada(`Voy a ${a.verificado ? 'VERIFICAR' : 'QUITAR la verificación de'} el hito «${recorta(kr.title, 90)}» del objetivo «${recorta(o.title, 90)}» ${quien(o)}`);
      },
      execute: async (a) => respuesta(await client.okrVerify(a.krId, a.verificado)),
    }),

    // ───────────── revisión con IA (solo lectura) ─────────────
    defineTool({
      connector,
      name: 'revisar_objetivo',
      risk: 'read',
      description:
        'Revisa la redacción de un objetivo con la IA de MyRAYPA (la misma que «Revisar con IA»): claridad, medibilidad y coherencia de metas, con sugerencias. No modifica nada y consume el presupuesto de IA, así que úsala solo si el usuario la pide o antes de crear un objetivo importante. Pasa objetivoId para uno guardado, o título y KR para un borrador. Si la IA no está activada, MyRAYPA lo indica.',
      input: z.object({
        objetivoId: z.string().min(1).optional(),
        titulo: z.string().min(3).max(200).optional(),
        descripcion: z.string().max(3000).optional(),
        trimestre: trimestre.optional(),
        krs: z.array(krNuevo).max(10).optional(),
      }),
      execute: async (a) => {
        if (a.objetivoId) {
          const o = await client.okrObjective(a.objetivoId);
          return client.okrReview({
            quarter: o.quarter, title: o.title, description: o.description,
            krs: (o.krs ?? []).map((k) => ({ title: k.title, type: k.type, direction: k.direction, unit: k.unit, baseline: k.baseline, target: k.target })),
          });
        }
        if (!a.titulo) throw new Error('Indica objetivoId o, para un borrador, el título y los KR.');
        return client.okrReview({ ...(a.trimestre ? { quarter: a.trimestre } : {}), title: a.titulo, description: a.descripcion, krs: (a.krs ?? []).map(krApi) });
      },
    }),
  ];
}
