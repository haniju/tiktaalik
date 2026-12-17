/**
 * Accès aux routes d'authentification du BFF.
 *
 * Le navigateur ne détient qu'un cookie de session opaque, posé et lu par le
 * serveur : il n'y a ici ni jeton, ni mot de passe, ni stockage local. Toutes
 * les requêtes sont `same-origin` — le front et l'API partagent une origine, en
 * dev via le proxy Vite, en prod parce que Fastify sert les deux.
 */

export interface AuthUser {
  sub: string;
  email: string | null;
  name: string | null;
  /** Page « mon compte » de l'IdP (mot de passe, MFA). Null si non configurée. */
  accountUrl: string | null;
}

/**
 * Résultat d'une interrogation de `/api/me`.
 *
 * `unavailable` n'est pas un détail : l'application peut tourner sur un
 * hébergement purement statique, sans BFF derrière. Confondre ce cas avec
 * « déconnecté » afficherait un bouton de connexion qui ne mène nulle part.
 */
export type MeResult =
  | { kind: 'user'; user: AuthUser }
  | { kind: 'anonymous' }
  | { kind: 'unavailable' };

/** Démarre le parcours OIDC. Navigation pleine page : on quitte l'application. */
export function startLogin(): void {
  window.location.href = '/auth/login';
}

export async function fetchMe(): Promise<MeResult> {
  let response: Response;
  try {
    response = await fetch('/api/me', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
  } catch {
    // Hors ligne, ou aucun serveur en face. L'application reste utilisable :
    // le travail vit dans IndexedDB, pas sur le réseau.
    return { kind: 'unavailable' };
  }

  if (response.status === 401) return { kind: 'anonymous' };

  // 503 = BFF présent mais OIDC non configuré ; 404 = pas de BFF du tout.
  if (!response.ok) return { kind: 'unavailable' };

  // Un hébergement statique peut répondre 200 avec l'index HTML sur n'importe
  // quel chemin. Sans ce contrôle, le `json()` lèverait une erreur de syntaxe
  // dont le message ne désignerait jamais la vraie cause.
  const contentType = response.headers.get('content-type') || '';
  if (contentType.indexOf('application/json') === -1) return { kind: 'unavailable' };

  try {
    const user = (await response.json()) as AuthUser;
    if (!user || typeof user.sub !== 'string') return { kind: 'unavailable' };
    return { kind: 'user', user };
  } catch {
    return { kind: 'unavailable' };
  }
}

/**
 * Détruit la session côté serveur.
 *
 * Retourne `false` si le serveur n'a pas confirmé : l'appelant ne doit alors
 * pas afficher l'utilisateur comme déconnecté, sa session vivant toujours.
 */
export async function logout(): Promise<boolean> {
  try {
    const response = await fetch('/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
    });
    return response.ok;
  } catch {
    return false;
  }
}
