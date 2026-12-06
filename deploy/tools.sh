#!/usr/bin/env bash
# Ejecuta una orden puntual de Praxon con la clave del propietario de la base de datos (praxon_owner), que NO está en el .env del
# contenedor en marcha: vive solo en .env.migrate (chmod 600) y se entrega a este contenedor de usar y tirar.
# Ejemplos (en el servidor, como el usuario de la aplicación):
#   bash deploy/tools.sh node src/cli/migrate.js
#   bash deploy/tools.sh node src/cli/admin.js create ana@raypa.com
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env.migrate ] || { echo "Falta .env.migrate con DATABASE_MIGRATE_URL (la cadena de praxon_owner)." >&2; exit 1; }
url="$(grep -E '^DATABASE_MIGRATE_URL=' .env.migrate | head -n1 | cut -d= -f2- || true)"
[ -n "$url" ] || { echo "DATABASE_MIGRATE_URL está vacío en .env.migrate." >&2; exit 1; }
[ "$#" -gt 0 ] || { echo "Uso: bash deploy/tools.sh node src/cli/<orden>.js [argumentos]" >&2; exit 1; }
exec docker compose run --rm --no-deps -e DATABASE_MIGRATE_URL="$url" praxon "$@"
