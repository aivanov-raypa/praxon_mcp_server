# Consola de administración de Praxon

Página web servida por el propio Praxon en `/admin` (no es otro servicio). Solo existe si están `DATABASE_URL` y `ADMIN_ENCRYPTION_KEY`.

## Activarla

1. Genera la clave que cifra los secretos TOTP: `openssl rand -hex 32` y ponla en `ADMIN_ENCRYPTION_KEY`. Si la pierdes hay que recrear los administradores.
2. Elige el segundo factor con `ADMIN_2FA`:
   - `totp` (por defecto): app autenticadora (Google Authenticator, Microsoft Authenticator, etc.).
   - `email`: código de 6 dígitos enviado por SMTP en cada acceso. Necesita `EMAIL_SMTP`, `EMAIL_SMTP_PORT`, `EMAIL_SMTP_SECURE`, `EMAIL_USER`, `EMAIL_PASS` y `EMAIL_FROM` (mismos nombres que en MyRAYPA, pero con una cuenta de correo propia de esta instancia). TLS obligatorio y verificado.
3. Crea los administradores (máximo 2, lo impone la base de datos): `bash deploy/tools.sh node src/cli/admin.js create ana@raypa.com` (en el servidor, dentro de `/opt/praxon`).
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
- Todo queda auditado (`admin_login`, `admin_login_failed`, `admin_code_sent`, `admin_code_failed`, `admin_logout`, `admin_audit_viewed`, `admin_tool_toggled`, `pause_on/off`, `admin_created/removed/unlocked`). Nunca se registran contraseñas, códigos ni tokens.

## Secciones

| Sección | Qué hace |
| --- | --- |
| Estado | Interruptor de pausa de emergencia, presupuesto de IA del día y contadores de herramientas. |
| Auditoría | Visor de solo lectura con filtros (evento, org, usuario, texto, fecha). |
| Herramientas | Activar y desactivar las herramientas registradas. Solo puede restringir lo que ya existe. |

Cada endpoint de la API es un módulo pequeño en `src/admin/routes/` registrado en `src/admin/index.js`; cada sección de la página es un fichero en `src/admin/ui/` que se registra en `lib.js`.
