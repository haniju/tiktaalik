# Tiktaalik — Spécifications comportementales

Ce document décrit **ce que fait l'application** du point de vue de l'utilisateur. Il est volontairement agnostique de la stack technique (pas de noms de composants, hooks, refs ou fichiers). Il sert de référence pour un PO, un designer ou un portage vers une autre technologie.

---

## Glossaire

| Terme | Définition |
|-------|-----------|
| **Canevas** | Le rectangle de dessin (format A4). C'est la surface sur laquelle l'utilisateur dessine. |
| **Zone monde** | L'espace gris navigable autour du canevas (3× sa taille dans chaque direction). |
| **Viewport** | La fenêtre visible à l'écran, que l'utilisateur déplace par pan/zoom pour naviguer dans la zone monde. |

---

## Navigation

L'application utilise un routage par hash dans l'URL (`#/`, `#/sketch/:id`). Cela signifie :

- **Persistance de l'écran** : si l'utilisateur quitte l'app (switch vers une autre app, écran verrouillé) et revient, il retrouve son dessin ouvert sans devoir repasser par la galerie.
- **Bouton retour natif** : le bouton retour Android/navigateur ramène à l'écran précédent (sketch → galerie).
- **Rechargement** : un refresh de la page recharge le dessin en cours (pas de perte de contexte).

---

## HomeScreen

### Galerie

L'écran d'accueil affiche une grille flex-wrap de vignettes (2 colonnes). Chaque vignette montre une miniature du dessin et un pied de page (titre | horodatage). La galerie est scrollable verticalement.

Les dessins apparaissent dans un ordre personnalisable (voir Réordonnancement). Les nouveaux dessins apparaissent en premier.

### Sélection & réordonnancement des vignettes

- **Appui long** sur une vignette : la sélectionne (vibration de confirmation). Une barre d'actions apparaît (supprimer, renommer).
- **Appui long + glisser** : réordonne la vignette par drag-and-drop dans la grille. Un fantôme flottant suit le doigt. L'auto-scroll vertical s'active quand le doigt approche les bords.
- **Multi-sélection** : une fois le mode sélection activé (par appui long), taper sur d'autres vignettes les ajoute/retire de la sélection.
- Le menu contextuel natif (long-press popup du navigateur) est bloqué sur les vignettes.
- L'ordre personnalisé est persisté indépendamment des données de dessin (survit à la création/suppression).

### Création / Suppression / Renommage

- **Création** : bouton dédié, crée un dessin vierge.
- **Suppression** : via la barre d'actions en mode sélection. Boîte de confirmation avant suppression.
- **Renommage** : via la barre d'actions en mode sélection. Popup de saisie du nouveau nom. En mode dessin, le titre dans la barre supérieure est aussi éditable au tap (inline).

### Erreur de lecture de la bibliothèque

Si le stockage de l'appareil ne répond pas, la galerie **n'affiche pas « Aucun dessin »** : elle affiche « Impossible de lire tes dessins », précise que les dessins ne sont pas forcément perdus, invite à ne rien créer par-dessus, et propose un bouton **Réessayer** qui relance la lecture.

Cette distinction est importante : une galerie vide à tort pousse l'utilisateur à recréer des dessins, ce qui écrit par-dessus des données peut-être intactes. Voir « Durabilité & stabilité des données », critère S1.

### Persistance du stockage

Au démarrage, l'app demande au navigateur de marquer son stockage comme persistant, afin que le système n'efface pas les dessins quand l'appareil manque de place. Sur une app installée (PWA), la permission est généralement accordée sans question. Si elle est refusée, l'app continue de fonctionner normalement — mais les données restent exposées à un effacement par le système. Voir « Durabilité & stabilité des données », critères D2 et D3.

### Sauvegarde et restauration de la bibliothèque

Deux commandes dans le menu ☰ de la Home.

**Sauvegarder mes dessins** produit un fichier `tiktaalik-bibliotheque-AAAA-MM-JJ.json` contenant la totalité de la bibliothèque : les dessins, les images qu'ils contiennent, et l'ordre des vignettes. C'est un fichier unique, qu'on peut envoyer par message, déposer sur un disque ou dans un cloud. L'app rappelle à l'utilisateur de le ranger **ailleurs que sur l'appareil** : une sauvegarde restée sur le téléphone disparaît avec lui.

**Restaurer une sauvegarde** réinjecte un fichier produit par la commande précédente.

Deux garanties, qui tiennent au contexte d'usage — une restauration se fait souvent dans l'urgence, après une perte :

- **Une restauration n'écrase jamais un dessin existant.** Un dessin déjà présent (même identifiant) est laissé intact et signalé dans le compte rendu. Conséquence utile : réimporter deux fois le même fichier ne crée pas de doublons.
- **Un fichier invalide ne modifie rien.** La validation a lieu avant toute écriture, et le message dit ce qui cloche — fichier illisible, export d'image proposé à la place d'une sauvegarde, sauvegarde produite par une version plus récente de l'app.

Un compte rendu s'affiche à la fin : nombre de dessins restaurés, dessins ignorés car déjà présents, et le cas échéant les images manquantes de la sauvegarde.

### Version & mise à jour

Un badge en bas affiche la version de l'app et l'horodatage du dernier build. Il est cliquable et ouvre le panneau À propos.

