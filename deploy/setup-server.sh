#!/usr/bin/env bash
# Prepara un servidor Ubuntu nuevo (22.04 o 24.04) para Praxon, de una vez y por SSH. Es idempotente: se puede ejecutar
# varias veces y retoma lo que falte. Hace: usuario sin privilegios, SSH endurecido, cortafuegos, fail2ban, actualizaciones
# automáticas, Docker, Nginx, certificado TLS, clonado del repositorio privado (clave de despliegue de solo lectura) y arranque.
#
# Uso (como root, en el servidor):
#   DOMAIN=praxon.ejemplo.com CERT_EMAIL=ti@ejemplo.com \
#   REPO=git@github.com:ORGANIZACION/praxon_mcp_server.git \
#   ADMIN_SSH_KEY="$(cat clave_publica.pub)" \
#   bash setup-server.sh
#
# Variables opcionales: BRANCH (praxon_v2_salesforce), APP_USER (praxon), APP_DIR (/opt/praxon), SKIP_DNS_CHECK=1.
# El script se detiene dos veces a propósito (vuelve a ejecutarlo después): para añadir la clave de despliegue en GitHub y
# para rellenar el .env con los secretos.
set -euo pipefail

DOMAIN="${DOMAIN:?Falta DOMAIN (p. ej. praxon.ejemplo.com)}"
CERT_EMAIL="${CERT_EMAIL:?Falta CERT_EMAIL (correo para avisos de caducidad del certificado)}"
REPO="${REPO:?Falta REPO (git@github.com:ORGANIZACION/praxon_mcp_server.git)}"
ADMIN_SSH_KEY="${ADMIN_SSH_KEY:?Falta ADMIN_SSH_KEY (tu clave pública SSH, la línea ssh-ed25519 ...)}"
BRANCH="${BRANCH:-praxon_v2_salesforce}"
APP_USER="${APP_USER:-praxon}"
APP_DIR="${APP_DIR:-/opt/praxon}"

exec > >(tee -a /var/log/praxon-setup.log) 2>&1
step() { printf '\n\033[1;34m== %s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }
as_app() { sudo -u "$APP_USER" -H "$@"; }

[ "$(id -u)" -eq 0 ] || fail "Ejecútalo como root."
. /etc/os-release
[ "${ID:-}" = ubuntu ] || fail "Solo está preparado para Ubuntu (detectado: ${ID:-desconocido})."
case "$ADMIN_SSH_KEY" in ssh-ed25519\ *|ssh-rsa\ *|ecdsa-sha2-*) ;; *) fail "ADMIN_SSH_KEY no parece una clave pública SSH." ;; esac
cd /

step "1/10 Paquetes del sistema"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get upgrade -y
apt-get install -y ca-certificates curl gnupg git ufw fail2ban nginx certbot unattended-upgrades python3 openssl sudo

step "2/10 Usuario $APP_USER (sin contraseña, solo clave SSH)"
if ! id "$APP_USER" >/dev/null 2>&1; then
  adduser --disabled-password --gecos "" "$APP_USER"
fi
install -d -m 700 -o "$APP_USER" -g "$APP_USER" "/home/$APP_USER/.ssh"
grep -qxF "$ADMIN_SSH_KEY" "/home/$APP_USER/.ssh/authorized_keys" 2>/dev/null || echo "$ADMIN_SSH_KEY" >> "/home/$APP_USER/.ssh/authorized_keys"
chown "$APP_USER:$APP_USER" "/home/$APP_USER/.ssh/authorized_keys"
chmod 600 "/home/$APP_USER/.ssh/authorized_keys"
usermod -aG sudo "$APP_USER"
echo "$APP_USER ALL=(ALL) NOPASSWD:ALL" > "/etc/sudoers.d/90-$APP_USER"
chmod 440 "/etc/sudoers.d/90-$APP_USER"
visudo -cf "/etc/sudoers.d/90-$APP_USER" >/dev/null

step "3/10 SSH: sin contraseña y sin root (el fichero 00- gana a los de cloud-init)"
cat > /etc/ssh/sshd_config.d/00-praxon.conf <<'CONF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
MaxAuthTries 6
CONF
sshd -t
systemctl reload ssh 2>/dev/null || systemctl reload sshd
echo "IMPORTANTE: antes de cerrar esta sesión abre OTRA y comprueba que entras con: ssh $APP_USER@<servidor>"

