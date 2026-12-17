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
