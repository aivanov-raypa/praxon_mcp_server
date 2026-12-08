# Consola de administración de Praxon

Página web servida por el propio Praxon en `/admin` (no es otro servicio). Solo existe si están `DATABASE_URL` y `ADMIN_ENCRYPTION_KEY`.

## Activarla

1. Genera la clave que cifra los secretos TOTP: `openssl rand -hex 32` y ponla en `ADMIN_ENCRYPTION_KEY`. Si la pierdes hay que recrear los administradores.
2. Elige el segundo factor con `ADMIN_2FA`:
   - `totp` (por defecto): app autenticadora (Google Authenticator, Microsoft Authenticator, etc.).
   - `email`: código de 6 dígitos enviado por SMTP en cada acceso. Necesita `EMAIL_SMTP`, `EMAIL_SMTP_PORT`, `EMAIL_SMTP_SECURE`, `EMAIL_USER`, `EMAIL_PASS` y `EMAIL_FROM` (mismos nombres que en MyRAYPA, pero con una cuenta de correo propia de esta instancia). TLS obligatorio y verificado.
3. Crea los administradores (máximo 10, lo impone la base de datos; después se gestionan desde la consola, en Administradores): `bash deploy/tools.sh node src/cli/admin.js create ana@raypa.com` (en el servidor, dentro de `/opt/praxon`).
   Pide la contraseña (mínimo 14 caracteres). Con `totp` muestra un QR para la app; con `email` no hace falta nada más.
   Otros comandos: `list`, `unlock`, `remove`. Si alguien te bloquea una cuenta, `unlock` en el servidor la libera.
4. Ponla detrás de TLS (proxy inverso) y define `ADMIN_TRUST_PROXY=1`; si no, todos los clientes comparten la IP del proxy y el límite por IP se convierte en un único cupo.
   La cookie de sesión es `Secure` salvo que pongas `ADMIN_INSECURE_COOKIE=true` (solo desarrollo).

## Seguridad

- Acceso = contraseña (scrypt) + segundo factor. Mismo error genérico para cualquier fallo.
- **TOTP (RFC 6238):** cada código sirve una sola vez (anti-repetición).
- **Correo:** el código es aleatorio, de un solo uso, caduca a los 5 minutos y admite 5 intentos; solo se guarda su HMAC. La respuesta al primer paso es siempre la misma (exista o no la cuenta, sea correcta o no la contraseña) y no espera al envío, así que no revela nada. Máximo 5 códigos por hora y administrador. Un correo comprometido solo basta si además se conoce la contraseña, pero el correo es un factor más débil que la app autenticadora.
- Bloqueo de 15 minutos tras `ADMIN_LOGIN_MAX_FAILURES` (5) fallos y límite por IP. El contador se reinicia al caducar el bloqueo.
- Sesión: token aleatorio de 256 bits en cookie `HttpOnly; SameSite=Strict; Path=/admin`; solo se guarda su SHA-256. Caduca a los `ADMIN_SESSION_MINUTES` (60) y por inactividad a los `ADMIN_IDLE_MINUTES` (15).
- Los cambios exigen la cabecera `X-CSRF-Token` y `application/json`.
- CSP estricta (`script-src 'self'`, sin código en línea), `frame-ancestors 'none'`, `no-store`. La página nunca construye HTML con datos.
- Todo queda auditado (`admin_login`, `admin_login_failed`, `admin_code_sent`, `admin_code_failed`, `admin_logout`, `admin_audit_viewed`, `admin_tool_toggled`, `admin_knowledge_uploaded|approved|superseded|change_refused`, `pause_on/off`, `admin_created/removed/unlocked`). Nunca se registran contraseñas, códigos ni tokens.

## Secciones

| Sección | Qué hace |
| --- | --- |
| Estado | Interruptor de pausa de emergencia, presupuesto de IA del día y contadores de herramientas. |
| Auditoría | Visor de solo lectura con filtros (evento, org, usuario, texto, fecha). |
| Herramientas | Activar y desactivar las herramientas registradas. Van agrupadas por conector, plegadas por defecto, con buscador (sin distinguir acentos), filtros por riesgo y estado, y botones para expandir o colapsar todo. Solo puede restringir lo que ya existe. |
| Conocimiento | Subir documentos técnicos (PDF con texto, TXT, Markdown) con su equipo, revisar el texto extraído, aprobar y retirar. Solo aparece activa con `RAG_ENABLED=true` (ver `docs/rag.md`). |

## Cómo está hecha