À droite de ce badge, un **témoin d'état** apparaît quand il y a quelque chose à signaler, et reste absent sinon — l'absence de signe veut dire que tout va bien :
- un picto qui tourne pendant une vérification de session ;
- un nuage barré, ambré, quand le serveur est injoignable : le travail continue, enregistré sur l'appareil.

### Menu & À propos

Un bouton hamburger dans la barre supérieure ouvre un menu déroulant. Il contient :
- Un item **« Installer l'application »**, toujours visible (pas conditionné à la disponibilité du prompt natif du navigateur). Si le navigateur propose l'installation automatique, le tap déclenche directement l'invite native (« Installer l'application »). Sinon, le libellé devient « Comment installer ? » et le tap affiche les instructions manuelles (menu du navigateur → « Ajouter à l'écran d'accueil »).
- Un item « À propos » qui ouvre un panneau modal scrollable avec :
- Nom de l'application, badge BETA (si build beta), version et date de build
- Description courte
- Liste complète des fonctionnalités, organisée par catégorie (galerie, outils, couleur, canvas, sélection, groupes, texte, export, boutons physiques, mobile/PWA)

Le même panneau est accessible depuis le menu déroulant de la barre supérieure de l'écran de dessin.

### Compte & connexion

> Fonctionnement technique complet : `docs/authentication.md`.

**La connexion est requise pour accéder à l'application** dès lors qu'un serveur peut répondre. Sans session, l'utilisateur ne voit ni l'accueil ni ses dessins, mais un écran « Connexion requise » portant un bouton **« Se connecter »** qui l'emmène chez le fournisseur d'identité, et un lien « Réessayer ».

Si l'appareil a déjà été connecté, l'écran annonce « Session expirée » et rappelle le compte concerné, plutôt que de traiter l'utilisateur comme un inconnu.

Une fois connecté, le menu ☰ affiche **« Mon compte »** sous un séparateur, qui ouvre l'écran Profil.

**Hors ligne.** Quand le serveur ne répond pas, l'accès dépend de ce que l'appareil sait de son propriétaire :

- **Appareil connecté au moins une fois dans les 30 derniers jours** → l'application s'ouvre normalement sur ses dessins. C'est le cas d'usage courant : dessiner dans le métro, en avion, ou pendant une panne du serveur.
- **Appareil jamais connecté, ou connecté il y a plus de 30 jours** → écran « Serveur injoignable », avec « Réessayer ». Il faut une première connexion en ligne pour appairer l'appareil. Cet écran offre néanmoins **« Sauvegarder mes dessins »**, qui fonctionne sans réseau : des dessins ne doivent jamais se retrouver piégés derrière un écran de connexion infranchissable.

Chaque ouverture réussie en ligne repousse ces 30 jours.

**Installations sans comptes.** Une version de l'application servie sans serveur — hébergement statique — ne verrouille rien : elle n'a aucun serveur à interroger, et s'utilise comme avant l'existence des comptes.

> ⚠️ Ce verrou **ne protège pas les données** : il se contourne en coupant le réseau, et les dessins sont de toute façon déjà sur l'appareil. C'est un cadrage d'usage, pas une mesure de sécurité. La protection réelle viendra du cloisonnement par compte côté serveur.

### Écran Profil

Accessible par « Mon compte ». Il présente :
- l'identité — nom, adresse e-mail, identifiant technique ;
- **« Gérer mon compte »**, qui ouvre la page compte du fournisseur d'identité dans un nouvel onglet. **Le mot de passe, la double authentification et les sessions s'y modifient, jamais dans Tiktaalik** : l'application ne voit pas le mot de passe de l'utilisateur ;
- **« Se déconnecter »**. La déconnexion ne supprime aucun dessin. Si le serveur ne confirme pas, l'écran le dit et conserve l'état connecté plutôt que d'afficher une déconnexion qui n'a pas eu lieu.

Se connecter ne met pour l'instant aucun dessin à l'abri : la sauvegarde en ligne n'est pas en service, le seul filet reste « Sauvegarder mes dessins ».

---

## SketchScreen

### Canevas

La taille du canevas est configurable par dessin. Par défaut : A4 (794 × 1123 px). Des presets sont disponibles (A4, A3, Letter) ainsi qu'une saisie libre en pixels ou centimètres. La zone monde navigable est un multiple du canevas (défaut : 3×, configurable de 1× à 5×). L'utilisateur ne peut pas naviguer au-delà.

Le panneau « Format canevas » est accessible depuis le menu déroulant de la barre supérieure. Il permet de :
- Choisir l'unité d'affichage (px ou cm)
- Sélectionner un preset de taille ou saisir des dimensions libres
- Régler le multiplicateur de la zone monde
- Réinitialiser aux valeurs par défaut

Les données de dessin sont une pile unifiée de calques (ordre chronologique = ordre z). Chaque dessin a une couleur de fond indépendante.

Types de calques :
- **Trait** (stylo, marqueur)
- **Aérographe** (gradient radial)
- **Textbox** (texte éditable avec position, dimensions, rotation)

### Outils de dessin (stylo, marqueur, aérographe, gomme)

Cinq outils disponibles : stylo, marqueur, aérographe, gomme, texte. La sélection d'outil se fait dans la barre d'outils.

