# Tiktaalik — Notes d'implémentation

Ce document décrit **comment les comportements sont implémentés** dans la stack React + TypeScript + Konva. Il est destiné aux développeurs travaillant sur ce codebase.

Pour comprendre **ce que fait l'app** (perspective utilisateur, tech-agnostique), voir `docs/behavior.md`.

---

## Glossaire

| Terme | Définition | Technique |
|-------|-----------|-----------|
| **Canevas** | Le rectangle de dessin (défaut A4, 794×1123 px, configurable) | `CanvasConfig.canvasWidth/Height`, rendu par le `background-rect` dans `DrawingLayer` |
| **Zone monde** | L'espace navigable autour du canevas (défaut 3× canevas, configurable 1×–5×) | `getWorldBounds()` dans `utils/canvasConfig.ts`, contrainte par `clampStagePos()` |
| **Viewport** | La fenêtre visible à l'écran | Le `Stage` Konva, dimensionné par `stageSize` (= taille de la fenêtre navigateur) |

---

## Routing

Navigation gérée par `react-router-dom` v6 avec `HashRouter` :

| Route | Composant | Description |
|---|---|---|
| `#/` | `HomeScreen` | Galerie des dessins |
| `#/sketch/:id` | `SketchScreenLoader` → `SketchScreen` | Édition d'un dessin |

**Architecture** :
- `App.tsx` : monte `HashRouter` + `Routes`, gère la migration et le CSS global
- `SketchScreenLoader` (`src/components/SketchScreenLoader.tsx`) : wrapper async qui lit `:id` depuis l'URL, charge le dessin via `dbGetDrawing(id)`, et rend `SketchScreen` une fois prêt. Si l'ID est invalide, redirect vers `/`.
- `HomeScreen` : utilise `useNavigate()` pour naviguer. Un nouveau dessin est d'abord persisté en IndexedDB avant la navigation (car le loader le charge par ID).
- `key={drawing.id}` sur `SketchScreen` garantit un remount propre si l'ID change.

**Pourquoi HashRouter** : compatible PWA standalone + service worker sans config serveur (Plesk/nginx). Pas besoin de fallback `index.html` côté serveur.

**Corollaire côté BFF** : comme les routes applicatives vivent dans le fragment, le serveur ne les reçoit jamais. Il ne doit donc **pas** poser de catch-all renvoyant `index.html` — un tel fallback avalerait `/auth/callback` et lui renverrait la page en cache au lieu de la réponse portant le code d'autorisation. Voir `server/README.md`.

---

## Backend (BFF Node)

> Phases 1 et 2 livrées (squelette, SQLite, sessions, flow OIDC), front branché ; S3 à venir. Parcours de connexion vérifié contre le vrai Authentik le 2026-12-17. **La connexion est requise pour accéder à l'application** dès qu'un serveur répond — voir `docs/authentication.md` pour la règle complète et ses exceptions. Voir `server/README.md` pour le détail — cookies, refresh paresseux, pièges SQLite.

Un process Fastify (`server/`, package.json séparé) sert **à la fois** le `dist/` du front et l'API, sur une origine unique.

**Pourquoi une origine unique** : c'est ce qui rend le cookie de session first-party. Front et API sur deux sous-domaines imposeraient `SameSite=None`, mal supporté en PWA standalone et sous protections anti-tracking.

**Pourquoi un `package.json` séparé** : les dépendances serveur ne doivent pas entrer dans le graphe Vite, où s'applique la cible `es2018` / Chrome 69. Le `tsconfig.json` racine (`include: ["src"]`) ignore déjà `server/`.

Points de conception à ne pas défaire :

- Les routes API sont enregistrées **avant** `@fastify/static`, dont la route wildcard capturerait sinon `/api/*`.
- `trustProxy: true` est requis : derrière le reverse proxy, `request.protocol` vaudrait sinon `http` (le saut interne), ce dont dépend la reconstruction de la redirect URI exacte en phase 2. Vérifié : avec `X-Forwarded-Proto: https`, `request.protocol` vaut bien `https` ; sans l'en-tête, `http`.
- **Le flag `Secure` du cookie de session ne dérive PAS de `request.protocol`** mais de `config.cookieSecure` (dérivé de `NODE_ENV`, forçable via `COOKIE_SECURE`). `X-Forwarded-Proto` est falsifiable par quiconque atteint le process sans passer par le proxy, et un cookie perdant silencieusement son `Secure` en production serait une régression invisible ; l'environnement échoue de façon déterministe. En dev (`http://localhost:5173`) il vaut `false`, sinon le navigateur refuserait le cookie.
- `@fastify/static` est en **v10 minimum** — les v8/v9 portent 4 CVE haute sévérité, dont un contournement de route guard par séparateurs de chemin encodés, qui ferait sauter le contrôle d'appartenance de la phase 3.

**Dev** : deux process, mais une seule origine côté navigateur. Vite (`:5173`) proxifie `/api` et `/auth` vers le BFF (`:3000`) via `server.proxy` dans `vite.config.ts`, ce qui reproduit la topologie de prod tout en gardant le HMR. Toujours ouvrir `:5173`. Conséquence : la redirect URI de dev est `http://localhost:5173/auth/callback`.

**Piège Vitest** : l'`exclude` de `vite.config.ts` utilise des globs récursifs (`**/node_modules/**`) et non `'node_modules'`, qui ne matchait que la racine et laissait Vitest explorer `server/node_modules` (594 fichiers de test parasites, 85 s de run).

---

## State & Persistence

### Durabilité & stabilité — critères et mécanismes

`docs/behavior.md` § « Durabilité & stabilité des données » énonce les exigences (D1–D11, S1–S5) de façon tech-agnostique. Table de correspondance avec le code :

| Critère | Mécanisme | Où |
|---|---|---|
| D1 relecture garantie | IndexedDB, écritures transactionnelles | `src/utils/db.ts` |
| D2 stockage durable | `requestPersistentStorage()` au montage | `src/utils/persistentStorage.ts`, `App.tsx` |
| D3 dégradation annoncée | `console.warn` si `denied`/`unsupported` — **pas encore remonté à l'UI** | `App.tsx` |
| D4 perte bornée | autosave debounce 4 s + save immédiat sur sortie | `useAutosave` |
| D5 isolation des écritures | un enregistrement par dessin (`keyPath: 'id'`), jamais de blob global | `db.ts` store `drawings` |
| D6 migration non destructive | flag `idb_migrated` posé **après** écriture ; nettoyage localStorage ensuite | `migrateFromLocalStorage()` |
| D7 quota | ⚠️ **partiel** — `estimateStorageAvailable()` (marge 5 Mo) n'est appelé que sur l'import d'image ; `dbPutDrawing` n'est pas protégé et un save peut échouer sur quota | `db.ts`, `imageStorage.ts:62` |
| D8 intégrité images | `Drawing.imageKeys` + rattrapage des orphelins au mount | `SketchScreen`, `useAutosave` |
| S1 vide ≠ illisible | 3 états de rendu (`loading` / `loadError` / vide) + Réessayer | `HomeScreen` |
| S2 échec visible | `getAll()` laisse remonter l'erreur (pas de `catch → []`) | `useDrawingStorage` |
| S3 reprise d'écran | `HashRouter`, route dans l'URL | `App.tsx` |
| S4 restauration contexte | `Drawing.session` (view, outil, palettes) | voir § DrawingSession |
| S5 compat Android 9 | `build.target: 'es2018'`, pas d'API hors Chrome 69 | `vite.config.ts` |
| **D9** copie hors appareil | ❌ absent — chantier backend S3, phases 2-3 | `docs/tracking.md` |
| **D10** export/import bibliothèque | ✅ `libraryBackup.ts` — JSON restaurable, distinct de l'export d'images | voir § Sauvegarde / restauration |
| **D11** vérification d'intégrité | ❌ absent | — |

**Règle pour toute évolution** : une modification du stockage qui ne peut pas être rattachée à un critère de cette table, ou qui en affaiblit un, doit être justifiée explicitement. Les deux pièges déjà rencontrés — stockage non marqué durable (D2) et erreur de lecture avalée (S2) — ont coûté une bibliothèque complète.

### IndexedDB (données lourdes)

Les dessins et images sont stockés dans **IndexedDB** (base `tiktaalik_db`, version 1) pour bénéficier d'un quota de centaines de Mo (vs ~5-10 Mo en localStorage). Deux object stores :

| Object Store | keyPath | Contenu |
|---|---|---|
| `drawings` | `id` | Objets `Drawing` (layers, background, metadata, thumbnail base64) |
| `images` | `key` | `{ key: string, blob: Blob }` — images JPEG en Blob natif (~30% plus compact que base64) |

Couche d'accès dans `src/utils/db.ts` :
- `openDB()` — singleton IDBDatabase, crée les stores dans `onupgradeneeded`
- `dbGetAllDrawings()` / `dbGetDrawing(id)` / `dbPutDrawing(drawing)` / `dbDeleteDrawing(id)` — CRUD drawings
- `dbPutImage(key, blob)` / `dbGetImage(key)` / `dbDeleteImage(key)` / `dbDeleteImages(keys)` — CRUD images
- `estimateStorageAvailable()` — utilise `navigator.storage.estimate()` (seuil 5 Mo restants)
- `dataUrlToBlob()` / `blobToDataUrl()` — helpers de conversion
- `migrateFromLocalStorage()` — migration one-shot (voir ci-dessous)

