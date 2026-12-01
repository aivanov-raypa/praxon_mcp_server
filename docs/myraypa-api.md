# API de MyRAYPA para el asistente

**Estado: implementada** en `raypa-platform/backend` (rutas en `routes/assistant.routes.js`, montadas en `/api/assistant`;
lógica en `services/assistant/`). Es lo que consume `src/connectors/myraypa/client.js` (todas las rutas están en `ROUTES`).

El asistente habla con MyRAYPA **solo por esta API HTTP**, nunca directamente con MongoDB.

## Autenticación

Cabecera `Authorization: Bearer <ASSISTANT_API_TOKEN>`. No usa la cookie de sesión de los usuarios.
Variables del backend (`.env` de raypa-platform):

| Variable | Para qué |
|---|---|
| `ASSISTANT_API_TOKEN` | Credencial compartida con el servidor Praxon (`MYRAYPA_API_TOKEN`). Mínimo 32 caracteres. Sin ella la API responde 503 |
| `ASSISTANT_USER_EMAIL` | Usuario de MyRAYPA que figura como autor de lo que hace el asistente. Debe existir |

## Reglas que aplica la API (no el modelo)

- Un proyecto no existe para el asistente (no sale en listados, 404 por id) salvo que esté **activo** y tenga
  `aiAssistant.enabled = true`. Se configura con `PUT /api/projects/:id/ai-assistant` (solo propietario o admin) o con
  `node --env-file=.env scripts/assistant-enable-project.js` en el backend.
- Nivel de autonomía por proyecto: `consulta` < `tickets` < `agentes`. Fuera de nivel → 403. `agentes` exige repositorio.
- `updateProject` ignora `aiAssistant`: nadie lo activa editando el proyecto por la vía normal.
- Toda escritura recibe `origin` (`{ type: "voice-assistant", user, sessionId }`) y queda en el `activityLog` del ticket
  con `origin: "voice-assistant"`. Los comentarios se publican con el prefijo "Asistente de voz (a petición de …)".

## Modelo de datos (cómo se traduce)

- **Ticket id**: el `_id` de Mongo como texto. Los tickets no tienen número.
- **Prioridad**: `ninguna | baja | media | alta`. No existe "urgente": pedirlo devuelve 400 explicando las que hay.
- **Estado**: el título (o id) de una columna del proyecto, sin importar acentos ni mayúsculas ("en progreso").
  Los estados de cada proyecto salen en `GET /projects` (`estados`). Un estado inexistente devuelve 400 con la lista.
- **Completado**: `completado` (booleano) es independiente del estado, igual que el check de MyRAYPA.
- **Reordenar**: asigna `order` 0..n-1 a los tickets indicados. No cambia la prioridad.

## Rutas (prefijo `MYRAYPA_API_URL`, p. ej. `http://localhost:4000/api`)

| Método | Ruta | Cuerpo / query | Respuesta |
|---|---|---|---|
| GET | `/assistant/projects` | | `[{ id, nombre, autonomia, repo, ramaBase, estados:[{id,titulo}] }]` |
| GET | `/assistant/tickets` | `proyecto, estado, prioridad, asignado, texto, mostrar (abiertos\|completados\|todos), limit` | `{ total, tickets:[vista] }`, más prioritarios primero |
| GET | `/assistant/tickets/:id` | | vista + `descripcion`, `proyecto:{id,nombre,autonomia,repo,ramaBase}`, `comentarios` (últimos 5) |
| POST | `/assistant/tickets` | `{ proyectoId, titulo, descripcion?, prioridad?, asignado?, origin }` | 201 vista (estado = primera columna) |
| PATCH | `/assistant/tickets/:id` | `{ estado?, prioridad?, asignado?, completado?, origin }` | vista; 409 si no cambia nada |
| POST | `/assistant/tickets/:id/comments` | `{ texto, origin }` | 201 `{ ok, ticketId }` |
| GET | `/assistant/projects/:id/summary` | | `{ proyecto, abiertos, completados, porEstado, porPrioridad, prioritarios }` |
| PUT | `/assistant/projects/:id/priorities` | `{ orden:[ids], origin }` | `{ ok, proyecto, reordenados }` |
| POST | `/assistant/agent-runs` | `{ ticketId, tipo: mejora\|error, origin }` | 201 `{ runId, ticketId, tipo, estado, repo, ramaBase, rama, pullRequest, githubRunId, bloqueo }`; 409 si ya hay uno activo |
| GET | `/assistant/agent-runs` | `runId` o `ticketId` (el más reciente) | run o `null` |
| POST | `/assistant/agent-runs/:id/cancel` | `{ origin }` | run; 409 si ya terminó |
| PATCH | `/assistant/agent-runs/:id` | `{ estado?, rama?, prUrl?, githubRunId?, pregunta? }` | run. Callback para el workflow de GitHub |

