# Guía de despliegue de Praxon

Esquema final: **Internet → Nginx (443, TLS) → Praxon en un contenedor Docker (`127.0.0.1:8080`) → PostgreSQL gestionado de DigitalOcean (UE, TLS)**.
Salesforce abre `wss://TU_DOMINIO/ws` y la consola de administración está en `https://TU_DOMINIO/admin`.

Hay un script que lo hace casi todo por SSH (`deploy/setup-server.sh`). Esta guía explica qué preparar antes, cómo ejecutarlo, qué queda después y cómo operar el servidor.

## 0. Qué necesitas antes de empezar

| Cosa | Para qué |
| --- | --- |
| Un **Droplet Ubuntu 24.04 (o 22.04)** en una región de la UE (basta 2 GB de RAM) | El servidor |
| Un **dominio o subdominio** (p. ej. `praxon.raypa.com`) con un registro **A** hacia la IP del Droplet | Certificado TLS y `wss://` |
| Un **clúster PostgreSQL gestionado** de DigitalOcean en la misma región | Auditoría y conversaciones |
| Tu **clave pública SSH** (`~/.ssh/id_ed25519.pub`; si no tienes: `ssh-keygen -t ed25519`) | Acceso al servidor sin contraseña |
| La rama con los ficheros de despliegue **subida a GitHub** (commit y push de `Dockerfile`, `docker-compose.yml`, `deploy/`) | El servidor la clona |
| Valores de Salesforce: **clave pública** del certificado con el que Apex firma el ticket, **Org ID**, **URL de Lightning** | Entrada desde Salesforce |
| **Clave de API de Anthropic** | El modelo |
| Si el segundo factor es por correo: **cuenta SMTP** propia para Praxon | Códigos de acceso a la consola |

## 1. Preparar PostgreSQL (antes del script)

En el panel de DigitalOcean (Databases):

1. Crea el clúster (PostgreSQL 16 o superior, región UE). En **Settings → Trusted Sources** añade la IP del Droplet cuando la tengas: nadie más podrá conectar.
2. Descarga el **certificado de la CA** (botón «Download CA certificate»). Su contenido va en `DATABASE_SSL_CA` con los saltos de línea escritos como `\n`.
3. Crea la base de datos `praxon` y dos usuarios `praxon_owner` y `praxon_app` (pestaña Users & Databases). Después, con el usuario administrador del clúster (`doadmin`), conéctate a la base `praxon` y ejecuta:
   ```sql
   alter database praxon owner to praxon_owner;
   grant all on schema public to praxon_owner;
   ```
   - `praxon_owner` aplica las migraciones y crea los administradores de la consola (CLI). Su cadena de conexión **no va en el `.env` del contenedor en marcha**, sino en `/opt/praxon/.env.migrate` (`chmod 600`): solo se entrega a contenedores de usar y tirar (`deploy/tools.sh`). Así, quien llegue a Praxon en marcha no obtiene el rol que puede borrar la auditoría.
   - `praxon_app` es la aplicación en marcha: solo podrá insertar y leer la auditoría. Sus permisos se dan en el apartado 4, cuando las tablas ya existan.
4. Apunta las dos cadenas de conexión (`postgres://usuario:CLAVE@host:25060/praxon`). Si una contraseña tiene caracteres especiales, codifícala en porcentaje (`@` → `%40`).

## 2. Instalar todo con un solo comando

### 2.1 Primera conexión

Desde tu ordenador, con la IP del Droplet (la primera vez se entra como `root` con la clave que pusiste al crearlo):

```bash
scp deploy/setup-server.sh root@IP_DEL_SERVIDOR:/root/
ssh root@IP_DEL_SERVIDOR
```

### 2.2 Ejecutar el script (ya en el servidor, como root)

```bash
DOMAIN=praxon.raypa.com \
CERT_EMAIL=ti@raypa.com \
REPO=git@github.com:ORGANIZACION/praxon_mcp_server.git \
ADMIN_SSH_KEY="ssh-ed25519 AAAA... tu_clave" \
bash /root/setup-server.sh
```

El script es **idempotente**: se puede repetir y retoma lo que falte. Se detiene **dos veces a propósito**:

