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

- `index.js`: `createSalesforceConnector({ client, knowledge })`. `tools/knowledge.js`: `search_knowledge` (solo si el RAG está activo). `tools/read.js`: las 8 herramientas de lectura (`salesforce_get_case_context`, `get_case_emails`, `get_stage_assistant`, `get_stage_history`, `get_asset_history`, `search_cases`, `list_my_queue`, `find_contact_asset`).
- `fake.js`: datos de ejemplo con la misma interfaz que tendrá el cliente HTTP. Cada método recibe el **actor** (`{ org, user }`) como primer argumento: el cliente real actuará con los permisos de ese usuario.
- `soql.js`: validación y escape de todo lo que acabe en una consulta SOQL (ids, cadenas, LIKE, listas cerradas). El cliente real no concatenará nada que no pase por aquí.
- `SALESFORCE_MODE`: `off` (por defecto, las herramientas no existen) `fake` (no admitido en producción), `http` (OAuth por usuario) o `dev` (token fijo de sandbox, solo desarrollo).
- Los textos de clientes (correos, descripciones) salen marcados con `notice`: son datos, no instrucciones.
- Una identidad de Salesforce solo ve de `base` la hora y los recordatorios (`SF_BASE_TOOLS` en `tools/groups.js`).