Vista de ticket: `{ id, titulo, estado, estadoId, prioridad, completado, asignado, proyecto, proyectoId, vencimiento }`.

Errores: `{ "message": "..." }` con 400, 401, 403, 404, 409 o 503; el servidor Praxon los traduce a frases claras para la voz.

## Límites conocidos (v1)

- Los cambios hechos por el asistente emiten los eventos de socket de tickets (el tablero se actualiza en vivo) pero **no**
  generan notificaciones in-app ni emails.
- El autor en el historial es el usuario de `ASSISTANT_USER_EMAIL`; no hay un usuario "Agente IA" propio.
- El `AgentRun` se crea en MyRAYPA, pero el disparo del workflow de GitHub sigue en modo `fake` hasta que exista
  `praxon-agent.yml` en el repositorio (ver `GITHUB_MODE`).

## Roadmaps e hitos

Los roadmaps son independientes de los proyectos: un roadmap es visible para el asistente solo si el usuario al que representa es su creador o participante (no se incluyen los de visibilidad "empresa"). Modificarlo exige ser el creador o participante con permiso `edit`. El parámetro `proyecto` de `GET /roadmaps` solo filtra por vínculo, no concede acceso. Los hitos de proyecto sí dependen del proyecto (habilitado y autonomía `tickets` o superior). Las fechas son siempre `AAAA-MM-DD`.

| Método | Ruta | Uso |
|---|---|---|
| GET | `/api/assistant/roadmaps?proyecto=&texto=&limit=` | Lista de roadmaps visibles |
| GET | `/api/assistant/roadmaps/:id` | Detalle: bloques > tareas > subtareas e hitos |
| POST | `/api/assistant/roadmaps/:id/elementos` | Añadir bloque, tarea o subtarea (`tipo`, `padreId`, `titulo`, `inicio`, `fin`) |
| PATCH | `/api/assistant/roadmaps/:id/elementos/:elementId` | Cambiar título, fechas o `hecho` |
| POST/PATCH | `/api/assistant/roadmaps/:id/hitos[/:hitoId]` | Hitos del roadmap |
| GET/POST/PATCH | `/api/assistant/projects/:id/hitos[/:hitoId]` | Hitos del proyecto |

Herramientas: `listar_roadmaps`, `detalle_roadmap`, `listar_hitos_proyecto` (lectura); `actualizar_elemento_roadmap`, `anadir_elemento_roadmap`, `anadir_hito_roadmap`, `actualizar_hito_roadmap`, `anadir_hito_proyecto`, `actualizar_hito_proyecto` (escritura, con confirmación).

## Detalle ampliado, horas, etiquetas, checklist, campos, subtareas, participantes e informes

Escrituras: autonomía `tickets` o superior; todo queda en el `activityLog` con origen `voice-assistant`. Fechas `AAAA-MM-DD`.

