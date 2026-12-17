# syntax=docker/dockerfile:1

# Base Debian slim et non Alpine : better-sqlite3 (phase 3) publie des binaires
# précompilés pour glibc, pas pour musl. Sur Alpine il faudrait embarquer python3
# et une toolchain C++ dans l'étape de build.

# ── Étape de build ───────────────────────────────────────────────────────────
FROM node:22-bookworm-slim AS build
WORKDIR /app

# Manifestes copiés seuls d'abord : le cache Docker des dépendances survit ainsi
# à toute modification de source.
COPY package.json package-lock.json ./
RUN npm ci
COPY server/package.json server/package-lock.json ./server/
RUN npm --prefix server ci

COPY . .
RUN npm run build && npm run server:build

# ── Image finale ─────────────────────────────────────────────────────────────
FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

# Seules les dépendances de production du BFF : le front n'est plus que des
# fichiers statiques, ses dépendances de build ne servent plus à rien ici.
COPY server/package.json server/package-lock.json ./server/
RUN npm --prefix server ci --omit=dev && npm cache clean --force

# ⚠️ La structure du dépôt doit être conservée telle quelle : `config.ts` résout
# le dossier statique par `../..` depuis `server/dist`, donc `dist/` doit rester
# au même niveau que `server/`.
COPY --from=build /app/dist ./dist
COPY --from=build /app/server/dist ./server/dist

# Le point de montage doit exister DANS L'IMAGE et appartenir à `node` (uid 1000).
# Docker recopie le propriétaire du chemin de l'image sur le volume nommé lors de
# son initialisation ; si le chemin est absent, il crée un dossier root:root que
# le process ne peut pas écrire — SQLITE_CANTOPEN en phase 3, sans lien évident
# avec sa cause.
RUN mkdir -p /app/data && chown node:node /app/data
USER node

EXPOSE 3000
CMD ["node", "server/dist/index.js"]