Chaque outil a ses propres réglages persistés entre sessions :
- **Couleur** : palette de 8 pastilles éditables + sélecteur HSL extensible. Palette vive pour dessin/texte, palette neutre pour le fond.
- **Épaisseur** : slider par outil.
- **Opacité** : slider pour le marqueur et l'aérographe (centre + bord séparés pour l'aérographe).
- **Lissage** : slider par outil de dessin (0-100%). Réduit le tremblement tactile pour stylo/marqueur, élimine les artefacts de perles pour l'aérographe. Défauts : stylo/marqueur 30%, aérographe 50%.
- **Mode de lissage** (stylo/marqueur uniquement) : trois modes sélectionnables via des boutons radio dans le panneau outil :
  - **Classique** (défaut) — filtre de distance minimale, plage 0–12px. Lissage simple par élimination des points trop proches.
  - **Bézier** — lissage par courbes de Bézier cubiques calculées en temps réel. Produit des tracés très fluides. Plage réduite (0–1.8px) car l'algorithme lisse déjà le tracé.
  - **Moyenne glissante** — chaque point est remplacé par la moyenne de ses voisins (fenêtre de 7 points). Absorbe le jitter sans décalage perceptible. Plage très réduite (0–0.84px).
  - Les modes sont mutuellement exclusifs. Le mode actif est persisté entre sessions. Chaque tracé mémorise le mode utilisé pour un rendu cohérent à la relecture.

**Sélecteur de couleur unifié** : le même composant sert pour la couleur de dessin, la couleur de fond et la couleur de texte, avec des palettes adaptées au contexte.

**Palettes éditables** : les 8 pastilles ne sont pas des presets figés, mais une palette que l'utilisateur peut réécrire.
- **Tap** sur une pastille → sélectionne la couleur.
- **Double tap** → déplie le sélecteur HSL (le même que celui du chevron) braqué sur cette pastille, signalée par un liseré pointillé. Toute modification dans le sélecteur remplace la couleur de la pastille, immédiatement et définitivement. Un second double tap referme.
- **Appui long** (500 ms) → restaure la couleur d'origine de la pastille.
- Le **chevron** ouvre le sélecteur en mode libre : il change la couleur courante sans toucher à la palette.

Il existe trois palettes indépendantes, une par contexte : dessin (partagée entre stylo, marqueur et aérographe), fond de canvas, et texte. Elles sont persistées entre sessions.

### Outil texte

#### États d'une textbox (idle / selected / editing / dragging)

Chaque textbox suit quatre états canoniques :
1. **idle** — aucune textbox sélectionnée
2. **selected** — textbox sélectionnée, poignées visibles (redimensionnement, bordures)
3. **editing** — édition inline du texte active (textarea visible)
4. **dragging** — la textbox est en cours de déplacement

