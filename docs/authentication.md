# Authentification — fonctionnement d'ensemble

Document de référence unique sur les comptes et l'accès. Les autres documents
renvoient ici plutôt que de répéter.

- Ce que l'utilisateur voit : `docs/behavior.md` § « Compte & connexion »
- Détails d'implémentation front : `docs/implementation.md` § « Authentification côté front »
- Détails serveur (cookies, refresh, pièges) : `server/README.md`

---

## En une phrase

L'authentification est **déléguée à Authentik** (OIDC), le navigateur ne détient
qu'un **identifiant de session opaque**, et les jetons restent **côté serveur**.

## Pourquoi ce choix (pattern BFF)

Un refresh token valable 30 jours, placé en stockage navigateur, est à la merci
de la première faille XSS. Dans le pattern *Backend-for-Frontend*, le serveur
garde les jetons et ne remet au navigateur qu'un cookie `HttpOnly` sans contenu
exploitable : 32 octets aléatoires, qui ne signifient rien hors de la base.

Conséquence structurante : **front et API partagent une origine unique**. Sinon
le cookie deviendrait cross-site et exigerait `SameSite=None`, mal traité en PWA
standalone et par les protections anti-pistage. En production, Fastify sert les
deux ; en développement, le proxy Vite reproduit la même topologie.

---

## Le parcours complet

### Première connexion

1. **Ouverture de l'application.** Traefik route vers le conteneur, Fastify sert
   `index.html` et le bundle. En PWA installée, le service worker sert la page
   depuis son cache.
2. **`AuthProvider` interroge `GET /api/me`.** L'état vaut `checking` ; `AuthGate`
   affiche « Vérification… ». Aucune décision n'est prise avant la réponse.
3. **Le serveur cherche la session** : lecture du cookie `tk_sid`, vérification de
   signature, recherche en SQLite. Absent → **401 `not_authenticated`**.
4. **État `anonymous`** → écran « Connexion requise ». L'accueil n'est pas rendu.
5. **Clic sur « Se connecter »** → `window.location.href = '/auth/login'`,
   navigation pleine page.
6. **`/auth/login` prépare la demande** : découverte OIDC (au premier usage),
   `code_verifier` PKCE aléatoire, empreinte **S256**, `state`. Verifier et state
   partent dans le cookie `tk_oidc` (`HttpOnly`, signé, 10 min). **302** vers
   Authentik, qui ne reçoit que l'empreinte.
7. **Authentik authentifie** — mot de passe, MFA le cas échéant. Tiktaalik ne voit
   rien de cet échange. Redirection vers `/auth/callback?code=…&state=…`.
8. **Retour sur `/auth/callback`** avec le cookie `tk_oidc`. C'est ce que
   `SameSite=Lax` autorise et que `Strict` interdirait.
9. **Échange du code** : le cookie est consommé d'abord, succès ou échec ; le
   `state` est comparé ; puis appel **de serveur à serveur** au *token endpoint*,
   avec le code, le `code_verifier` et le secret client.
10. **Authentik vérifie** que le verifier correspond à l'empreinte de l'étape 6 et
    rend access token, refresh token et id_token.
11. **Création de session** : identifiant de 32 octets aléatoires, jetons stockés
    **en base**, cookie `tk_sid` (`HttpOnly`, `Secure`, `SameSite=Lax`, 30 j).
    **302 vers `/`**.
12. **L'application se recharge** et rejoue l'étape 2, cette fois avec `tk_sid`.
13. **`/api/me` répond l'identité** : `sub`, `email`, `name`, `accountUrl`. Au
    passage, l'access token est renouvelé s'il expire dans moins de 30 secondes.
14. **État `authenticated`** : `tk_last_user` est écrit en localStorage —
    l'appareil est appairé. L'accueil s'affiche.
15. **Les dessins se chargent depuis IndexedDB**, comme avant. L'identité ne
    transporte encore aucune donnée.

### Les variantes

| Situation | Déroulé |
|---|---|
| Retour, session valide | Étapes 1, 2, 3, 13, 14, 15. Pas de passage par Authentik. |
| Session expirée | Comme une première connexion, mais l'écran annonce « Session expirée » et nomme le compte : `tk_last_user` est toujours là. |
| Hors ligne, appareil appairé | L'étape 3 échoue → `unavailable` → accès au travail local. |
| Hors ligne, appareil inconnu | Écran « Serveur injoignable », avec sauvegarde de secours. |
| Déconnexion | `POST /auth/logout` détruit la session et efface le cookie. Le front n'oublie l'appairage **que si le serveur a confirmé**. |

