# Tiktaalik — BFF

Backend-for-frontend Node : sert le front statique **et** l'API sur une origine unique.
L'origine unique n'est pas un détail de confort — c'est ce qui rend le cookie de session
first-party (phase 2). Un front et une API sur deux sous-domaines imposeraient
`SameSite=None`, que le mode standalone et les protections anti-tracking traitent mal.

Requiert **Node ≥ 20**.

## État : phase 1

Fait : squelette Fastify, service des fichiers statiques, `GET /api/health`, arrêt propre.
À venir : OIDC (phase 2), S3 + SQLite (phase 3).

## Développement

Deux process, deux rôles :

```bash
npm run server:dev   # BFF sur :3000  (depuis la racine du dépôt)
npm run dev          # Vite sur :5173 (depuis la racine du dépôt)
```

**Ouvrir http://localhost:5173**, jamais :3000. Vite proxifie `/api` et `/auth` vers le
BFF (voir `server.proxy` dans `vite.config.ts`), donc le navigateur ne voit qu'une seule
origine — exactement comme en production, tout en conservant le HMR.

Conséquence directe : la redirect URI de développement à enregistrer côté Authentik est
`http://localhost:5173/auth/callback` (l'origine vue par le navigateur), **pas** le :3000.

Pour tester le mode production en local :

```bash
npm run build && npm run server:build && npm run server:start   # tout sur :3000
```

## Configuration

Copier `.env.example` vers `.env` et renseigner. Toutes les variables de la phase 1 ont
un défaut utilisable, `.env` est donc facultatif pour l'instant.

`.env` est gitignoré à la racine (le motif `.env` s'applique à tous les niveaux).
Aucun secret ne doit porter le préfixe `VITE_` : tout `VITE_*` est inliné dans le bundle
front et servi en clair à chaque navigateur.

## Structure

| Fichier | Rôle |
|---|---|
| `src/index.ts` | Point d'entrée : écoute, gestion SIGINT/SIGTERM |
| `src/app.ts` | Construction de l'instance Fastify (isolée pour être testable) |
| `src/config.ts` | Lecture et validation des variables d'environnement |
| `src/routes/health.ts` | `GET /api/health` |

Deux points de conception à ne pas défaire :

- **Les routes API sont enregistrées avant `@fastify/static`.** Le plugin statique pose une
  route wildcard qui capturerait sinon `/api/*`.
- **Aucun fallback SPA.** Le front utilise `HashRouter` : ses routes vivent dans le fragment
  (`/#/sketch/:id`), que le serveur ne reçoit jamais. Un catch-all renvoyant `index.html`
  n'apporterait rien et avalerait `/auth/callback` en phase 2. `GET /auth/callback` doit
  renvoyer 404 tant que la phase 2 n'est pas faite — c'est le comportement attendu, pas un bug.

## Sécurité des cookies (`Secure`)

Le flag `Secure` du cookie de session est piloté par `config.cookieSecure`, dérivé de
l'environnement — **pas** de `request.protocol` / `X-Forwarded-Proto`, bien que `trustProxy`
rende ce dernier disponible.

Deux raisons : cet en-tête est falsifiable par quiconque atteint le process sans passer par
Traefik, et surtout un cookie de session qui perdrait silencieusement son `Secure` en
production serait une régression invisible. L'environnement, lui, échoue de façon
déterministe.

| Contexte | `NODE_ENV` | `cookieSecure` | Pourquoi |
|---|---|---|---|
| Dev (`http://localhost:5173`) | `development` | `false` | Un cookie `Secure` serait refusé par le navigateur en clair |
| Production (derrière Traefik) | `production` | `true` | Trafic public réellement en HTTPS |

`COOKIE_SECURE` force explicitement la valeur dans les deux sens. Une valeur non booléenne
lève une erreur au démarrage plutôt que de retomber sur `false`.

**Vérifier en local** (le serveur doit être compilé) :

```bash
cd server
node -e "import('./dist/config.js').then(m => console.log('cookieSecure =', m.config.cookieSecure))"
#                                   → false
NODE_ENV=production node -e "…"     → true
COOKIE_SECURE=true node -e "…"      → true   (override en dev)
```

## Déploiement

Remplace le push FTP de `deploy-beta.sh` pour ce domaine : l'hébergement statique
Pulseheberg ne peut pas faire tourner de process Node.

Le reverse proxy réel est **Traefik v3.7.17** (sur `archipels4`), configuré par labels
Docker Compose. Il n'y a
donc **aucune configuration de reverse proxy à écrire séparément** — pas de fichier nginx,
pas d'unité systemd : le conteneur se déclare lui-même auprès de Traefik.

### Traefik

`X-Forwarded-Proto` est transmis automatiquement par Traefik, sans configuration
supplémentaire de son côté. **Rien à faire sur Traefik.** Le point d'attention réel est
côté application : `trustProxy: true` doit être actif sur l'instance Fastify, sinon
l'en-tête est ignoré par défaut et la détection HTTPS échoue malgré un proxy correct.
C'est fait dans `src/app.ts`, ne pas le retirer.

```yaml
services:
  tiktaalik:
    restart: unless-stopped
    environment:
      NODE_ENV: production
      # ⚠️ Obligatoire en conteneur : le défaut 127.0.0.1 rendrait le service
      # injoignable depuis Traefik, qui vit dans un autre conteneur.
      HOST: 0.0.0.0
      PORT: 3000
    networks:
      - services
    labels:
      - "traefik.enable=true"
      - "traefik.docker.network=services"
      - "traefik.http.routers.tiktaalik.rule=Host(`tiktaalikbeta.haniju.fr`)"
      - "traefik.http.routers.tiktaalik.entrypoints=websecure"
      - "traefik.http.routers.tiktaalik.tls.certresolver=letsencrypt"
      # Doit correspondre à PORT ci-dessus.
      - "traefik.http.services.tiktaalik.loadbalancer.server.port=3000"
```

Le réseau partagé de l'hôte s'appelle **`services`** (et non `traefik`) : c'est celui où
vivent Traefik et toutes les applications exposées. Entrypoint `websecure` et résolveur
`letsencrypt` sont les noms en vigueur — relevés sur writefreely, qui fonctionne.

**Aucune section `ports:`** : le conteneur n'a pas à publier 3000 sur l'hôte, où umami
l'occupe déjà. Traefik le joint par le réseau interne.

Trois pièges qui se manifestent par un « service indisponible » ou un 502 plutôt que par
une erreur explicite : `HOST=0.0.0.0` (sans quoi le process n'écoute que sur la loopback
du conteneur), `loadbalancer.server.port` désaccordé de `PORT`, et un nom de résolveur
erroné — qui donne un certificat auto-signé, donc une alerte de sécurité du navigateur
sans rapport apparent avec sa cause.

### Build

```bash
npm ci && npm run build              # front → dist/
npm --prefix server ci
npm run server:build                 # BFF  → server/dist/
```

### Image Docker

`Dockerfile` et `docker-compose.yml` sont à la racine du dépôt et exécutables tels quels
(le bloc Compose ci-dessus en est un extrait, limité au routage). Choix tranchés :

- **Debian slim, pas Alpine** — `better-sqlite3` (phase 3) ne publie des binaires
  précompilés que pour glibc ; sur musl il faudrait embarquer python3 et une toolchain C++.
- **Build dans l'image**, en deux étapes : l'étape finale ne reçoit que `dist/`,
  `server/dist/` et les dépendances de production.
- **Volume SQLite sur `/app/data`**, accordé au défaut relatif `DATABASE_PATH=./data/…`
  (le process démarre depuis `/app`). Le dossier est créé *dans l'image* et attribué à
  `node` : sans cela Docker monterait le volume nommé en `root:root`, illisible en
  écriture pour le process.

La structure `dist/` + `server/dist/` au même niveau doit être préservée : `config.ts`
résout le dossier statique en remontant de deux crans depuis `server/dist`.

### Reste à faire

**Phase 2** — repasser `env_file` en obligatoire (`required: true`) : un secret OIDC
manquant doit empêcher le démarrage, pas se traduire par un défaut silencieux.

**Phase 3, avant de réintroduire `better-sqlite3`.** La dépendance a été retirée après
l'échec du premier build : contrairement à ce qu'annonçait le Dockerfile, `prebuild-install`
ne trouve **pas** de binaire précompilé pour Node 22 et retombe sur `node-gyp`, qui réclame
Python et une toolchain C++ absents de l'image slim.

Ne pas installer la toolchain dans l'étape finale — elle y pèserait pour rien. Compiler dans
une étape dédiée et ne copier que le résultat :

```dockerfile
FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY server/package.json server/package-lock.json ./server/
RUN npm --prefix server ci --omit=dev

# puis, dans l'étape runtime, à la place du `npm ci --omit=dev` :
COPY --from=deps /app/server/node_modules ./server/node_modules
```

Les deux étapes doivent partager la même image de base : un binaire natif compilé ailleurs
(glibc d'une autre version, ou musl) se chargerait mal au démarrage.
