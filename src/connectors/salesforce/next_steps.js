import { cut, stripUnsafe } from './text.js';

/**
 * "Siguiente paso" of a case: PURE ranking (no I/O, no clock, no model). Input: what the Salesforce reads returned.
 * Output: the closed shape of docs/protocol.md (`siguiente_paso`). Nothing is executed: every action is a proposal that,
 * if the agent accepts it, goes through the normal human confirmation. `args` only carry values that come from the state;
 * whatever is missing to run the action is listed in `blocked.missing` (never invented). Customer text is data: it is
 * never copied into `title` or `why` beyond a short, cleaned, quoted subject.
 */

export const MAX_ACTIONS = 6;
const SUBJECT_MAX = 60;
const NEAR_SLA_HOURS = 4;
const NEAR_SLA_RATIO = 0.2;
const STALLED_DAYS = 10;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** Registry names of the tools each action proposes (write tools are sf-write; the rest are read/no tool). */
export const TOOLS = {
  take: 'salesforce_take_case',
  assign: 'salesforce_assign_case',
  status: 'salesforce_change_case_status',
  classify: 'salesforce_classify_case',
  fields: 'salesforce_update_case_fields',
  email: 'salesforce_send_case_email',
  workOrder: 'salesforce_create_work_order',
  appointment: 'salesforce_create_service_appointment',
  opportunity: 'salesforce_create_case_opportunity',
  quote: 'salesforce_create_case_quote',
};

/** Explicit base scores (higher goes first). Ties break by id, so the order is deterministic. */
export const SCORES = {
  take: 90,
  classify: 85,
  reply_email: 80,
  advance_status: 70,
  fill_fields: 60,
  create_work_order: 55,
  create_appointment: 50,
  create_quote_opportunity: 45,
  create_quote: 44,
  escalate: 40,
  wait: 10,
};
/** Added to the actions that unblock the case when its SLA is breached or about to be. */
export const SLA_BOOST = { breached: 40, near: 20 };
const BOOSTED = new Set(['take', 'classify', 'reply_email', 'advance_status']);
const ESCALATE_BREACHED_SCORE = 65;

/** Destinations Praxon never proposes (spec: Fusionado/Descartado are destructive, Closed is Quality's, reopenings do not exist). */
const FORBIDDEN_STATUS = new Set(['Fusionado', 'Descartado', 'Closed']);
const DONE_CATEGORY = /^(completed|closed|canceled|cancelled|cannot complete)/i;

