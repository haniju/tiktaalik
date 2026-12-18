/**
 * Marqueur local du dernier utilisateur connu sur cet appareil.
 *
 * Ce n'est **pas** une session : il ne donne accès à rien côté serveur, et un
 * `sub` recopié à la main n'ouvre aucune porte. Le seul détenteur d'autorité
 * reste le cookie `HttpOnly` posé par le BFF.
 *
 * Il répond à une question que le réseau ne peut pas trancher hors ligne : *cet
 * appareil a-t-il déjà été appairé à un compte ?* Un appareil qui n'a jamais vu
 * de session n'a rien à montrer ; un appareil déjà appairé doit pouvoir
 * travailler sans réseau sur ses propres dessins.
 *
 * C'est aussi la brique dont la synchronisation aura besoin pour marquer la
 * réplique locale au nom de son propriétaire — sans quoi deux comptes sur un
 * même terminal mélangeraient leurs bibliothèques.
 */

const KEY = 'tk_last_user';

/**
 * Durée de validité de l'appairage hors ligne — 30 jours.
 *
 * Accordée à la fenêtre glissante de la session côté serveur : au-delà, la
 * session n'existerait de toute façon plus en base, et laisser l'appareil
 * ouvert reviendrait à lui accorder un accès que le serveur refuserait.
 */
export const PAIRING_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface KnownUser {
  sub: string;
  /** Pour l'affichage hors ligne, où `/api/me` ne répond pas. */
  label: string | null;
  /** Date du dernier passage authentifié, en millisecondes. */
  seenAt: number;
}

export function rememberUser(sub: string, label: string | null): void {
  try {
    const known: KnownUser = { sub, label, seenAt: Date.now() };
    localStorage.setItem(KEY, JSON.stringify(known));
  } catch {
    // Stockage refusé (navigation privée, quota) : l'appareil sera simplement
    // traité comme jamais appairé. Dégradation, pas panne.
  }
}

export function getKnownUser(): KnownUser | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as KnownUser;
    return typeof parsed?.sub === 'string' && parsed.sub !== '' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * L'appairage est-il encore valable pour un accès hors ligne ?
 *
 * Une horloge en avance au moment de l'écriture donnerait un `seenAt` futur :
 * traité comme frais plutôt que comme expiré, parce qu'un appareil réellement
 * appairé ne doit pas se fermer sur un décalage d'horloge.
 */
export function isPairingFresh(known: KnownUser | null, now: number = Date.now()): boolean {
  if (!known) return false;
  return now - known.seenAt < PAIRING_MAX_AGE_MS;
}

/**
 * Oublie l'appairage — sur déconnexion explicite uniquement.
 *
 * Surtout pas sur une session expirée ou un refus passager de l'IdP : l'appareil
 * perdrait son accès hors ligne pour une raison sans rapport, et l'utilisateur
 * se retrouverait enfermé dehors avec ses dessins de l'autre côté.
 */
export function forgetUser(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Rien à faire : au pire le marqueur survit, sans donner aucun accès.
  }
}
