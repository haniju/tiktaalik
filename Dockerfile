# syntax=docker/dockerfile:1

# Base Debian slim et non Alpine, en prévision de better-sqlite3 (phase 3) : une
# dépendance native se compile avec la toolchain glibc, pas musl.
#
# ⚠️ better-sqlite3 ne fournit PAS de binaire précompilé exploitable pour Node 22 —
# vérifié à l'échec du premier build. Sa réintroduction en phase 3 imposera une
# étape de compilation dédiée : voir server/README.md § « Reste à faire ».

# ── Étape de build ───────────────────────────────────────────────────────────
FROM node:22-bookworm-slim AS build
WORKDIR /app

# Manifestes copiés seuls d'abord : le cache Docker des dépendances survit ainsi
# à toute modification de source.
# `.npmrc` doit être copié AVEC les manifestes : il porte `legacy-peer-deps`,
# sans quoi `npm ci` échoue sur le conflit eslint@10 / eslint-plugin-react.
COPY package.json package-lock.json .npmrc ./
RUN npm ci
COPY server/package.json server/package-lock.json ./server/
# `--ignore-scripts` : cette étape ne fait que compiler du TypeScript, elle
# n'exécute jamais better-sqlite3. Sans cette option, npm lancerait node-gyp
# pour le compiler — et il n'y a ni python3 ni toolchain C++ ici, volontairement
# (ils sont dans l'étape `deps`, dont le résultat seul entre dans l'image).
# Les déclarations de types restent installées : `tsc` a tout ce qu'il lui faut.
RUN npm --prefix server ci --ignore-scripts

COPY . .
# Ce build-ci est servi par le BFF : l'accès hors ligne y exige un appareil
# déjà appairé à un compte. Les builds destinés à l'hébergement statique, qui
# n'ont aucun backend à interroger, ne portent pas cette variable et restent
# ouverts — voir `authRequired` dans vite.config.ts.
ENV VITE_AUTH_REQUIRED=true
RUN npm run build && npm run server:build

# ── Dépendances de production du BFF ─────────────────────────────────────────
# Étape séparée parce que better-sqlite3 se compile : prebuild-install ne trouve
# pas de binaire pour Node 22 et retombe sur node-gyp, qui exige python3 et une
# toolchain C++. Celle-ci n'a rien à faire dans l'image finale — seul le
# `node_modules` produit en sort.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY server/package.json server/package-lock.json ./server/
RUN npm --prefix server ci --omit=dev && npm cache clean --force

# ── Image finale ─────────────────────────────────────────────────────────────
FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

# ⚠️ Doit partager la base de `deps` : un binaire natif compilé contre une autre
# version de glibc — ou contre musl — ne se chargerait pas au démarrage.
COPY --from=deps /app/server/node_modules ./server/node_modules
COPY server/package.json ./server/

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
