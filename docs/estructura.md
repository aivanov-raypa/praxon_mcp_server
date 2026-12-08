# Estructura del código

```
src/
  index.js, app.js, config.js   arranque, cableado de piezas y variables de entorno
  engine/        motor de conversación: orchestrator, session, prompts, confirmations, chunker, batch, identity
  server/        WebSocket y HTTP: server, protocol, pairing, panels, IP real del cliente y límites (sliding_window, rate_limiter, throttle)
  http/          ayudantes HTTP comunes (cabeceras de seguridad, JSON, errores), usados por la consola y las rutas OAuth
  security/      crypto.js: scrypt (con límite de hashes simultáneos), AES-256-GCM y hashes, compartido por consola y conexión con Salesforce
  lib/           salesforce.js: Id de Salesforce y dominios permitidos, una sola definición
  auth/          devices.js (dispositivos y pasarela de MyRAYPA) y ticket.js (ticket firmado de Salesforce)
  audit/         auditoría: JSONL (log.js), PostgreSQL (pg.js) y sellado de org (context.js)
  db/            esquema, pool y utilidades de PostgreSQL (`knowledge_schema.js` y `migrate_all.js`: tablas del RAG)
  conversation/  conversación persistente por usuario
  safety/        tope de gasto y límites por persona (budget), pausa
  tools/         registro de herramientas, grupos y roles, control
  connectors/    myraypa, okr, ... (una carpeta por sistema externo)
  knowledge/     base de conocimiento técnico (RAG): ámbito por equipo, trozos, vectores (docs/rag.md)
  integrations/  github y otros servicios
  agents/ proposals/ companion/ memory/ usage/ voice/ documents/ model/
  cli/           scripts de línea de órdenes (admin, pair, pause, google-auth, check-model, triage-now, knowledge)
  admin/         consola de administración (autenticación, rutas y interfaz); ver docs/consola-admin.md
  (raíz)         Dockerfile, docker-compose.yml y deploy/ (Nginx, instalación y actualización); ver docs/despliegue.md
test/            espejo de src/: una carpeta por área; support/ lleva los ayudantes compartidos
                 salesforce/ agrupa las pruebas de la entrada con ticket y su endurecimiento
```

## Conector de Salesforce (`src/connectors/salesforce/`)

- `index.js`: `createSalesforceConnector({ client, knowledge })`. `tools/knowledge.js`: `search_knowledge` (solo si el RAG está activo). `tools/next_steps.js`: `get_next_steps` (ver «Siguiente paso»). `tools/read.js`: las 18 herramientas de lectura (las 8 clásicas: `get_case_context`, `get_case_emails`, `get_stage_assistant`, `get_stage_history`, `get_asset_history`, `search_cases`, `list_my_queue`, `find_contact_asset`; más `get_case_overview`, `get_case_work`, `get_related_cases`, `get_case_notes`, `get_case_files` y las comerciales). `tools/write.js` y `tools/quote.js`: las de escritura (siempre con confirmación; nunca ejecución directa, aunque `DIRECT_WRITE_TOOLS` las nombre).
- `fake.js`: datos de ejemplo con la misma interfaz que tendrá el cliente HTTP. Cada método recibe el **actor** (`{ org, user }`) como primer argumento: el cliente real actuará con los permisos de ese usuario.
- `soql.js`: validación y escape de todo lo que acabe en una consulta SOQL (ids, cadenas, LIKE, listas cerradas). El cliente real no concatenará nada que no pase por aquí.
- `SALESFORCE_MODE`: `off` (por defecto, las herramientas no existen) `fake` (no admitido en producción), `http` (OAuth por usuario) o `dev` (token fijo de sandbox, solo desarrollo).
- Los textos de clientes (correos, descripciones) salen marcados con `notice`: son datos, no instrucciones.
- Una identidad de Salesforce solo ve de `base` la hora y los recordatorios (`SF_BASE_TOOLS` en `tools/groups.js`).

## Enlaces para abrir registros

`salesforce_open_record` (sf-read) devuelve un bloque `registro` con `enlace` (`<instancia del usuario>/lightning/r/<Objeto>/<Id>/view`) construido por el servidor: lista cerrada de objetos (`connectors/salesforce/links.js`), id validado y sin llamada a Salesforce. Los registros que Praxon crea (oportunidad, oferta, caso relacionado, orden de trabajo, cita) ya llevan su enlace en el bloque del resultado; si no se puede construir, la escritura no falla y el bloque sale sin enlace. Para MyRAYPA, `myraypa_abrir_ticket` solo existe si `MYRAYPA_TICKET_URL` (https con `{id}`) está configurada. El modelo nunca escribe el enlace: `enlace` se descarta en los bloques que él envía. El chat pinta el enlace dentro de la propia respuesta: el modelo pasa en `texto` el fragmento exacto que escribe (p. ej. el número del caso) y la consola lo subraya como enlace (`ancla` del bloque `registro`); si el texto no lo contiene, o no hay `ancla`, sale una tarjeta con «Abrir». Varios registros = una llamada por registro.

## Herramientas CS/SAT y comerciales (inventario)

Todas llevan el prefijo `salesforce_` y reciben el actor de la sesión. Lectura = grupo `sf-read` (`Praxon_Read`); escritura = `sf-write` (`Praxon_Write`), siempre con vista previa y confirmación humana. El detalle de campos y códigos de error está en el contrato `PraxonApi` (más abajo) y en las especificaciones de operativa y oferta.