1. **«No se puede leer el repositorio todavía»**: imprime una clave pública. En GitHub: repositorio → Settings → Deploy keys → Add deploy key, pega la clave y **no marques «Allow write access»**. Vuelve a ejecutar el mismo comando.
2. **«Rellena estos valores en .env»**: ha creado `/opt/praxon/.env` desde la plantilla, ya con `PRAXON_TOKEN` y `ADMIN_ENCRYPTION_KEY` generados (guarda esta última en vuestro gestor de contraseñas). Edítalo con `sudo -u praxon nano /opt/praxon/.env`, rellena lo que lista el script y vuelve a ejecutar el comando. Referencia de las variables en el apartado 6.

Qué hace, en orden: actualiza el sistema; crea el usuario `praxon` (sin contraseña, solo tu clave SSH); endurece SSH (sin contraseña y sin root); activa el cortafuegos (22, 80, 443), fail2ban y las actualizaciones de seguridad automáticas; instala Docker del repositorio oficial; genera la clave de despliegue de solo lectura y clona el repositorio privado; prepara el `.env`; comprueba el DNS; configura Nginx y emite el certificado de Let's Encrypt (renovación automática); construye y arranca Praxon y espera a que `/health` responda.

> **Importante:** cuando el script endurezca SSH, **no cierres la sesión de root hasta abrir otra** y comprobar que entras con `ssh praxon@IP_DEL_SERVIDOR`. A partir de ahí trabajas siempre como `praxon`.

Si algo falla, el registro completo está en `/var/log/praxon-setup.log`.

## 3. Primer arranque: comprobar

```bash
curl -s https://praxon.raypa.com/health          # {"status":"ok"}
ssh praxon@IP "cd /opt/praxon && docker compose ps && docker compose logs --tail 30 praxon"
```
Si `/health` da 503 es que PostgreSQL no contesta: revisa `DATABASE_URL`, la CA y la Trusted Source del clúster.

## 4. Permisos de la aplicación en PostgreSQL

Las tablas las crea el paso de migración (el script de instalación y `update.sh` lo ejecutan solos con `.env.migrate`), no la aplicación al arrancar. Ahora, como `praxon_owner`, en la base `praxon` (con `doadmin` puede fallar: no es el propietario de esos objetos):

```sql
-- Auditoría: la aplicación solo puede insertar y leer (no modificar ni borrar), y ejecutar la retención.
grant select, insert on audit_events to praxon_app;
grant usage, select on sequence audit_events_id_seq to praxon_app;
grant execute on function praxon_prune_audit(integer) to praxon_app;
-- Conversaciones y tickets usados.
grant select, insert, update, delete on conversations, used_tickets to praxon_app;
-- Consola de administración: la aplicación NO puede crear ni borrar administradores (eso lo hace el CLI con praxon_owner).
grant select, update on admins to praxon_app;
grant select, insert, update, delete on admin_sessions, admin_challenges to praxon_app;
-- Conexión de cada usuario con su Salesforce (OAuth): tokens cifrados y estados de autorización.
grant select, insert, update, delete on sf_oauth_tokens, sf_oauth_states to praxon_app;
-- Base de conocimiento (solo si RAG_ENABLED=true; ver docs/rag.md): requiere antes `create extension vector;` con el usuario administrador del clúster.
grant select, insert, update, delete on knowledge_documents, knowledge_chunks to praxon_app;
grant usage, select on sequence knowledge_chunks_id_seq to praxon_app;
```
Y reinicia: `cd /opt/praxon && docker compose restart praxon`.

Comprobación (con `psql` y el usuario `praxon_app`): `delete from audit_events;` debe fallar.

## 5. Crear los administradores de la consola

```bash
cd /opt/praxon
bash deploy/tools.sh node src/cli/admin.js create ana@raypa.com     # máximo 10
bash deploy/tools.sh node src/cli/admin.js list
```
Pide la contraseña (mínimo 14 caracteres). Con `ADMIN_2FA=totp` muestra un QR para la app autenticadora; con `ADMIN_2FA=email` no hace falta nada más. Después entra en `https://praxon.raypa.com/admin`.
Cuenta bloqueada: `bash deploy/tools.sh node src/cli/admin.js unlock ana@raypa.com`.

Para limitar `/admin` a la oficina o la VPN, edita `/etc/nginx/sites-available/praxon`, descomenta `allow`/`deny` en `location /admin` y `sudo nginx -t && sudo systemctl reload nginx`.

En **Salesforce**: añade `wss://praxon.raypa.com` a Trusted URLs (CSP Trusted Sites).

## 6. Variables de configuración (`/opt/praxon/.env`)

La plantilla `deploy/env.production.example` lleva comentarios. Las imprescindibles:

