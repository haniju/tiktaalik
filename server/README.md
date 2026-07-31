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

## Déploiement

Remplace le push FTP de `deploy-beta.sh` pour ce domaine : l'hébergement statique
Pulseheberg ne peut pas faire tourner de process Node.

⚠️ Les fragments ci-dessous sont des **exemples à adapter** — le reverse proxy réel de la
machine hôte n'est pas encore connu.

### systemd

```ini
# /etc/systemd/system/tiktaalik.service
[Unit]
Description=Tiktaalik BFF
After=network.target

[Service]
Type=simple
User=tiktaalik
WorkingDirectory=/srv/tiktaalik/server
EnvironmentFile=/srv/tiktaalik/server/.env
ExecStart=/usr/bin/node dist/index.js
Restart=on-failure
RestartSec=5
# Le code gère SIGTERM et laisse les requêtes en vol se terminer.
KillSignal=SIGTERM
TimeoutStopSec=20

[Install]
WantedBy=multi-user.target
```

### nginx

```nginx
server {
    listen 443 ssl http2;
    server_name tiktaalikbeta.haniju.fr;

    # ... certificats ...

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        # Requis : le serveur a trustProxy activé et en dépend pour reconstruire
        # l'URL publique https (cookies Secure + redirect URI exacte, phase 2).
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Vérifier aussi que les extensions `svg`/`svgz` sont bien servies (piège déjà rencontré côté
Plesk/nginx : 404 sur les icônes sinon).

### Séquence

```bash
npm ci && npm run build              # front → dist/
npm --prefix server ci
npm run server:build                 # BFF  → server/dist/
sudo systemctl restart tiktaalik
```