const clean = (v, max = SUBJECT_MAX) => cut(stripUnsafe(v).replace(/\s+/g, ' ').trim(), max, { ellipsis: true });
const quoted = (v) => {
  const t = clean(v).replace(/[«»]/g, '"');
  return t ? `«${t}»` : '';
};
const id15 = (v) => String(v ?? '').slice(0, 15);
const sameId = (a, b) => Boolean(a) && Boolean(b) && id15(a) === id15(b);
const asMs = (v) => (v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v));
const EMAIL = /[A-Z0-9._%+'-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const emailOf = (v) => String(v ?? '').match(EMAIL)?.[0]?.toLowerCase() ?? null;
const list = (v) => (Array.isArray(v) ? v : []);
const num = (n, d = 0) => (Number.isFinite(n) ? n : d);

function hoursText(h) {
  const a = Math.abs(h);
  if (a < 1) return 'menos de 1 h';
  if (a < 48) return `${Math.round(a)} h`;
  return `${Math.round(a / 24)} días`;
}

function slaOf(overview, now) {
  const sla = overview.sla ?? {};
  const due = sla.dueAt ? Date.parse(sla.dueAt) : NaN;
  const remaining = Number.isFinite(due) ? (due - now) / HOUR : null; // hours; negative = late
  const breached = sla.breached === true || (remaining !== null && remaining < 0 && sla.breached !== false);
  const limit = Math.max(NEAR_SLA_HOURS, Number.isFinite(sla.hours) ? sla.hours * NEAR_SLA_RATIO : 0);
  const near = !breached && remaining !== null && remaining <= limit;
  const text = breached ? (remaining !== null ? `SLA vencido hace ${hoursText(remaining)}` : 'SLA vencido') : near ? `SLA vence en ${hoursText(remaining)}` : null;
  return { breached, near, remaining, text };
}

/** Normalizes the emails read (newest first) into {incoming, from, subject, ms}. */
function emailsOf(emails) {
  return list(emails?.emails ?? emails)
    .map((e) => ({
      incoming: e.incoming === true || e.direction === 'incoming' || e.direction === 'inbound',
      from: e.from,
      to: e.to,
      subject: e.subject,
      ms: asMs(e.sentAt ?? e.date),
    }))
    .sort((a, b) => num(b.ms, 0) - num(a.ms, 0));
}

/** What a stage requirement message asks for (the Apex returns Spanish messages; apiNames of fields are matched against keyFields). */
function classifyMissing(msg, keyFields) {
  const text = String(msg ?? '');
  const apis = [...new Set([...(text.match(/\b[A-Za-z][A-Za-z0-9_]*__c\b/g) ?? []), ...keyFields.filter((k) => text === k)])];
  if (apis.length) return { type: 'field', fields: apis };
  if (keyFields.includes(text)) return { type: 'field', fields: [text] };
  if (/email saliente|correo saliente|enviar.*(email|correo)|outbound/i.test(text)) return { type: 'email' };
  if (/orden(es)? de trabajo|work order/i.test(text)) return { type: 'workOrder' };
  if (/cita|appointment/i.test(text)) return { type: 'appointment' };
  return { type: 'other', text };
}

/**
 * @param {{overview:object, work?:object, related?:object, emails?:object, notes?:object, similar?:object[], now:(number|Date|string), me?:string}} state
 *   `me` = Salesforce user id of whoever asks (to know if the case is theirs).
 */
export function computeNextSteps({ overview, work = null, related = null, emails = null, notes = null, similar = null, now, me = null } = {}) {
  if (!overview || typeof overview !== 'object') throw new TypeError('overview es obligatorio');
  const t = asMs(now);
  if (!Number.isFinite(t)) throw new TypeError('now no es válido');
  const caseId = overview.id;
  const number = clean(overview.number, 20);
  const closed = overview.isClosed === true;
  const status = overview.status;
  const statusLabel = clean(overview.statusLabel ?? status, 40);
  const owner = overview.owner ?? null;
  const ownerMe = owner?.type === 'user' && sameId(owner.id, me);
  const ownerFree = !owner || owner.type === 'queue' || !owner.id;
  const sla = slaOf(overview, t);
  const stage = overview.stage ?? {};
  const keyFields = list(stage.keyFields);
  const options = list(stage.options).filter((o) => o?.status && !FORBIDDEN_STATUS.has(o.status));
  const mails = emailsOf(emails);
  const lastMail = mails[0] ?? null;
  const contact = overview.contact ?? null;
  const daysInStage = overview.stageEntry && Number.isFinite(Date.parse(overview.stageEntry)) ? Math.max(0, Math.floor((t - Date.parse(overview.stageEntry)) / DAY)) : null;
  const stageTxt = daysInStage === null ? `en «${statusLabel}»` : `en «${statusLabel}» desde hace ${daysInStage} ${daysInStage === 1 ? 'día' : 'días'}`;
  const slaTxt = sla.text ? ` (${sla.text})` : '';

  const out = [];
  const add = (kind, key, score, a) => {
    const boosted = BOOSTED.has(kind) ? (sla.breached ? SLA_BOOST.breached : sla.near ? SLA_BOOST.near : 0) : 0;
    out.push({ id: key ? `${kind}:${key}` : kind, kind, title: a.title, why: a.why, tool: a.tool ?? null, args: a.args ?? {}, blocked: a.missing?.length ? { missing: a.missing } : null, risk: a.risk ?? 'write', score: score + boosted });
  };

  if (closed) {
    if (overview.emailAfterClose === true) {
      const to = [emailOf(contact?.email) ?? emailOf(lastMail?.incoming ? lastMail.from : null)].filter(Boolean);
      add('reply_email', 'after_close', SCORES.reply_email, {
        title: 'Contestar al cliente que ha escrito tras el cierre',
        why: `El caso está cerrado (${statusLabel}) pero el cliente ha escrito después del cierre; el caso no se reabre solo.`,
        tool: TOOLS.email,
        args: { caseId, ...(to.length && { to }) },
        missing: to.length ? [] : ['to'],
      });
    }
  } else {
    // 1. Nobody owns it: take it (Clasificacion also needs an owner that is a user).
    if (ownerFree) {
      add('take', '', SCORES.take, { title: 'Tomar el caso', why: `El caso está sin propietario (${owner?.name ? `cola ${clean(owner.name, 40)}` : 'sin asignar'}) ${stageTxt}${slaTxt}.`, tool: TOOLS.take, args: { caseId } });
    }

    // 2. Classification pending (F0): the record type is chosen by the agent.
    const classMissing = list(stage.classificationMissing).map((m) => clean(m, 80));
    if (stage.classification === true) {
      add('classify', '', SCORES.classify, {
        title: 'Clasificar el caso',
        why: `El caso está pendiente de clasificar ${stageTxt}${slaTxt}${classMissing.length ? `; falta: ${classMissing.join(', ')}` : ''}.`,
        tool: TOOLS.classify,
        args: { caseId },
        missing: ['recordType', ...classMissing],
      });
    }

    // 3. Customer waiting for an answer.
    const unanswered = lastMail ? lastMail.incoming || (overview.pendingResponse === true && lastMail.incoming !== false) : overview.pendingResponse === true;
    const replyReasons = [];
    if (unanswered) {
      const to = [emailOf(contact?.email) ?? (lastMail?.incoming ? emailOf(lastMail.from) : null)].filter(Boolean);
      const subj = lastMail?.subject ? clean(String(lastMail.subject).replace(/^((re|rv|fw|fwd)\s*:\s*)+/i, ''), 200) : '';
      const ago = lastMail && Number.isFinite(lastMail.ms) ? Math.max(0, Math.floor((t - lastMail.ms) / HOUR)) : null;
      replyReasons.push('unanswered');
      add('reply_email', '', SCORES.reply_email, {
        title: `Contestar al cliente${subj ? ` sobre ${quoted(subj)}` : ''}`,
        why: `El último correo del cliente no tiene respuesta${ago === null ? '' : ` (hace ${hoursText(ago)})`}${sla.text ? `; ${sla.text}` : ''}. Praxon redacta el borrador en el idioma del cliente y tú lo revisas antes de enviarlo.`,
        tool: TOOLS.email,
        args: { caseId, ...(to.length && { to }), ...(subj && { subject: `Re: ${subj}` }) },
        missing: to.length ? [] : ['to'],
      });
    }

    // 4. Stage options: advance when one is ready, otherwise show what is missing in the closest one.
    for (const o of options.filter((x) => x.ready === true).slice(0, 2)) {
      const warn = o.status === 'Pendiente aprobación o pago' ? ' Ojo: si el cliente no responde, el caso se cierra solo a las 96 h.' : '';
      add('advance_status', o.status, SCORES.advance_status, {
        title: `Avanzar a «${clean(o.label ?? o.status, 40)}»`,
        why: `Se cumplen los requisitos para pasar de «${statusLabel}» a «${clean(o.label ?? o.status, 40)}» ${stageTxt}${slaTxt}.${warn}`,
        tool: TOOLS.status,
        args: { caseId, status: o.status, expectedStatus: status },
      });
    }
    const pending = options.filter((o) => o.ready !== true && list(o.missing).length).sort((a, b) => a.missing.length - b.missing.length || String(a.status).localeCompare(String(b.status)));
    const near = pending[0] ?? null;
    let needEmail = false;
    let needWO = false;
    let needAppt = false;
    if (near) {
      const kinds = list(near.missing).map((m) => classifyMissing(m, keyFields));
      const fields = [...new Set(kinds.flatMap((k) => (k.type === 'field' ? k.fields : [])))];
      const others = kinds.filter((k) => k.type === 'other').map((k) => clean(k.text, 80));
      needEmail = kinds.some((k) => k.type === 'email');
      needWO = kinds.some((k) => k.type === 'workOrder');
      needAppt = kinds.some((k) => k.type === 'appointment');
      const label = clean(near.label ?? near.status, 40);
      if (fields.length) {
        add('fill_fields', near.status, SCORES.fill_fields, {
          title: `Rellenar los campos que faltan para pasar a «${label}»`,
          why: `Para pasar a «${label}» faltan: ${list(near.missing).map((m) => clean(m, 80)).join(' · ')} ${stageTxt}.`,
          tool: TOOLS.fields,
          args: { caseId, expectedStatus: status },
          missing: fields,
        });
      } else if (others.length) {
        add('wait', `missing:${near.status}`, SCORES.wait + 5, {
          title: `Cumplir los requisitos para pasar a «${label}»`,
          why: `Para pasar a «${label}» falta: ${others.join(' · ')}.`,
          tool: null,
          risk: 'read',
        });
      }
    }
    if (needEmail && !replyReasons.length) {
      const to = [emailOf(contact?.email)].filter(Boolean);
      add('reply_email', 'requirement', SCORES.reply_email - 15, {
        title: 'Enviar el correo al cliente que exige la etapa',
        why: `La etapa «${statusLabel}» exige un correo saliente al cliente para poder avanzar.`,
        tool: TOOLS.email,
        args: { caseId, ...(to.length && { to }) },
        missing: to.length ? [] : ['to'],
      });
    }

    // 5. Field service: work order / appointment.
    const wos = list(work?.workOrders);
    const appts = list(work?.appointments);
    const activeWOs = wos.filter((w) => !DONE_CATEGORY.test(String(w.statusCategory ?? '')));
    const noWO = wos.length === 0 && (overview.counts?.workOrders ?? 0) === 0;
    if (needWO || (noWO && ['Trabajando', 'Trabajando II'].includes(status))) {
      const missing = ['subject', 'workSubtype', ...(emailOf(contact?.email) ? [] : ['contact.email'])];
      add('create_work_order', '', SCORES.create_work_order, {
        title: 'Crear la orden de trabajo',
        why: needWO ? `La etapa «${statusLabel}» exige una orden de trabajo y el caso no tiene ninguna.` : `El caso está ${stageTxt} y no tiene ninguna orden de trabajo.`,
        tool: TOOLS.workOrder,
        args: { caseId },
        missing,
      });
    }
    const withoutAppt = activeWOs.filter((w) => !appts.some((a) => sameId(a.parentId, w.id) && !/^(canceled|cancelled)/i.test(String(a.statusCategory ?? a.status ?? ''))));
    if (needAppt || withoutAppt.length) {
      const wo = withoutAppt[0] ?? null;
      add('create_appointment', wo ? wo.id : '', SCORES.create_appointment, {
        title: wo ? `Crear la cita de servicio de la orden ${clean(wo.number, 20)}` : 'Crear la cita de servicio',
        why: wo ? `La orden de trabajo ${clean(wo.number, 20)} (${clean(wo.status, 30)}) no tiene cita de servicio.` : `La etapa «${statusLabel}» exige una cita de servicio.`,
        tool: TOOLS.appointment,
        args: { caseId, ...(wo && { workOrderId: wo.id }) },
        missing: ['subject', 'earliestStart', 'dueDate', 'durationMinutes', ...(wo ? [] : ['workOrderId'])],
      });
    }
    const unsigned = list(work?.serviceReports).filter((r) => r.isSigned === false);
    if (unsigned.length) {
      add('wait', 'signature', SCORES.wait + 8, {
        title: 'Esperar la firma del informe de servicio',
        why: `Hay ${unsigned.length} ${unsigned.length === 1 ? 'informe de servicio sin firmar' : 'informes de servicio sin firmar'}; sin la firma no se podrá cerrar el caso.`,
        tool: null,
        risk: 'read',
      });
    }

    // 6. Quote: opportunity first, then quote (a quote without opportunity breaks the handler).
    if (status === 'Presupuesto' && overview.hasQuote !== true) {
      const noAccount = !overview.account?.id;
      add('create_quote', 'opportunity', SCORES.create_quote_opportunity, {
        title: 'Crear la oportunidad del presupuesto',
        why: `El caso está en «${statusLabel}» ${daysInStage === null ? '' : `desde hace ${daysInStage} ${daysInStage === 1 ? 'día' : 'días'} `}y no tiene oferta; primero hace falta la oportunidad.`.replace('  ', ' '),
        tool: TOOLS.opportunity,
        args: { caseId },
        missing: noAccount ? ['account'] : [],
      });
      add('create_quote', 'quote', SCORES.create_quote, {
        title: 'Crear la oferta a partir de la oportunidad',
        why: 'Segundo paso, después de crear la oportunidad: la oferta necesita su id.',
        tool: TOOLS.quote,
        args: { caseId },
        missing: ['opportunityId'],
      });
    }

    // 7. Related case, quality, stalled case, SLA.
    if (overview.waitingRelatedCase === true) {
      const open = list(related?.children).filter((c) => c.status && !/^(solucionado|closed|descartado|fusionado)/i.test(String(c.status)));
      const names = open.slice(0, 2).map((c) => clean(c.number, 20)).filter(Boolean).join(', ');
      add('wait', 'related', SCORES.wait, {
        title: 'Esperar al caso relacionado',
        why: open.length ? `El caso espera a ${open.length === 1 ? 'un caso relacionado abierto' : `${open.length} casos relacionados abiertos`}${names ? ` (${names})` : ''}.` : 'El caso está marcado como esperando a un caso relacionado.',
        tool: null,
        risk: 'read',
      });
    }
    if (related?.quality?.needsIntervention === true) {
      add('escalate', 'quality', SCORES.escalate, {
        title: 'Revisar el caso de Calidad asociado',
        why: 'El caso necesita intervención de Calidad y no se podrá cerrar sin ella.',
        tool: null,
        risk: 'read',
      });
    }
    const lastOut = mails.find((m) => !m.incoming);
    if (sla.breached || (daysInStage !== null && daysInStage >= STALLED_DAYS && !(lastOut && t - lastOut.ms < 3 * DAY))) {
      add('escalate', 'supervisor', sla.breached ? ESCALATE_BREACHED_SCORE : SCORES.escalate, {
        title: 'Escalar a un supervisor',
        why: sla.breached ? `${sla.text}: conviene que lo vea un supervisor.` : `El caso lleva ${daysInStage} días ${stageTxt} sin correo saliente reciente.`,
        tool: TOOLS.assign,
        args: { caseId },
        missing: ['ownerId'],
      });
    }
  }

  const actions = out
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, MAX_ACTIONS)
    .map(({ score: _score, ...a }, i) => ({ id: a.id, rank: i + 1, kind: a.kind, title: a.title, why: a.why, tool: a.tool, args: a.args, blocked: a.blocked, risk: a.risk }));

  const lastNote = list(notes?.notes)[0];
  const noteMs = lastNote ? asMs(lastNote.createdAt) : NaN;
  const parts = [
    `Caso ${number || ''} ${closed ? `cerrado (${statusLabel})` : stageTxt}${slaTxt}.`.replace('  ', ' '),
    owner ? `Propietario: ${owner.type === 'queue' ? 'cola ' : ''}${clean(owner.name ?? '', 40) || 'sin nombre'}${ownerMe ? ' (tú)' : ''}.` : 'Sin propietario.',
    overview.pendingResponse === true ? 'Hay un correo pendiente de respuesta.' : null,
    Number.isFinite(noteMs) ? `Última nota interna hace ${hoursText((t - noteMs) / HOUR)}.` : null,
    actions.length ? `${actions.length} ${actions.length === 1 ? 'acción propuesta' : 'acciones propuestas'}.` : 'No hay acciones propuestas.',
  ].filter(Boolean);

  return {
    caseId,
    summary: parts.join(' '),
    state: { status, statusLabel, ownerMe, sla: overview.sla ?? null, pendingResponse: overview.pendingResponse === true },
    actions,
    similar: list(similar)
      .slice(0, 3)
      .map((s) => ({ number: clean(s.number, 20), subject: clean(s.subject, 120), solution: clean(s.solution, 300) })),
  };
}