| Variable | Valor |
| --- | --- |
| `PRAXON_PUBLIC_URL` | `wss://TU_DOMINIO/ws` (el script la rellena) |
| `PRAXON_TOKEN` | Aleatorio de 24 bytes (el script lo genera) |
| `DATABASE_URL` | Cadena de `praxon_app` (la aplicación) |
| `DATABASE_MIGRATE_URL` (solo en `.env.migrate`) | Cadena de `praxon_owner`; no va en `.env` |
| `MIGRATE_ON_START` | `false` en producción: las migraciones son un paso aparte |
| `DATABASE_SSL_CA` | Certificado de la CA con `\n` |
| `SF_TICKET_PUBLIC_KEY`, `SF_TICKET_AUDIENCE`, `SF_TICKET_ISSUER`, `SF_ORG_ID`, `SF_ALLOWED_ORIGINS` | Los de Salesforce |
| `ANTHROPIC_API_KEY` | Clave de API |
| `ADMIN_ENCRYPTION_KEY` | 64 hex (el script la genera) |
| `ADMIN_2FA` | `totp` o `email` (con `email` hacen falta `EMAIL_SMTP`, `EMAIL_SMTP_PORT`, `EMAIL_SMTP_SECURE`, `EMAIL_USER`, `EMAIL_PASS`, `EMAIL_FROM`) |
| `ADMIN_TRUST_PROXY` | `1` (Nginx delante) |

Si un valor lleva `$`, ponlo entre comillas simples o duplícalo (`$$`): Docker Compose interpreta `$`. Tras cambiar el `.env`: `docker compose up -d` (recrea el contenedor con los valores nuevos).

## 7. Operación diaria

Todo como usuario `praxon`, desde `/opt/praxon`.

| Tarea | Comando |
| --- | --- |
| Ver el estado | `docker compose ps` |
| Ver logs | `docker compose logs --since 1h praxon` (rotan solos: 5 ficheros de 20 MB) |
| **Actualizar** | `bash deploy/update.sh` (trae la rama, reconstruye, reinicia y **vuelve sola a la versión anterior** si la nueva no queda sana) |
| Reiniciar | `docker compose restart praxon` |
| Pausa de emergencia | Consola → Estado → Pausar, o `docker compose exec praxon node src/cli/pause.js on "motivo"` (y `off`) |
| Auditoría | Consola → Auditoría (los datos están en PostgreSQL) |
| Rotar la clave del ticket de Salesforce | Nueva clave pública en `SF_TICKET_PUBLIC_KEY`, `docker compose up -d`, y cambia el certificado en Apex (los tickets duran 2 minutos) |
| Rotar `ADMIN_ENCRYPTION_KEY` | Invalida los secretos TOTP: cambia la clave y recrea los administradores (con `ADMIN_2FA=email` no hay nada que migrar) |
| Limpiar imágenes viejas | `docker image prune -f` |

**Copias de seguridad:** DigitalOcean hace copias diarias del clúster con restauración a un instante (comprueba la retención de tu plan). En el servidor solo hay dos volúmenes de Docker (`data`, con los interruptores de herramientas y la pausa, y `logs`), que se recrean; no ejecutes `docker compose down -v`, porque los borra. Guarda el `.env` (sobre todo `ADMIN_ENCRYPTION_KEY`) en vuestro gestor de contraseñas.

**Seguridad del servidor:** las actualizaciones del sistema son automáticas; reinicia el Droplet cuando el panel lo pida. Una vez al mes, y siempre que haya una versión nueva: `bash deploy/update.sh` (reconstruye con la imagen base al día y vuelve atrás sola si la nueva no responde). No uses `docker compose up -d --build` a mano: no tiene vuelta atrás.

## 8. Preguntas frecuentes

**¿Hace falta PM2 con Docker?** No. PM2 sirve para mantener vivo y reiniciar un proceso Node en una máquina sin más; con Docker lo hace el propio Docker: `restart: unless-stopped` reinicia el contenedor si el proceso cae y también al arrancar el servidor (Docker arranca con el sistema). Además PM2 en modo clúster levantaría varias copias del proceso, y Praxon guarda las sesiones de WebSocket en memoria, así que de momento debe ser **una sola instancia**. Meter PM2 dentro del contenedor solo añade una capa que oculta los fallos al `HEALTHCHECK`.