- **Servidor:** `src/admin/router.js` es una app Express que atiende solo `/admin`. Cada endpoint de la API es un módulo pequeño en `src/admin/routes/`, registrado en `src/admin/index.js`. Todo lo que está bajo `/admin/api` exige sesión (cookie HttpOnly, SameSite=Strict) y, para cambiar algo, el token CSRF. Solo el inicio de sesión es público.
- **Interfaz:** `admin-ui/` es un proyecto aparte (React, react-router, Tailwind y Axios, compilado con Vite). Express sirve el resultado compilado (`admin-ui/dist`): los ficheros con nombre con hash, y la página única para las rutas de la app. Cualquier otro fichero es un 404.
- **Una página nueva:** una ruta en `admin-ui/src/App.jsx`, un enlace en `Shell.jsx` y un endpoint en `src/admin/routes/`.
- **Desarrollo:** `npm run admin-ui:install` y `npm run admin-ui:dev` (servidor de Vite en el puerto 5173 con proxy a Praxon en el 8080). Pruebas: `npm run admin-ui:test`.
- **Producción:** el `Dockerfile` compila la interfaz en una primera etapa y copia solo `dist` a la imagen. Sin compilar (`npm run admin-ui:build`), `/admin` responde 503 con un aviso.
- **Diseño:** copia el de la app móvil (`praxon_mobile_app/android`): la misma paleta (grafito, hueso y ámbar para avisos), rótulos técnicos en monoespaciada, paneles con las esquinas marcadas, chips con borde fino y el menú lateral flotante con insignia. Las piezas animadas (orbe HUD, radar, dial con marcas, barra de escaneo, regla de marcas) están en `admin-ui/src/hud.jsx` y `Gauge.jsx`; solo se animan mientras se ven y respetan «reducir movimiento». Las fuentes son las del sistema.
- **Seguridad de la página:** la CSP no permite scripts ni estilos incrustados, ni fuentes de otros orígenes.

## Menú completo, chat y administradores

El menú lateral reproduce el de la app móvil: **Asistente, Hoy, Trabajo, Agentes, Consumos, Auditoría, Móviles, Herramientas, Conocimiento, Memoria, Estado y Admins**. Usan los mismos servicios que la app, así que desde la web se puede probar y gestionar todo. Las secciones que dependen de MyRAYPA (Agentes, Trabajo, tickets) funcionan igual que en la app y estarán vacías hasta que se conecte; no hace falta tocar nada más cuando se conecte.

- **Asistente (chat).** Conversa con Praxon con las herramientas del grupo `ADMIN_CHAT_GROUPS` (por defecto `base,tickets,agentes`). La consola pide un ticket de un solo uso (`POST /admin/api/ws-ticket`, protegido por sesión y CSRF, caduca a los 30 s, máximo 5 pendientes por administrador) y abre `/ws` con el subprotocolo `admin.<ticket>`; nunca va en la URL. Las acciones que cambian algo piden confirmación en el propio chat y quedan auditadas (`admin_chat_open`). Máximo `ADMIN_MAX_CONNECTIONS` (5) conexiones por administrador. La voz no está disponible en la web.
- **Conversaciones guardadas.** Cada administrador ve solo las suyas (se guardan en PostgreSQL con la clave `admin` + su cuenta, igual que las de Salesforce y con la misma retención). Al volver a la página se retoma la última; en el lateral (o en el desplegable "Conversaciones" en pantallas estrechas) se pueden abrir otras o borrarlas. Lo guardado es el texto del historial del modelo: las tarjetas de resultado no se conservan, y las acciones pendientes de confirmar nunca sobreviven a la conexión.
- **El chat vive con la sesión de la consola.** Al cerrar sesión, caducar o quedar inactiva la sesión, cambiar la contraseña o quitar al administrador, su chat se cierra (se comprueba cada minuto, `admin_chat_closed`). Mientras la consola esté abierta, el sondeo del estado mantiene viva la sesión.
- **Identidad ante MyRAYPA.** El correo de un administrador no está verificado, así que el chat actúa ante MyRAYPA como el usuario de servicio, nunca como la persona del correo. Si `MERGE_ALLOWED_USERS` tiene valores, también limita qué administradores pueden fusionar, cancelar agentes o pedir cambios.
- **Administradores.** Hasta 10. Se añaden con correo y contraseña inicial (si se deja vacía se genera una de 20 caracteres). La contraseña generada, la clave del segundo factor y el QR se muestran una sola vez al crearlo. Se puede desbloquear, quitar (nunca a uno mismo ni al último) y cambiar la propia contraseña (cierra las demás sesiones).
- **Agentes.** Fusionar exige el número del pull request escrito a mano y se fusiona solo la versión revisada (SHA). Las acciones destructivas de los paneles piden confirmación, igual que en la app.

### Voz en el chat

El chat web habla con el servidor igual que la app móvil, así que reutiliza su misma configuración (`ELEVENLABS_API_KEY`, voz y transcripción):

