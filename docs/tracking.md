# Tiktaalik — Suivi projet

---

## État des branches

| Branche | Base | Statut |
|---|---|---|
| `main` | — | Branche principale |
| `dev` | main | Branche de développement active |
| `refactor/sketchscreen-decomp` | main | COMPLETE — mergé dans main |
| `feat/unified-color-picker` | refactor/sketchscreen-decomp | COMPLETE — mergé dans main via dev |
| `feat/backend-s3-oidc` | dev | COMPLETE — phase 1/5, PR #2, 2026-12-17 |
| `feat/library-backup` | dev | COMPLETE — export/import JSON (dette D10), PR #3, 2026-12-17 |
| `feat/oidc-session-store` | dev | COMPLETE — socle SQLite + sessions, PR #4, 2026-12-17 |
| `feat/oidc-flow` | dev | COMPLETE — flow OIDC, fusionnée en local le 2026-12-17 (voir note ci-dessous) |

Toutes les branches de fonctionnalité ci-dessus sont supprimées. `dev` est la seule branche
de travail ; la production (`archipels4`) la suit.

> **Note sur la PR #5** (flow OIDC) : elle a été **fermée automatiquement** par GitHub lors
> de la fusion de #4, qui supprimait sa branche de base. Une PR fermée ne peut plus être
> reciblée, d'où une fusion en local (`git merge --no-ff`). Son contenu reste consultable.
> **Leçon** : ne pas passer `--delete-branch` sur une PR qui sert de base à une autre, ou
> recibler la PR empilée *avant* de fusionner celle du dessous.

## En cours

### Backend S3 + OIDC (phase 1 livrée, phases 2-5 à venir)

**Branche de travail** : terminée et supprimée. La suite se fera sur de nouvelles branches
issues de `dev`. La production (`archipels4`) suit désormais `dev`.


Sortie du stockage navigateur vers un BFF Node auto-hébergé, avec authentification Authentik.

**Décisions d'architecture actées** :

| Sujet | Décision |
|---|---|
| Hébergement | BFF auto-hébergé à côté de Garage, **même origine** que le front (`tiktaalikbeta.haniju.fr`) |
| Métadonnées | SQLite (index, ordre, propriétaire, sessions) + S3 pour les payloads |
| Cible | Android uniquement — iOS/Safari hors périmètre |
| Utilisateurs | Plusieurs comptes, dessins strictement privés, pas de partage |
| Jetons | Pattern BFF : jamais exposés au navigateur, cookie de session opaque |

**Phasage** :