---

## Les quatre états

`AuthStatus`, dans `src/hooks/useAuth.tsx`. Quatre valeurs, et non un booléen :
`isLoggedIn` écraserait les deux qui comptent le plus.

| État | Signification | Décision de `AuthGate` |
|---|---|---|
| `checking` | réponse pas encore reçue | écran d'attente — ne jamais trancher avant de savoir |
| `authenticated` | session valide | passe |
| `anonymous` | le serveur a répondu « pas de session » | **verrou** : la connexion est possible, donc exigible |
| `unavailable` | aucun serveur n'a répondu | dépend de l'appairage (ci-dessous) |

## La règle d'accès hors ligne

La frontière n'est pas « avec ou sans réseau » mais **« cet appareil connaît-il
son propriétaire ? »**.

| Situation | Décision |
|---|---|
| Appairage de moins de 30 jours | passe — l'appareil travaille sur ses propres dessins |
| Appairage absent ou de plus de 30 jours | verrou, avec sauvegarde de secours |
| Build sans backend (`VITE_AUTH_REQUIRED` absent) | passe — aucun serveur à joindre, jamais |

Les 30 jours sont accordés à la fenêtre glissante de la session serveur : au-delà,
elle n'existe plus en base, et laisser l'appareil ouvert lui accorderait un accès
que le serveur refuserait de toute façon.

**`tk_last_user` n'est pas une session.** Aucune autorité, aucun accès : le cookie
`HttpOnly` reste le seul à en avoir. Ce marqueur répond à ce que le réseau ne peut
pas dire hors ligne. Il n'est effacé que par une déconnexion explicite — jamais par
une expiration ni par un IdP momentanément muet, qui priveraient l'appareil de son
accès hors ligne pour une raison sans rapport.

> ⚠️ **Ce verrou n'est pas un contrôle d'accès.** Le localStorage s'édite depuis les
> devtools. Il cadre l'usage ; il ne défend rien. La protection réelle sera le
> cloisonnement par `sub` côté serveur (phase 3) : sans session valide, le serveur
> ne rend aucun dessin, et aucune manipulation du client n'y change quoi que ce soit.

## Quand la session est-elle vérifiée ?

- **Au montage de l'application** — y compris au retour d'Authentik, qui est une
  navigation pleine page.
- **Au retour au premier plan** (`visibilitychange`), au plus une fois toutes les
  5 minutes. Sur mobile, une PWA installée n'est quasiment jamais rechargée : sans
  cela, « à chaque ouverture » ne voudrait rien dire là où l'application s'utilise.
- **Au retour du réseau** (`online`), sans garde temporelle : l'événement est rare
  et c'est précisément le bon moment.

Chaque vérification réussie repousse la fenêtre de 30 jours des deux côtés : la
session en base, et `tk_last_user.seenAt`.

**Le renouvellement des jetons est paresseux**, déclenché par l'usage et non par
une minuterie : `/api/me` renouvelle l'access token s'il expire dans moins de
30 secondes, et ne touche à rien sinon. Maintenir vivants les jetons d'un
utilisateur absent ne sert à rien, et une tâche de fond multiplierait les appels à
l'IdP sans bénéfice. Si Authentik refuse le refresh token, la session est détruite
et le cookie effacé : `401` plutôt qu'une session fantôme.

## Où se déconnecter

**Menu ☰ → « Mon compte » → « Se déconnecter »** (`#/profile`).

La déconnexion ne se croit pas sur parole : sans confirmation du serveur, l'état
connecté est conservé et un message le dit. Annoncer une session fermée qui ne
l'est pas ferait partir l'utilisateur sur une fausse certitude. Aucun dessin n'est
supprimé.

## Mot de passe, MFA, sessions

**Rien de tout cela ne se modifie dans Tiktaalik**, et ce n'est pas un manque à
combler. En OIDC, l'application ne voit jamais le mot de passe — c'est l'intérêt
même de la délégation. L'implémenter exigerait un jeton d'administration Authentik
dans le BFF et court-circuiterait ses flows, son MFA et ses politiques.

