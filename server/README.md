# Tiktaalik — BFF

Backend-for-frontend Node : sert le front statique **et** l'API sur une origine unique.
L'origine unique n'est pas un détail de confort — c'est ce qui rend le cookie de session
first-party (phase 2). Un front et une API sur deux sous-domaines imposeraient
`SameSite=None`, que le mode standalone et les protections anti-tracking traitent mal.

Requiert **Node ≥ 20**.

## État : phases 1, 2 et 4 (front) livrées

**Fait** — squelette Fastify, service des fichiers statiques, `GET /api/health`, arrêt
propre ; base SQLite et magasin de sessions ; flow OIDC Authorization Code + PKCE S256
(`/auth/login`, `/auth/callback`, `/auth/logout`, `/api/me`) ; connexion, déconnexion et
écran « Mon compte » côté front.

**Parcours de connexion vérifié contre le vrai Authentik le 2026-12-17** (beta en
production) : redirection, échange du code, création de session, `/api/me` authentifié.

**En cours (phase 3)** — métadonnées des dessins (`drawings.ts`, cloisonnées par compte, avec
détection de conflit par révision) et stockage des contenus sur Garage (`storage.ts`).
**À venir** — les routes HTTP qui les relient, puis la synchronisation côté front.

### Stockage des contenus (S3 / Garage)

Le contenu d'un dessin est un **sac d'octets opaque** pour le serveur : jamais ouvert, jamais
parsé, jamais fusionné. C'est le corollaire de la décision « fusion côté client »
(`docs/tracking.md`) — une évolution du format de `DrawLayer` n'impose aucun déploiement
serveur coordonné.

Les contenus **transitent par le BFF** plutôt que d'aller directement du navigateur à Garage.
Ce n'est pas un choix de confort : Garage n'est joignable que depuis le réseau Docker
`services`, sans TLS et sans exposition publique, donc une URL pré-signée remise au navigateur
pointerait sur une adresse qu'il ne peut pas atteindre. Le pré-signage redeviendra possible si
Garage est un jour exposé — il faudra alors du TLS.

La clé d'un objet est **toujours calculée par le serveur**, jamais reçue du client, et
préfixée par le `sub` du propriétaire (`payloadKey`). Une clé reçue doit passer par `ownsKey` :
sans ce contrôle, un `payloadKey` forgé lirait le dessin du voisin, et la clé primaire
composite n'y pourrait rien — elle intervient trop tard. Les segments sont échappés, un `sub`
ou un identifiant de dessin étant opaques et pouvant contenir `/` ou `..`.

Vérifier la configuration contre le vrai Garage, depuis l'hôte :

```bash
docker compose exec tiktaalik node server/dist/smoke-s3.js
```

⚠️ `server/dist` et non `dist` : dans l'image, `/app/dist` est le **front** compilé, le BFF
est sous `/app/server/dist` (voir `Dockerfile`, étape `runtime`).

Aller-retour PUT / HEAD / GET / DELETE, avec un diagnostic nommant la cause des échecs
courants. N'affiche jamais le secret.

> ⚠️ **L'arbitrage des conflits n'a pas encore d'écran.** Quand deux terminaux ont modifié les
> mêmes couches d'un dessin, la synchronisation s'arrête sur ce dessin, le signale dans la
> barre de version, et ne perd rien — mais l'utilisateur n'a aujourd'hui aucun moyen de
> trancher. Les deux versions restent intactes, chacune sur son appareil.
>
> ⚠️ **La connexion est requise pour accéder à l'application** dès que ce serveur répond.
> Sans session, le front n'affiche aucune route. Règle complète, exceptions hors ligne et
> drapeau de build : `docs/authentication.md`.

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

Copier `.env.example` vers `.env` et renseigner. Les variables de la phase 1 ont toutes un
défaut utilisable, mais **`.env` n'est plus facultatif dès lors qu'on veut l'authentification** :
sans les quatre variables OIDC, les routes `/auth/*` répondent `503` et l'application se
comporte comme une installation sans comptes.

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

**Phase 2, avant la mise en service de l'authentification** — repasser `env_file` en
`required: true` dans `docker-compose.yml`.