step "4/10 Cortafuegos, fail2ban y actualizaciones automáticas"
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable
systemctl enable --now fail2ban
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
CONF

step "5/10 Docker (repositorio oficial)"
if ! command -v docker >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${UBUNTU_CODENAME:-$VERSION_CODENAME} stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -y
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --now docker
usermod -aG docker "$APP_USER"

step "6/10 Clave de despliegue y clonado del repositorio privado"
KEY="/home/$APP_USER/.ssh/praxon_deploy"
if [ ! -f "$KEY" ]; then
  as_app ssh-keygen -t ed25519 -N "" -C "praxon-deploy@$(hostname)" -f "$KEY"
fi
# Las claves de GitHub se obtienen por HTTPS de su API (no se confía en el primer contacto por SSH).
curl -fsSL https://api.github.com/meta | python3 -c 'import sys,json; [print("github.com "+k) for k in json.load(sys.stdin)["ssh_keys"]]' > "/home/$APP_USER/.ssh/known_hosts"
cat > "/home/$APP_USER/.ssh/config" <<CONF
Host github.com
  IdentityFile $KEY
  IdentitiesOnly yes
CONF
chown "$APP_USER:$APP_USER" "/home/$APP_USER/.ssh/known_hosts" "/home/$APP_USER/.ssh/config"
chmod 600 "/home/$APP_USER/.ssh/known_hosts" "/home/$APP_USER/.ssh/config"
install -d -o "$APP_USER" -g "$APP_USER" "$APP_DIR"
if [ ! -d "$APP_DIR/.git" ]; then
  if ! as_app git clone --branch "$BRANCH" "$REPO" "$APP_DIR"; then
    echo
    echo "No se puede leer el repositorio todavía. Añade esta clave PÚBLICA en GitHub:"
    echo "  Repositorio -> Settings -> Deploy keys -> Add deploy key (déjala SIN permiso de escritura)"
    echo
    cat "$KEY.pub"
    echo
    echo "Después vuelve a ejecutar este mismo comando."
    exit 2
  fi
else
  as_app git -C "$APP_DIR" fetch --prune origin
  as_app git -C "$APP_DIR" checkout "$BRANCH"
  as_app git -C "$APP_DIR" pull --ff-only
fi
for f in Dockerfile docker-compose.yml deploy/nginx/praxon.conf deploy/env.production.example; do
  [ -f "$APP_DIR/$f" ] || fail "Falta $f en la rama $BRANCH. Haz commit y push de los ficheros de despliegue."
done

step "7/10 Configuración (.env)"
ENV_FILE="$APP_DIR/.env"
value() { grep -E "^$1=" "$ENV_FILE" | head -n1 | cut -d= -f2- || true; }
setvar() { # setvar CLAVE VALOR  (sustituye la línea; el valor no lleva barras ni &)
  if grep -qE "^$1=" "$ENV_FILE"; then sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"; else echo "$1=$2" >> "$ENV_FILE"; fi
}
if [ ! -f "$ENV_FILE" ]; then
  as_app cp "$APP_DIR/deploy/env.production.example" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  chown "$APP_USER:$APP_USER" "$ENV_FILE"
  setvar PRAXON_PUBLIC_URL "wss://$DOMAIN/ws"
  setvar PRAXON_TOKEN "$(openssl rand -hex 24)"
  setvar ADMIN_ENCRYPTION_KEY "$(openssl rand -hex 32)"
  echo "Generados PRAXON_TOKEN y ADMIN_ENCRYPTION_KEY (guarda esta última también en el gestor de contraseñas)."
fi
chmod 600 "$ENV_FILE"
missing=()
for k in DATABASE_URL DATABASE_SSL_CA SF_TICKET_PUBLIC_KEY SF_ORG_ID SF_ALLOWED_ORIGINS ANTHROPIC_API_KEY; do
  v="$(value "$k")"
  case "$v" in ""|*CLAVE*|*"..."*|*ejemplo*|*tuempresa*|*000000000000AAA*) missing+=("$k") ;; esac
done
if [ "$(value ADMIN_2FA)" = email ]; then
  for k in EMAIL_SMTP EMAIL_USER EMAIL_PASS EMAIL_FROM; do [ -n "$(value "$k")" ] || missing+=("$k"); done