| Método | Ruta | Cuerpo / query |
|---|---|---|
| GET | `/assistant/tickets/:id/adjuntos` | Adjuntos del ticket y de sus comentarios, numerados (`n`, nombre, tipo, tamaño, origen, `legible`) |
| GET | `/assistant/tickets/:id/adjuntos/:ref` | Texto de un adjunto (`ref` = número o parte del nombre; `?desde=` para paginar). PDF, Word, Excel/CSV y texto; 415 si no es legible, 413 si pesa más de 15 MB |
| POST | `/assistant/tickets/:id/adjuntos` | Adjunta un documento (`nombre`, `contenidoBase64`, `destino` ticket o comentario, `comentario?`). Solo `.md`, `.txt` o `.pdf` (se comprueba por sus bytes), máx. 5 MB, requiere autonomía `tickets`; la clave queda bajo `ticket_assets/`. El asistente solo añade: no borra ni sustituye |
| GET | `/assistant/tickets/:id/detalle` | Todo el ticket: horas, etiquetas, checklist, campos, participantes, subtareas |
| PATCH | `/assistant/tickets/:id/fechas` | `{ inicio?, vencimiento?, estimadoHoras? }` (`null` borra) |
| POST | `/assistant/tickets/:id/horas` | `{ horas (0-24], nota?, fecha?, usuario? }` |
| PATCH | `/assistant/tickets/:id/etiquetas` | `{ anadir?: [nombre], quitar?: [nombre] }` (deben existir en el proyecto) |
| POST | `/assistant/tickets/:id/checklist` | `{ texto }` |
| PATCH | `/assistant/tickets/:id/checklist/:itemId` | `{ completado?, texto? }`; `itemId` = id, número o parte del texto |
| PUT | `/assistant/tickets/:id/campos` | `{ campo, valor }` validado según el tipo del campo |
| POST | `/assistant/tickets/:id/subtareas` | `{ titulo, prioridad?, asignado?, vencimiento? }` (un solo nivel) |
| PATCH | `/assistant/tickets/:id/participantes` | `{ anadir?, quitar? }` |
| GET | `/assistant/projects/:id/etiquetas` · `/campos` · `/miembros` | Catálogos del proyecto |
| GET | `/assistant/projects/:id/informe?desde=&hasta=` | Abiertos/completados, por estado y prioridad, vencidos, horas por persona, desviaciones |
| GET | `/assistant/informes/carga?proyecto=` | Carga por persona |
| GET | `/assistant/informes/horas?proyecto=&usuario=&desde=&hasta=` | Horas por persona y proyecto |

Las horas se atribuyen a `usuario` si se indica; si no, al usuario técnico del asistente (con la nota "apuntado por el asistente").

## Habilitar proyectos para el asistente

- **En bloque:** MyRAYPA › Configuración › Asistente de voz (solo administradores). Tabla con todos los proyectos activos:
  habilitar, nivel de autonomía y repositorio de los agentes, con acciones sobre varios proyectos a la vez
  (`GET /api/assistant-admin/overview` y `PUT /api/assistant-admin/projects`, sesión de administrador).
- **Por proyecto:** pestaña Asistente de los ajustes del proyecto (también la rama base y el entorno de pruebas).
- **Por consola:** `node --env-file=.env scripts/assistant-enable-project.js --list` en el backend.


## Emparejamiento de móviles y usuario por dispositivo

Los móviles se emparejan desde MyRAYPA (Configuración > Asistente de voz > Dispositivos, solo administradores):

1. El administrador pulsa "Emparejar un móvil": MyRAYPA genera un código de 8 caracteres de un solo uso (caduca a los 5 minutos, se guarda su hash) y lo muestra como QR `praxon://pair?v=2&u=<wss://…/ws>&c=<código>`.
2. La app escanea el QR y hace `POST <servidor Praxon>/pair/redeem {code, deviceName}` (límite de 10 intentos por IP cada 10 minutos). El servidor Praxon lo canjea en MyRAYPA con su credencial de servicio y devuelve a la app un token propio (`pxd_…`). MyRAYPA solo guarda su hash.
3. En cada conexión el servidor Praxon verifica el token en MyRAYPA (`POST /api/assistant/devices/verify`, caché de 60 s) y actúa como el usuario del dispositivo: las llamadas a la API llevan `X-Assistant-User: <email>`. MyRAYPA solo lo acepta si ese usuario tiene un dispositivo activo.

### Permisos por grupos de herramientas

Quien tiene un dispositivo emparejado no tiene por ello todas las herramientas. `verify` devuelve además `groups` y cada herramienta pertenece a un grupo (`src/tools/groups.js`):

| Grupo | Qué cubre | Quién lo tiene |
|---|---|---|
| `base` | recordatorios, notas, hora, pantalla, deshacer | cualquiera con dispositivo |
| `tickets` | tickets, proyectos, roadmaps, informes, propuestas | cualquiera con dispositivo |
| `agentes` | lanzar agentes, seguimiento, código, commits y PR | solo por concesión de un administrador |
| `google` | agenda y correo | solo por concesión de un administrador |
| `okr-consulta` | consultar los OKR: propios y de la rama del organigrama (equipo, personas, aprobaciones, panel, resumen, evolución, directorio, KPIs) | derivado: acceso de la persona al módulo OKR (no se asigna a mano) |
| `okr-escritura` | crear, editar y gestionar OKR (asignar, aprobar, devolver, cerrar, trasladar, borrar borradores), check-ins e hitos; siempre con confirmación | derivado igual; qué objetivos puede tocar lo decide el servicio de OKR |