## Base SQLite

`src/db.ts` ouvre la base et applique les migrations au **démarrage** : une migration qui
échoue empêche le service de démarrer, plutôt que de se manifester à la première requête
authentifiée.

Le suivi de version utilise le `user_version` de SQLite — un entier stocké dans le fichier
lui-même. Pas de table de suivi à maintenir, et la valeur survit à toute copie du fichier.
**Ajouter une migration = ajouter une entrée à la fin du tableau `MIGRATIONS`**, jamais
modifier une entrée existante : une base déjà migrée ne la rejouerait pas.

Deux pragmas posés à l'ouverture : `journal_mode = WAL` (les lectures ne bloquent plus les
écritures, et la base résiste mieux à un arrêt brutal du conteneur) et `foreign_keys = ON`,
que SQLite laisse désactivé par défaut — sans quoi les références orphelines passent sans
bruit.

Emplacement : `DATABASE_PATH`, par défaut `<racine>/data/tiktaalik.db`, ce qui vaut
`/app/data/tiktaalik.db` dans le conteneur et correspond au volume monté.

### better-sqlite3 et le build Docker

C'est une dépendance **native**, et `prebuild-install` ne trouve pas de binaire précompilé
pour Node 22 : il retombe sur `node-gyp`, qui exige python3 et une toolchain C++ absents de
l'image slim. D'où l'étape `deps` du Dockerfile, qui installe la toolchain, compile, et ne
transmet que le `node_modules` produit.

⚠️ Les étapes `deps` et `runtime` doivent partager la même image de base. Un binaire natif
compilé contre une autre version de glibc — ou contre musl — ne se chargerait pas au
démarrage, avec une erreur qui ne désigne pas sa cause.

## Authentification OIDC

> Vue d'ensemble côté application — parcours complet, états, règle d'accès hors ligne :
> **`docs/authentication.md`**.

