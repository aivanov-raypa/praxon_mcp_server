#!/usr/bin/env bash
# Actualiza Praxon: trae la última versión de la rama, reconstruye y reinicia. Si la nueva versión no queda sana,
# vuelve sola a la imagen anterior. Uso (en el servidor, como el usuario de la aplicación):  bash deploy/update.sh
set -euo pipefail
cd "$(dirname "$0")/.."

wait_healthy() {
  for _ in $(seq 1 45); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/health || true)" = 200 ] && return 0
    sleep 2
  done
  return 1
}

branch="$(git rev-parse --abbrev-ref HEAD)"
old_commit="$(git rev-parse HEAD)"
git fetch --prune origin
git pull --ff-only origin "$branch"
new_commit="$(git rev-parse HEAD)"
docker tag praxon:latest praxon:previo 2>/dev/null || true
# If the build fails the code goes back too, so that a later `docker compose up --build` does not run the broken version.
if ! docker compose build --pull; then
  echo "No se pudo construir la nueva versión: no se cambia nada (sigue la versión anterior)." >&2
  git reset --hard "$old_commit"
  exit 1
fi

# The schema is applied as its own step with the owner credentials, before the new version replaces the running one.
status=0
bash deploy/tools.sh node src/cli/migrate.js || status=$?
if [ "$status" = 3 ]; then
  # The schema is applied and compatible with the running version; only the permissions of the new tables are missing. The code stays on the new version.
  echo "Se detiene la actualización: la versión anterior sigue en marcha. Aplica los permisos indicados y ejecuta de nuevo: bash deploy/update.sh" >&2
  exit 1
elif [ "$status" != 0 ]; then
  echo "No se pudo aplicar el esquema de la base de datos: no se cambia nada (sigue la versión anterior)." >&2
  git reset --hard "$old_commit"
  exit 1
fi

rollback() {
  echo "La nueva versión ($(git rev-parse --short "$new_commit")) no responde: vuelvo a la anterior ($(git rev-parse --short "$old_commit"))." >&2
  docker compose logs --tail 40 praxon || true
  # The code goes back too, so that a later rebuild does not bring the broken version back.
  git reset --hard "$old_commit"
  if docker image inspect praxon:previo >/dev/null 2>&1; then
    docker tag praxon:previo praxon:latest
    docker compose up -d --no-build
  fi
  echo "Las tablas que añadiera la nueva versión no se deshacen (son compatibles con la anterior)." >&2
  exit 1
}

# Both the start and the health check can fail: either way, roll back (set -e must not skip it).
if docker compose up -d && wait_healthy; then
  echo "Actualizado a $(git rev-parse --short HEAD)."
else
  rollback
fi
