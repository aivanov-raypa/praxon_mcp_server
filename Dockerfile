# Praxon: imagen de producción. Solo dependencias de ejecución; proceso sin privilegios.
# --- Etapa 1: compila la interfaz de la consola (React + Tailwind). No llega a la imagen final con sus dependencias. ---
FROM node:22-slim AS ui
WORKDIR /ui
COPY admin-ui/package.json admin-ui/package-lock.json ./
RUN npm ci --ignore-scripts
COPY admin-ui/index.html admin-ui/vite.config.js ./
COPY admin-ui/src ./src
RUN npm run build

# --- Etapa 2: la imagen de producción ---
FROM node:22-slim

ENV NODE_ENV=production
WORKDIR /app

# Primero las dependencias: la capa se reutiliza mientras no cambien package*.json.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY src ./src
COPY --from=ui /ui/dist ./admin-ui/dist

# Los datos viven fuera de la imagen (volúmenes) y pertenecen al usuario sin privilegios.
RUN mkdir -p /app/data /app/logs && chown -R node:node /app/data /app/logs
USER node

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]