`src/oidc.ts` (dialogue avec l'IdP) et `src/routes/auth.ts` (routes HTTP). Pattern BFF avec
`openid-client` v6.

| Route | Rôle |
|---|---|
| `GET /auth/login` | génère PKCE + `state`, redirige vers Authentik |
| `GET /auth/callback` | valide la réponse, échange le code, crée la session, redirige vers `/` |
| `POST /auth/logout` | détruit la session, efface le cookie |
| `GET /api/me` | identité de l'utilisateur connecté, ou 401 |

`/api/me` renvoie aussi `accountUrl` : la page compte de l'IdP, vers laquelle l'écran
Profil renvoie. Le front ne connaît pas l'issuer — sans ce champ, l'URL d'Authentik
serait codée en dur dans le bundle.

### Pourquoi aucun changement de mot de passe dans l'application

Il n'y en a pas, et ce n'est pas un manque. En OIDC, Tiktaalik ne voit jamais le mot de
passe — c'est l'intérêt même de déléguer l'authentification. L'implémenter ici supposerait
un jeton d'administration Authentik dans le BFF, et court-circuiterait ses flows, son MFA
et ses politiques de mot de passe. L'écran Profil renvoie donc vers `ACCOUNT_URL`.

**Activation** : les routes ne fonctionnent que si `OIDC_ISSUER`, `OIDC_CLIENT_ID`,
`OIDC_CLIENT_SECRET` et `OIDC_REDIRECT_URI` sont tous renseignés. Sinon elles répondent
`503` et un avertissement est tracé au démarrage. Tout ou rien, volontairement : une
configuration à moitié faite échouerait **après** la redirection vers l'IdP, là où
l'utilisateur ne peut plus rien faire.

**Découverte paresseuse** : la configuration de l'IdP est récupérée au premier usage, pas au
démarrage. Authentik éteint n'empêche pas le BFF de servir le front — seules les routes
d'authentification répondent `502`. Un échec de découverte n'est jamais mémorisé, sinon une
indisponibilité passagère condamnerait l'authentification jusqu'au prochain redémarrage.

### Cookies

| Cookie | Contenu | Durée |
|---|---|---|
| `tk_sid` | identifiant de session opaque | 30 j |
| `tk_oidc` | `code_verifier` PKCE + `state` d'une connexion en cours | 10 min |

Les deux sont `HttpOnly`, signés, et `Secure` selon `cookieSecure`.

⚠️ **`SameSite=Lax`, surtout pas `Strict`.** Au retour d'Authentik, le navigateur suit une
redirection venue d'un autre site : en `Strict`, le cookie ne serait pas transmis et la
session paraîtrait perdue au moment même de sa création. Le symptôme — « la connexion ne
marche pas, sans message d'erreur » — ne désigne pas sa cause.

Le cookie `tk_oidc` est consommé au premier passage dans `/auth/callback`, qu'il réussisse ou
non : une tentative de connexion ne se rejoue pas, et un `code_verifier` qui traîne est un
secret de trop.

### Refresh paresseux

Déclenché par l'usage, jamais par une minuterie : rien ne sert de maintenir vivants les
jetons d'un utilisateur absent, et une tâche de fond multiplierait les appels à l'IdP sans
bénéfice. `/api/me` renouvelle l'access token s'il expire dans moins de 30 secondes — sans
cette marge, un jeton valable deux secondes expirerait pendant l'appel qu'on allait en faire.

Si Authentik refuse le refresh token, la session est détruite et le cookie effacé : `401`
plutôt qu'une session fantôme.

Authentik ne renvoie pas toujours un nouveau refresh token ; l'ancien est alors conservé
plutôt que perdu.

### PKCE

`S256` imposé explicitement. Authentik annonce aussi `plain`, qui n'offre aucune protection
réelle — le vérifieur y circule en clair.

### Vérifier la configuration du provider

Le document de découverte est la source de vérité, plus fiable que de naviguer dans les
formulaires d'Authentik :

```bash
curl -s "$OIDC_ISSUER.well-known/openid-configuration" | python3 -m json.tool
```

Vérifié le 2026-12-17 : `offline_access` présent dans `scopes_supported` (sans quoi aucun
refresh token n'est émis, quelle que soit la durée configurée), `S256` dans
`code_challenge_methods_supported`, `client_secret_post` dans les méthodes
d'authentification.

> Authentik **n'expose pas** de liste de grant types par provider. `grant_types_supported`
> annonce tout (`implicit`, `password`, `device_code`…) : ce sont les capacités du serveur,
> pas une restriction par client. Il n'y a rien à y désactiver — la sécurité vient du client
> confidentiel et du fait que l'application ne demande jamais que `response_type=code`.

## Métadonnées des dessins

`src/drawings.ts`, migration 2. La table ne porte que ce qui doit être interrogeable —
galerie, synchronisation incrémentale, suppressions ; le contenu (tracés, images) ira sur S3
et n'est désigné que par `payload_key`, qui reste `NULL` tant que rien n'a été téléversé.

**Clé primaire composite `(user_sub, id)`, et non `id` seul.** `user_sub` est le claim `sub`
d'OIDC : identifiant opaque et stable, insensible à un changement de nom ou d'adresse e-mail,
jamais en doublon. Ce qui peut l'être, c'est l'identifiant **du dessin**, généré par le client
avant toute connaissance du serveur — deux comptes peuvent présenter le même, et ce doit
rester deux dessins distincts. Mais la raison principale est ailleurs : cette forme rend le
cloisonnement **structurel**. Aucune requête ne peut atteindre une ligne sans nommer son
propriétaire, là où un `WHERE user_sub = ?` oublié sur une clé simple exposerait les dessins
d'autrui sans rien casser de visible — une fuite invisible en test comme dans les logs. Cinq
tests exercent précisément ce cloisonnement. Décision consignée dans `docs/tracking.md`.

**`rev`, révision serveur par compte**, dérivée de `MAX(rev) + 1` dans la transaction
d'écriture : une seule source de vérité, rien à réparer si une ligne est modifiée à la main.
Elle donne l'ordre total que les horloges des clients ne peuvent pas fournir, et sert de
curseur à la synchronisation (`list(sub, { sinceRev })`).

**Suppression douce.** Une ligne effacée ne se raconte pas. Supprime un dessin sur le
téléphone, puis ouvre la tablette restée hors ligne : si la ligne avait disparu, le serveur
n'aurait rien à répondre sur ce dessin, la tablette le croirait valide et finirait par le
repousser — ressuscitant un dessin volontairement supprimé. Avec `deleted_at`, le serveur
répond « supprimé à la révision N ». Les suppressions sont donc incluses dans les changements
rendus par `sinceRev`, et exclues de la liste ordinaire. Resupprimer ne consomme pas de
révision — sinon un client qui réémet une suppression ferait avancer le curseur de tous les
autres sans rien leur apprendre. Décision consignée dans `docs/tracking.md`.

> **Ce module est un magasin, pas une politique.** Il n'arbitre aucun conflit : la règle qui
> décide quelle version gagne n'est pas tranchée (voir `docs/tracking.md`). `upsert` rend
> l'état précédent précisément pour qu'une telle règle s'applique au-dessus, dans la couche
> HTTP, sans réécrire ce fichier.

## Sessions

`src/sessions.ts`. Pattern BFF : le navigateur ne détient qu'un identifiant opaque de
256 bits (`randomBytes(32)`, et non `randomUUID()` qui n'en porte que 122). Les jetons OIDC,
dont le refresh token valable 30 jours, ne quittent jamais le serveur — c'est précisément ce
qui justifie le BFF, un refresh token en stockage navigateur étant à la merci d'une faille
XSS.

**Fenêtre glissante de 30 jours**, accordée à la validité du refresh token côté Authentik :
une session consultée régulièrement ne meurt jamais, une session abandonnée expire. Le
rafraîchissement n'est écrit en base qu'au-delà de `TOUCH_INTERVAL_MS` (1 h), sinon chaque
requête déclencherait une écriture pour repousser l'expiration de quelques millisecondes.

Une session échue rencontrée par `get()` est supprimée au passage ; les autres sont purgées
au démarrage du process, qui redémarre à chaque déploiement.

```bash
npm --prefix server test     # 19 tests, node:test + SQLite en mémoire
```

Les tests exercent le vrai SQLite (`:memory:`), pas une imitation — y compris les cas
limites d'expiration, l'idempotence des migrations et le cloisonnement par utilisateur.

### Routes de synchronisation

| Route | Effet |
|---|---|
| `GET /api/drawings` | Métadonnées des dessins vivants, plus `latestRev` (le curseur) et `storageAvailable` |
| `GET /api/drawings?since=N` | Seulement ce qui a changé au-delà de `N`, **suppressions comprises** |
| `GET /api/drawings/:id/payload` | Le contenu, octets bruts |
| `PUT /api/drawings/:id` | Envoie contenu + métadonnées. `201` créé, `200` mis à jour, `409` conflit |
| `DELETE /api/drawings/:id` | Suppression douce. Le contenu S3 **survit** |

Trois invariants gouvernent ces routes :

1. **Aucune route ne nomme un dessin sans nommer son propriétaire.** Le `sub` vient toujours
   de la session, jamais du corps ni de l'URL. Un identifiant reçu d'un client ne désigne donc
   qu'un dessin *dans son propre espace*.
2. **Le serveur n'ouvre jamais un contenu.** Il le reçoit, le range, le rend.
3. **Rien n'est téléversé avant que le conflit soit écarté.** Un pré-contrôle hors transaction
   évite d'écrire dans Garage un contenu qu'on s'apprête à refuser ; il ne remplace pas le
   contrôle atomique du magasin, et si la course est malgré tout perdue, le contenu qui vient
   d'être écrit est repris.

`409` rend l'état serveur courant dans `drawing` : le client en a besoin pour fusionner, et de
sa `rev` pour s'y rattacher ensuite.

Un contenu absent alors que la métadonnée existe rend **`502`, jamais `404`** : un `404` ferait
conclure au client que le dessin n'existe plus, et il le supprimerait localement.

Les routes n'appellent pas l'IdP : la session locale (fenêtre glissante de 30 jours) suffit à
autoriser l'accès aux données, et `/api/me` — à l'ouverture puis toutes les 5 minutes — porte
déjà le renouvellement des jetons.
