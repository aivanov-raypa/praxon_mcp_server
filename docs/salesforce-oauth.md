# Conexión con Salesforce (OAuth por usuario)

Cada agente autoriza una vez a Praxon y, a partir de ahí, Praxon consulta Salesforce **como esa persona**: se aplican su perfil, sus permission sets y sus reglas de compartición. Praxon nunca recibe la contraseña ni el segundo factor: solo un token que sirve para la API y se puede revocar.

## Cómo funciona

1. El panel (LWC) pide a Apex un ticket y llama a `POST https://TU_DOMINIO/sf/oauth/start` con `Authorization: Bearer <ticket>`. Cada llamada necesita un ticket nuevo (son de un solo uso).
2. Praxon responde `{ "url": "..." }` y el panel la abre en una ventana nueva (`window.open`).
3. El agente ve la pantalla de Salesforce (sin consentimiento si la aplicación está preautorizada) y Salesforce lo devuelve a `https://TU_DOMINIO/sf/oauth/callback`.
4. Praxon comprueba que el token es del **mismo usuario** que inició el proceso (si no, lo rechaza y lo revoca), lo cifra con AES-256-GCM ligado a org y usuario, y muestra «Salesforce conectado».
5. El panel consulta `GET /sf/oauth/status` (con un ticket nuevo) para saber si está conectado. Si no lo está, las herramientas responden «tu cuenta de Salesforce no está conectada» y el panel debe mostrar el botón «Conectar con Salesforce». `POST /sf/oauth/disconnect` revoca y borra la conexión.

## Qué crear en Salesforce

En Setup → **External Client App Manager** (o **App Manager → New Connected App**, según permita la org):

- **Callback URL:** `https://TU_DOMINIO/sf/oauth/callback`
- **OAuth Scopes:** solo `Manage user data via APIs (api)` y `Perform requests at any time (refresh_token, offline_access)`. Ningún otro.
- **Require Proof Key for Code Exchange (PKCE)** activado. Anota el Consumer Key y el Consumer Secret.
- **Permitted Users:** `Admin approved users are pre-authorized`, y asigna la aplicación a los permission sets `Praxon_Read`, `Praxon_Write` y `Praxon_Supervisor`. Así el agente no ve pantalla de consentimiento y solo conectan quienes tengan Praxon.
- **Refresh Token Policy:** «Expire refresh token if not used for» unos 30 días (limita la ventana de un token robado).
- **Trusted URLs (CSP Trusted Sites):** añade `https://TU_DOMINIO` (con `connect-src`), para que el panel pueda llamar a Praxon.

## Variables en `/opt/praxon/.env`

```
SALESFORCE_MODE=http
SF_OAUTH_CLIENT_ID=<Consumer Key>
SF_OAUTH_CLIENT_SECRET=<Consumer Secret>
SF_OAUTH_REDIRECT_URI=https://TU_DOMINIO/sf/oauth/callback
SF_LOGIN_URL=https://TUORG.my.salesforce.com
SF_API_VERSION=63.0
SF_TOKEN_ENCRYPTION_KEY=<openssl rand -hex 32, distinta de ADMIN_ENCRYPTION_KEY>
```

Sin `DATABASE_URL`, `SF_TICKET_PUBLIC_KEY` y `SF_ALLOWED_ORIGINS` Praxon no arranca en este modo. Guarda `SF_TOKEN_ENCRYPTION_KEY` también en el gestor de contraseñas: si se pierde, todos los agentes tendrán que volver a conectar. Aplica los permisos de `sf_oauth_tokens` y `sf_oauth_states` (sección 4 de `docs/despliegue.md`).

## Qué se audita

`sf_oauth_started`, `sf_oauth_connected`, `sf_oauth_failed` (con el motivo genérico), `sf_oauth_disconnected`. Nunca el token ni el código.

## Si algo va mal

- «Tu cuenta no está conectada» tras haber conectado: el token se revocó (el usuario, un administrador o la caducidad por no uso; un cambio de contraseña puede no revocarlo: compruébalo en tu organización). Basta con volver a conectar.
- «La conexión con Salesforce no está disponible ahora mismo. Avisa a un administrador»: Praxon no puede leer el token guardado, normalmente porque `SF_TOKEN_ENCRYPTION_KEY` no es la que se usó al guardarlo. **No se borra nada**: al restaurar la clave correcta las conexiones vuelven a funcionar.
- Si en la aplicación de Salesforce activas la rotación del token de renovación, Praxon guarda el nuevo token en cada renovación; no hace falta ningún ajuste.
- Permisos: si a un agente se le quita el permiso o se le desactiva, su conexión abierta sigue activa hasta que expire la sesión (`SF_SESSION_MAX_MINUTES`, 30 por defecto); mantén ese valor corto.
- Para cortar a todos: en Salesforce, **OAuth Connected Apps Usage** → bloquear la aplicación; o `delete from sf_oauth_tokens;` como `praxon_owner`. Ver `docs/incidentes.md`.

## Pendiente: los datos de RAYPA

El cliente ya habla con la API como el usuario, con tiempos de espera, renovación del token y errores en castellano sin datos de Salesforce. Pero las ocho herramientas de consulta responden «todavía no está configurada» (501) hasta que se conozca el modelo de datos real: el nombre de API de los campos del Case (etapa, prioridad, propietario, cuenta, contacto, equipo), cómo se guarda el historial de etapas, qué campos pide cada etapa y el objeto de los correos. Con eso se escriben las consultas SOQL (siempre con los ayudantes de `soql.js`).