- MyRAYPA los guarda en `AssistantAccess` y se asignan en Configuración › Asistente de voz › Permisos por persona (`GET/PUT /api/assistant-admin/access`).
- Praxon solo ofrece al modelo las herramientas de los grupos de la sesión, y las comprueba otra vez al ejecutar y al confirmar. Un cambio de permisos vale en menos de un minuto (reverificación cada 60 s).
- MyRAYPA los vuelve a exigir en `/api/assistant`: `tickets` para `/projects`, `/tickets`, `/roadmaps` e `/informes`, y `agentes` para `/agent-runs`. La credencial de servicio sin `X-Assistant-User` (revisión automática, callback del workflow) tiene acceso completo.
- Una herramienta que no figure en la tabla de Praxon se trata como `agentes`. Si `verify` no trae `groups` (MyRAYPA antiguo) se aplica solo `base` y `tickets`.
- OKR (solo lectura): `GET /api/assistant/okr/objectives?quarter=`, `/okr/objectives/:id`, `/okr/planning?quarter=` y `/okr/results/closed?limit=`. Exigen el grupo `okr-consulta`, vuelven a comprobar el acceso al módulo y usan los servicios de OKR con el contexto de la persona (visibilidad N1/N2, rama y administración como en la web). Las respuestas son compactas: porcentajes, salud en español y textos acotados. Herramientas de Praxon: `okr_mis_objetivos`, `okr_detalle_objetivo`, `okr_estado_planificacion` y `okr_resultados_cierre`. La revisión automática no las ve.
- OKR (escritura acotada): `PUT /api/assistant/okr/krs/:id/checkin` (`period` AAAA-MM por defecto el mes en curso, `value`, `forecastStatus` on_track/at_risk/off_track, `forecastPct`, `comment` ≤500, `nextAction` ≤300; al menos un dato) y `PUT /api/assistant/okr/krs/:id/milestone` (`done`, `evidence` ≤300). Exigen `okr-escritura` y reutilizan `review.saveCheckin` / `review.setMilestone` con el contexto de la persona: objetivo aprobado, mes ya iniciado, valor solo en KR manuales y permiso por objetivo como en la web. El autor queda como «<nombre> (asistente de voz)». Herramientas de Praxon: `okr_registrar_checkin` y `okr_marcar_hito`, siempre con confirmación (el resumen nombra KR, objetivo, mes y datos, y se rechaza antes de preguntar lo que MyRAYPA no admitiría). 
- OKR (consulta ampliada, `okr-consulta`): `GET /api/assistant/okr/directory?q=`, `/okr/team?quarter=&userId=`, `/okr/people/:userId/objectives`, `/okr/people/:userId/evolution?from=&to=` (`me` = el propio usuario), `/okr/approvals`, `/okr/panel`, `/okr/summary`, `/okr/quarters`, `/okr/projects`, `/okr/kpis` y `POST /okr/review` (revisión de redacción con la IA de OKR; mismo presupuesto y límite que «Revisar con IA»; no modifica nada). Todo pasa por los servicios de OKR con el contexto de la persona, así que la visibilidad es la de la web. De los KPI solo salen nombre, unidad, sentido y dimensiones, nunca la consulta. Herramientas: `okr_directorio_okr`, `okr_equipo_okr`, `okr_objetivos_persona`, `okr_evolucion_okr`, `okr_aprobaciones_okr`, `okr_panel_okr`, `okr_resumen_okr`, `okr_trimestres_okr`, `okr_proyectos_okr`, `okr_kpis_okr` y `okr_revisar_objetivo`.
- OKR (gestión, `okr-escritura`): `POST /okr/objectives` (crear), `PATCH /okr/objectives/:id` (título, descripción, superior y KR con `addKrs`/`updateKrs`/`removeKrIds`: los KR no mencionados se conservan con todos sus ajustes), `DELETE /okr/objectives/:id` (solo Propuesta y sin derivados), `POST .../assign`, `PUT .../project`, `POST .../approve`, `.../return` (motivo obligatorio), `.../close`, `.../rollover`, `DELETE /okr/krs/:id/checkins/:period` y `PUT /okr/krs/:id/verify`. Cada una delega en el servicio de OKR, que decide por objetivo y persona (propietario, aprobadores N1/N2, ventana de planificación, rama); el autor queda como «<nombre> (asistente de voz)». Herramientas de Praxon: `okr_crear_objetivo`, `okr_editar_objetivo`, `okr_asignar_objetivo`, `okr_vincular_proyecto` y, con confirmación reforzada (texto «Acción delicada», una por una, nunca directas), `okr_aprobar_objetivo`, `okr_devolver_objetivo`, `okr_cerrar_objetivo`, `okr_trasladar_objetivo`, `okr_borrar_objetivo`, `okr_borrar_checkin` y `okr_verificar_hito`.
- Fuera de alcance a propósito: la administración del módulo OKR (KPIs, ajustes, importación, depuración, responsables, salud de la organización, cierre de trimestre). No hay herramientas ni rutas de asistente para ello.
- Despliegue: actualiza MyRAYPA antes que Praxon. Mientras no se asignen permisos, nadie salvo los correos de `ASSISTANT_FULL_ACCESS_EMAILS` (variable de MyRAYPA, separados por comas) tiene `agentes` ni `google`: ponte ahí tú al desplegar para no perderlos.
4. Panel Móviles de la app: `GET /api/assistant/devices/mine` lista los dispositivos activos del usuario que actúa y `POST /api/assistant/devices/:id/revoke` revoca uno. Ambos solo ven y tocan los dispositivos de ese usuario; si el id es de otro, responde 404.
5. Revocar un dispositivo en MyRAYPA corta su conexión en menos de un minuto.