- **Hablar:** el botón del micrófono abre el micrófono del navegador y envía el audio (PCM 16 kHz) al servidor, que lo transcribe en directo. Se ve lo que va entendiendo en el propio campo de texto; al terminar la frase, o al pulsar de nuevo el botón, se envía como un mensaje normal. Si el servidor no tiene transcripción configurada, el botón no aparece.
- **Escuchar:** el botón del altavoz activa o desactiva las respuestas en voz alta. Al usar el micrófono se activa solo (si hablas, te contesta hablando); con el altavoz apagado solo se escribe. La elección se recuerda en el navegador. Si el servidor no tiene voz, o falla una frase, la lee la voz del propio navegador.
- **Conversación continua:** doble clic en el micrófono. Praxon te escucha, contesta y, cuando acaba de hablar, vuelve a abrir el micrófono solo, sin pulsar nada. Se sale con un clic en el micrófono o con Detener, y también se detiene sola si dos veces seguidas no te oye (para no dejar el micrófono abierto indefinidamente). Con una confirmación pendiente espera a que respondas con los botones.
- **Onda y esfera:** reaccionan al volumen real: tu voz mientras hablas y el audio de Praxon mientras contesta. En respuestas solo de texto la intensidad es simulada.
- **Permisos:** el navegador pide permiso de micrófono la primera vez, y solo lo concede en `https://` o en `localhost`. Si se deniega, el chat lo explica y sigue funcionando por escrito.
- **Privacidad:** igual que en la app, el audio que dices viaja a ElevenLabs mientras el micrófono está abierto y el texto de cada frase de la respuesta también.

El icono de Praxon (el mismo de la barra de MyRAYPA) aparece en la barra superior de la consola y en la pestaña del navegador.

## Conexiones con sistemas (página Estado)

El bloque «Conexiones con sistemas» de Estado lista MyRAYPA, GitHub, la base de datos, Salesforce, el modelo de IA, la voz (ElevenLabs), Google, la base de conocimiento y el correo de avisos. Cada una tiene uno de estos estados:

- **Responde:** se hizo una llamada de solo lectura y contestó (MyRAYPA: consulta de proyectos; GitHub: `/rate_limit`; base de datos: `select 1`). Se muestra el tiempo de respuesta.
- **Con fallo:** la llamada falló o no contestó en 5 segundos. La página dice solo el motivo general (tiempo agotado, error HTTP o sin conexión); el detalle va al registro del servidor, porque podría llevar direcciones o claves.
- **Configurado:** las credenciales están, pero **no se hace ninguna llamada**: el modelo, la voz y Google gastarían dinero o leerían datos de alguien, y Salesforce se autentica por usuario. No prueba que respondan; `npm run check-model` comprueba el modelo.
- **Simulado:** cliente de prueba (`MYRAYPA_MODE=fake`, `MODEL_PROVIDER=scripted`…).
- **No configurado:** faltan las credenciales o la función está apagada.

La lectura se reutiliza 15 segundos y «Comprobar ahora» no repite la llamada si la lectura tiene menos de 3 segundos: varios administradores no multiplican las llamadas.

## Avisos (la campana de la barra superior)

La campana abre el listado de avisos que Praxon ha lanzado (accesos fallidos, tickets de Salesforce falsos, pausa de emergencia, tope de gasto, cambios de administradores…) y, plegada, la lista de reglas con su umbral. Cada aviso queda en la auditoría como `alert_raised`, **se envíe o no el correo**: sin `ALERT_EMAIL_TO` la campana sigue funcionando. El número rojo cuenta los avisos desde la última vez que abriste el listado en ese navegador. Un aviso igual no se repite hasta pasados `ALERT_COOLDOWN_MINUTES`. Si el servidor se cae no puede avisar: para eso está el latido (`HEARTBEAT_URL`).

## Bloques en el chat

Además de texto, Praxon puede mostrar bloques tipados (`src/engine/blocks.js`): **cita** (fuente del RAG con su fragmento y enlace al documento), **tabla**, **borrador** de correo, **informe** y **registro** de Salesforce. Una herramienta los devuelve en `_bloques`; el servidor los valida y los envía al final de la respuesta, y al modelo solo le dice cuántos se mostraron. Los enlaces solo pueden ser `https`. Las citas solo las genera una búsqueda (el modelo no puede inventarlas) y las respuestas del RAG marcan cada dato con su número, p. ej. [1].

Una propuesta que pide confirmación puede llevar su bloque (el borrador, las líneas de la oferta) y ser **editable**: la persona corrige el texto o quita líneas, y lo que se ejecuta es exactamente lo que vio y confirmó (si la corrección no es válida, la propuesta sigue pendiente tal cual). El mecanismo (`preview` y `applyEdit` en la definición de la herramienta) lo usa `salesforce_send_case_email` (borrador con para, cc, asunto y cuerpo editables); lo editado se valida de nuevo con el esquema de entrada de la herramienta. Los bloques no se guardan en el historial de las conversaciones.

## Detalle de cada herramienta

En la página Herramientas, pulsa el nombre de una herramienta para desplegarla: descripción completa, quién la usa (grupo y permission set), si pide confirmación, cómo llega a Salesforce (SOQL o ruta del Apex `PraxonApi`), objetos que toca, campos exactos que escribe y la tabla de parámetros que rellena el modelo (tipo, obligatorio, límites y valores permitidos). Los parámetros salen del propio esquema de la herramienta (`src/admin/tool_detail.js`); lo que toca cada herramienta de Salesforce está declarado en `src/connectors/salesforce/tool_meta.js` (hay un test que obliga a que toda herramienta tenga su ficha y las de escritura listen sus campos). La búsqueda también encuentra por nombre de parámetro, objeto o campo.