**Toutes les fonctions de stockage sont async** (Promise). Les hooks et composants consommateurs utilisent `await` ou `.then()`.

### Migration localStorage → IndexedDB

Au premier lancement après la mise à jour, `App.tsx` appelle `migrateFromLocalStorage()` :
1. Vérifie le flag `localStorage.idb_migrated` — skip si `'1'`
2. Lit `sketchpad_drawings`, parse, écrit chaque drawing dans IndexedDB
3. Itère les clés `img_*`, convertit les dataURL en Blob, stocke dans IndexedDB
4. Pose le flag `idb_migrated = '1'`
5. Supprime les anciennes clés pour libérer l'espace localStorage

Idempotent : si interrompu, le flag n'est pas posé, la migration recommence au prochain lancement. Un écran « Migration en cours… » s'affiche pendant l'opération.

### Persistance du stockage (anti-éviction)

`src/utils/persistentStorage.ts` expose `requestPersistentStorage(): Promise<'persisted' | 'denied' | 'unsupported'>`, appelé une fois au montage de `App.tsx`.

**Pourquoi** : sans `navigator.storage.persist()`, IndexedDB est en mode *best-effort* — Android/Chrome purge la base sans prévenir sous pression de stockage, et un nettoyage de cache système suffit. Constaté en production sur un terminal beta : base vidée (`usageDetails.indexedDB` retombé à 1761 octets, soit une base vide), tous les dessins perdus, sans aucune mise à jour de l'app en cause.

Détails :
- `persisted()` est interrogé avant `persist()` — permission déjà accordée ⇒ pas de nouvelle demande.
- Les deux méthodes sont testées par `typeof` : présentes depuis Chrome 55, mais absentes en contexte non sécurisé (contrainte Android 9 / Chrome 69).
- Le résultat ne bloque pas le rendu ; un échec est seulement journalisé en `console.warn`.
- Ce n'est **pas** une garantie : la permission peut être refusée en onglet simple. Un export manuel reste le seul vrai filet (non implémenté, voir `tracking.md`).

### Ne jamais avaler une erreur de lecture

`useDrawingStorage.getAll()` laisse **volontairement** remonter l'erreur au lieu de renvoyer `[]`. Un `catch { return [] }` rend « base vide » et « base illisible » indiscernables : la galerie affiche « Aucun dessin » et l'utilisateur crée par-dessus des données peut-être intactes.

