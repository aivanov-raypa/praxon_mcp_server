# Respuesta a incidentes

Qué hacer si se sospecha que Praxon está comprometido, se ha filtrado una clave o hay un uso anormal. Primero se contiene y después se investiga.

Los avisos que activan esta guía están descritos en `docs/avisos.md`.

## 1. Contener (en este orden)

1. **Pausar Praxon**: consola de administración, sección de estado, botón de pausa global. Detiene todas las herramientas al instante, sin tocar el servidor.
2. **Cortar el acceso a Salesforce** (cuando exista el cliente real; hoy Praxon no guarda tokens de Salesforce, solo valida los tickets que firma Salesforce): en Setup, `OAuth Connected Apps Usage` (o `External Client App Manager`), bloquear la aplicación de Praxon y revocar sus tokens. Los refresh tokens guardados dejan de servir.
3. **Cortar la entrada**: si el ataque llega por la red, cerrar el puerto 443 en el Cloud Firewall de DigitalOcean (la consola y `/ws` dejan de ser alcanzables).
4. **No apagar ni borrar el servidor** hasta guardar pruebas: hacer un snapshot del droplet y guardar los logs de Praxon, que están en volúmenes de Docker y no en carpetas del servidor: `docker compose logs --no-color praxon > praxon.log` y, para el volumen de auditoría en fichero, `docker cp praxon-praxon-1:/app/logs ./logs-praxon`.

## 2. Rotar secretos (todos, aunque solo sospeches de uno)

- Clave de la API de Anthropic (y revisar su consumo).
- Clave pública y privada del ticket firmado de Salesforce (la privada vive en Salesforce).
- `ADMIN_ENCRYPTION_KEY`: al rotarla hay que volver a crear los segundos factores TOTP de los administradores (`bash deploy/tools.sh node src/cli/admin.js remove …` y `create …`).
- Contraseña de PostgreSQL (roles `praxon_owner`, en `.env.migrate`, y `praxon_app`, en `.env`), contraseña SMTP, claves de GitHub y de cualquier otra integración.
- Cerrar las sesiones de administración: `delete from admin_sessions;`

## 3. Investigar

- Auditoría de Praxon: sección de auditoría de la consola, o la tabla `audit_events`. Buscar `auth_failed`, `ticket_rejected`, `connection_flood`, `admin_login_failed`, `admin_created` y llamadas a herramientas fuera de patrón (volumen, horas, usuarios).
- Salesforce: `Login History` y, si lo tenéis, `Event Monitoring` filtrando por la aplicación de Praxon: IPs, usuarios y volumen de consultas.
- Servidor: `last`, `journalctl -u ssh`, `docker compose logs praxon`, y cambios en `/opt/praxon`.
- Determinar qué usuarios habían conectado su Salesforce y qué datos pudieron verse.

## 4. Recuperar

1. Reconstruir el servidor desde cero con `deploy/setup-server.sh` (no reutilizar uno comprometido) con secretos nuevos.
2. Restaurar la base de datos solo si hay certeza de que no fue alterada.
3. Reabrir el acceso y pedir a los agentes que vuelvan a conectar Salesforce.
4. Revisar con el DPO si hay datos personales afectados: puede haber obligación de notificar a la AEPD en 72 horas.

## 5. Después

Anotar qué pasó, cómo se detectó y qué se cambia para que no se repita.
