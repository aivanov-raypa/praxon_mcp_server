# PostgreSQL y entrada con ticket de Salesforce

Rama `praxon_v2_salesforce`. Todo es opcional y está desactivado por defecto: sin `DATABASE_URL` ni `SF_TICKET_PUBLIC_KEY` Praxon funciona como antes.

## PostgreSQL
- `DATABASE_URL=postgres://usuario:clave@host:5432/praxon` (TLS obligatorio salvo `DATABASE_SSL=false`, solo para desarrollo local).
- El esquema (`src/db/schema.js`) se aplica solo al arrancar y es idempotente.
- `audit_events` es **append-only**: un trigger rechaza UPDATE, DELETE y TRUNCATE. El único borrado es la retención (`AUDIT_RETENTION_DAYS`) mediante `praxon_prune_audit()`.
  Recomendado: rol de migraciones dueño de las tablas; rol de la aplicación solo con `INSERT, SELECT` en `audit_events`, `SELECT, INSERT, UPDATE, DELETE` en `conversations` y `used_tickets`, y `EXECUTE` en `praxon_prune_audit`.
- `conversations`: historial por (org, usuario, sessionId); retención `CONVERSATION_RETENTION_DAYS` (15 por defecto). `forget({org,user})` para supresión.

## Ticket firmado
1. Apex firma un JWT RS256 con el certificado de la org. Claims: `iss`, `aud` (esta instancia), `org`, `sub` (Id de usuario), `email`, `roles` (Praxon_Read / Praxon_Write / Praxon_Supervisor), `jti` (≥16 caracteres, único), `iat`, `exp` (vida ≤ `SF_TICKET_MAX_LIFETIME_SECONDS`, 120 por defecto).
2. El LWC abre `wss://…/ws` con `new WebSocket(url, ['praxon.v1', ticket])`. Nunca el ticket en la URL. El servidor responde solo `praxon.v1`.
3. Praxon verifica: algoritmo RS256, firma (solo clave pública), emisor, destinatario, caducidad, org, origen (`Origin`) y uso único (`used_tickets`, o memoria sin PostgreSQL).
4. La conexión dura `SF_SESSION_MAX_MINUTES`; al acabar se cierra con 4401 y el LWC pide otro ticket.

Variables: `SF_TICKET_PUBLIC_KEY` (PEM de la clave o del certificado, con `\n` si va en una línea), `SF_TICKET_AUDIENCE`, `SF_TICKET_ISSUER`, `SF_ORG_ID`, `SF_ALLOWED_ORIGINS`.

## Seguridad (revisada por agentes independientes)
- La identidad `salesforce` solo puede `user_text`, `confirm` y `cancel`; nunca es aprobador, no recibe difusiones del equipo técnico y no puede usar paneles, propuestas, consumos, agentes ni voz.
- Los roles se traducen a grupos propios (`sf-read`, `sf-write`, `sf-supervisor`); sin ningún rol de Praxon no hay conexión. MyRAYPA no puede conceder esos grupos.
- El correo del ticket no se usa como identidad (es editable): el dueño de los datos es `sf:org:usuario`.
- Ticket: RS256 con claves públicas RSA ≥ 2048 (lista, para rotar), org obligatoria, ids de Salesforce validados, uso único con margen sobre el desfase de reloj.
- PostgreSQL: `DATABASE_MIGRATE_URL` (rol dueño, solo en `.env.migrate`, fuera del contenedor en marcha) aplica el esquema con `deploy/tools.sh`; la aplicación debe correr con un rol que solo tenga `INSERT, SELECT` en `audit_events` y `EXECUTE` en `praxon_prune_audit`. TLS verificado siempre (se ignora `sslmode` de la URL).
- Límite por persona de llamadas al modelo (`BUDGET_USER_MAX_CALLS_PER_MIN/HOUR/DAY`) y de conexiones simultáneas (`SF_MAX_CONNECTIONS_PER_USER`).

## Pendiente (siguientes pasos)
- Detrás de un proxy, el límite de intentos por IP necesita la IP real (X-Forwarded-For de un proxy de confianza).
- Registrar en la auditoría solo campos de una lista blanca (hoy `args` y `result` de herramientas van completos).
- Conectar `conversations.forget()` a la consola (supresión RGPD) y valorar pseudonimizar `user_id` en la auditoría.
- Pausa por usuario y reverificación de permisos contra Salesforce durante la sesión.
- No registrar la cabecera `Sec-WebSocket-Protocol` en los logs del proxy.
- Filtrado de herramientas por rol (`roles` ya viaja en la identidad) y notas/propuestas/topes de gasto/pausa por usuario.
- Añadir `org` a los eventos que emite el orquestador (hoy solo lo llevan los de entrada).
- Herramientas `salesforce_*` y OAuth por usuario hacia Salesforce.

## Roles de PostgreSQL (despliegue)
Ejecutar el esquema una sola vez con el rol dueño (`DATABASE_MIGRATE_URL`, nunca desde varias réplicas a la vez) y conceder al rol de la aplicación solo lo necesario:

```sql
grant select, insert on audit_events to praxon_app;
grant usage, select on sequence audit_events_id_seq to praxon_app;
grant select, insert, update, delete on conversations, used_tickets to praxon_app;
grant execute on function praxon_prune_audit(integer) to praxon_app;  -- o a un rol de retención aparte
```
La contraseña de `DATABASE_URL` debe ir codificada en porcentaje (`@`, `/`, `#`, `%`). `DATABASE_SSL=false` solo en local.