`HomeScreen` distingue donc trois états de rendu — `loading`, `loadError`, puis `drawings.length === 0` — via `loadDrawings` (un `useCallback` réutilisé par l'effet de montage et par le bouton Réessayer). Ses dépendances sont volontairement vides : `storage` et `drawingOrder` sont recréés à chaque rendu et les déclarer relancerait le chargement en boucle (`eslint-disable` explicite sur place).

Ce principe vaut pour toute lecture de stockage : échouer visiblement plutôt que silencieusement.

### DrawingSession (zoom / pan / outil / palettes par dessin)

`Drawing.session?: DrawingSession` (`src/types/index.ts`) porte l'état de travail restauré à la réouverture : `view` (`zoomPct`, `stageX`, `stageY`), le triple `activeTool` / `canvasMode` / `previousMode`, et `palettes`. Champ optionnel → aucune migration IndexedDB (pas de bump `DB_VERSION`), les anciens dessins retombent sur les défauts.

**Lecture paresseuse, pas de suivi événementiel.** Le zoom et le pan vivent sur le stage Konva (impératif) ; l'outil vit dans `useToolState`. Plutôt que d'observer chaque `pinch`/`wheel`/`pan`, `useAutosave` expose `getSessionRef` — un ref vers une fonction que `SketchScreen` réassigne à chaque render et qui lit `stage.scaleX()` / `stage.position()` **au moment du save**. Aucun re-render sur zoom/pan.

**Deux chemins d'écriture :**
- `saveNow()` (save complet, débounce 4 s, régénère la vignette et `updatedAt`) embarque la session au passage ;
- `saveSessionNow()` écrit **uniquement** `session` par read-modify-write (`dbGetDrawing` → `dbPutDrawing`), sans vignette ni `updatedAt` — un simple zoom ne doit pas réordonner la galerie. Il no-op si `savingRef` ou `isDirtyRef` sont vrais : le save complet en cours/imminent embarquera déjà la session.
- `flushAll()` = `saveNow()` puis `saveSessionNow()`. Branché sur retour galerie, `visibilitychange` et `beforeunload`.

**Restauration au montage.** `SketchScreen` fige `drawing.session` dans un ref (`initialSession`) : les re-renders qui suivent un autosave ne doivent pas ré-appliquer une vue périmée. Puis :
- `useStageViewport(canvasConfig, initialSession?.view)` — applique scale + position dans l'effet de montage, `clampStagePos` rattrape un viewport de taille différente (rotation, autre appareil). `zoomPct` borné à 20–4000 % (mêmes bornes que le pinch/wheel de `useCanvasGestures`), `stageX`/`stageY` non finis → vue ignorée.
- `useToolState(initial)` — priorité défauts < `localStorage` < session du dessin. `activeTool`, `canvasMode` et `previousMode` sont restaurés **ensemble** : `activeTool` est `null` en mode move/select, et sans `previousMode` on ne pourrait plus sortir du pan.

**Palettes.** `PaletteContext` (`src/components/PaletteContext.tsx`) fournit `{ palettes, setPalette }` depuis `SketchScreen`. `UnifiedColorPicker` garde la palette en state **local** et ne pousse vers le contexte que débouncé (200 ms) : le picker HSL émet en continu pendant le drag, un state remonté ferait re-rendre tout `SketchScreen` (donc le stage Konva) à chaque `pointermove`. Hors provider, le picker retombe sur `loadPalette`/`savePalette` (localStorage). `resolvePalettes()` (`src/utils/palettes.ts`) applique défauts < globales < dessin, et complète toute palette tronquée/corrompue. `setPalette` écrit aussi la palette globale → un nouveau dessin hérite des dernières couleurs.

### localStorage (données légères)

Les réglages légers restent en localStorage (quelques Ko, accès synchrone) :
- `sketchpad_drawing_order` — array d'IDs pour l'ordre galerie (Option A : séparé des objets Drawing, filtré au chargement)
- `sketchpad_tool_state` — réglages d'outil actifs (couleurs, épaisseurs, outil actif, canvasMode, previousMode)
- `sketchpad_palettes` — palettes de pastilles éditées, par mode (`drawing` / `background` / `text`)
- `sketchpad_button_mapping` — array `{ key, code, keyCode, label, bindings: [{ gesture, actionType, mode }] }` pour le mapping de boutons physiques (migration auto depuis l'ancien format `action`)
- `idb_migrated` — flag de migration IndexedDB (`'1'` = fait)

### Hooks custom

- `useDrawingStorage` — CRUD drawings async via IndexedDB (`db.ts`), migration automatique des formats legacy
- `useToolState(initial?)` — outil actif, canvasMode, couleurs, épaisseurs, opacités par outil. `initial` = surcharges venant de `Drawing.session`. **`canvasBackground` n'est PAS ici** — c'est un état par-Drawing
- `useButtonMapping` — deux phases : listen mode (capture `keydown`, `preventDefault` sur tout, ajoute à la liste détectée) et active mode (détection multi-geste : click 250ms, hold 250ms, double-click fenêtre 300ms). Interface `HoldAwareActions: { toggle, enter, exit }` contenant un `Record<MappableMode, () => void>` (`MappableMode = 'select' | 'pan'`). UI : `ButtonMappingModal` avec cards par bouton, bindings (geste × action × mode), formulaire d'ajout inline
- `useDragToReorder` — layout `'horizontal'` (SelectionPanel) et `'grid'` (HomeScreen). Long-press deux phases (`onLongPressRelease` pour sélection, move après long-press pour drag). `blockNativeScroll()` intercepte `touchmove` (non-passive) sur le scroll container
- `useDrawingOrder` — persistance de l'ordre galerie. `applyOrder()` trie, filtre les IDs périmés, place les nouveaux dessins en premier
- `useAutosave` — timer debounced, saveNow async/scheduleSave, `saveSessionNow`/`flushAll`/`getSessionRef` (voir DrawingSession), listeners visibilitychange/beforeunload, guard anti-concurrence (`savingRef`)
- `useUndoRedo` — undoStack, pushUndo, undo/redo, raccourci Cmd+Z
- `useStageViewport(canvasConfig, initialView?)` — stageRef, stageSize, zoomPct, canvasH, centerViewOn, zoomTo. Constantes exportées : `TOPBAR_H = 48`, `DRAWINGBAR_H = 48`

## Canevas & Viewport

Canevas = rectangle configurable (défaut A4, 794×1123 px), rendu par `DrawingLayer`. Zone monde = multiplicateur × canevas (défaut 3×), contrainte par `clampStagePos()` (exporté de `useStageViewport.ts`). Viewport = `react-konva` Stage, dimensionné à la fenêtre navigateur.

### Configuration canevas

`CanvasConfig` (types/index.ts) : `canvasWidth`, `canvasHeight` (px), `worldMultiplier` (1–5), `displayUnit` ('px' | 'cm'). Stocké par dessin dans `Drawing.canvasConfig` (optionnel, défaut = `DEFAULT_CANVAS_CONFIG`).

Utilitaires dans `utils/canvasConfig.ts` :
- `pxToCm(px)` / `cmToPx(cm)` — conversion à 96 DPI (`PX_PER_CM = 37.795`)
- `getWorldBounds(config)` → `{ minX, maxX, minY, maxY }` — remplace les anciennes constantes `WORLD_MIN/MAX_*`

`clampStagePos` reçoit un `WorldBounds` en paramètre. Les `worldBounds` sont dérivés de la config et passés via `worldBoundsRef` à `useCanvasGestures`.

`CanvasConfigPanel.tsx` — modale overlay avec toggle unité (px/cm), presets segmentés (A4/A3/Letter/Libre), inputs numériques largeur/hauteur, multiplicateur zone monde (boutons 1×–5×), bouton reset. Accessible depuis le dropdown Topbar (item « Format canevas »).

Zoom : défaut 100%, min 20%, max 400%. Pinch-to-zoom contrôlé par `pinchZoomEnabledRef` passé à `useCanvasGestures`.

Pile de calques unifiée : `DrawLayer = Stroke | AirbrushStroke | TextLayer | ImageLayer`. `AirbrushLayer.tsx` gère le rendu aérographe séparément (compositing gradient radial). `KonvaImage.tsx` gère le rendu des images importées (chargement dataURL → `HTMLImageElement` natif, placeholder gris pendant le chargement, rect rouge si image manquante). Le composant a `listening={false}` — la zone de hit est un `<Rect>` transparent enveloppant dans `DrawingLayer`.

### Images — sélection, manipulation, nettoyage

Dans `DrawingLayer.tsx`, chaque `ImageLayer` est enveloppé dans un `<Group>` avec `onClick`/`onTap` (même pattern que strokes/airbrush). Un `<Rect>` outline (`listening={false}`) affiche la sélection (bleu/orange/rouge selon le niveau). Un `<Rect>` transparent sert de hit-area.

Dans `useCanvasGestures.ts` :
- **Eraser guard** : `eraseAt()` filtre avec `if (layer.tool === 'image') return true;` au début — les images ne sont jamais effacées.
- **Lasso** : les images sont sélectionnées via `isRectIntersecting` (AABB), même pattern que les textboxes.
- **Drag-to-move** : `{ ...img, x: img.x + dx, y: img.y + dy }` — même pattern que le texte.

Scale et rotation sont gérés par `applyScale` / `applyRotation` dans `utils/bounds.ts` (branches `case 'image'` ajoutées à l'étape 2). Scale proportionnel forcé : `sf = (sx + sy) / 2`.

Dans `SketchScreen.tsx` :
- **Suppression** (`onDeleteItem`, `deleteSelected`) : le layer est retiré de la pile, mais le blob image est **conservé** dans IndexedDB pour permettre le undo. Pas d'appel à `removeImage` ici.
- **Duplication** (`duplicateFocused`) : **async** — `await loadImage(origKey)` puis `await saveImage(newKey, dataUrl)` **avant** d'ajouter les layers dupliqués au state. La copie IDB doit être complète avant que KonvaImage tente de charger la nouvelle clé (sinon race condition → "Image manquante" définitif). La clé est ajoutée à `imageKeysRef`.

Dans `SelectionPanel.tsx` : `ItemKind` étendu avec `'image'`, label « Image », icône SVG paysage (cadre + cercle + triangle).

### Nettoyage des images orphelines

Quand une image est supprimée du canvas puis que le dessin est sauvegardé, le blob reste en IndexedDB (orphelin). Le nettoyage se fait à 3 moments :

**1. Retour Home** (`onBack` dans `SketchScreen`) — compare `imageKeysRef` (toutes les clés allouées durant la session) avec les clés des layers actuels. Les clés absentes des layers sont supprimées d'IndexedDB.

**2. Mount de SketchScreen** (`useEffect([], [])`) — compare `drawing.imageKeys` (persisté dans le dernier save) avec les clés des layers actuels. Rattrape le cas où l'app a été fermée sans repasser par le retour Home (onglet fermé, crash, kill).

**3. Suppression du dessin** (`useDrawingStorage.remove`) — supprime les images des layers actuels (`removeImagesForLayers`) **et** les orphelins référencés dans `drawing.imageKeys`.

**Tracking des clés** : `Drawing.imageKeys?: string[]` persiste toutes les clés image allouées pour ce dessin. Alimenté via `imageKeysRef` (un `Set<string>` dans `useAutosave`), mis à jour à chaque import/duplication, et inclus dans chaque save.

## Grille canvas

`CanvasGrid.tsx` — un seul `Konva.Shape` avec `sceneFunc`. `listening={false}`, `React.memo`. Rendu dans `DrawingLayer` juste après le `background-rect`.

### Modes de rendu

Trois styles pilotés par `GridSettings.style` :
- **`dots`** — `fillRect` aux intersections. Points majeurs (rayon 1.5px) tous les 5×spacing. Points mineurs : rayon 0.8px.
- **`lines`** — `stroke` avec lignes verticales + horizontales. `lineWidth: 0.5`.
- **`checkerboard`** — `fillRect` en damier : cases paires en `altColor` (opacité × 0.35), cases impaires en `mainColor`.

### Couleur et opacité

La couleur est un hex (défaut `#e63946` rouge), convertie en rgba via `hexToRgba(hex, opacity)`. L'opacité (0–1) est appliquée directement dans le canal alpha. Plus de détection de luminance du fond — la couleur est choisie par l'utilisateur.

### Persistance

- `Drawing.showGrid` (booléen optionnel) — toggle visibilité, sauvegardé via `useAutosave` (`showGridRef`)
- `Drawing.gridSettings` (optionnel) — `GridSettings { style, spacing, opacity, color }`, sauvegardé via `gridSettingsRef`
- Défauts dans `DEFAULT_GRID_SETTINGS` (types/index.ts) : dots, 20px, 0.3, #e63946

### UI

`GridSettingsPanel.tsx` — modale overlay avec sélecteur segmenté (style), slider espacement + presets, slider opacité, palette 8 couleurs, bouton reset. Accessible depuis le dropdown Topbar (item « Réglages grille »).

## Outils de dessin

Gestion centralisée dans `useCanvasGestures.ts` — hook ~850 lignes qui gère mouseDown/Move/Up, tap, pinch, pan, eraser, text, select, drag, scale, rotate.

### Lissage

`toolSmoothings` (0-1 par outil). Trois modes pour stylo/marqueur, sélectionnables via `bezierSmoothing` / `movingAverageSmoothing` (booléens mutuellement exclusifs dans `ToolState`).

**Mode classique** (défaut) — filtre de distance minimale : `minDist = max(0.5, smoothing * 12)`. Élimine les points < minDist du dernier accepté. Le plancher de 0.5px monde empêche l'accumulation de points dupliqués (stylet immobile, événements coalescés) même quand le slider est à 0%. Konva applique `tension={0.3}` (Catmull-Rom) au rendu.

**Mode Bézier** (`src/utils/smoothing.ts: bezierSmooth`) — accumule les points bruts dans `rawPointsBuffer`. À chaque `handleMouseMove`, recalcule la courbe complète :
1. Calcul des tangentes par point (moyenne des segments adjacent)
2. Control points placés à ±(tightness/3 × tangente) de chaque extrémité de segment
3. Échantillonnage de 8 points par segment de Bézier cubique (formule De Casteljau)
4. `livePointsRef` est remplacé intégralement (pas de push incrémental)

Plage réduite : `minDist = smoothing * 1.8` (100% slider = ancien 15%). Konva `tension={0}` (points déjà courbes).

**Mode moyenne glissante** (`src/utils/smoothing.ts: movingAverageSmooth`) — fenêtre symétrique de 7 points. Chaque point = moyenne de ses ±3 voisins. Même pattern que Bézier : recalcul complet de `livePointsRef` à chaque move. **Premier et dernier point épinglés** (non moyennés) pour éviter un décalage visible entre le début/fin du touch et le tracé rendu.

Plage réduite : `minDist = smoothing * 0.84` (100% slider = ancien 7%). Konva `tension={0}`.

**Stockage** : `Stroke.smoothingMode?: 'bezier' | 'movingAverage'` — tagué à la création dans `handleMouseDown`. `DrawingLayer` lit ce champ pour choisir `tension={0}` ou `tension={0.3}`. Les strokes legacy (sans `smoothingMode`) gardent `tension={0.3}`.

**`handleMouseUp`** : recalcul final avec le dernier point brut inclus dans le buffer (évite de tronquer la fin du tracé si le filtre de distance l'avait exclu). **Guard tap simple (les 2 chemins)** : si `finalPoints` ne contient que 2 valeurs (1 point), un micro-offset `[x, y, x+0.1, y+0.1]` est ajouté pour que `Konva.Line` rende un point rond visible via `lineCap="round"`. ⚠️ Ce guard doit couvrir **le mode classique ET le lissage avancé** : le plancher `minDist = Math.max(0.5, …)` du filtre de distance peut réduire `rawPointsBuffer` à 1 point quand le stylet est immobile (stylet capacitif passif ~120Hz qui émet des doublons), et le handler de move en mode classique reconstruit `livePointsRef` depuis ce buffer — ce qui écrase le micro-offset posé au `handleMouseDown`. Sans le guard sur le chemin classique, un tap simple à `smoothing=0` ne produit rien de visible (régression de juin 2026, commit du plancher 0.5px).

**Fichiers** :
| Fichier | Rôle |
|---------|------|
| `src/utils/smoothing.ts` | Algorithmes `bezierSmooth()` et `movingAverageSmooth()` |
| `src/types/index.ts` | `ToolState.bezierSmoothing`, `ToolState.movingAverageSmoothing`, `Stroke.smoothingMode` |
| `src/hooks/useToolState.ts` | Toggles radio (activer un désactive l'autre), persist localStorage |
| `src/hooks/useCanvasGestures.ts` | `rawPointsBuffer` ref, branchement algo dans handleMouseMove/Up |
| `src/components/DrawingPanel.tsx` | 3 boutons radio (Classique / Bézier / Moy. glissante) |
| `src/components/DrawingLayer.tsx` | `tension` dynamique selon `stroke.smoothingMode` |

Aérographe : inchangé — pas d'interpolation plus dense (facteur 0.6→0.15, élimine les artefacts de perles).

Couleur : `UnifiedColorPicker` avec prop `mode` (`drawing` | `background` | `text`). Contient des presets swatches + `HslColorPicker` extensible (sous-composant interne).

## Système TextBox

### State machine (`TextBoxSelectionState`)

Type union : `{ kind: 'idle' } | { kind: 'selected'; id } | { kind: 'editing'; id }`. Le dragging est géré hors React state (refs uniquement — voir pattern "Ref-sync" ci-dessous).

`nextSelectionState()` dans `textboxUtils.ts` — fonction pure qui calcule le prochain état. `exitState()` pour Escape/clic dehors.

`setTbStateWithLog()` dans `SketchScreen.tsx` — wrapper qui log les transitions + met à jour le state. Exposé via `setTbStateWithLogRef` (ref stable).

`tbStateRef.current` — toujours utiliser la ref, jamais la variable state dans les closures JSX (stale sinon).

### Pitfalls Konva mobile

- **Double-fire onTap + onClick** : Konva fire les deux pour le même touch sur mobile. Guard : `if (elapsed < 80ms) return` dans `handleTapById`.
- **Tap synthétique post-drag** : Konva fire un `tap` après `touchend` même quand un drag a eu lieu. Guard : `dragJustEndedRef`.
- **Double-fire handleMouseUp + handleTapById** : les deux peuvent traiter le même touch. Guard : `mouseUpHandledTapRef` — set dans handleMouseUp, checked dans handleTapById.
- **Text-tool tap selected→editing** : `dragArmedHitId` doit être set dans mouseDown en mode texte pour que mouseUp puisse effectuer la transition `selected→editing`.
- **Text-tool tap autre TB** : `mouseUpHandledTapRef` guard dans mouseDown empêche handleTapById d'escalader `selected→editing`.
- **Text-tool selected → tap hors TB (mobile)** : sur mobile, un tap sur le Stage (zone hors shapes Konva, ex: hors de la page A4) génère un `touchstart` puis un `mousedown` synthétique ~300ms plus tard. Le premier `handleMouseDown` fait la transition `selected→idle`, le second arrive en `idle` et arme `pendingTextboxRef` → TB fantôme. Guard : `e.evt.preventDefault()` sur les événements touch dans la branche selected→exit, empêche le mousedown synthétique. Ne se produit pas quand le tap touche une shape Konva (ex: `background-rect` de la page) car Konva gère l'événement en interne.

### EditingTextarea

Composant `EditingTextarea` : `<textarea>` en position fixe par-dessus le canvas.

- **Web mobile** : position fixe (left:20, top:topOffset+20). Le stage est repositionné avant le mount pour que la TB atterrisse à cette position. Évite `getBoundingClientRect()` qui capture des valeurs transitionnelles pendant l'animation du clavier.
- **PWA standalone** : utilise `getBoundingClientRect()` sur le container du stage. Détection via `window.matchMedia('(display-mode: standalone)')` au chargement du module.

### Édition TB interrompue sur mobile (keydown intercepté par button mapping)

**Bug** : sur mobile, taper la première lettre dans une TB provoque une sortie instantanée de l'édition (`editing → idle`) et un changement de mode canvas (passage en pan/move). L'édition est perdue.

**Cause racine** : le clavier virtuel mobile envoie des `keydown` avec `key: "Unidentified"`, `code: ""`, `keyCode: 229`. L'ancien match ne comparait que `key` + `code`, donc tous les boutons physiques « Unidentified » (volume, boutons programmables) et le clavier virtuel étaient confondus.

**Fix** (`useButtonMapping.ts`) : le match utilise le triplet `key` + `code` + `keyCode`. Le `keyCode` est unique par bouton physique (ex: 174 = volume down, 175 = volume up) et le clavier virtuel a `keyCode: 229` (composition) qui ne matche aucun bouton mappé. Guard supplémentaire : si l'événement vient d'un TEXTAREA/INPUT et que `code` est vide, il est ignoré (filet de sécurité).

**Historique** :
- Le bug avait "disparu" avant l'ajout du button mapping (`feat: physical button mapping`, commit `bbac5da`) et est réapparu avec cette feature.
- Première piste (blur parasite post-onChange) : un flag synchrone `justTypedRef` dans `EditingTextarea.tsx` bloque les blurs transitoires causés par le re-render React. Ce guard reste en place comme filet de sécurité, mais il ne traitait pas la vraie cause (le keydown intercepté par le button mapping, qui appelait `exitEditing()` directement — pas via un blur).

### Focus viewport (repositionnement du stage au tap TB)

Position cible : écran coords (20, barsH+20). Utilise l'AABB via `getLayerBounds()` (de `bounds.ts`) qui tourne les 4 coins et prend min/max — gère les TB rotées.

**Responsabilité des entry points** : il y a 3 chemins de code qui transitionnent le tbState d'une TB vers une autre :
1. `handleMouseDown` (early-exit mode texte, ligne ~322) — quand on tape sur une autre TB en état selected
2. `handleMouseUp` (pendingTextbox hit, ligne ~530) — quand une TB existante est touchée à la création
3. `handleTapById` (Konva onTap, ligne ~765) — handler principal du tap sur un noeud TB

**Règle** : chaque chemin qui transitionne vers une autre TB **doit** repositionner le viewport. Si un guard (`mouseUpHandledTapRef`) bloque un handler en aval, le handler amont qui a posé le guard doit faire le repositionnement lui-même.

## Système de sélection

`selectionRef` / `focusedIdsRef` — deux niveaux : sélection (niveau 1) et focus (niveau 2, sous-groupe pour rotate/scale).

Drag partagé entre mode select et mode text. `dragArmed` / `dragArmedHitId` / `dragStartPos` / `dragLayerSnapshot` / `dragSelectionRef` — refs pour le système de drag.

`isDraggingSelection` — ref pour distinguer un vrai drag d'un micro-jitter (<15px de déplacement total en coords écran).

### BoundingBoxHandles

Composant Konva avec prop `mode` (`'scale' | 'rotate'`). Rect pointillé orange (bounds via `getGroupBounds`). Handles : taille fixe écran (divisée par stageScale).

- **Scale** : 4 handles aux coins + 1 handle circulaire au centre. Chaque handle définit son **origine** (point fixe) et la transmet à `onScaleStart(origin)` ; le facteur reste uniforme (`sx === sy`). La géométrie vit dans `utils/scaleHandles.ts` (fonctions pures, testées dans `scaleHandles.test.ts`) — le composant ne fait que câbler `dragProps(handle, origin, refDist, factorFn, half)` sur les events Konva. Facteur planchéré à `MIN_SCALE_FACTOR = 0.02` : un objet écrasé à zéro serait irrécupérable.
  - Bout-en-bout : `tests/scale-handles.spec.ts` pilote un vrai drag Konva et vérifie la géométrie persistée. Il ne devine pas la position écran des poignées (la vue se recentre au focus) : il lit le rectangle orange `#f4a261` de la bbox dans `Konva.stages[0]` en coords absolues (`getClientRect()`), qui donne exactement l'emplacement des poignées.
  - *Coin* : origine = coin opposé (`corners[(i+2)%4]`). `sf = dist(pointeur, origine) / dist(coin, origine)`, les deux valeurs figées au `dragStart` (les bounds bougent pendant le drag).
  - *Centre* : origine = centre. Le pointeur **démarre sur l'origine**, donc une distance radiale ne peut pas porter de signe sans discontinuité (un drag horizontal traversant `y = cy` sauterait de `sf = 1.5` à `sf = 0.5`). Le facteur est donc piloté par le **déplacement vertical seul** : `sf = 1 + (cy - pointerY) / demiDiagonale`, plancher `0.02`.
  - Ligne pointillée de feedback tracée origine → pointeur.
- **Rotate** : 1 handle circulaire au-dessus du coin top-right, ligne pointillée. Angle via `atan2`.

⚠️ La zone d'accroche du handle central (`HIT_SIZE` = 30 px écran) recouvre le centre de la sélection : un objet situé là est masqué au tap tant que le sous-mode scale est actif.

## Rotation & Scale

`scaleHandles.ts` (géométrie des poignées, pure) :
- `boundsCorners(bounds)` / `oppositeCorner(bounds, i)` — coins horaires depuis le top-left ; l'opposé est `(i+2)%4`
- `boundsCenter(bounds)` / `halfDiagonal(bounds)` — origine et distance de référence du handle central
- `cornerScaleFactor(pointer, origin, refDist)` — ratio radial au coin opposé
- `centerScaleFactor(pointer, origin, refDist)` — `1 + (originY - pointerY) / refDist`, vertical seul

`bounds.ts` :
- `getLayerBounds(layer): Rect` — bounding box (stroke: min/max points ± width/2, airbrush: ± radius, text: x/y/width + hauteur via wrapText)
- `getGroupBounds(layers, ids): Rect` — bounding box englobante
- `rotatePoint(x, y, cx, cy, angleDeg)` — rotation cos/sin
- `applyScale(layer, sx, sy, cx, cy)` — strokes: points transformés `(v-c)*s+c` + width scalée ; airbrush: points + radius ; textbox: délègue à `scaleTextBox`
- `applyRotation(layer, angleDeg, cx, cy)` — strokes/airbrush: points bakés ; textbox: position tournée + rotation cumulée

`textboxUtils.ts` :
- `scaleTextBox(tb, scaleFactor, cx?, cy?)` — fontSize scalé (min 8, max 200, arrondi au relâchement via `roundTextBoxFontSize`), width scalé (min 50)
- `isPointInTextBox` — dé-rotation du point de tap dans le repère local de la TB avant test rectangulaire (hit-test TB rotées)

`useCanvasGestures.ts` — 3 handlers par mode :
- Scale : `handleScaleStart(origin)` (snapshot + origine **fournie par le handle**, pas recalculée), `handleScaleMove(sf)` (applique `applyScale(layer, sf, sf, origin.x, origin.y)`), `handleScaleEnd` (arrondi fontSize + undo + save)
- Rotate : `handleRotateStart` (snapshot + centre), `handleRotateMove(angleDeg)` (stocke aussi dans `rotateLatestRef` pour accès synchrone), `handleRotateEnd` (lit `rotateLatestRef` au lieu de `layersRef` pour éviter le stale state si React n'a pas rendu entre le dernier move et le end)

## Duplication d'objets

`duplicateFocused` dans `SketchScreen.tsx` — duplique tous les layers focusés. Deux maps d'IDs : `layerIdMap` (layer id → new id) et `groupIdMap` (group id → new id, lazy-created). Les groupIds sont remappés pour que les copies forment des groupes indépendants des originaux. Les copies sont ajoutées en fin de pile (z-index max), ajoutées à la sélection, et deviennent les nouveaux focusedIds.

**Piège rotation — react-konva reset position** : pendant un Konva drag, `setLayers` change les bounds → react-konva re-rend le Circle avec de nouveaux `x`/`y` → reset la position du nœud en plein drag. Fix : le hit Circle utilise `x={dragPos?.x ?? handleX}` pour que react-konva reçoive la position de drag courante et ne la reset pas.

`DrawingLayer.tsx` — rend `<BoundingBoxHandles>` quand focusedIds non vide + selectSubMode match. `TextBoxKonva.tsx` — `<Group rotation={tb.rotation ?? 0}>`.

### Groupement de tracés

**Modèle de données** : chaque `DrawLayer` (`Stroke`, `AirbrushStroke`, `TextBox`, `ImageLayer`) possède un champ optionnel `groupIds?: string[]`. C'est une pile hiérarchique : l'index 0 est le groupe le plus interne (créé en premier), le dernier est le plus externe (groupe parent). Un layer sans `groupIds` (ou `undefined`) n'appartient à aucun groupe.

**Utilitaires** (`src/utils/groupUtils.ts`) — fonctions pures :
- `expandToGroups(layers, ids)` — étend les IDs par le groupId le plus externe de chaque layer touché
- `createGroup(layers, memberIds, groupId)` — push le groupId dans la pile de chaque membre, rassemble en z-order contigu
- `ungroupLayers(layers, groupId)` — retire un groupId spécifique de la pile (les sous-groupes subsistent)
- `autoDissolveGroups(layers)` — dissout les groupIds qui ont < 2 membres (vérification sur tous les niveaux)
- `getGroupPanelItems(layers, selection)` → `PanelDisplayItem[]` — collapse par groupId externe en items `'single'` ou `'group'`
- `canGroup` / `canUngroup` / `getFocusedGroupId` — logique conditionnelle pour la toolbar

**Sélection atomique** (`useCanvasGestures.ts`) : `expandToGroups` est appelé dans `handleSelectItem`, `handleTapById` (textbox), lasso (`handleMouseUp`), et long-press drag. Tap sur un membre → tout le groupe externe est sélectionné.

**Gomme** : `eraseAt` applique `autoDissolveGroups` après filtrage pour dissoudre les groupes tombés < 2 membres.

**Callbacks** (`SketchScreen.tsx`) :
- `handleGroup()` — `createGroup(layers, focusedIds, uuidv4())` + pushUndo
- `handleUngroup()` — `ungroupLayers(layers, getFocusedGroupId(...))` + pushUndo
- `onFocus` — expand au groupe entier dans focusedIds
- `onDeleteItem` — expand + autoDissolve après suppression

**Panel** (`SelectionPanel.tsx`) : groupes collapsés en une vignette avec `StackedBorders` (2 divs offset en z-index négatif). Toolbar : bouton group visible si `canGroup`, ungroup si `canUngroup`. Drag-to-reorder expand les memberIds au callback.

### Synchronisation panelSelected ↔ focusedIds

Le panel de sélection maintient un état interne `panelSelected` qui contrôle la visibilité du badge bar (suppression/déselection) et le style `thumbSelected` (bordure noire). Cet état est **synchronisé automatiquement avec `focusedIds`** via un `useEffect`.

**Problème résolu** : avant le fix, sur-sélectionner un objet depuis le canvas mettait à jour `focusedIds` (contour orange sur le canvas) mais pas `panelSelected` (pas de badge bar dans le panel). L'utilisateur devait re-taper la vignette pour voir les options.

**Fix** : un `useEffect([focusedIds])` dans `SelectionPanel` recalcule `panelSelected` à partir de `focusedIds` — pour chaque item du panel, si ses membres sont tous dans `focusedIds`, il est marqué comme sélectionné dans le panel. Cela unifie les deux chemins (canvas et panel) : `handleSelect` dans le panel appelle `onFocus` → met à jour `focusedIds` → l'effect sync `panelSelected`.

### Lasso sur tracés existants

En mode select, les tracés Konva écoutent les événements (`listening={true}` par défaut + `hitStrokeWidth` adaptative). Un tap sur un tracé non sélectionné atteint le `Group`'s `onClick`/`onTap` → `handleSelectItem` → ajout à la sélection. Un drag (> 8px) sur un tracé non sélectionné annule le `dragLongPressTimer` et démarre un lasso depuis la position canvas du pointer-down (`longPressCanvasPos` ref).

### Lasso — taille minimum et hit-test visible

**Taille minimum adaptative** — le rectangle de sélection doit dépasser un seuil pour être pris en compte. Le seuil est adaptatif au zoom pour rester constant à **5 px écran** :

```typescript
const minSelSize = Math.min(5, 5 / scale);
```

| Zoom | Seuil monde | Seuil écran |
|------|------------|-------------|
| 100% | 5 px       | 5 px        |
| 200% | 2.5 px     | 5 px        |
| 400% | 1.25 px    | 5 px        |

**Hit-test sur le tracé visible** — `isStrokeInRect` et `isAirbrushInRect` (`bounds.ts`) acceptent un paramètre `margin` optionnel qui élargit le rectangle de test. Le lasso passe `strokeWidth / 2` (strokes) ou `radius` (airbrush) pour capturer les tracés dont la partie visible intersecte le lasso, même si les points centraux sont en dehors.

### hitStrokeWidth adaptative au zoom

`DrawingLayer.tsx` — la zone de hit invisible autour des tracés s'adapte au niveau de zoom pour éviter que les zones de hit débordent massivement sur les formes voisines à fort zoom :

```typescript
hitStrokeWidth={Math.max(s.width, Math.min(20, 30 / stageScale))}
```

- **Zoom ≤ 150%** : 20 px monde (inchangé), soit 20 px écran à 100%
- **Zoom > 150%** : la zone de hit est plafonnée à **30 px écran**, soit `30 / stageScale` px monde

| Zoom | hitStrokeWidth (monde) | Taille écran |
|------|------------------------|--------------|
| 20%  | 20 px                  | 4 px         |
| 100% | 20 px                  | 20 px        |
| 200% | 15 px                  | 30 px        |
| 400% | 7.5 px                 | 30 px        |

### Drag vs micro-jitter : guard distance + durée

`useCanvasGestures.ts` — la confirmation d'un drag en mode select combine distance **et** durée pour distinguer un vrai déplacement d'un micro-jitter accidentel :

```typescript
const dragDuration = Date.now() - dragStartTime.current;
const isRealDrag = totalDisp > 15 || (totalDisp > 3 && dragDuration > 300);
```

- `totalDisp > 15 px` → toujours un vrai drag (comportement d'origine)
- `totalDisp > 3 px ET durée > 300 ms` → drag intentionnel lent, typique d'un repositionnement précis au doigt ou au stylet

Sans la condition de durée, un déplacement court mais intentionnel (ex. 5 px sur 1 seconde) était annulé et traité comme un tap, restaurant la position d'origine.

## Patterns récurrents

### Ref-sync pour closures stale

Les callbacks Konva capturent les closures au moment du bind. Pattern : `const fooRef = useRef(foo); fooRef.current = foo;` en top-level du composant/hook. Utiliser `fooRef.current` dans les callbacks au lieu de `foo`. Exemples : `tbStateRef`, `toolStateRef`, `setTbStateWithLogRef`, `centerViewOnRef`, `saveNowRef`.

### saveNowRef (ref stable pour autosave)

`useDrawingStorage` retourne un nouvel objet à chaque render (pas memoized). `saveNow` serait recréé à chaque render, ce qui annulerait le timer autosave. Fix : `saveNowRef` pointe toujours vers le `saveNow` courant. Le timer et les listeners lisent via cette ref.

`saveNow` est **async** (IndexedDB). Un guard `savingRef` empêche les saves concurrents (ex: visibilitychange pendant un save en cours). `beforeunload` lance le save async mais ne peut pas garantir sa complétion — le timer de 4s assure que max 4s de travail est perdu en cas de fermeture brutale.

### pendingTextboxRef (création différée sur mobile)

En mode texte, mouseDown ne crée pas la TB immédiatement (sinon un pinch zoom créerait une TB fantôme). La position est stockée dans `pendingTextboxRef`. La TB est créée dans mouseUp si la ref n'a pas été annulée.

### Mount guard (mountReadyRef, 300ms)

Au mount de SketchScreen, un délai de 300ms bloque tous les événements canvas (`mountReadyRef = false`). Les navigateurs mobiles émettent des événements souris synthétiques aux mêmes coordonnées après un touch (le tap sur la vignette de la galerie), ce qui créerait un trait ou une TB fantôme.

### Hit area Konva

Pour les zones d'accroche tactile, utiliser `fill="rgba(0,0,0,0)"` (pas `fill="transparent"`) sur les Rect Konva — les deux sont invisibles mais seul le premier est hit-testable.

### blockNativeScroll (interception touch-move)

Dans `useDragToReorder`, `blockNativeScroll()` intercepte `touchmove` (listener non-passive) sur le scroll container pour empêcher le navigateur de revendiquer le geste pour le scroll (ce qui déclencherait `pointercancel` et tuerait le drag).

### Konva multi-touch fix (hold-to-pan)

`getPointerPosition()` de Konva lit `evt.touches[0]` (premier touch actif sur la page). Quand un doigt est sur le FAB (hors canvas), `touches[0]` = doigt FAB (immobile) → delta ~0. Fix : `holdPanTouchId` ref stocke le `touch.identifier` du doigt canvas. `handleMouseMove` itère `evt.touches` pour trouver le touch par identifier via `getTouchScreenPos()`, bypassing Konva. Guard anti-pinch : `!holdPanActiveRef.current`.

## Build & Chunking

`manualChunks` dans `vite.config.ts` split le bundle en 3 :
- **index** (~103 kB) — code applicatif
- **vendor-react** (~130 kB) — react + react-dom
- **vendor-konva** (~304 kB) — konva + react-konva

Version : `__APP_VERSION__` (depuis package.json) et `__BUILD_TIME__` (fr-FR locale) injectés en globaux via vite.config.ts.

### Cible de compatibilité (build.target)

`build.target: 'es2018'` dans `vite.config.ts`. Cible : **Android 9+** (Chrome ≥ 69).

Par défaut Vite 5 cible `chrome87`, ce qui laisse dans le bundle du JS ES2020 (optional chaining `?.`, nullish coalescing `??`). Ces syntaxes ne sont pas parsées par Chrome < 80, provoquant une page blanche sur les appareils Android 9/10 dont le navigateur n'a pas été mis à jour. Le target `es2018` force esbuild à transpiler ces syntaxes. Impact bundle : +1.3 kB gzip (~0.7%).

### Branding BETA conditionnel

Le branding BETA (badges, title, manifeste PWA) est piloté par la variable d'environnement `VITE_BETA=true` au moment du build — pas hardcodé dans le code source. Cela permet de merger `dev` → `main` sans que le branding beta pollue la version stable.

- `vite.config.ts` : lit `process.env.VITE_BETA`, conditionne le manifeste PWA (`name`, `short_name`) et injecte `__IS_BETA__` via `define`
- `src/main.tsx` : change `document.title` si `__IS_BETA__`
- Composants (`HomeScreen`, `AboutModal`) : affichent le badge BETA conditionnellement
- `deploy-beta.sh` : passe `VITE_BETA=true npm run build`
- `deploy.sh` : build sans variable → branding stable

### Deploy incrémental (manifeste MD5)

Les scripts de deploy utilisent un transfert incrémental basé sur les checksums MD5 pour éviter de re-transférer tous les fichiers à chaque deploy :

1. Après le build, un manifeste des checksums MD5 de tous les fichiers de `dist/` est généré
2. Ce manifeste est comparé au précédent (`.last-deploy-stable.md5` ou `.last-deploy-beta.md5`)
3. Seuls les fichiers nouveaux/modifiés sont uploadés, les fichiers supprimés sont retirés du serveur
4. Si rien n'a changé, le script s'arrête sans ouvrir de connexion FTP
5. Le manifeste est mis à jour après un deploy réussi

Au premier deploy (pas de manifeste existant), tous les fichiers sont transférés normalement.

## Import d'images

### Architecture

`ImageLayer` dans `DrawLayer[]` (pile unifiée). Les données image (Blob JPEG) sont stockées dans IndexedDB (object store `images`) — le layer ne contient que la référence (`imageStorageKey`).

### Pipeline import

`src/hooks/useImageImport.ts` : `createImageBitmap(file)` (gère HEIC + corrige orientation EXIF automatiquement) → redimensionnement si > 877px (1/2 A4 à 150 DPI) → canvas offscreen → `toDataURL('image/jpeg', 0.75)` → `saveImage(key, dataUrl)` qui convertit en Blob et stocke dans IndexedDB.

### Fichiers clés

| Fichier | Rôle |
|---------|------|
| `src/types/index.ts` | `ImageLayer` dans `DrawLayer` union |
| `src/utils/imageStorage.ts` | CRUD async via IndexedDB (`saveImage`, `loadImage`, `loadImageBlob`, `removeImage`, `canStoreMore`) |
| `src/utils/db.ts` | Couche IndexedDB bas niveau (ouverture DB, CRUD drawings/images, migration, helpers Blob) |
| `src/hooks/useImageImport.ts` | Pipeline import (file picker, resize, compression, layer creation) |
| `src/components/KonvaImage.tsx` | Rendu Konva (chargement dataURL → `HTMLImageElement`, placeholder gris pendant chargement, rect rouge si image manquante) |
| `src/components/ImageOpacityPanel.tsx` | Panneau flottant d'opacité pour images sélectionnées |
| `src/hooks/useCanvasGestures.ts` | Eraser guard (`if (layer.tool === 'image') return true`), lasso, drag-to-move |
| `src/utils/bounds.ts` | `applyScale` / `applyRotation` — branches `case 'image'` |

### Eraser guard

Dans `useCanvasGestures.ts`, `eraseAt()` filtre avec `if (layer.tool === 'image') return true;` — les images ne sont jamais effacées par la gomme (décision UX).

### Export d'images

`renderToCanvas()` et `exportSvg()` dans `src/utils/export.ts` gèrent le cas `layer.tool === 'image'` :

- **Raster** (`renderToCanvas`) : reçoit une `Map<string, HTMLImageElement>` pré-chargée. `renderToCanvas` reste **synchrone** — seule la phase de pré-chargement est async. Applique `globalAlpha` pour l'opacité et `save/translate/rotate/restore` pour la rotation.
- **SVG** (`exportSvg`) : pré-charge les images en dataURL (`preloadImageDataUrls`), puis `<image href="${dataUrl}" .../>` — embarqué en data URI. Rotation via `transform="rotate(...)"`.
- **Thumbnail** (`generateThumbnail`) : async, pré-charge les images puis utilise `renderToCanvas`.
- **Impression** (`printDrawing`) : async, idem.

Pattern de pré-chargement (`preloadImages`) : charge les Blobs depuis IndexedDB → crée des object URLs → instancie des `HTMLImageElement` → attend `onload` → retourne une Map. Les object URLs sont révoqués immédiatement après chargement.

## Export

`src/utils/export.ts` :
- `preloadImages(layers)` / `preloadImageDataUrls(layers)` : helpers async qui pré-chargent les images depuis IndexedDB (en `HTMLImageElement` ou en dataURL) avant le rendu synchrone.
- `renderToCanvas(layers, ..., imageMap)` : helper interne **synchrone** qui rend les layers sur un `<canvas>` à une résolution donnée. Reçoit la map d'images pré-chargées en paramètre. Gère tous les types de layers (strokes, airbrush, text, image).
- `exportSvg()` : **async**. SVG vectoriel — styles de traits, gradients radiaux aérographe, texte word-wrap, images embarquées (data URI), fond canvas. ClipPath aux bornes A4.
- `exportRaster()` : **async**. PNG/JPG/WebP via `canvas.toBlob()`. Résolution native A4 (794×1123). Qualité 0.92 pour JPG/WebP.
- `printDrawing()` : **async**. Ouvre une fenêtre `window.open`, écrit un document HTML minimal avec l'image PNG et déclenche `window.print()` à l'onload.
- `generateThumbnail()` : **async**. Canvas 2D, `ctx.clip()` aux bornes A4. Largeur 400px. Utilise `renderToCanvas()`.
- `wrapText()` dans `textboxUtils.ts` partagé entre rendu canvas, export SVG et thumbnails.

`src/components/ExportModal.tsx` : modal de choix de format (PNG, JPG, WebP, SVG) + bouton Imprimer.

## Sauvegarde / restauration de la bibliothèque

`src/utils/libraryBackup.ts`. **À ne pas confondre avec `export.ts`** : celui-ci publie des images, celui-là sérialise des données restaurables.

**Séparation pur / impur.** La logique de décision est sans effet de bord, donc testable sans IndexedDB — il n'y a pas de `fake-indexeddb` dans ce projet :

| Fonction | Rôle |
|---|---|
| `parseBackup(text)` | valide et décode ; lève une `Error` au message destiné à l'utilisateur |
| `planImport(backup, existingIds)` | décide quoi importer, ne touche à rien |
| `collectImageKeys(drawing)` | union de `drawing.imageKeys` et des clés des calques image |
| `backupFilename(date)` | nom horodaté `AAAA-MM-JJ`, triable alphabétiquement |
| `buildBackup()` / `applyImport()` / `importFromFile()` | entrées-sorties |

**Format** (`format: 'tiktaalik-library'`, `version: 1`) : dessins, images en dataURL indexées par clé de stockage, ordre des vignettes. Les images sont dans le JSON plutôt que dans une archive séparée — un fichier unique ne peut pas être transmis à moitié. `parseBackup` refuse une `version` supérieure à `BACKUP_VERSION` : un format futur doit échouer explicitement plutôt que d'être lu de travers.

**Politique de collision : ignorer, jamais écraser.** Un dessin dont l'id existe déjà est laissé intact. Un import ne doit pas pouvoir détruire du travail présent — c'est l'inverse du service attendu. Effet de bord utile : l'opération est idempotente.

> Conséquence assumée : on ne peut pas restaurer une version plus récente d'un dessin qu'on possède encore. Permettre ce cas supposerait de dupliquer avec un nouvel id, donc de **remapper les clés d'image** référencées dans les calques (`ImageLayer.imageStorageKey`), sans quoi deux dessins partageraient les mêmes images. Non fait, volontairement.

**Pièges évités** :
- Les images sont écrites **avant** leur dessin. Une interruption laisse une image orpheline (invisible, récupérable par le nettoyage habituel) plutôt qu'un dessin aux images manquantes.
- `input.value = ''` après chaque sélection de fichier, sinon rechoisir le même fichier n'émet aucun événement `change`.
- `URL.revokeObjectURL` est différé de 10 s : révoquer immédiatement interrompt le téléchargement sur certains navigateurs mobiles, qui lisent l'URL de façon asynchrone.
- `FileReader` et non `File.text()` — absent de Chrome 69 (cible Android 9+).
- Une image illisible n'interrompt pas l'export : mieux vaut une sauvegarde amputée d'une image qu'aucune sauvegarde.

## Curseur eraser & debug points

### Curseur eraser

`eraserCursorRef` (`Konva.Circle`) dans `useCanvasGestures.ts` — même pattern que `liveLineRef` (ref impérative, update via `batchDraw()`). Position mise à jour dans `moveEraserCursor()`, appelé par `eraseAt()`.

Montage conditionnel via `eraserActive` (état React) : `true` dans `handleMouseDown` quand eraser, `false` dans `handleMouseUp`. Le `Circle` est rendu dans `DrawingLayer` avec `listening={false}` ; ses props géométriques viennent de `eraserCursorProps(eraserSize, stageScale)` (`utils/eraserConfig.ts`) — `strokeWidth` et `dash` divisés par `stageScale` pour compenser le zoom.

### Taille de la gomme

`eraserSize` est un **champ standalone** de `ToolState` (modèle « configuration du lissage » / `airbrushEdgeOpacity`, **pas** dans le record `toolWidths` keyé par `DrawingTool`). Setter dédié `setEraserSize` dans `useToolState`, borné par `clampEraserSize` (`utils/eraserConfig.ts`, plage 4–80) et persisté dans `localStorage`.

**Source unique de vérité** : `eraseAt()` (hit-test des traits) et le cercle de feedback lisent tous deux `eraserSize` → la valeur du slider est exactement le rayon affiché. `eraserCursorProps()` est le seam pur testé (`eraserConfig.test.ts`) qui garantit `radius === eraserSize`.

**Panneau** : `EraserPanel` (slider unique) monté dans `ContextToolbar` quand `contextPanel === 'eraser'` (nouvelle valeur de `ContextPanel`). `selectEraser` est calqué sur `selectDrawingTool` (toggle du panneau au re-tap, garde le panneau ouvert au changement d'outil, swipe géré via `onSwipeOpen('eraser')` dans `SketchScreen`).

**Tests** : `eraserConfig.test.ts` (clamp + `radius === eraserSize`), `useToolState.test.ts` (setter/persistance/toggle panneau via `renderHook`), `EraserPanel.test.tsx` (slider DOM → callback, RTL). Nécessite `@testing-library/dom` (peer dep de RTL).

### Debug points (visualisation des points enregistrés)

Un seul `Konva.Shape` avec `sceneFunc` dans `DrawingLayer`, conditionné par la prop `debug`. Itère sur tous les layers :
- Strokes (`pen`/`marker`) : points rouges (`rgba(255,40,40,0.7)`), flat array `points[i], points[i+1]`
- Airbrush : points bleus (`rgba(0,180,255,0.7)`), array `{ x, y }`

Rayon des points : `2.5 / stageScale` (constant à l'écran).

## Authentification côté front

> Vue d'ensemble — parcours complet, états, règle hors ligne, pièges : **`docs/authentication.md`**. Cette section n'en couvre que les détails d'implémentation front.

Fichiers : `src/utils/authApi.ts` (accès réseau), `src/hooks/useAuth.tsx` (contexte), `src/components/ProfileScreen.tsx` (écran `#/profile`), point d'entrée dans le menu de `HomeScreen.tsx`.

Le navigateur ne manipule **aucun jeton** : le BFF pose un cookie de session opaque et `HttpOnly`. Il n'y a donc rien à stocker, rien à rafraîchir, rien à invalider côté client — `fetch(..., { credentials: 'same-origin' })` suffit.

**Quatre états, pas un booléen** (`AuthStatus`) : `checking`, `anonymous`, `authenticated`, `unavailable`. Un `isLoggedIn` écraserait les deux états qui comptent le plus ici :

- `checking` — on n'invite pas à se connecter avant de savoir si on l'est déjà ; l'item du menu apparaîtrait puis changerait sous le doigt.
- `unavailable` — l'application peut tourner **sans BFF** (hébergement statique), ou le serveur peut être injoignable. Un bouton de connexion y mènerait à une page morte. `authApi.fetchMe()` distingue trois signes : 401 ⇒ `anonymous` ; 503 (OIDC non configuré), 404, erreur réseau ⇒ `unavailable` ; et **200 avec un `content-type` non-JSON** ⇒ `unavailable` aussi, car un hébergement statique sert volontiers `index.html` sur n'importe quel chemin — sans ce contrôle, `json()` lèverait une erreur de syntaxe dont le message ne désignerait jamais la cause.

**La déconnexion ne se croit pas sur parole** : `logout()` rend `false` si le serveur n'a pas confirmé, et l'état connecté est conservé. Afficher « déconnecté » sur un appel échoué ferait partir l'utilisateur en croyant sa session fermée.

### Verrou d'entrée (`AuthGate`)

`src/components/AuthGate.tsx` enveloppe le `HashRouter` : sans session, aucune route n'est rendue.

| État | Décision | Pourquoi |
|---|---|---|
| `authenticated` | passe | — |
| `anonymous` | verrou | le serveur a répondu : la connexion est possible, donc exigible |
| `unavailable` + appairage < 30 j | passe | appareil appairé : il travaille sur ses propres dessins |
| `unavailable` + appairage absent ou périmé | verrou | rien ne rattache cet appareil à un compte |
| `unavailable` + build sans backend | passe | aucun serveur à joindre, jamais |
| `checking` | écran d'attente | ne jamais trancher avant de savoir |

**Le drapeau de build `__AUTH_REQUIRED__`** (`VITE_AUTH_REQUIRED`, posé par le `Dockerfile` seul) distingue la dernière ligne. Un build servi en statique n'a aucun backend : `unavailable` y est l'état normal et **permanent**, et exiger un appairage le condamnerait — personne ne pourrait jamais en obtenir un. Le défaut est `false` : une variable oubliée produit une application ouverte, jamais une application qui enferme son utilisateur dehors.

**Sauvegarde de secours sur l'écran de verrou hors ligne.** Cet écran peut se dresser devant des dessins que l'utilisateur n'a nulle part ailleurs. Le bouton « Sauvegarder mes dessins » y lit l'IndexedDB locale sans réseau, et évite le seul scénario vraiment grave : des dessins pris au piège derrière un écran de connexion infranchissable. Il n'affaiblit rien — les données sont déjà sur l'appareil, et le verrou n'a jamais eu vocation à les protéger.

> ⚠️ **Un garde côté client n'est pas un contrôle d'accès.** Il tombe dès qu'on coupe le réseau, et les données sont déjà sur l'appareil. La protection réelle est le cloisonnement par `sub` côté serveur (phase 3). Ne pas investir ici une confiance que ce composant ne peut pas porter.

### Appairage local (`localSession.ts`)

`localStorage['tk_last_user']` retient le dernier `sub` vu sur l'appareil, avec un libellé d'affichage. **Ce n'est pas une session** : aucune autorité, aucun accès — le cookie `HttpOnly` du BFF reste le seul à en avoir. Il répond à ce que le réseau ne peut pas dire hors ligne : *cet appareil a-t-il déjà été appairé ?*

Deux usages, l'un présent et l'autre à venir :

- **Aujourd'hui** : conditionner l'accès hors ligne (`isPairingFresh`, 30 jours — accordés à la fenêtre glissante de la session serveur, au-delà de laquelle elle n'existe plus en base), différencier « Connexion requise » de « Session expirée », et nommer le compte attendu.
- **Phase 4** : marquer la réplique locale au nom de son propriétaire. Sans ce marquage, deux comptes sur un même terminal mélangeraient leurs bibliothèques, et une déconnexion laisserait celle du précédent lisible sur l'appareil.

**L'appairage n'est rompu que par une déconnexion explicite** — jamais par une session expirée ni par un IdP momentanément muet. Autrement, une indisponibilité passagère priverait l'appareil de son accès hors ligne pour une raison sans rapport.

**L'état n'est relu qu'au montage.** Le retour de l'IdP est une navigation pleine page, qui remonte l'application : inutile de surveiller la visibilité ou de sonder périodiquement.

### ⚠️ Service worker et fallback de navigation

`vite.config.ts` → `workbox.navigateFallbackDenylist: [/^\/auth\//, /^\/api\//]`. **Ne pas retirer.**

Le SW généré enregistre une `NavigationRoute` bornée à `index.html` (vérifiable : `grep NavigationRoute dist/sw.js`). Sans cette liste, une navigation vers `/auth/login` recevrait la page en cache au lieu de la redirection du serveur : la connexion paraîtrait « ne rien faire » **en PWA installée uniquement**, alors qu'elle fonctionne en onglet normal. Le symptôme ne désigne pas sa cause — le service worker n'intercepte rien avant installation.

C'est le pendant côté client de la règle « aucun catch-all SPA » côté serveur (voir plus haut).

### Pas de changement de mot de passe dans l'application

L'écran Profil renvoie vers la page compte de l'IdP (`accountUrl`, servi par `/api/me`, dérivé de `OIDC_ISSUER` côté serveur ou forcé par `ACCOUNT_URL`). En OIDC, Tiktaalik ne voit jamais le mot de passe — c'est l'intérêt même de la délégation. L'implémenter exigerait un jeton d'administration Authentik dans le BFF et court-circuiterait ses flows, son MFA et ses politiques. Ce n'est pas un manque à combler.

## Tests

- **Unit/integration** : Vitest avec jsdom. Setup : `src/test/setup.ts`
- **E2E** : Playwright (config : `playwright.config.ts`, specs dans `tests/`)
- `tests/session-restore.spec.ts` vérifie le round-trip zoom/viewport via IndexedDB (retour galerie **et** rechargement complet)

## Synchronisation des dessins

Quatre modules, séparés par une ligne nette : ce qui **décide** est pur et testable, ce qui
**déclenche** et ce qui **transporte** ne décide de rien.

| Fichier | Rôle |
|---|---|
| `src/utils/mergeDrawings.ts` | Fusion à trois voies. Pur : aucune E/S, aucun réseau |
| `src/utils/syncState.ts` | L'ancêtre commun, dans le store IndexedDB `sync` (DB v2) |
| `src/utils/syncApi.ts` | Les quatre routes HTTP |
| `src/utils/syncEngine.ts` | L'enchaînement des décisions. Stockage local injecté |
| `src/hooks/useSync.tsx` | Quand synchroniser, et l'état visible |

### L'ancêtre commun, et pourquoi il n'est pas une copie

La fusion ne peut rien décider sans l'état depuis lequel les deux versions ont divergé : une
couche présente d'un côté et absente de l'autre est ambiguë — *ajoutée ici* ou *effacée
là-bas* ? Les deux produisent la même différence et appellent des décisions opposées.

Conserver l'ancêtre entier doublerait l'occupation IndexedDB — celle-là même qui a déjà été
évincée une fois sur un terminal (voir `docs/tracking.md`, issue du 2026-12-17). On ne garde
donc qu'un dictionnaire `id de couche → empreinte` : quelques octets par couche au lieu des
tableaux de points, et c'est suffisant, la version distante étant téléchargée au moment de la
fusion.

L'empreinte porte sur du **JSON aux clés triées**. Sans tri, deux couches rigoureusement
identiques construites par des chemins de code différents auraient des empreintes différentes
— et produiraient un conflit fantôme sur un dessin que personne n'a touché.

### Pièges

- **`hasLocalChanges` compare des empreintes, pas `updatedAt`.** Ce dernier est touché par des
  enregistrements qui ne changent rien au contenu ; republier à l'identique consommerait une
  révision serveur et forcerait un échange inutile à tous les autres terminaux.
- **`fingerprintMeta` existe parce que la fusion n'arbitre que des couches.** Sans elle,
  renommer un dessin ou changer son fond ne serait pas détecté comme un changement et ne
  partirait jamais. `session` (zoom, outil, palettes) en est exclu : propre à l'appareil, il
  déclencherait une synchronisation à chaque changement de zoom.
- **`markPendingDelete` est appelé dans `useDrawingStorage.remove`, après la suppression.**
  L'état de synchronisation survit au dessin, délibérément : sans cette trace, une suppression
  faite hors ligne ne partirait jamais, et la descente suivante ferait réapparaître le dessin.
- **Les suppressions en attente partent avant la descente**, dans `syncOnce`. L'ordre inverse
  ressusciterait ce qu'on vient de supprimer.
- **Une métadonnée sans contenu (`missing`) n'écrase rien.** Écrire un dessin vide « parce que
  le serveur fait autorité » détruirait du travail réel.
- **La cadence n'est pas périodique.** `visibilitychange → hidden`, retour à la galerie, et
  `online`, plus un filet de 15 minutes. Un envoi toutes les 10–15 s tiendrait la radio du
  téléphone éveillée en permanence : c'est la traîne LTE qui coûte, pas les octets.
- **`beforeunload` n'est pas utilisé** : il ne se déclenche pas quand Android tue l'app en
  arrière-plan, ce qui est le cas ordinaire. `visibilitychange → hidden` est le seul signal
  fiable sur mobile.
- **Une panne de synchronisation ne remonte jamais à l'app.** Elle devient un état du témoin,
  jamais une exception : les dessins sont en local, l'utilisateur continue de travailler.

### Montée de version d'IndexedDB — deux gestionnaires obligatoires

`src/utils/db.ts` ouvre la base en **version 2** (store `sync` ajouté en phase 4). Dès qu'il
existe plus d'une version du schéma, deux gestionnaires cessent d'être optionnels :

- **`req.onblocked`** — `blocked` n'est pas `error`. Si une autre page tient encore la base en
  version 1, la montée est mise en attente et **aucun des deux autres gestionnaires ne se
  déclenche jamais**. Sans `onblocked`, la promesse ne se résout pas et l'écran reste sur
  « Chargement » indéfiniment, sans la moindre erreur en console. C'est exactement ce qui est
  arrivé au passage v1 → v2. On échoue franchement : l'appelant affiche un message et un
  bouton « Réessayer », qui marchera dès l'autre page fermée.
- **`db.onversionchange`** — symétrique du précédent, vu de l'autre côté. Sans lui, *cette*
  connexion bloque indéfiniment l'onglet qui tente la montée. On ferme et on libère la place.

Les deux sont nécessaires : le premier évite de rester coincé, le second évite de coincer les
autres.

**Et un troisième piège, indépendant mais aux mêmes conséquences** : `openDB()` mémorise
l'ouverture *en cours* (`opening`), pas seulement la connexion établie. Sans cela, un garde
`if (dbInstance)` ne protège qu'après coup : tous les appels émis pendant l'ouverture — et au
démarrage il y en a plusieurs en parallèle (galerie, synchronisation, états de sync) — lancent
chacun leur propre `indexedDB.open`. On obtient N connexions dont une seule est mémorisée, les
autres restant ouvertes et oubliées. Une connexion oubliée bloque la montée de version
suivante, indéfiniment et sans erreur.