Variables de entorno:

- MyRAYPA: `ASSISTANT_PUBLIC_URL` (dirección pública del servidor Praxon, `wss://praxon.ejemplo.com/ws`; si falta, la página pide escribirla).
- Praxon: `ALLOW_LEGACY_TOKEN` (por defecto `false`; el `PRAXON_TOKEN` compartido y el QR de la consola son solo para desarrollo. Déjalo en `false`).
- Praxon: `MERGE_ALLOWED_USERS` (correos separados por comas que pueden fusionar PRs o pedir cambios; vacío = cualquier dispositivo emparejado), `AUTH_FAIL_MAX` / `AUTH_FAIL_WINDOW_MINUTES` (bloqueo por IP tras intentos fallidos), `AUDIT_TEXT_MAX_CHARS` (texto del usuario que se guarda en el log; 0 = nada) y `AUDIT_RETENTION_DAYS`.
- Control de acceso: el asistente solo ve proyectos y tickets a los que tiene acceso el usuario del dispositivo (propietario o miembro del proyecto; participante, asignado o creador del ticket). El usuario de servicio (`ASSISTANT_USER_EMAIL`) debe ser miembro de los proyectos que Praxon deba vigilar sin dispositivo.

Limitaciones conocidas: las propuestas de la revisión automática se calculan y se ejecutan como el usuario de servicio (`ASSISTANT_USER_EMAIL`), no por usuario; cualquier móvil emparejado las ve y puede aprobarlas. El emparejamiento está limitado a administradores porque la autorización del asistente es por proyecto habilitado, no por pertenencia al proyecto.


### Praxon desde la web de MyRAYPA (chat de texto)

Las personas no emparejan ningún dispositivo: abren el chat desde el icono de Praxon de la barra superior de MyRAYPA.

```
navegador ──WS + cookie de sesión──▶ MyRAYPA /api/assistant/ws ──WS + GATEWAY_TOKEN + X-Praxon-User──▶ Praxon /ws
```