1. ✅ Squelette BFF — Fastify, statique, `/api/health`, proxy Vite. **Déployé en production le 2026-12-17** sur `archipels4`, derrière Traefik, à https://tiktaalikbeta.haniju.fr
2. ✅ OIDC — socle SQLite + magasin de sessions (PR #4), flow Authorization Code + PKCE S256, refresh paresseux, 4 routes `/auth/*` et `/api/me` (PR #5). **Parcours complet éprouvé contre le vrai Authentik le 2026-12-17** sur la beta en production : redirection, échange du code, session, `/api/me` authentifié.
3. 🔨 S3 + SQLite — **socle métadonnées livré le 2026-12-18** : migration 2, table `drawings`
   à clé primaire composite `(user_sub, id)`, révisions par compte, suppression douce,
   synchronisation incrémentale par `sinceRev` (`server/src/drawings.ts`, 19 tests). Restent
   les routes HTTP (en attente de la règle de conflit) et le stockage des payloads sur Garage
   (**bloqué** par la Secret Access Key).
4. ⬜ Bascule front — IndexedDB en réplique + outbox, upload one-shot de l'existant. `navigator.storage.persist()` **déjà fait** (avancé hors phase le 2026-12-17 suite à la perte de dessins, voir Issues connues)
5. 🔨 Durcissement PWA — `navigateFallbackDenylist` **fait** (branche `feat/auth-front`) ; tests hors ligne en standalone à faire

**Hors phasage, livré le 2026-12-18 (branche `feat/auth-front`)** : connexion et déconnexion
dans l'interface, écran « Mon compte ». Avancé avant la phase 3 parce que le flow OIDC
n'était atteignable qu'en tapant une URL à la main — invérifiable sur téléphone, donc
intestable là où l'application s'utilise. Se connecter ne met encore aucun dessin à l'abri :
l'identité est établie, la synchronisation reste à faire.

**Connexion rendue obligatoire à l'ouverture (2026-12-18)** — `AuthGate` : sans session,
aucune route n'est rendue. Hors ligne, l'accès dépend de l'appairage local : un appareil vu
connecté il y a moins de 30 jours passe, un appareil inconnu non.

Le cas de l'hébergement **statique** (Pulseheberg, sans BFF) est traité par le drapeau de
build `VITE_AUTH_REQUIRED`, que seul le `Dockerfile` pose. Sans lui, `unavailable` y serait
permanent et aucun appairage ne serait jamais possible : le verrou condamnerait le domaine.
Défaut `false` — une variable oubliée ouvre l'application, elle n'enferme personne dehors.

⚠️ **Ce verrou ne protège aucune donnée** : il tombe en coupant le réseau, et les dessins
sont déjà sur l'appareil. La protection réelle reste le cloisonnement par `sub` côté serveur
(phase 3). Ne pas le confondre avec un contrôle d'accès.

### Ce que l'objectif « sauvegarde serveur + partage entre terminaux » impose encore

Trois chantiers que l'identité rend obligatoires et qui n'existent pas (à décider en phase 3/4) :

1. **Propriété de la réplique locale.** L'IndexedDB n'appartient aujourd'hui à personne.
   Elle devra porter le `sub` de son propriétaire : sans cela, deux comptes sur un même
   terminal mélangent leurs bibliothèques et une déconnexion laisse celle du précédent
   lisible. La brique est posée : `src/utils/localSession.ts`.
2. **Adoption des dessins existants.** Ceux créés avant tout compte n'ont pas de
   propriétaire. Il faut les attribuer au premier compte qui se connecte (« upload one-shot
   de l'existant », phase 4) — à faire **avant** tout durcissement supplémentaire du verrou,
   sous peine de les rendre inaccessibles.
3. **Règle de conflit.** Deux terminaux modifiant le même dessin hors ligne : qui gagne ?
   Ça ne s'improvise pas après coup.
4. **Cadence d'upload — décidée le 2026-12-18.** Événementielle, jamais périodique :
   - debounce de **10-15 s** après la dernière modification, avec un **palier minimal de
     60 s** entre deux envois réseau ;
   - **flush immédiat** au retour à la galerie, au passage en arrière-plan (`hidden`) et au
     retour du réseau (`online`) ;
   - minuterie **uniquement en rattrapage d'échec**, en backoff (5 s, 15 s, 1 min, 5 min,
     plafonné) ;
   - **images poussées séparément et une seule fois**, adressées par empreinte : leur
     contenu est immuable, et les renvoyer à chaque retouche rendrait la synchro
     inutilisable en 4G.

   *Pourquoi pas une minuterie fixe* : sur Android le système tue une PWA en arrière-plan
   sans préavis — un timer ne s'exécutera pas, là où `hidden` est le dernier instant fiable.
   L'autosave locale s'y accroche déjà (`useAutosave.ts`), il ne doit pas exister deux
   modèles concurrents. *Coût batterie* (ordres de grandeur, 1 h de dessin actif) : en 4G,
   ~0,9 %/h sans palier, ~0,2 %/h avec, contre ~0,1 %/h pour une minuterie de 15 min — à
   rapporter aux 10-16 %/h de l'application elle-même, écran et Konva compris. En Wi-Fi,
   non-sujet. Le coût dominant est le réveil de la radio, pas le volume transmis.

   ⚠️ L'envoi au moment du `hidden` doit passer par `navigator.sendBeacon()` ou
   `fetch(keepalive: true)` — une requête ordinaire est tuée avec la page. Plafond ~64 Ko :
   métadonnées et tracés oui, images non. **La garantie réelle reste l'outbox persistée en
   IndexedDB**, rejouée au lancement suivant : c'est elle qui couvre le kill brutal, où
   aucun événement n'est émis.

5. **Expiration de l'appairage et travail non synchronisé.** Quand l'appairage de 30 jours
   tombe, la réplique locale peut contenir des dessins jamais poussés au serveur. Ils ne
   doivent **jamais** être effacés à ce moment — la purge ne peut avoir lieu qu'après une
   synchronisation confirmée. Le garde-fou provisoire est le bouton de sauvegarde sur
   l'écran de verrou hors ligne.

**Pas de changement de mot de passe dans l'application, et ce n'est pas un reste à faire** :
en OIDC l'application ne voit jamais le mot de passe. L'écran Profil renvoie vers la page
compte d'Authentik. L'implémenter demanderait un jeton d'administration dans le BFF et
court-circuiterait flows, MFA et politiques de l'IdP.

**Conséquence** : `deploy-beta.sh` (push FTP vers Pulseheberg) devient caduc pour ce domaine — l'hébergement statique ne peut pas faire tourner de process Node.

**En attente** : Secret Access Key S3 (bloquant phase 3) ; rotation du client secret Authentik après mise en place.

### Ce qui n'a jamais été testé (au 2026-12-18)

À traiter en priorité dans la prochaine session — ce sont des angles morts, pas des
fonctionnalités manquantes :

1. ~~**Le parcours de connexion OIDC complet.**~~ ✅ Joué contre le vrai Authentik le
   2026-12-17 depuis `https://tiktaalikbeta.haniju.fr/auth/login` : redirection, échange du
   code, session créée, `/api/me` authentifié.
2. **La connexion depuis l'interface, et en PWA installée.** Les items de menu et l'écran
   Profil sont livrés mais n'ont été éprouvés qu'en navigateur de bureau. Le point sensible
   est la PWA : la redirection vers Authentik sort du contexte « app » sur certains
   navigateurs mobiles, et le service worker intercepte les navigations — d'où le
   `navigateFallbackDenylist`, lui non plus pas encore vérifié sur appareil.

   **Le verrou hors ligne n'a jamais été éprouvé non plus** : se connecter une fois avec du
   réseau, puis passer en mode avion et rouvrir — les dessins doivent revenir. Et sur un
   appareil jamais connecté, l'écran « Serveur injoignable » doit permettre la sauvegarde
   de secours. La revalidation au retour au premier plan (`visibilitychange`) n'a été
   vérifiée qu'au typecheck.
3. **La restauration réelle d'une sauvegarde sur appareil.** Le scénario qui justifie la
   fonctionnalité — sauvegarder, désinstaller la PWA, réinstaller, restaurer — n'a pas été
   joué. Seule la logique pure est couverte (17 tests).
4. **La PWA servie par le BFF, sur téléphone.** Le service worker a pu mettre en cache la
   version servie par Pulseheberg. Désinstaller puis réinstaller pour repartir propre, et
   vérifier qu'aucun avertissement `[storage] stockage non persistant` n'apparaît.

### Configuration OIDC vérifiée (2026-12-17)

Relevée depuis le document de découverte plutôt que depuis l'interface d'Authentik — c'est
la source de vérité, et les intitulés des formulaires changent d'une version à l'autre :

```bash
curl -s "$OIDC_ISSUER.well-known/openid-configuration" | python3 -m json.tool
```

`offline_access` présent dans `scopes_supported` (sans lui aucun refresh token n'est émis),
`S256` dans `code_challenge_methods_supported`, `client_secret_post` dans les méthodes
d'authentification du client.

> Authentik **n'expose pas** de liste de grant types par provider : `grant_types_supported`
> annonce tout (`implicit`, `password`, `device_code`…), ce sont les capacités du serveur.
> Il n'y a rien à y désactiver — inutile de rechercher ce réglage.

Secrets : `server/.env` sur l'hôte uniquement (`chmod 600`), jamais dans le dépôt.
`env_file` est encore en `required: false` dans `docker-compose.yml` — à repasser en `true`
quand l'authentification deviendra obligatoire.

### Environnement de déploiement (relevé le 2026-12-17)

| Élément | Valeur |
|---|---|
| Hôte | `archipels4`, Ubuntu 26.04.1, LAN `192.168.1.127`, IP publique `78.199.100.225` |
| Dépôt sur l'hôte | `~/apps/tiktaalik`, clé de déploiement GitHub en lecture seule |
| Reverse proxy | Traefik v3.7.17, entrypoint `websecure`, résolveur `letsencrypt` |
| Réseau Docker | **`services`** (partagé avec Authentik, Garage, Nextcloud, umami…) |
| Briques des phases 2-3 | Authentik `2026.5` et Garage `v1.3.1` déjà en service sur l'hôte |

**Pièges rencontrés, pour mémoire** :

- Le port 3000 de l'hôte est pris par umami — le conteneur ne publie aucun port, Traefik le joint par le réseau interne. Ne pas ajouter de section `ports:`.
- Plesk crée une **zone DNS dédiée** pour chaque sous-domaine : corriger l'enregistrement dans la zone parente `haniju.fr` est sans effet, la zone enfant le masque. Il fallait aussi **supprimer l'AAAA**, qui renvoyait le trafic IPv6 — et le challenge Let's Encrypt — vers Pulseheberg.
- Le site statique subsiste chez Pulseheberg comme recours : le sous-domaine Plesk est conservé pour l'instant, et avec lui sa zone DNS. À supprimer une fois la migration éprouvée.

## Phases complétées

### Phase 1 — Décomposition SketchScreen (branche `refactor/sketchscreen-decomp`)

Décomposition de `SketchScreen.tsx` (~1274 → ~430 lignes). Steps 0-9 complétées — voir git history.

Features ajoutées (v1.5.0 → v1.8.3) :
- HslColorPicker (remplace DrawingSecondaryToolbar supprimé)
- Opacité par outil (marqueur, aérographe centre/bord)
- Debug overlay toggle
- Zoom 100% par défaut, min 10%, monde 3x3 A4
- Pinch-to-zoom (toggle, off par défaut)
- Icônes toolbar spraypaint/highlight
- Slider modernisé (CSS global `app-slider`)
- Bouton install PWA (HomeScreen)
- Zoom slider dans ActionFABs (+/- et label flottant)
- Inline rename dans la Topbar
- Gestes swipe sur Drawingbar (↓ ouvre panel, ↑ ferme)
- ContextToolbar slide animation
- HomeScreen galerie flex-wrap 2-col, vignettes 400px
- TextPanel stepper +/- pour taille police

Bug fixes : saveNowRef autosave, ResizeHandle clamping, dragJustEndedRef, double-fire guards, EditingTextarea web/PWA, TB double-fire, text-tool tap transitions, ResizeHandle knob anchoring.

### Unified Color Picker (branche `feat/unified-color-picker`)

Branche créée depuis refactor/sketchscreen-decomp (v2.0.0).

- `UnifiedColorPicker` unifie dessin/fond/texte (3 modes)
- `ColorPickerPanel.tsx` supprimé (remplacé)
- HomeScreen : drag-to-reorder, sélection multi, badge bar, ordre persisté (Option A)
- Dialogues renommage/suppression
- Miniatures doublées (200→400px)
- Hit area 60px sous ContextToolbar
- Vignettes anti-popup natif
- Build timestamp affiché
- Bouton duplicate TextPanel
- `activeTextBox` dérivé de `editingTextId ?? selectedTextId`

### Pan Mode Memory + Button Mapping (branche `feat/unified-color-picker`)

- Mémoire du mode pan (previousMode persisté)
- Hold-to-pan FAB + boutons physiques (250ms)
- Fix multi-touch Konva (holdPanTouchId)
- Système de mapping boutons physiques (useButtonMapping, ButtonMappingModal)

### Rotate & Scale — Phases 1, 3, 4 (branche `feat/unified-color-picker`)

- Phase 1 (fondation) : `TextBox.rotation`, utilitaires bounds, ResizeHandle refonte UI, SelectionPanel refonte layout
- Phase 3 (scale) : BoundingBoxHandles 4 coins, applyScale, scaleTextBox, 3 handlers scale
- Phase 4 (rotate) : handle circulaire, applyRotation, rotatePoint, hit-test TB rotées, rendu Konva rotation

### v2.1.0 — Groupes, About, qualité (branche `dev`)

- Groupement d'objets avec hiérarchie imbriquée (groupUtils.ts)
- Select all/unselect all toggle dans SelectionPanel
- Panneau À propos (AboutModal) — accessible Home + Topbar dropdown
- Performance : rendu impératif pen/marker (bypass React state, coalesced events)
- Nettoyage ESLint complet (19 erreurs → 0)
- Suppression stubs Playwright
- Tests unitaires : bounds.ts (34) + groupUtils.ts (33)
- Fix pen/marker mobile (TouchEvent clientX)
- Fix button mapping vs clavier virtuel
- Fix lasso + rotation handle jumps

### Session nettoyage dette technique (2026-05-12)

Diagnostic et nettoyage de la dette technique documentée :

1. **Stubs Playwright supprimés** — `e2e/example.spec.ts` et `tests/example.spec.ts` étaient des fichiers générés par `npm init playwright` (exemples playwright.dev). Vitest les ramassait via son pattern par défaut `**/*.spec.ts`, provoquant 2 erreurs systématiques à chaque `npm run test`. Supprimés car sans valeur (aucun test réel de l'app).

2. **Tests unitaires étendus** — Extraction de `isStrokeInRect`/`isAirbrushInRect` depuis le code inline de `useCanvasGestures.ts` vers `bounds.ts` (fonctions pures testables). Ajout de `bounds.test.ts` (34 tests) et `groupUtils.test.ts` (33 tests). Mock canvas 2D dans `setup.ts` pour supporter `wrapText` en jsdom. Exclusion des fichiers test du build `tsc` via `tsconfig.json`.

3. **Plugin `eslint-plugin-react-hooks` installé** — Activation de `rules-of-hooks` (error) et `exhaustive-deps` (warn). Installation via `--legacy-peer-deps` (conflit peer avec eslint v10 + eslint-plugin-react).

4. **Fix `rules-of-hooks` dans `SelectionPanel.tsx`** — Les hooks (`useRef`, `useState`, `useDragToReorder`) étaient appelés après un early return (`if (selection.length === 0) return null`). Déplacé le `return null` après les appels de hooks.

5. **Types `any` vérifiés** — Aucun `any` restant dans le code source (le seul est dans `setup.ts` pour le mock canvas, avec `eslint-disable` justifié).

### Grille canvas (branche `dev`, 2026-05-12)

- Grille de points superposée au canvas (Konva.Shape custom sceneFunc)
- Espacement 20px (seuil eraser) + majeure 100px
- Couleur adaptative selon le fond du canvas
- Toggle dans le dropdown Topbar, persisté par dessin (Drawing.showGrid)

### Configuration canevas & zone monde (branche `dev`, 2026-05-19)

- Taille du canevas configurable par dessin (défaut A4, presets A3/Letter, saisie libre)
- Zone monde configurable via multiplicateur (1×–5×, défaut 3×)
- Conversion px ↔ cm (96 DPI)
- Panneau « Format canevas » dans le dropdown Topbar
- Refactoring : constantes A4 hardcodées (4 fichiers) → `CanvasConfig` dynamique persisté par dessin
- Fichiers créés : `CanvasConfigPanel.tsx`, `utils/canvasConfig.ts`
- Fichiers modifiés : `types/index.ts`, `useStageViewport.ts`, `useCanvasGestures.ts`, `useAutosave.ts`, `DrawingLayer.tsx`, `SketchScreen.tsx`, `Topbar.tsx`
- Zoom min ajusté de 10% à 20% (aligné avec pinch/wheel)

### Fix compatibilité Android 9+ (branche `dev`, 2026-05-27)

- **Page blanche sur Android 9/10** : le build Vite par défaut ciblait `chrome87`, émettant du JS ES2020 (`?.`, `??`) non parsé par Chrome < 80
- Fix : `build.target: 'es2018'` dans `vite.config.ts` — force la transpilation des syntaxes ES2020
- Impact bundle : +1.3 kB gzip (négligeable)
- Contrainte de dev : **ne pas remonter le build target** au-dessus de `es2018` tant qu'Android 9 est supporté

### Hash Router — navigation persistante (branche `dev`, 2026-05-31)

- **Problème** : retour sur l'app après switch = page rechargée, perte du dessin ouvert (navigation 100% en mémoire React)
- **Solution** : `react-router-dom` v6 avec `HashRouter` — l'URL encode l'écran actif (`#/sketch/:id`)
- Ajout de `SketchScreenLoader.tsx` (wrapper async qui charge le dessin par ID depuis IndexedDB)
- `HomeScreen` n'a plus de props de navigation — utilise `useNavigate()` directement
- Bouton retour Android fonctionne nativement via l'historique du navigateur
- Impact bundle : +12 kB gzip (react-router-dom)

## Issues connues

- **Perte de dessins sur terminal beta (2026-12-17) — cause identifiée, atténuée.** Tous les dessins ont disparu de la Home sur un terminal Android en PWA, sans mise à jour récente de l'app. Diagnostic via `navigator.storage.estimate()` : `indexedDB: 1761` octets (base vide) contre `caches: 1178624` — la base a été évincée par le système, pas un échec de lecture. Données non récupérables (IndexedDB n'a ni corbeille ni journal). Cause : `navigator.storage.persist()` n'était jamais appelé ⇒ stockage *best-effort*. Corrigé par `requestPersistentStorage()` + remontée visible des erreurs de lecture. **Reste à faire** : export/import JSON de la bibliothèque, seul filet réel — reporté après la connexion S3 Archipels4.
- Pinch zoom pendant édition texte sort du mode editing — limitation connue, différée
- ESLint 14 erreurs restantes (`no-unused-vars`, `no-empty`, `no-explicit-any` dans useToolState) — pre-existantes, à traiter progressivement

## Dette durabilité (critères non satisfaits)

Référence : `docs/behavior.md` § « Durabilité & stabilité des données », table de correspondance dans `docs/implementation.md` § « Durabilité & stabilité — critères et mécanismes ».

- **D9 copie hors appareil** — stockage mono-terminal, point de défaillance unique. Couvert par les phases 2-3 du backend S3 + OIDC.
- ~~**D10 export/import de la bibliothèque**~~ — ✅ fait le 2026-12-17 (`src/utils/libraryBackup.ts`), avancé avant la phase 2 : c'était le seul filet réel contre une nouvelle perte, et le seul chantier ne dépendant d'aucun prérequis (ni secret Authentik, ni clé Garage).
- **D11 vérification d'intégrité** — pas de détection de bibliothèque partiellement corrompue.
- **D7 quota (partiel)** — `estimateStorageAvailable()` ne garde que l'import d'images ; `dbPutDrawing` peut échouer sur quota sans message dédié.
- **D3 dégradation annoncée (partiel)** — un refus de `persist()` part en `console.warn` seulement, l'utilisateur n'en sait rien.

## Décisions d'architecture actées (ne pas rouvrir sans raison nouvelle)

### Propriété des dessins — clé primaire composite `(user_sub, id)`

**Décidé le 2026-12-18.** La table `drawings` a pour clé primaire le couple
`(user_sub, id)`, et non `id` seul.

`user_sub` est le claim **`sub` d'OIDC** : un identifiant opaque et stable attribué par
Authentik. Ce n'est **pas** un nom d'utilisateur, ni une adresse e-mail — il ne change pas
si le compte est renommé ou si l'adresse change, et il n'est jamais en doublon par
construction. C'est précisément pourquoi c'est lui, et rien d'autre, qui porte la propriété
d'un dessin.

Deux raisons, dans cet ordre d'importance :

1. **Le cloisonnement devient structurel.** Aucune requête ne peut atteindre une ligne sans
   nommer son propriétaire. Avec une clé simple, un `WHERE user_sub = ?` oublié rendrait les
   dessins d'autrui sans rien casser de visible : la fuite ne se manifesterait ni en test ni
   dans les logs. Ici, l'oubli ne compile pas, ou ne trouve rien.
2. **Les identifiants de dessins viennent du client.** Ils sont générés localement (uuid v4)
   avant toute connaissance du serveur — y compris pour les dessins créés avant l'existence
   des comptes. Deux comptes peuvent donc légitimement présenter le même identifiant de
   dessin, et ce doit rester deux dessins distincts. C'est l'identifiant **du dessin** qui
   peut être en doublon, jamais le `sub`.

Couvert par cinq tests dédiés dans `server/src/drawings.test.ts` (lecture, écriture et
suppression croisées entre deux comptes).

### Suppression douce — répercuter une suppression d'un terminal à l'autre

**Décidé le 2026-12-18.** Supprimer un dessin ne retire pas sa ligne : il reçoit un
`deleted_at`, et sa révision avance.

**Pourquoi** : une ligne effacée ne se raconte pas. Le scénario est celui-ci — tu supprimes
un dessin sur le téléphone, puis tu ouvres la tablette, restée hors ligne entre-temps. Si la
ligne avait disparu de la base, le serveur n'aurait **rien** à répondre sur ce dessin : la
tablette le croirait toujours valide, le conserverait, et finirait par le repousser au
serveur — ressuscitant un dessin volontairement supprimé. Avec la suppression douce, le
serveur peut dire « ce dessin a été supprimé à la révision N », et la tablette l'applique.

Conséquences, toutes exercées par les tests :

- les suppressions sont **incluses** dans les changements rendus par `list(sub, { sinceRev })` ;
- elles sont **exclues** de la liste ordinaire de la galerie ;
- **resupprimer ne consomme pas de révision** — sinon un client qui réémet une suppression
  ferait avancer le curseur de synchronisation de tous les autres terminaux sans rien leur
  apprendre, les obligeant à un échange inutile ;
- réécrire un dessin supprimé le **ressuscite** volontairement : c'est le point d'entrée d'un
  éventuel « annuler la suppression », et la règle de conflit à venir pourra s'en saisir.

Reste à décider : la **purge** des lignes supprimées. Rien ne les efface aujourd'hui. Elles
sont légères (métadonnées seules), mais le payload S3 correspondant devra, lui, être libéré —
et pas avant que tous les terminaux connus aient vu la suppression, sans quoi l'un d'eux
redemanderait un contenu disparu.

### Conflits — détection côté serveur, fusion côté client

**Décidé le 2026-12-18.** Quand deux terminaux ont modifié le même dessin chacun hors ligne,
la règle est : **fusionner si les modifications portent sur des couches différentes, demander
à l'utilisateur si elles portent sur les mêmes.**

Le partage des rôles est la part structurante de cette décision :

**Le serveur détecte, il ne fusionne pas.** Toute écriture annonce la révision sur laquelle
elle s'appuie (`baseRev`). Si la révision courante du dessin a dépassé celle-là, le serveur
refuse (`409`) et rend l'état courant. Il n'ouvre jamais un payload.

**Pourquoi pas sur le serveur** : fusionner exige de comprendre le format d'un dessin —
parser `layers`, connaître `airbrush`, `text`, `image`, et suivre chaque évolution du modèle.
Le payload cesserait d'être opaque, S3 cesserait d'être un simple magasin d'octets, et le BFF
deviendrait solidaire du modèle de données du front : toute évolution de `DrawLayer`
imposerait un déploiement serveur coordonné. Côté client, la même logique est une fonction
pure, testable en Vitest, qui vit à côté des types qu'elle manipule.

**Ce qui rend la fusion possible** : chaque `DrawLayer` porte un `id` stable
(`src/types/index.ts`), et la gomme retire la couche entière plutôt que d'amputer un tracé
(`src/hooks/useCanvasGestures.ts`, `eraseAt`). Toute édition se ramène donc à trois verbes sur
un `id` : ajout, retrait, modification.

**L'ancêtre commun est indispensable.** Une couche présente d'un côté et absente de l'autre
est ambiguë : *ajoutée ici* ou *effacée là-bas* ? Les deux produisent la même différence et
appellent des décisions opposées. Il faut donc l'état de départ — mais **pas** une copie
complète du dessin, qui doublerait l'occupation IndexedDB. Il suffit de conserver, par dessin
synchronisé, un dictionnaire **`id de couche → empreinte du contenu`** : quelques octets par
couche au lieu des tableaux de points. Croisé avec le payload serveur téléchargé au moment de
la fusion, il donne exactement les trois verbes, de chaque côté.

**Ce qui ne se fusionne pas** : `name`, `background`, `canvasConfig`, `gridSettings` sont des
valeurs uniques, sans structure interne. Dernier écrivain pour celles-là — visibles d'un coup
d'œil et corrigeables en deux secondes, contrairement à un tracé perdu.

**Quand les couches se recoupent vraiment**, l'app demande **une fois pour le dessin**, jamais
couche par couche, et l'option par défaut est « garder les deux versions » : le zéro-perte
reste à un clic. Le cas est rare par construction — dessiner crée toujours un nouvel `id`,
donc ne collisionne jamais ; seuls un déplacement, un redimensionnement, une édition de texte
ou un effacement **portant sur une couche préexistante** peuvent se télescoper.

**Ordre de pile du résultat** (décidé le 2026-12-18) : les couches de l'ancêtre d'abord, dans
l'ordre de l'ancêtre — l'ordre de pile *est* le z-index, le préserver c'est préserver le
dessin tel qu'il était. Puis les nouvelles couches du serveur, puis les nouvelles couches
locales, chacune dans l'ordre de son côté.

Le choix exact importe moins que son **déterminisme**, et celui-ci converge : l'appareil qui
publie cette fusion la verra reprise telle quelle par l'autre, dont les ajouts y figurent
déjà — la seconde fusion ne trouve plus rien de neuf et ne réordonne donc rien. Une règle
dépendant de l'horloge ou du hasard ferait diverger les deux piles, et chaque synchronisation
relancerait un conflit contre elle-même. Couvert par le test « refusionner le résultat publié
ne produit rien de neuf » (`src/utils/mergeDrawings.test.ts`).

Deux corollaires non évidents, exercés par les tests :

- **Une couche effacée d'un seul côté reste effacée.** Effacer est une intention explicite ;
  la ressusciter parce que l'autre terminal l'a simplement conservée sans y toucher annulerait
  une décision de l'utilisateur.
- **La même modification des deux côtés n'est pas un désaccord.** Le cas survient à chaque
  reprise d'une fusion déjà publiée par l'autre terminal. Sans cette exemption, la
  synchronisation ne convergerait jamais : chaque appareil redemanderait un arbitrage sur le
  travail de l'autre.

## Cibles d'architecture (décisions en attente)

### Phase 2 — Jotai + atomWithReducer (ne pas implémenter avant décision explicite)

Librairie : `jotai` (`npm install jotai`)

Deux machines d'état explicites à implémenter :

**textToolState** : `'inactive' | 'initial' | 'active'`
- Actuellement écrasé dans `idle` de tbState
- Chaque état du gesture map doit correspondre à un cas de cette machine

**tbState** : `'idle' | 'not-selected' | 'selected' | 'editing'`
- Actuellement `idle` couvre deux cas distincts
- La distinction inactive/initial sera corrigée ici

Hooks cibles : `useTextToolState` avec `atomWithReducer`, `useDrawingLayers` avec `atom` Jotai.

Référence : chaque ligne du gesture map spec correspond à une action nommée du reducer.

## Dette technique

- ESLint 14 erreurs restantes (vars inutilisées, `any` dans useToolState, catch vide)
- Aucun test e2e réel (config Playwright présente mais 0 test — stubs supprimés)

### Synchronisation désactivée par défaut (2026-12-18)

**La synchronisation a détruit du travail en essai réel** : des couches ajoutées sur un
terminal ont disparu après une passe. Elle est donc passée **opt-in** — `localStorage.tk_sync
= 'on'`, ou la case dans `#/debug` — et le restera jusqu'à ce que la cause soit élucidée et
couverte par des tests.

Deux causes identifiées et corrigées, sans certitude qu'elles épuisent le sujet :

1. **Le dessin ouvert dans l'éditeur était écrasable.** `SketchScreen` tient ses couches en
   mémoire et les réécrit périodiquement ; une passe qui remplaçait la ligne IndexedDB pendant
   ce temps faisait disparaître les traits en cours, ou se faisait écraser par
   l'enregistrement suivant. Le dessin ouvert est désormais déclaré (`syncSettings.ts`,
   `setActiveDrawing`) et le moteur le laisse intact.
2. **La liste complète excluait les suppressions.** `syncOnce` appelait `listDrawings()` sans
   curseur, et côté serveur une liste complète filtre `deleted_at IS NULL`. Une suppression
   faite ailleurs n'arrivait donc jamais — pire, l'étape 3 voyait le dessin local « absent du
   serveur » et le republiait, ressuscitant ce qui avait été supprimé. Corrigé en appelant
   toujours `since=0`, qui rend toutes les lignes.

### Blocages au démarrage — trois défauts de la même famille (2026-12-18)

Symptôme commun : écran figé sur « Chargement », **sans aucune erreur**. Une promesse qui ne
se résout jamais ne laisse aucune trace — c'est ce qui rend cette famille de bugs si coûteuse
à diagnostiquer, et ce qui a motivé le journal de diagnostic (`debugLog.ts`, écran `#/debug`).

1. `indexedDB.open` sans `onblocked` : `blocked` n'est ni `success` ni `error`.
2. `openDB()` sans mémorisation de l'ouverture *en cours* : N connexions concurrentes au
   démarrage, une seule mémorisée, les autres oubliées — et une connexion oubliée bloque la
   montée de version suivante.
3. `SketchScreenLoader` sans `.catch` : une lecture en échec laissait `loading` à `true`.

**Règle à tenir** : tout `.then()` qui pilote un état de chargement doit avoir son `.catch()`,
et toute ouverture d'IndexedDB doit traiter `blocked` et `versionchange`.