**¿La consola funciona igual con Docker?** Sí. La consola es parte del mismo proceso Node (rutas `/admin`), así que viaja dentro del mismo contenedor y Nginx ya la enruta. Las secciones que vengan después (chat de pruebas, conexiones, RAG) también. Lo único a tener en cuenta:
- El sistema de ficheros del contenedor es de solo lectura: todo lo que la consola deba guardar va a PostgreSQL o al volumen `data`. El RAG vive en PostgreSQL (extensión `pgvector`, disponible en el gestionado de DigitalOcean; ver `docs/rag.md`).
- La subida de documentos del RAG tiene su propia ruta en Nginx con `client_max_body_size 21m`; el resto sigue en 64k.
- Los comandos de administración se ejecutan con `docker compose exec praxon ...`.
- Si las conexiones guardan sus secretos en variables de entorno, cambiarlos exige editar `.env` y `docker compose up -d`; si los guarda la consola (cifrados en PostgreSQL), no. Es la decisión pendiente.

**¿Puedo usar otro proveedor o un servidor que no sea Ubuntu?** El script solo está preparado para Ubuntu. En otro sistema, `Dockerfile`, `docker-compose.yml` y `deploy/nginx/praxon.conf` valen igual; cambian la instalación de Docker y de Nginx.

**El script falló a medias.** Léelo en `/var/log/praxon-setup.log`, corrige la causa y vuelve a ejecutarlo: retoma desde donde estaba.

## 9. Lista de comprobación antes de abrirlo a los agentes

- [ ] `https://TU_DOMINIO/health` responde `ok` y `http://` redirige a `https`.
- [ ] Desde fuera, `IP:8080` no responde.
- [ ] `ssh root@IP` y entrar con contraseña están rechazados.
- [ ] Un ticket firmado por Salesforce abre la conexión; uno caducado o con otra audiencia se rechaza.
- [ ] La consola pide contraseña y segundo factor; un fallo no dice cuál.
- [ ] El rol `praxon_app` no puede `delete`/`update` en `audit_events`.
- [ ] La pausa de emergencia funciona y queda en la auditoría.
- [ ] `bash deploy/update.sh` se ha probado una vez en vacío.
- [ ] Cloud Firewall de DigitalOcean: solo 80 y 443 abiertos; SSH solo desde tu IP o una VPN.
- [ ] PostgreSQL gestionado con Trusted Sources limitado al droplet (no accesible desde internet).
- [ ] MFA activado en DigitalOcean, GitHub, Anthropic y en los administradores de Salesforce.
- [ ] Actualizaciones de seguridad automáticas del sistema (`unattended-upgrades`).
- [ ] Límite de gasto configurado en la clave de Anthropic.
- [ ] Logs copiados fuera del servidor (para que un atacante no pueda borrar sus huellas).
- [ ] `docs/incidentes.md` leído y la pausa global probada.
- [ ] Copia de seguridad restaurada al menos una vez en un entorno de prueba.
- [ ] `certbot renew --dry-run` correcto y `systemctl list-timers certbot.timer` muestra el temporizador.
- [ ] Tras `reboot`, el contenedor vuelve solo y Nginx responde.
- [ ] Una conexión `wss://` desde Salesforce funciona y otra con un `Origin` que no está en `SF_ALLOWED_ORIGINS` se rechaza.
- [ ] `sshd -T | grep -E 'passwordauthentication|permitrootlogin'` muestra `no` y `fail2ban-client status sshd` responde.
- [ ] `stat -c %a /opt/praxon/.env` da `600` y la clave de despliegue de GitHub no tiene permiso de escritura.
- [ ] La auditoría de un acceso a la consola muestra tu IP real (no la del proxy): si no, falta `ADMIN_TRUST_PROXY=1`.
- [ ] `update.sh` probado una vez con una versión deliberadamente rota para ver la vuelta atrás.
- [ ] El dominio no tiene registro `AAAA`, o Nginx escucha en IPv6 (ya lo hace la plantilla).
- [ ] Si una versión nueva añade tablas, hay que aplicar los permisos de la sección 4: `deploy/update.sh` lo detecta, se detiene antes de reemplazar la versión en marcha y lista las tablas que faltan.
- [ ] Monitor externo sobre `https://TU_DOMINIO/health` con aviso al móvil y alertas de Monitoring de DigitalOcean (ver `docs/avisos.md`).
- [ ] `HEARTBEAT_URL` y `ALERT_EMAIL_TO` configurados; has provocado un aviso (por ejemplo, activar y desactivar la pausa) y ha llegado el correo.
- [ ] `.env.migrate` tiene permisos `600`, no está en el repositorio (`git status` no lo muestra) y `docker inspect praxon-praxon-1` no contiene `DATABASE_MIGRATE_URL`.
