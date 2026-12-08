import { z } from 'zod';
import { defineTool } from '../../../tools/registry.js';
import { FORBIDDEN_STATUSES, WRITE_RULES, actorOf, caseId, clip, guard, linkOf, ownerRef, sfId, writeResult } from './shared.js';

const connector = 'salesforce';
const STATUS = z.string().trim().min(2).max(60);
const expectedStatus = STATUS.describe('Estado API que el caso tenía cuando lo leíste (de get_case_overview: campo status). Si ya cambió, el servidor lo rechaza');
const email = z.string().trim().toLowerCase().max(120).email();
const NO_HTML = /<\/?[a-z][^>]*>/i;
const plain = (max) => z.string().trim().min(1).max(max).refine((v) => !NO_HTML.test(v), 'Solo texto plano, sin HTML');
const oneLine = (max) => z.string().trim().min(1).max(max).refine((v) => !/[\r\n]/.test(v), 'Debe ir en una sola línea');
const q = (s) => `«${clip(String(s), 80)}»`;

export const RECORD_TYPES = ['SAT', 'Consulta_administrativa', 'Ventas_Services', 'Puesta_en_marcha', 'Mantenimiento'];
export const MAX_RECIPIENTS = 5;

/** Closed list of case fields the agent may write, with the type of each value. Anything else is rejected by the schema. */
export const CASE_FIELDS = {
  Intervention_Type__c: z.enum(['No', 'Sí - remota', 'Sí - presencial', 'Sí - remota con envío', 'Sí - presencial con envío']),
  Preliminary_Diagnosis__c: plain(4000),
  Required_Spare_Parts__c: plain(4000),
  SATNotes__c: plain(4000).describe('Solo se AÑADE al texto existente'),
  Approval_Status__c: z.enum(['Pendiente de aprobación', 'Pendiente de pago']),
  Carrier__c: oneLine(120),
  Tracking_Number__c: oneLine(120),
  Estimated_Delivery_Date__c: z.iso.date(),
  Estimated_Installation_Date__c: z.iso.date(),
  Solution__c: oneLine(120),
  Correction__c: plain(1000),
  CauseDetail__c: plain(20000),
  QualitySolution__c: plain(3000),
  CauseClosedSat__c: z.enum(['Aceptado', 'No aceptado', 'Solucionado', 'Aparente falta de interés', 'Otro']),
  ProblemType__c: oneLine(120),
  ProblemSubtype__c: oneLine(120),
  AssetFamily__c: oneLine(120),
  Checklist_Completed__c: z.boolean(),
  CAE_Managed__c: z.boolean(),
  CAE_Required__c: z.boolean(),
  Admin_Management_Reason__c: z.enum(['Actualizacion documentos CAE', 'Gestion de mas envios', 'Modificacion de lo acordado', 'Nueva casuistica', 'Actualizacion documentos de venta', 'Otros']),
  Admin_Management_Detail__c: oneLine(255),
  Training_Certificate__c: z.union([z.boolean(), oneLine(255)]),
  NewCaseType__c: oneLine(120),
};
const fieldsSchema = z
  .object(Object.fromEntries(Object.entries(CASE_FIELDS).map(([k, v]) => [k, v.optional()])))
  .strict()
  .refine((f) => Object.keys(f).length > 0, 'Indica al menos un campo');

const classifyFields = z
  .object({ ContactId: sfId, Description: plain(4000), NewCaseType__c: oneLine(120), Priority: oneLine(20) })
  .partial()
  .strict();

const uniq = (list) => [...new Set(list)];
const recipients = (v, ctx) => {
  if (uniq([...v.to, ...v.cc]).length !== v.to.length + v.cc.length) ctx.addIssue({ code: 'custom', message: 'Hay destinatarios repetidos' });
  if (v.to.length + v.cc.length > MAX_RECIPIENTS) ctx.addIssue({ code: 'custom', message: `Máximo ${MAX_RECIPIENTS} destinatarios entre para y cc` });
};

const emailInput = z
  .object({
    caseId,
    to: z.array(email).min(1).max(MAX_RECIPIENTS).describe('Destinatarios: solo personas que ya aparecen en el caso (contacto, remitentes de sus correos, contactos de la cuenta)'),
    cc: z.array(email).max(MAX_RECIPIENTS).default([]),
    subject: oneLine(200),
    body: plain(6000),
    attachmentIds: z.array(sfId).max(5).default([]).describe('contentDocumentId de get_case_files, nunca inventados'),
  })
  .superRefine(recipients);

