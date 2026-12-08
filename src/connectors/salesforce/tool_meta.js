import { CASE_FIELDS } from './tools/write.js';

/**
 * What each Salesforce tool touches, for the admin console's tool detail (it changes nothing at runtime).
 * `via`: how Praxon reaches Salesforce (REST data API with SOQL, or the PraxonApi Apex endpoint); `objects`: objects it reads or
 * changes; `writes`: the exact fields it can write (write tools only). Keep it in step with the Apex when a tool changes.
 */
const apex = (route) => `Apex PraxonApi · ${route}`;
const soql = 'API REST de datos (SOQL)';

export const SF_TOOL_META = {
  get_case_context: { via: soql, objects: ['Case', 'Account', 'Contact', 'Asset'] },
  get_case_emails: { via: soql, objects: ['EmailMessage'] },
  get_stage_assistant: { via: apex('GET /case/{id}/stage'), objects: ['Case', 'Case_Flow_*'] },
  get_stage_history: { via: soql, objects: ['Case_Stage_History__c'] },
  get_asset_history: { via: soql, objects: ['Asset', 'Case'] },
  search_cases: { via: soql, objects: ['Case'] },
  list_my_queue: { via: soql, objects: ['Case', 'Group (colas)'] },
  find_contact_asset: { via: soql, objects: ['Contact', 'Asset'] },
  get_case_overview: { via: apex('GET /case/{id}/overview'), objects: ['Case', 'Account', 'Contact', 'Asset', 'EmailMessage', 'WorkOrder', 'ServiceAppointment', 'TechnicianReport__c'] },
  get_case_work: { via: apex('GET /case/{id}/work'), objects: ['WorkOrder', 'ServiceAppointment', 'ServiceReport', 'TechnicianReport__c'] },
  get_related_cases: { via: apex('GET /case/{id}/related'), objects: ['Case'] },
  get_case_notes: { via: apex('GET /case/{id}/notes'), objects: ['FeedItem'] },
  get_case_files: { via: apex('GET /case/{id}/files'), objects: ['ContentDocumentLink', 'ContentVersion'] },
  get_case_quotes: { via: apex('GET /case/{id}/quotes'), objects: ['Opportunity', 'Quote'] },
  get_quote_lines: { via: apex('GET /quote/{id}/lines'), objects: ['Quote', 'QuoteLineItem'] },
  search_quote_products: { via: apex('GET /products/search'), objects: ['PricebookEntry', 'Product2'] },
  get_quote_accessories: { via: apex('GET /quote/{id}/accessories'), objects: ['RelationEquipmentAccessory__c', 'PricebookEntry'] },
  get_quote_pdf_link: { via: apex('GET /quote/{id}/pdf-link'), objects: ['Quote'], note: 'Solo devuelve la ruta de previsualización; no genera, adjunta ni envía el PDF.' },
  get_next_steps: { via: 'Combina las lecturas de resumen, trabajo, relacionados, correos y notas', objects: ['Case', 'EmailMessage', 'WorkOrder', 'ServiceAppointment', 'FeedItem'], note: 'No escribe nada: calcula acciones sugeridas con reglas.' },
  open_record: { via: 'Sin llamada a Salesforce', objects: ['Case', 'Account', 'Contact', 'Asset', 'WorkOrder', 'ServiceAppointment', 'Opportunity', 'Quote', 'Product2'], note: 'Construye el enlace con la instancia del usuario.' },
  search_knowledge: { via: 'Base de conocimiento de Praxon (RAG)', objects: ['Asset (para acotar al equipo del caso)'] },

  take_case: { via: apex('POST /case/{id}/take'), objects: ['Case'], writes: ['Case.OwnerId'] },
  assign_case: { via: apex('POST /case/{id}/assign'), objects: ['Case'], writes: ['Case.OwnerId'], note: 'Solo supervisores (custom permission Praxon_Supervisor).' },
  change_case_status: { via: apex('POST /case/{id}/status'), objects: ['Case', 'Case_Flow_*'], writes: ['Case.Status'], note: 'Solo destinos que el proceso de etapas permite y con los requisitos cumplidos; nunca Fusionado, Descartado ni estados cerrados.' },
  classify_case: { via: apex('POST /case/{id}/classify'), objects: ['Case'], writes: ['Case.RecordTypeId', 'Case.ContactId', 'Case.Description', 'Case.NewCaseType__c', 'Case.Priority'], note: 'Solo los 5 tipos de registro del flujo; si faltan requisitos se deshace.' },
  update_case_fields: { via: apex('POST /case/{id}/fields'), objects: ['Case'], writes: Object.keys(CASE_FIELDS).map((f) => `Case.${f}`), note: 'Lista cerrada; SATNotes__c solo añade al texto existente.' },
  add_case_note: { via: apex('POST /case/{id}/note'), objects: ['FeedItem'], writes: ['FeedItem.Body (publicación interna)'], note: 'Nunca avisa al cliente.' },
  send_case_email: { via: apex('POST /case/{id}/email'), objects: ['EmailMessage', 'ContentDocumentLink'], writes: ['EmailMessage (saliente, remitente sat@raypa.com)', 'Adjuntos ya vinculados al caso'], note: 'Destinatarios solo si ya constan en el caso o su cuenta (máx. 5).' },
  create_related_case: { via: apex('POST /case/{id}/related'), objects: ['Case'], writes: ['Case (nuevo: compra o derivado)'] },
  log_case_time: { via: apex('POST /case/{id}/time'), objects: ['InvestedTime__c'], writes: ['InvestedTime__c.MinutesTimeInvested__c', 'InvestedTime__c.Subject__c'] },
  create_work_order: { via: apex('POST /case/{id}/work-order'), objects: ['WorkOrder'], writes: ['WorkOrder.Subject', 'WorkOrder.Description', 'WorkOrder.Work_Subtype__c'] },
  create_service_appointment: { via: apex('POST /case/{id}/appointment'), objects: ['ServiceAppointment'], writes: ['ServiceAppointment (sin programar)'], note: 'Solo supervisores.' },
  link_asset: { via: apex('POST /case/{id}/asset'), objects: ['Case', 'Asset'], writes: ['Case.AssetId'] },
  create_case_opportunity: { via: apex('POST /case/{id}/opportunity'), objects: ['Opportunity', 'Case', 'Account'], writes: ['Opportunity (nueva, tipo SAT, etapa consulta)'] },
  create_case_quote: { via: apex('POST /case/{id}/quote'), objects: ['Quote', 'Opportunity', 'Case'], writes: ['Quote (nueva, estado Abierta)', 'Case.HasQuote__c', 'Case.Status'], note: 'Nunca la envía, aprueba ni convierte en pedido.' },
  add_quote_line: { via: apex('POST /quote/{id}/line'), objects: ['QuoteLineItem', 'PricebookEntry'], writes: ['QuoteLineItem.Quantity', 'QuoteLineItem.Discount'], note: 'Solo en ofertas Abiertas; no toca precios.' },
  update_quote_line: { via: apex('POST /quote/{id}/line/{lineId}'), objects: ['QuoteLineItem'], writes: ['QuoteLineItem.Quantity', 'QuoteLineItem.Discount'] },
  remove_quote_lines: { via: apex('POST /quote/{id}/lines/delete'), objects: ['QuoteLineItem'], writes: ['QuoteLineItem (borrado)'] },
  add_quote_accessories: { via: apex('POST /quote/{id}/accessories'), objects: ['QuoteLineItem', 'RelationEquipmentAccessory__c'], writes: ['QuoteLineItem (accesorios)'] },
};