L'écran Profil renvoie vers `accountUrl`, servi par `/api/me` : l'origine de
l'issuer suivie de `/if/user/#/settings`, ou la valeur forcée par `ACCOUNT_URL`.

## `sub` — l'identité qui porte la propriété des données

Le claim `sub` de l'id_token est l'identifiant **opaque et stable** du compte chez Authentik.
Il ne change pas quand le compte est renommé ni quand son adresse e-mail change, et il n'est
jamais en doublon. C'est à ce titre, et non au nom ni à l'e-mail, qu'il sert de clé de
propriété côté serveur — voir la décision « clé primaire composite » dans `docs/tracking.md`.

Côté client, c'est aussi ce que `tk_last_user` retient pour l'appairage de l'appareil.

## Cookies

| Cookie | Contenu | Durée | Attributs |
|---|---|---|---|
| `tk_sid` | identifiant de session opaque | 30 j | `HttpOnly`, signé, `Secure` selon l'environnement, `SameSite=Lax` |
| `tk_oidc` | `code_verifier` + `state` d'une connexion en cours | 10 min | idem |

⚠️ **`SameSite=Lax`, surtout pas `Strict`.** Au retour d'Authentik le navigateur
suit une redirection venue d'un autre site : en `Strict`, le cookie ne serait pas
transmis et la session paraîtrait perdue au moment même de sa création. Le symptôme
— « la connexion ne marche pas, sans message d'erreur » — ne désigne pas sa cause.

## Pièges connus

**Service worker.** `workbox.navigateFallbackDenylist` doit couvrir `/auth/` et
`/api/` (`vite.config.ts`). Le SW généré enregistre une `NavigationRoute` bornée à
`index.html` — vérifiable par `grep NavigationRoute dist/sw.js`. Sans cette liste,
une navigation vers `/auth/login` reçoit la page en cache : la connexion paraît
« ne rien faire » **en PWA installée uniquement**. Le symptôme ne désigne pas sa
cause, le SW n'interceptant rien avant installation.

**Aucun catch-all SPA côté serveur.** Les routes applicatives vivent dans le
fragment (`HashRouter`), que le serveur ne reçoit jamais. Un fallback renvoyant
`index.html` avalerait `/auth/callback`.

**Redirect URI au caractère près.** Authentik l'exige en mode strict. En
développement c'est `http://localhost:5173/auth/callback` — l'origine vue par le
navigateur, pas le `:3000` du BFF.

**Si Authentik tombe, personne n'entre.** Le BFF répond « pas de session », le
verrou s'applique, et « Se connecter » donne un 502. C'est la conséquence logique
du verrou, mais elle se rencontre un jour et vaut d'être reconnue plutôt que
diagnostiquée.

## Vérifier la configuration du provider

Le document de découverte est la source de vérité, plus fiable que les formulaires
d'Authentik, dont les intitulés changent d'une version à l'autre :

```bash
curl -s "$OIDC_ISSUER.well-known/openid-configuration" | python3 -m json.tool
```

À contrôler : `offline_access` dans `scopes_supported` (sans lui, aucun refresh
token n'est émis, quelle que soit la durée configurée), `S256` dans
`code_challenge_methods_supported`, `client_secret_post` dans les méthodes
d'authentification.

> Authentik **n'expose pas** de liste de grant types par provider.
> `grant_types_supported` annonce les capacités du *serveur*, pas une restriction
> par client. Il n'y a rien à y désactiver : la sécurité vient du client
> confidentiel et du fait que l'application ne demande jamais que
> `response_type=code`.

## Fichiers

| Fichier | Rôle |
|---|---|
| `src/hooks/useAuth.tsx` | contexte, états, revalidation |
| `src/utils/authApi.ts` | appels `/api/me` et `/auth/logout` |
| `src/utils/localSession.ts` | appairage local (`tk_last_user`) |
| `src/components/AuthGate.tsx` | verrou d'entrée, écrans de connexion |
| `src/components/ProfileScreen.tsx` | écran « Mon compte » |
| `src/components/SyncIndicator.tsx` | témoin d'état dans la barre de version |
| `server/src/oidc.ts` | dialogue avec l'IdP |
| `server/src/routes/auth.ts` | routes HTTP |
| `server/src/sessions.ts` | magasin de sessions SQLite |
| `server/src/config.ts` | variables d'environnement, `isAuthConfigured` |