/** Edits the user makes in the draft before confirming: to (para), subject (asunto), body (cuerpo), attachments to drop (quitar). The result is parsed again with the input schema. */
export function applyEmailEdit(args, edit) {
  const next = { ...args };
  if (edit.para) next.to = edit.para;
  if (edit.cc) next.cc = edit.cc;
  if (edit.asunto !== undefined) next.subject = edit.asunto;
  if (edit.cuerpo !== undefined) next.body = edit.cuerpo;
  if (edit.quitar?.length) next.attachmentIds = (args.attachmentIds ?? []).filter((_, i) => !edit.quitar.includes(i));
  return next;
}

const warnEffects = (status) =>
  /aprobaci[oó]n o pago/i.test(status)
    ? ' Atención: en ese estado, si el cliente no responde, el caso se cierra solo a las 96 h.'
    : '';

const reg = (objeto, title, enlace, ancla) => ({ objeto, titulo: title, enlace, ancla });

/**
 * Write tools of the CS/SAT agents (group sf-write). All of them have risk 'write': the orchestrator never runs them without the human's confirmation
 * (summarize, and preview/applyEdit when useful). Business errors from the server become short Spanish messages (guard).
 */
export function writeTools(client) {
  const w = (def) => {
    const { run, ...rest } = def;
    return defineTool({
      connector,
      risk: 'write',
      ...rest,
      description: rest.description + WRITE_RULES,
      execute: (args, ctx) => guard(async () => run(args, actorOf(ctx), ctx)),
    });
  };
  return [
    w({
      name: 'take_case',
      description: 'Asigna el caso al propio usuario (tomarlo de la cola). No cambia el estado. Léelo antes con get_case_overview y comprueba que no lo tiene ya otra persona.',
      input: z.object({ caseId }),
      summarize: ({ caseId: id }) => `Tomar el caso ${id}: pasa a ser tuyo`,
      run: async ({ caseId: id }, actor) => writeResult(await client.takeCase(actor, { caseId: id })),
    }),
    w({
      name: 'change_case_status',
      description:
        'Cambia el estado de un caso a otro permitido por su flujo (solo los destinos de options en get_case_overview; si ready es false, lo que falta se indica ahí). Pasa en expectedStatus el estado que leíste. Nunca Fusionado, Descartado ni Closed, ni reabrir. Avisa al usuario de los efectos: arma recordatorios automáticos al cliente y en «Pendiente aprobación o pago» el caso se cierra solo a las 96 h.',
      input: z.object({
        caseId,
        status: STATUS.refine((s) => !FORBIDDEN_STATUSES.includes(s.toLowerCase()), 'Ese estado nunca se pone desde Praxon').describe('Estado API de destino, tal cual aparece en options de get_case_overview'),
        expectedStatus,
      }),
      summarize: ({ caseId: id, status, expectedStatus: from }) =>
        `Cambiar el estado del caso ${id} de ${q(from)} a ${q(status)}. Puede armar recordatorios automáticos al cliente y no suele poder deshacerse.${warnEffects(status)}`,
      run: async ({ caseId: id, status, expectedStatus: from }, actor) => writeResult(await client.changeCaseStatus(actor, { caseId: id, status, expectedStatus: from })),
    }),
    w({
      name: 'classify_case',
      description:
        'Clasifica un caso en Pendiente clasificar eligiendo su tipo (SAT, Consulta_administrativa, Ventas_Services, Puesta_en_marcha o Mantenimiento) y, si hace falta, ContactId, Description, NewCaseType__c y Priority (solo aquí la prioridad la pone el agente). El caso debe tener propietario usuario (tómalo antes). Es irreversible por el flujo: confirma el tipo con el humano.',
      input: z.object({ caseId, recordType: z.enum(RECORD_TYPES), fields: classifyFields.optional() }),
      summarize: ({ caseId: id, recordType, fields }) =>
        `Clasificar el caso ${id} como ${q(recordType)}${fields && Object.keys(fields).length ? ` y rellenar: ${Object.keys(fields).join(', ')}` : ''}. No se puede deshacer desde el flujo.`,
      run: async ({ caseId: id, recordType, fields }, actor) => writeResult(await client.classifyCase(actor, { caseId: id, recordType, fields: fields ?? {} })),
    }),
    w({
      name: 'update_case_fields',
      description:
        'Rellena campos del caso de la lista cerrada (diagnóstico, repuestos, tipo de intervención, transportista, fechas estimadas, causa y solución de cierre, etc.). Cualquier otro campo se rechaza. SATNotes__c solo añade texto. Usa los campos clave de la etapa (get_case_overview) y pasa expectedStatus. Valores solo del humano o de los datos leídos: no los inventes.',
      input: z.object({ caseId, fields: fieldsSchema, expectedStatus }),
      summarize: ({ caseId: id, fields }) => `Actualizar en el caso ${id}: ${Object.entries(fields).map(([k, v]) => `${k} = «${clip(String(v), 200)}»`).join('; ')}`,
      run: async ({ caseId: id, fields, expectedStatus: from }, actor) => writeResult(await client.updateCaseFields(actor, { caseId: id, fields, expectedStatus: from })),
    }),
    w({
      name: 'add_case_note',
      description: 'Añade una nota interna al caso (no avisa al cliente y cuenta como actividad interna del flujo). Hasta 4000 caracteres, texto plano.',
      input: z.object({ caseId, body: plain(4000) }),
      summarize: ({ caseId: id, body }) => `Añadir una nota interna al caso ${id}: ${`«${clip(body, 300)}»`}`,
      run: async ({ caseId: id, body }, actor) => writeResult(await client.addCaseNote(actor, { caseId: id, body }), reg('Nota', `Nota interna en el caso ${id}`)),
    }),
    w({
      name: 'send_case_email',
      description:
        'Envía un correo de texto plano al cliente desde sat@raypa.com, registrado en el caso. Es irreversible y llega al cliente: lee antes el caso y sus correos (get_case_overview, get_case_emails), redacta en el idioma del cliente y deja que el humano revise el borrador, que puede editar. Destinatarios (para + cc, máximo 5) solo de personas que ya figuran en el caso; adjuntos solo ids de get_case_files. Nunca prometas condiciones, plazos ni ofertas que el humano no haya dado.',
      input: emailInput,
      summarize: ({ caseId: id, to, cc, subject, attachmentIds }) =>
        `Enviar un correo desde el caso ${id} a ${to.join(', ')}${cc.length ? ` (cc: ${cc.join(', ')})` : ''}, asunto ${q(subject)}${attachmentIds.length ? `, con ${attachmentIds.length} adjunto(s)` : ''}. El cliente lo recibe y no se puede retirar.`,
      preview: ({ to, cc, subject, body }) => ({ tipo: 'borrador', canal: 'email', para: to, ...(cc?.length && { cc }), asunto: subject, cuerpo: body }),
      applyEdit: applyEmailEdit,
      run: async ({ caseId: id, to, cc, subject, body, attachmentIds }, actor) => {
        if (attachmentIds.length) {
          const files = await client.getCaseFiles(actor, { caseId: id });
          const known = new Set((files?.files ?? []).map((f) => f.contentDocumentId));
          const bad = attachmentIds.filter((a) => !known.has(a));
          if (bad.length) throw Object.assign(new Error(`Adjuntos que no son archivos del caso: ${bad.join(', ')}. Usa solo contentDocumentId de get_case_files.`), { name: 'SalesforceError', status: 400 });
        }
        return writeResult(await client.sendCaseEmail(actor, { caseId: id, to, cc, subject, body, attachmentIds }), reg('Correo', `Correo enviado a ${to.join(', ')}`));
      },
    }),
    w({
      name: 'create_related_case',
      description:
        'Crea un caso hijo. mode «purchase»: caso de gestión de pedidos por necesidad de compra (el padre queda esperando caso relacionado). mode «derived»: mismo tipo que el padre, con motivo (Nueva peticion en el mismo hilo, Necesidad de compra u Otro). Puede disparar correos automáticos al cliente. Mira antes get_related_cases para no duplicar.',
      input: z.object({
        caseId,
        mode: z.enum(['purchase', 'derived']),
        subject: oneLine(255),
        description: plain(4000).optional(),
        reason: z.enum(['Nueva peticion en el mismo hilo', 'Necesidad de compra', 'Otro']).optional(),
      }),
      summarize: ({ caseId: id, mode, subject, reason }) =>
        `Crear un caso ${mode === 'purchase' ? 'de compra' : 'derivado'} del caso ${id} con asunto ${q(subject)}${mode === 'derived' && reason ? ` (motivo: ${reason})` : ''}.${mode === 'purchase' ? ' El caso padre quedará esperando al relacionado.' : ''} Puede enviar correos automáticos al cliente.`,
      run: async ({ caseId: id, mode, subject, description, reason }, actor) => {
        const r = await client.createRelatedCase(actor, { caseId: id, mode, subject, description, reason });
        return writeResult(r, reg('Caso', `Caso ${r?.number ?? ''} creado desde el caso ${id}`, await linkOf(client, actor, 'Case', r?.caseId), r?.number ? String(r.number) : undefined));
      },
    }),
    w({
      name: 'log_case_time',
      description: 'Registra tiempo invertido en un caso (minutos de 1 a 960 y un asunto). Solo suma; los minutos los dice el humano.',
      input: z.object({ caseId, minutes: z.number().int().min(1).max(960), subject: oneLine(120) }),
      summarize: ({ caseId: id, minutes, subject }) => `Registrar ${minutes} min en el caso ${id}: ${q(subject)}`,
      run: async ({ caseId: id, minutes, subject }, actor) => writeResult(await client.logCaseTime(actor, { caseId: id, minutes, subject })),
    }),
    w({
      name: 'create_work_order',
      description:
        'Crea una orden de trabajo del caso con asunto, descripción opcional y subtipo (Taller, On-site o Videollamada; en «Soporte técnico» solo Videollamada). Nunca activa el envío automático del informe. Mira antes get_case_work para no duplicarla; el contacto debe tener correo.',
      input: z.object({ caseId, subject: oneLine(255), description: plain(4000).optional(), workSubtype: z.enum(['Taller', 'On-site', 'Videollamada']) }),
      summarize: ({ caseId: id, subject, workSubtype }) => `Crear una orden de trabajo (${workSubtype}) en el caso ${id}: ${q(subject)}`,
      run: async ({ caseId: id, subject, description, workSubtype }, actor) => {
        const r = await client.createWorkOrder(actor, { caseId: id, subject, description, workSubtype });
        return writeResult(r, reg('Orden de trabajo', `Orden ${r?.number ?? ''} en el caso ${id}`, await linkOf(client, actor, 'WorkOrder', r?.id), r?.number ? String(r.number) : undefined));
      },
    }),
    w({
      name: 'link_asset',
      description: 'Vincula un equipo (asset) al caso. Cambia datos derivados del caso (garantía, cliente final) y puede tocar el equipo: confirma con el humano que es el equipo correcto, con el assetId de find_contact_asset o get_asset_history.',
      input: z.object({ caseId, assetId: sfId }),
      summarize: ({ caseId: id, assetId }) => `Vincular el equipo ${assetId} al caso ${id}. Recalcula garantía y datos del cliente final.`,
      run: async ({ caseId: id, assetId }, actor) => writeResult(await client.linkAsset(actor, { caseId: id, assetId })),
    }),
    // Supervisor only (see SF_SUPERVISOR_TOOLS in tools/groups.js).
    w({
      name: 'assign_case',
      description: 'Solo supervisores. Reasigna el caso a un usuario (005…) o una cola (00G…) concretos que el humano indica; no los inventes.',
      input: z.object({ caseId, ownerId: ownerRef }),
      summarize: ({ caseId: id, ownerId }) => `Reasignar el caso ${id} a ${ownerId}`,
      run: async ({ caseId: id, ownerId }, actor) => writeResult(await client.assignCase(actor, { caseId: id, ownerId })),
    }),
    w({
      name: 'create_service_appointment',
      description: 'Solo supervisores. Crea una cita de servicio SIN programar (sin hora de inicio; la programa el despacho) para un caso o una de sus órdenes de trabajo, con fechas de inicio más temprano y límite y duración en minutos.',
      input: z
        .object({
          caseId,
          workOrderId: sfId.optional().describe('Orden de trabajo del caso (get_case_work)'),
          subject: oneLine(255),
          earliestStart: z.iso.datetime({ offset: true }),
          dueDate: z.iso.datetime({ offset: true }),
          durationMinutes: z.number().int().min(15).max(1440),
        })
        .refine((v) => Date.parse(v.dueDate) > Date.parse(v.earliestStart), 'La fecha límite debe ser posterior al inicio más temprano'),
      summarize: ({ caseId: id, subject, earliestStart, dueDate, durationMinutes }) => `Crear una cita de servicio sin programar en el caso ${id}: ${q(subject)}, entre ${earliestStart} y ${dueDate}, ${durationMinutes} min`,
      run: async ({ caseId: id, workOrderId, subject, earliestStart, dueDate, durationMinutes }, actor) => {
        const r = await client.createServiceAppointment(actor, { caseId: id, workOrderId, subject, earliestStart, dueDate, durationMinutes });
        return writeResult(r, reg('Cita de servicio', `Cita ${r?.number ?? ''} en el caso ${id}`, await linkOf(client, actor, 'ServiceAppointment', r?.id), r?.number ? String(r.number) : undefined));
      },
    }),
  ];
}