- **Permiso**: "Praxon web" por persona (Configuración › Asistente de voz › Permisos por persona). Sin él no se muestra el icono, no se descarga el código del chat ni se abre ninguna conexión (el flag `praxonWeb` viaja en la sesión que ya se carga). Bloqueados y clientes nunca; los correos de `ASSISTANT_FULL_ACCESS_EMAILS` siempre.
- **Pasarela de MyRAYPA** (`libs/assistantWebGateway.js`, sin dependencias nuevas): comprueba el origen de la página (los del CORS + `ASSISTANT_WS_ORIGINS`), la cookie JWT y el permiso; máximo 3 conexiones por persona y 8 h por conexión; cada minuto revalida (bloqueo o permiso retirado corta la conexión). La cookie no se reenvía a Praxon.
- **Praxon** (`GATEWAY_TOKEN`, mínimo 32 caracteres): con ese secreto y `X-Praxon-User` pregunta a `POST /assistant/users/verify {email}` (credencial de servicio) y recibe `{ ok, email, username, groups, webEnabled }`. Identidad `gateway`, clave `web:<correo>`. Un secreto válido sin acceso responde 403 y no cuenta en el limitador por IP (todo el tráfico web llega desde la IP de MyRAYPA); un secreto inválido, 401.
- **Aislamiento**: desde la web solo se aceptan `user_text`, `confirm` y `cancel`; se descarta el audio y el contexto de PR (salvo grupo `agentes`); las difusiones (`broadcast`) no llegan a clientes web; notas globales, propuestas y revisión automática solo con `agentes`; `canApprove` es falso sin `agentes`.
- `assistantAuth` acepta `X-Assistant-User` de una persona con dispositivo activo **o** acceso web.

Variables de entorno:

| Dónde | Variable | Para qué |
|---|---|---|
| MyRAYPA | `ASSISTANT_GATEWAY_TOKEN` (≥32) | secreto de la pasarela hacia Praxon; el mismo valor que `GATEWAY_TOKEN` en Praxon |
| MyRAYPA | `ASSISTANT_WS_URL` | URL del WebSocket de Praxon, p. ej. `ws://praxon:8080/ws` |
| MyRAYPA | `ASSISTANT_WS_ORIGINS` (opcional) | orígenes extra permitidos, separados por comas |
| Praxon | `GATEWAY_TOKEN` (≥32) | activa la entrada de la pasarela |

Si falta alguna, la pasarela responde 503 y Praxon no admite conexiones web. Si el proxy inverso de MyRAYPA no reenvía WebSocket, hay que habilitar la actualización de `Upgrade` en `/api/assistant/ws`.

**Orden de despliegue**: MyRAYPA primero (permiso, ruta `/users/verify`, pasarela), después Praxon. Para usar el chat se concede "Praxon web" a cada persona.

### Historial del chat web

El chat web guarda lo que la persona ve en pantalla (sus mensajes, las respuestas, las tarjetas y «Confirmado/Cancelado») en MyRAYPA, colección `PraxonWebMessage`: privado de cada persona, caduca solo a los 90 días (TTL) y con tope de 2000 mensajes por persona. Rutas `/api/assistant-web/history` con cookie de sesión y permiso «Praxon web»: `GET ?before=&limit=` (50 como máximo, de más reciente a más antiguo, con `hasMore`), `POST` (lote de hasta 20 entradas validadas) y `DELETE` (vacía el suyo). No es el contexto del modelo: Praxon sigue recordando solo los últimos `MAX_HISTORY_MESSAGES` (40) mientras la sesión viva en memoria, y el navegador recuerda el id de sesión para retomarla tras recargar.

## Acceso al código (`codigo`)

`GET /assistant/projects` incluye `codigo` (booleano) por proyecto. El conector `github` solo consulta el repositorio de un proyecto si tiene `repo` y `codigo !== false`; el modelo indica el proyecto, nunca el repositorio. En MyRAYPA se controla con `aiAssistant.codeAccess` (por proyecto, valor por defecto `true`) y los valores por defecto globales en Configuración › Asistente de voz (`/api/assistant-admin/defaults`).

## Contexto, comentarios e imágenes (asistente)

- `aiAssistant.context` (proyecto): texto breve que explica qué módulo es el repositorio; llega al modelo como `proyecto.contexto` en el detalle del ticket.
- `GET /tickets` acepta `comentadosDesde` (ISO) y cada ticket devuelve `ultimoComentario { fecha, delAsistente }`: base de la re-revisión por comentario nuevo.
- Imágenes: las `<img>` del cuerpo de descripción/comentarios no son adjuntos. El servidor deriva la clave del bucket propio (solo `ticket_assets/`), comprueba la firma del archivo (png/jpeg/gif/webp, máx. 5 MB) y nunca descarga URLs arbitrarias. Herramienta: `ver_imagen_ticket`.