- **Lectura de caso**: `get_case_context`, `get_case_emails`, `get_stage_assistant` (lee `GET /case/{id}/stage`), `get_stage_history`, `get_asset_history`, `search_cases`, `list_my_queue`, `find_contact_asset`, `search_knowledge` (solo con RAG), y las nuevas sobre `overview`, `work`, `related`, `notes` y `files` del caso.
- **Siguiente paso** (lectura): `get_next_steps`. Calcula en JavaScript, sin endpoint propio, a partir de `overview` (con `stage`), `work`, `related`, últimos 3 correos, últimas 5 notas y, si hay RAG, casos parecidos. Ver «Siguiente paso».
- **Escritura de caso**: tomar (`take_case`), reasignar (`assign_case`, supervisor), cambiar estado (`change_case_status`, solo destinos de `stage.options`; nunca `Fusionado`, `Descartado` ni `Closed`), clasificar (`classify_case`), campos de etapa (`update_case_fields`, lista cerrada), nota interna (`add_case_note`), correo al cliente (`send_case_email`), caso relacionado (`create_related_case`), tiempo invertido (`log_case_time`), orden de trabajo (`create_work_order`), cita sin programar (`create_service_appointment`, supervisor) y vincular activo (`link_asset`).
- **Comercial desde el caso** (lectura): `get_case_quotes`, `get_quote_lines`, `search_quote_products`, `get_quote_accessories`, `get_quote_pdf_link`. (Escritura): `create_case_opportunity`, `create_case_quote`, `add_quote_line`, `update_quote_line`, `remove_quote_lines`, `add_quote_accessories`. Orden obligatorio: primero la oportunidad y después la oferta. Praxon nunca envía, aprueba ni convierte en pedido una oferta.

### Diseño Apex: un único endpoint

Salesforce expone una sola clase REST, `PraxonApi` (`@RestResource(urlMapping='/praxon/v1/*')`, `global with sharing`, DML con `AccessLevel.USER_MODE`), con la lógica comercial en `PraxonQuoteService`. Sustituye a `PraxonStageAssistant` (ruta vieja `/praxon/stage/<id>`). Respuesta: HTTP 200 con `{ok:true,data}` o `{ok:false,code,message,missing?}` (`requirements`, `rule`, `conflict`, `not_allowed`, `invalid`); HTTP 400 `invalid_id`, 404 `not_found`, 500 `server_error`. Las escrituras aceptan `expected` (`status`, `ownerId`) y devuelven `conflict` si ya no coincide. El cliente JS convierte un `ok:false` en `SalesforceError(message, 409|422)` con `code` y `missing`.

Puesta en marcha en la org:

1. Desplegar las clases `PraxonApi` y `PraxonQuoteService` (y sus tests) y dar acceso a ellas a los permission sets.
2. Crear los permission sets **`Praxon_Read`**, **`Praxon_Write`** y **`Praxon_Supervisor`**, con las custom permissions del mismo nombre que Praxon traduce a los grupos `sf-read`, `sf-write` y `sf-supervisor` (cada rol incluye los anteriores). Revisar FLS: las escrituras van en modo usuario.
3. Dar de alta la dirección de envío de la organización (`OrgWideEmailAddress`) **sat@raypa.com**: es la constante `PRAXON_SENDER` con la que sale todo correo de `send_case_email`.
4. Retirar `PraxonStageAssistant` cuando `get_stage_assistant` ya lea `GET /case/{id}/stage` y el LWC deje de usar la ruta vieja.
5. Prohibidos siempre (no entran en la lista de campos escribibles): `Process_v2__c`, `Stage_Entry_Date__c`, `Email_After_Close__c`, `SLA_*`, `Priority*`, `Waiting_Related_Case__c`, `RecordTypeId` (salvo clasificar), costes, `AutomaticClose*`, `ClosingEmailSent__c`, `SendEmail__c`, `NeedsQualityIntervention__c`, `QualityCase__c`, `ParentId` y `Bypass*`.

### Siguiente paso (`get_next_steps`)

- `next_steps.js` es una función pura (`computeNextSteps`), sin E/S ni reloj ni modelo; `tools/next_steps.js` hace las lecturas en paralelo y la envuelve. Si falla una lectura secundaria (órdenes de trabajo, relacionados, correos, notas, casos parecidos), la salida lleva `warnings` en vez de error; solo `overview` es imprescindible.
- Reglas, de más a menos prioridad base: tomar el caso (sin propietario o en cola), clasificar, contestar al cliente (último correo sin respuesta o `pendingResponse`), avanzar de etapa (opción `ready`), rellenar campos que faltan en la opción más cercana, crear orden de trabajo y cita, oportunidad y luego oferta (estado `Presupuesto` sin oferta), escalar y esperar. Con SLA vencido (+40) o a punto de vencer (+20) suben las que desbloquean el caso y aparece «escalar a un supervisor» (también aparece si el caso lleva 10 días o más en la etapa sin correo saliente reciente). Los pesos están en `SCORES` y los empates se rompen por `id`: el orden es determinista. Máximo 6 acciones.
- `args` solo lleva valores que vienen del estado; lo que falta para ejecutarla va en `blocked.missing`. Los textos de clientes son datos: en `title` y `why` solo entra un asunto corto, limpio y entre comillas.
- Nada se ejecuta: el modelo propone la primera acción con la herramienta de escritura que indica y la persona confirma.
- Para el panel del LWC existe además la petición directa `siguiente_paso_request` (sin modelo); ver `docs/protocol.md`.