Transitions :
- **idle → selected** : tap sur une textbox
- **selected → editing** : 2e tap sur la même textbox (ou double-tap)
- **selected → selected (autre)** : tap sur une autre textbox
- **editing → selected (autre)** : tap sur une autre textbox (sort de l'édition de la première)
- **editing → selected** : tap dans le vide ou perte de focus
- **selected → idle** : tap dans le vide (y compris hors de la page A4)
- **editing → idle** : Escape ou tap dans le vide (les textboxes vides sont supprimées automatiquement)

Création de textbox : en outil texte, tap dans le vide crée une nouvelle textbox à cet endroit et passe directement en mode editing.

**Duplication** : un bouton dans le panneau texte copie la textbox sélectionnée 20px au-dessus, même X. La copie devient la textbox sélectionnée.

#### Options texte

Le panneau texte offre : police, taille (stepper +/- et saisie), gras/italique/souligné, alignement, sélecteur de couleur (masqué par défaut, toggle via icône).

#### Focus viewport au tap sur une textbox

Quand une textbox est sélectionnée ou passe en édition, le viewport se repositionne pour que la textbox apparaisse en haut à gauche de la zone visible. Pour les textboxes rotées, c'est la **boîte englobante alignée aux axes** (AABB) qui est utilisée — pas le point d'ancrage brut — pour garantir que tout le texte visible est dans la zone de focus.

#### Transfert de focus TB vers TB

Quand l'utilisateur tape sur une TBb alors qu'une TBa est déjà sélectionnée (ou en édition), le viewport **doit** se repositionner sur TBb. Le focus ne doit jamais rester sur TBa. Cette règle s'applique à tous les chemins de transition entre textboxes.

#### Édition texte (textarea)

L'édition utilise une textarea HTML positionnée par-dessus le canvas. En contexte web mobile, la position est fixe. En contexte PWA standalone, la position utilise les coordonnées réelles du conteneur canvas.

Limitation connue : un pinch zoom pendant l'édition active sort du mode editing.

#### Redimensionnement

Deux poignées (gauche/droite) permettent de redimensionner la textbox horizontalement. Largeur minimum : 150px. Pendant le drag, la poignée visible reste accrochée au bord de la textbox (seule la zone d'accroche invisible suit le doigt).

### Images importées

L'utilisateur peut importer des images (photo / fichier) dans le dessin. Chaque image est un calque (`ImageLayer`) dans la pile unifiée, avec position, dimensions, opacité (0–1) et rotation.

- **Rendu** : l'image s'affiche sur le canvas à sa position/taille, respecte l'opacité et la rotation du layer.
- **Chargement** : un rectangle gris placeholder s'affiche pendant le chargement du dataURL.
- **Image manquante** : si l'image n'est plus en base, un rectangle rouge avec le texte « Image manquante » s'affiche.
- **Stockage** : les données image sont stockées dans IndexedDB en Blob natif (plus compact que base64). Le layer ne contient que la référence.
- **Limite** : maximum 10 images par dessin.

#### Sélection & manipulation des images

Les images participent pleinement au système de sélection :

- **Tap** en mode select : sélectionne l'image (contour bleu). Focus niveau 2 : contour orange. Focused : contour rouge.
- **Lasso rectangulaire** : l'image est incluse si le rectangle du lasso intersecte son bounding box.
- **Drag** : les images sélectionnées se déplacent avec les autres objets.
- **Scale** : proportionnel forcé (le ratio largeur/hauteur est verrouillé).
- **Rotate** : rotation autour du centre du groupe, angle cumulé.
- **Groupement** : les images peuvent être groupées avec d'autres objets (tracés, textboxes). Le groupe fonctionne normalement (sélection atomique, drag, scale, rotate).
- **Duplication** : dupliquer une image crée une copie indépendante — les données image sont dupliquées dans le storage (nouvelle clé).
- **Suppression & undo** : supprimer une image ne détruit pas immédiatement ses données — elles sont conservées pour permettre l'annulation (undo). Le nettoyage des données orphelines se fait automatiquement au retour Home, au prochain chargement du dessin, ou à la suppression du dessin.
- **Gomme** : la gomme **ignore** les images (décision UX) — elle passe par-dessus sans les supprimer.
- **Panel de sélection** : les images apparaissent avec le label « Image » et une icône paysage (cadre + cercle + triangle).

### Modes (draw / select / move)

Trois modes de canvas :
- **draw** — mode dessin (outil actif)
- **select** — mode sélection (lasso rectangulaire, sélection d'objets)
- **move** — mode panoramique (déplacement du viewport)

#### Mode pan — deux modalités d'activation

Le mode pan (move) permet de déplacer le viewport par drag sur le canvas. Deux façons de l'activer :

**1. Pan comme outil permanent (toggle)**
- Sélectionner le pan via le bouton FAB ou un bouton physique mappé (tap court <250ms) bascule en mode move.
- Un second tap (ou la sélection d'un autre outil/mode) quitte le pan.
- Si une textbox est en cours d'édition, elle est rétrogradée en mode selected (le cadre reste visible).
- Entrer en pan permanent **efface** la sélection en cours et réinitialise le sous-mode select.

**2. Pan momentané / flash (hold-to-pan)**
- Maintenir le bouton FAB ou un bouton physique mappé (>=250ms) active le pan immédiatement.
- Relâcher le bouton restaure le mode et l'outil précédents.
- **Conservation de la sélection d'objets** : si l'utilisateur était en mode select avec des objets sélectionnés, la sélection est **conservée** pendant le pan flash — y compris le sous-mode actif (rotate, scale) et les objets focusés. Au relâchement, l'utilisateur retrouve sa sélection et son sous-mode intacts.
- **Conservation de l'état textbox** : si une textbox est en mode selected, elle reste selected pendant le pan flash (cadre visible). Si elle est en mode editing, elle est temporairement rétrogradée en selected (le textarea se ferme et le clavier disparaît), puis **restaurée en editing au relâchement** (le textarea se remonte automatiquement avec focus).
- Si l'utilisateur était en mode draw ou sans sélection/textbox active, le comportement est identique au pan permanent (reset).

#### Mémoire du mode pan

Quand l'utilisateur entre en mode pan (move), le mode et l'outil précédents sont mémorisés. Désactiver le pan (toggle off) restaure le contexte sauvegardé. Choisir explicitement un autre mode ou outil efface la mémoire — le choix explicite a priorité.

### Sélection

#### Sélection simple / multi-sélection

En mode select :
- **Lasso rectangulaire** : tracer un rectangle sur le canvas pour sélectionner les objets qu'il intersecte (traits, aérographes, textboxes). Le lasso peut démarrer n'importe où, y compris sur un tracé existant (un drag sur un objet non sélectionné déclenche le lasso ; un tap simple le sélectionne).
- **Tap sur un objet** non sélectionné : l'ajoute à la sélection.
- **Tap sur un objet** déjà sélectionné : toggle dans le sous-groupe focus (niveau 2).
- **Tap sur le fond** : désélectionne tout.
- **Double tap n'importe où sur le canevas** (fond ou objet), quand une sélection est active : quitte le mode select entièrement (retour au mode/outil précédent).

Un panneau de sélection affiche la liste des objets sélectionnés avec label descriptif, vignette, et actions par item (supprimer, retirer de la sélection). Toolbar en haut, de gauche à droite : supprimer tout, [spacer], group/ungroup + rotate/scale + dupliquer (visibles seulement quand des items sont focusés), select-all / unselect-all, compteur.

#### Sur-sélection (focus niveau 2) — canvas et panel synchronisés

Quand un objet sélectionné est « sur-sélectionné » (passé en focus niveau 2), le comportement visuel est identique quelle que soit l'origine de l'interaction (tap sur le canvas ou tap sur la vignette dans le panel) :

- **Sur le canvas** : le contour de l'objet passe en orange (`#f4a261`).
- **Dans le panel** : la vignette reçoit une bordure orange, et les options d'objet (badge bar avec suppression et déselection) apparaissent en dessous.

Ces deux effets sont **toujours couplés** : sur-sélectionner depuis le canvas met à jour le panel (badge bar visible + bordure orange), et sur-sélectionner depuis le panel met à jour le canvas (contour orange). Il n'y a pas d'état intermédiaire où seul l'un des deux est actif.

**Select-all / Unselect-all** : un bouton bascule entre deux états :
- Quand tous les items ne sont pas focusés → icône « select-all » (double checkmark) : focalise tous les items de la sélection (passage en niveau 2).
- Quand tous les items sont focusés → icône « unselect-all » (cercle X) : défocalise tout (retour en niveau 1).

#### Déplacement par drag

Les objets sélectionnés sont déplaçables par drag :
- Objets déjà sélectionnés : drag immédiat.
- Objets non sélectionnés : appui long (350ms) pour sélectionner puis déplacer.
- Micro-jitter (<15px de déplacement total) est traité comme un tap, pas un drag.

#### Rotation & mise à l'échelle

En mode select, deux sous-modes disponibles via la toolbar du panneau sélection :

**Scale** :
- Boîte englobante pointillée orange autour des objets focusés.
- Scale toujours proportionnel, mais **le point fixe dépend de la poignée saisie** :
  - **Poignée de coin** (4, une par coin) : le **coin opposé reste en place**, la forme grandit/rétrécit « par le côté ». Facteur = distance au coin opposé.
  - **Poignée centrale** (1, cercle au centre de la boîte) : le **centre reste en place**, la forme grandit/rétrécit symétriquement. Le geste est **vertical** : glisser vers le haut agrandit, vers le bas rétrécit (l'amplitude d'une demi-diagonale double / annule la taille).
- Ligne indicatrice point fixe → poignée active pendant le drag.
- Textboxes : la taille de police et la largeur sont scalées proportionnellement (police min 8, max 200, arrondie à l'entier au relâchement).

**Rotate** :
- 1 poignée circulaire au-dessus du coin haut-droit avec ligne pointillée de liaison.
- Drag = rotation libre autour du centre du groupe.
- Traits et aérographes : les points sont recalculés (rotation définitive). Textboxes : l'angle de rotation est cumulé sur l'objet.

#### Duplication

En mode select, un bouton « Dupliquer » (icône copie) apparaît dans la toolbar du panneau sélection, à côté de rotate/scale, quand des items sont focusés. Le tap duplique tous les objets focusés :
- Chaque objet copié reçoit un nouvel identifiant unique.
- Les copies sont ajoutées en haut de la pile (z-index max).
- Si les objets originaux forment un groupe, les copies forment un **nouveau groupe indépendant** (les groupIds sont remappés).
- Après duplication, les copies deviennent les nouveaux éléments focusés.

#### Groupement de tracés

Les objets focusés (sous-sélection) peuvent être regroupés en un **groupe persistant** :

**Créer un groupe** :
- Sélectionner ≥ 2 objets sur le canvas, puis les focuser (tap dans le panel ou tap sur le canvas).
- Un bouton « Grouper » (icône deux carrés superposés) apparaît dans la toolbar du panel.
- Le tap crée le groupe : les membres sont rassemblés en z-order contigu.

**Comportement des groupes** :
- Un groupe est **atomique** sur le canvas : tap sur un membre → tout le groupe est sélectionné.
- Le lasso sélectionne automatiquement tous les membres d'un groupe touché.
- Drag, rotation, scale s'appliquent à l'ensemble du groupe.
- Dans le panel de sélection, un groupe apparaît comme une **seule vignette** avec un effet de bordures empilées (pile de cartes).
- Le label affiché est « Groupe ».

**Groupes imbriqués** :
- On peut sélectionner plusieurs groupes existants et les regrouper en un groupe parent.
- Chaque layer maintient une pile de groupIds (innermost → outermost).
- Le dégroupement ne retire que le niveau le plus externe : les groupes enfants subsistent.

**Dégrouper** :
- Quand tous les focusedIds appartiennent au même groupe externe, un bouton « Dégrouper » (icône carrés séparés) remplace le bouton « Grouper ».
- Le tap ne dissout que le groupe externe : les sous-groupes restent intacts.

**Suppression / gomme** :
- Supprimer un groupe via le panel supprime tous ses membres.
- Si la gomme efface un membre individuel et que le groupe tombe à < 2 membres, le groupe est automatiquement dissout.

### Panneaux & barres d'outils

#### Barre d'outils de dessin (Drawingbar)

Barre supérieure sous la topbar. Icônes par outil. Gestes swipe :
- **Swipe vers le bas** sur une icône : ouvre le panneau de l'outil + sélectionne l'outil.
- **Swipe vers le haut** : ferme le panneau (fonctionne aussi sur la surface de la barre contextuelle).
- Un tap normal sélectionne l'outil sans ouvrir le panneau.

#### Barre contextuelle

Affiche des options contextuelles selon l'outil/mode actif. Animation slide pour l'ouverture/fermeture. Une zone d'accroche invisible (60px sous la barre) capture les touches pour éviter les traits accidentels sur le canvas.

#### Panneau dessin / Panneau texte

Les panneaux affichent les options de l'outil sélectionné (couleur, épaisseur, opacité, lissage pour le dessin ; police, taille, style, alignement, couleur pour le texte).

#### Repositionnement des boutons pan / select

Les boutons flottants (FAB) « Déplacer » (pan) et « Sélectionner » sont par défaut regroupés en bas au centre de l'écran, à côté du zoom. Leur position peut être personnalisée :

- **Activation** : item « Repositionner les boutons » dans le menu déroulant de la topbar.
- En mode repositionnement, une bannière apparaît en haut de l'écran (« Glissez les boutons », avec les actions **Réinitialiser** et **Terminé**), et les deux boutons affichent un contour orange.
- **Glisser-déposer** : chaque bouton peut être déplacé indépendamment à n'importe quel endroit de l'écran par drag tactile.
- **Terminé** referme le mode repositionnement et fige les boutons à leur nouvel emplacement — les taps normaux (toggle pan / toggle select) redeviennent actifs.
- **Réinitialiser** ramène les deux boutons à leur position par défaut (regroupés près du zoom).
- La position choisie est **persistée** entre sessions (par appareil).

### Zoom & Viewport

Zoom par défaut : 100%. Min : 10%, max : 400%. Slider de zoom intégré dans la barre du bas avec boutons +/- et label flottant du pourcentage (timeout 5s).

Le pan et le zoom sont contraints au monde 3x3 A4 (pas de défilement infini).

**Pinch-to-zoom** (geste deux doigts) : disponible mais désactivé par défaut (toggle dans le menu déroulant de la topbar).

### Grille

Une grille peut être superposée au canvas pour visualiser les unités de mesure. Toggle « Grille » dans le menu déroulant de la topbar.

- **Persistance par dessin** : l'état du toggle et les réglages sont sauvegardés avec le dessin et restaurés à la prochaine ouverture.

#### Réglages grille

Un panneau « Réglages grille » est accessible depuis le menu déroulant de la topbar (juste sous le toggle). Il permet de configurer :

- **Style** : trois modes au choix via un sélecteur segmenté :
  - **Points** — points aux intersections, avec points majeurs plus gros tous les 5 pas (mode par défaut)
  - **Tracés** — lignes verticales et horizontales
  - **Damier** — carrés bicolores alternés (couleur pleine + couleur atténuée)
- **Espacement** : slider continu (5–80 px) + presets rapides (10, 15, 20, 30, 40, 50). Défaut : 20 px.
- **Opacité** : slider (5–100%). Défaut : 30%.
- **Couleur** : palette de 8 couleurs (rouge, orange, jaune, teal, bleu, violet, noir, gris). Défaut : rouge (#e63946).
- **Réinitialiser** : un bouton remet tous les réglages aux valeurs par défaut.

### Import d'images

L'utilisateur peut importer des images (photos, fichiers) dans le dessin via le menu déroulant de la topbar (item « Importer image »).

**Limites** :
- Maximum 10 images par dessin.
- Taille maximale : 1/2 A4 à 150 DPI (877px côté long). Les images plus grandes sont redimensionnées automatiquement.
- Les images sont compressées en JPEG (qualité 75%) pour économiser le stockage.

**Interactions** :
- En mode select : sélection par tap, lasso rectangulaire, drag pour déplacer.
- Scale proportionnel forcé (le ratio largeur/hauteur est verrouillé).
- Rotation autour du centre du groupe.
- Groupement avec d'autres objets (tracés, textboxes).
- Opacité réglable (0–1) via un panneau flottant qui apparaît quand une image est sélectionnée.
- La gomme **ignore** les images — elle passe par-dessus sans les supprimer.

**Export** : les images importées sont incluses dans tous les formats d'export (PNG, JPG, WebP, SVG) et dans l'impression. Les vignettes de la galerie incluent aussi les images. L'opacité et la rotation sont respectées dans l'export.

**Alertes utilisateur** :
- Quota atteint : « Maximum 10 images par dessin atteint. »
- Stockage plein : « Stockage plein — supprime des dessins ou images pour libérer de l'espace. »
- Format non supporté ou fichier corrompu : « Impossible de lire cette image. Format non supporté ou fichier corrompu. »
- Image manquante (donnée supprimée du stockage) : placeholder rouge « Image manquante » sur le canvas.

### Export multi-format

Le menu hamburger propose « Exporter... » qui ouvre un modal avec 4 formats au choix :

- **PNG** : image sans perte, résolution native A4 (794×1123 px).
- **JPG** : compression JPEG (qualité 92%), idéal pour partager.
- **WebP** : format moderne, bon ratio qualité/poids (qualité 92%).
- **SVG** : vectoriel, styles de traits, gradients radiaux (aérographe), texte avec retour à la ligne, images embarquées (data URI), couleur de fond. Clippé aux bornes A4.

Le modal propose également un bouton **Imprimer** qui ouvre la boîte de dialogue d'impression du navigateur avec le rendu PNG du dessin.

- **Vignette** : rendu canvas 2D pour les previews de la galerie (400px de large). Également clippée aux bornes A4.
- Le calcul de retour à la ligne du texte est partagé entre le rendu canvas, l'export SVG et la génération de vignettes.
- Les images importées sont incluses dans toutes les sorties (export, vignette, impression).

### Sauvegarde automatique

Timer debounced de 4 secondes après chaque mutation. Sauvegarde immédiate sur :
- Mise en arrière-plan de l'app (visibilitychange)
- Fermeture de la page (beforeunload)
- Retour à la galerie

Un bouton de sauvegarde manuelle reste disponible en fallback.

### Session de travail par dessin

Chaque dessin mémorise l'état dans lequel on l'a laissé. À sa réouverture, on retrouve :

- **le zoom** et **la position du viewport** (cadrage exact) ;
- **le dernier outil utilisé** et le mode canvas (draw / select / move) ;
- **les couleurs personnalisées** des palettes (dessin, fond, texte).

Un dessin neuf hérite du zoom par défaut (canevas centré à 100 %), du dernier outil utilisé toutes séances confondues et des dernières couleurs personnalisées — modifier une palette dans un dessin met donc à jour le point de départ des dessins suivants, sans affecter les dessins existants qui gardent la leur.

La session est enregistrée au retour à la galerie, à la mise en arrière-plan et à la fermeture de la page. Elle ne compte pas comme une modification du dessin : zoomer ou changer d'outil ne réordonne pas la galerie (triée par date de modification) et ne régénère pas la vignette.

Si la fenêtre a changé de taille entre deux ouvertures (rotation de l'écran, autre appareil), le cadrage est ramené dans les limites de la zone monde.

### Mapping de boutons physiques

Système de mapping de boutons physiques vers des actions de l'app. Destiné aux téléphones durcis Android (Blackview etc.) avec boutons programmables.

- **Configuration** : modale accessible depuis le menu de la topbar. Phase détection (capturer les pressions de touches) puis configuration par bouton. Chaque bouton détecté reçoit un nom unique (ex: « Bouton #174 ») même si le système le reporte comme « Unidentified ».

#### Modèle de binding

Chaque bouton peut avoir plusieurs **bindings**, chacun composé de 3 paramètres :

| Paramètre | Valeurs | Description |
|-----------|---------|-------------|
| **Geste** | Click simple, Maintien, Double click | Le mouvement physique qui déclenche l'action |
| **Action** | Toggle, Maintenu | Toggle = bascule on/off ; Maintenu = actif tant que le bouton est enfoncé, désactivé au relâchement |
| **Mode** | Sélection, Pan | Le mode canvas à activer |

Contraintes :
- Un bouton ne peut avoir qu'un binding par type de geste (pas deux bindings « click » sur le même bouton).
- L'action « Maintenu » (toggle and release) n'est compatible qu'avec le geste « Maintien ».

#### Détection des gestes

- **Click simple** (<250ms) : exécuté immédiatement au relâchement. Si un binding « Double click » existe aussi sur le même bouton, le click simple est retardé de 300ms pour laisser la fenêtre de détection du double click.
- **Maintien** (≥250ms) : le mode est activé dès que le seuil est dépassé, désactivé au relâchement.
- **Double click** : deux taps rapides dans une fenêtre de 300ms. Un second double click sur le même mode le désactive (toggle off).

#### Comportements

- **Priorité sur le focus texte** : les boutons mappés fonctionnent même quand une textarea d'édition est focusée — la touche est interceptée avant d'être transmise au champ de saisie.
- Le comportement natif des touches mappées (volume, etc.) est bloqué.
- Persisté entre sessions (localStorage).
- Migration automatique : les anciens mappings (format action unique) sont convertis au nouveau format multi-binding.

### Alerte gomme

Pendant l'utilisation de la gomme (touch & drag), un **cercle rouge en tirets** s'affiche autour du point de contact pour montrer la zone de détection. Le rayon du cercle **est** la taille de la gomme (= seuil de détection pour les traits stylo/marqueur) : il reflète donc exactement la zone effacée. Il suit le doigt en temps réel et disparaît quand le doigt est relevé.

L'épaisseur et les tirets du cercle sont compensés par le zoom pour rester constants à l'écran.

### Réglage de la taille de la gomme

La gomme dispose de son propre **panneau de réglage** (un slider unique pour la taille, modèle identique au slider de lissage). Ouverture/fermeture **comme les panneaux des outils de dessin** : re-taper sur la gomme déjà active ouvre/ferme le panneau (toggle), un swipe vers le bas l'ouvre, un swipe vers le haut le ferme, et changer d'outil le ferme. La taille (rayon en px canvas, plage 4–80) est **persistée** et partagée par le hit-test d'effacement et le cercle de feedback.

#### Visualisation des points (mode Debug)

En mode Debug (toggle dans le menu déroulant), les **points enregistrés** de chaque tracé sont affichés sur le canvas :
- **Points rouges** : stylo et marqueur
- **Points bleus** : aérographe

Cela permet de visualiser l'espacement entre les points échantillonnés et de comprendre pourquoi la gomme peut « rater » un trait : elle ne compare le doigt qu'aux points enregistrés, pas aux segments entre ces points.

---

## Durabilité & stabilité des données

Cette section énonce les **exigences non fonctionnelles** que toute implémentation de Tiktaalik doit satisfaire, quelle que soit la technologie. Elles sont au même rang que les comportements décrits plus haut : une app qui dessine correctement mais perd les dessins n'est pas une app équivalente.

Le vocabulaire : « stockage local » désigne le magasin de données de l'appareil, « réglages » les préférences légères, « bibliothèque » l'ensemble des dessins.

### Principe directeur

**Un dessin terminé appartient à l'utilisateur, pas à l'appareil.** Toute perte de données est un défaut de premier ordre, et tout échec de stockage doit être visible plutôt que silencieux.

### Critères de durabilité

| # | Critère | Exigence |
|---|---|---|
| **D1** | Relecture garantie | Toute sauvegarde confirmée doit être relisible après fermeture de l'app, kill système, redémarrage de l'appareil ou rechargement de la page. |
| **D2** | Stockage durable demandé | L'app doit demander explicitement au système de marquer son stockage comme durable (non évinçable), dès le démarrage. Un stockage par défaut « best-effort » est purgeable sans préavis. |
| **D3** | Dégradation annoncée | Si la durabilité est refusée par le système, l'app continue de fonctionner mais le fait doit être traçable (journal, et à terme signalé à l'utilisateur). |
| **D4** | Perte bornée dans le temps | En cas d'interruption brutale, la perte maximale est l'activité depuis la dernière sauvegarde automatique (délai cible : 4 s d'inactivité, plus sauvegarde immédiate aux sorties d'écran). |
| **D5** | Isolation des écritures | Chaque dessin est écrit indépendamment. Une écriture interrompue ou corrompue ne doit jamais endommager les autres dessins ni la bibliothèque entière. Interdit : sérialiser toute la bibliothèque dans une seule entrée. |
| **D6** | Migration non destructive | Une migration de format ou de magasin n'efface la source qu'après écriture confirmée de la cible. Interrompue, elle reprend au lancement suivant sans perte ni doublon. |
| **D7** | Quota géré proprement | Quand l'espace manque, l'écriture est refusée avec un message explicite plutôt que d'échouer à moitié. Aucune écriture partielle ne doit laisser un dessin dans un état illisible. *(Satisfait pour l'import d'images ; pas encore pour la sauvegarde des dessins.)* |
| **D8** | Intégrité référentielle | Toute image référencée par un dessin doit exister dans le stockage ; les images orphelines (importées puis retirées) sont nettoyées, y compris après un kill de l'app. |

### Critères de stabilité

| # | Critère | Exigence |
|---|---|---|
| **S1** | Vide ≠ illisible | Une erreur de lecture ne doit **jamais** se présenter comme une bibliothèque vide. L'app affiche une erreur distincte, invite à ne rien créer par-dessus et propose de réessayer. C'est le critère le plus important de cette section : confondre les deux cas conduit l'utilisateur à écraser lui-même des données intactes. |
| **S2** | Échec visible | Toute opération de stockage qui échoue remonte l'erreur. Interdit : rattraper une exception de lecture en renvoyant un résultat vide. |
| **S3** | Reprise d'écran | Quitter l'app et revenir, ou recharger la page, rend l'écran en cours — le dessin ouvert reste ouvert. |
| **S4** | Restauration du contexte | À la réouverture d'un dessin, son zoom, sa position, son outil et ses palettes sont restaurés tels quels. |
| **S5** | Compatibilité cible | Fonctionnement garanti sur **Android 9+ (Chrome ≥ 69)**. Aucune API runtime absente de cette cible sans repli. Le code est transpilé en ES2018. |

### Critères non couverts à ce jour

Ils sont listés ici parce qu'une implémentation équivalente doit les traiter, pas parce qu'ils sont satisfaits :

| # | Critère | État |
|---|---|---|
| **D9** | **Copie hors appareil** — la bibliothèque doit exister ailleurs que sur un seul terminal. | ❌ Non couvert. Le stockage est mono-appareil : perdre ou effacer l'appareil perd tout. C'est l'objet du chantier backend (synchronisation serveur). |
| **D10** | **Export/import de la bibliothèque** — l'utilisateur doit pouvoir produire une sauvegarde lisible et la réinjecter. | ✅ Couvert depuis le 2026-12-17. Menu ☰ → « Sauvegarder mes dessins » / « Restaurer une sauvegarde ». L'export multi-format (PNG/JPG/WebP/SVG) reste ce qu'il était : une publication d'images, pas une sauvegarde. |
| **D11** | **Vérification d'intégrité** — détecter une bibliothèque partiellement corrompue plutôt que d'échouer à l'ouverture d'un dessin. | ❌ Non couvert. |

> **Incident de référence (2026-12-17)** : sur un terminal de test, la totalité des dessins a disparu sans mise à jour de l'app ni action de l'utilisateur — le système d'exploitation avait purgé le stockage local, resté en mode « best-effort » faute d'avoir été marqué durable (critère D2, alors non satisfait). Données non récupérables, aucune copie n'existant hors de l'appareil (D9, D10). Cet incident est la raison d'être de cette section.

### Compatibilité navigateur

L'application cible **Android 9+** (Chrome ≥ 69). Le build est transpilé en ES2018 pour garantir le fonctionnement sur les appareils Android anciens dont le navigateur n'a pas été mis à jour.

### Persistance

Les dessins et images sont stockés dans **IndexedDB** (quota de centaines de Mo, bien au-delà de la limite de ~5-10 Mo de localStorage). Lors de la première ouverture après mise à jour, les données existantes sont migrées automatiquement (écran « Migration en cours… » affiché brièvement).

Les réglages d'outils (couleurs, palettes éditées, épaisseurs, opacités, lissage, mode canvas, outil actif, mapping de boutons) restent en localStorage (données légères) et sont restaurés au chargement — y compris l'outil texte. Ils servent de valeurs par défaut : à l'ouverture d'un dessin, sa propre session (voir « Session de travail par dessin ») prend le dessus sur l'outil, le mode et les palettes. Au lancement d'un dessin, un délai de 300ms bloque les interactions canvas pour éviter les interactions fantômes issues du tap sur la vignette (les navigateurs mobiles émettent des événements souris synthétiques aux mêmes coordonnées après un touch).