fi
if [ "${#missing[@]}" -gt 0 ]; then
  echo
  echo "Rellena estos valores en $ENV_FILE y vuelve a ejecutar el mismo comando:"
  printf '  - %s\n' "${missing[@]}"
  echo "(edítalo con: sudo -u $APP_USER nano $ENV_FILE)"
  exit 3
fi

# La clave del propietario de la base de datos va aparte: el contenedor en marcha no la recibe.
MIGRATE_FILE="$APP_DIR/.env.migrate"
if [ ! -f "$MIGRATE_FILE" ]; then
  printf 'DATABASE_MIGRATE_URL=postgres://praxon_owner:CLAVE@HOST:25060/praxon\n' > "$MIGRATE_FILE"
  chown "$APP_USER:$APP_USER" "$MIGRATE_FILE"
fi
chmod 600 "$MIGRATE_FILE"
case "$(grep -E '^DATABASE_MIGRATE_URL=' "$MIGRATE_FILE" | head -n1 | cut -d= -f2-)" in
  ""|*CLAVE*|*HOST*) echo; echo "Rellena DATABASE_MIGRATE_URL (la cadena de praxon_owner) en $MIGRATE_FILE y vuelve a ejecutar el mismo comando."; echo "(edítalo con: sudo -u $APP_USER nano $MIGRATE_FILE)"; exit 3 ;;
esac

step "8/10 Comprobación del DNS"
if [ -z "${SKIP_DNS_CHECK:-}" ]; then
  mine="$(curl -fsS4 https://api.ipify.org || true)"
  theirs="$(getent ahostsv4 "$DOMAIN" | awk '{print $1; exit}' || true)"
  [ -n "$theirs" ] || fail "$DOMAIN no resuelve todavía: crea el registro A hacia la IP de este servidor ($mine) y espera a que se propague."
  [ "$mine" = "$theirs" ] || fail "$DOMAIN apunta a $theirs pero este servidor es $mine. Corrige el DNS (o usa SKIP_DNS_CHECK=1 si hay un balanceador delante)."
fi

step "9/10 Nginx y certificado TLS (Let's Encrypt)"
rm -f /etc/nginx/sites-enabled/default
install -d /var/www/html
SITE=/etc/nginx/sites-available/praxon
if [ ! -d "/etc/letsencrypt/live/$DOMAIN" ]; then
  cat > "$SITE" <<CONF
server {
  listen 80;
  listen [::]:80;
  server_name $DOMAIN;
  location /.well-known/acme-challenge/ { root /var/www/html; }
  location / { return 404; }
}
CONF
  ln -sf "$SITE" /etc/nginx/sites-enabled/praxon
  nginx -t && systemctl reload nginx
  certbot certonly --webroot -w /var/www/html -d "$DOMAIN" -m "$CERT_EMAIL" --agree-tos --no-eff-email -n --deploy-hook "systemctl reload nginx"
fi
sed "s/praxon\.ejemplo\.com/$DOMAIN/g" "$APP_DIR/deploy/nginx/praxon.conf" > "$SITE"
ln -sf "$SITE" /etc/nginx/sites-enabled/praxon
nginx -t
systemctl reload nginx
systemctl enable --now certbot.timer 2>/dev/null || true

step "10/10 Arranque de Praxon"
cd "$APP_DIR"
docker compose build
# Esquema de la base de datos, con la clave del propietario y en un contenedor aparte.
bash deploy/tools.sh node src/cli/migrate.js
docker compose up -d
ok=""
for _ in $(seq 1 30); do
  code="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/health || true)"
  [ "$code" = 200 ] && ok=1 && break
  sleep 2
done
if [ -z "$ok" ]; then
  docker compose logs --tail 40 praxon || true
  fail "Praxon no responde en /health (503 = PostgreSQL no contesta; revisa DATABASE_URL, el certificado de la CA y la 'Trusted Source' del clúster)."
fi

cat <<MSG

Listo: https://$DOMAIN/health responde "ok".

Pasos que quedan (ver docs/despliegue.md):
  1. En PostgreSQL, como praxon_owner, aplica los GRANT del apartado 4 de la guía y reinicia:
       cd $APP_DIR && docker compose restart praxon
  2. Crea los administradores de la consola:
       cd $APP_DIR && bash deploy/tools.sh node src/cli/admin.js create tu@correo.com
  3. En Salesforce añade wss://$DOMAIN a Trusted URLs.
Registro de esta instalación: /var/log/praxon-setup.log
MSG
