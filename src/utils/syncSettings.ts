import { logDebug } from './debugLog';

/**
 * Interrupteur de la synchronisation, et protection du dessin ouvert.
 *
 * **Pourquoi un interrupteur, et pourquoi il est fermé par défaut.** La
 * synchronisation a détruit du travail en essai réel le 2026-12-18 : des
 * couches ajoutées sur un terminal ont disparu. Tant que ce n'est pas
 * entièrement élucidé et couvert par des tests, elle ne doit pas tourner chez
 * quelqu'un qui n'a pas choisi de l'essayer. Un dessin perdu ne revient pas.
 *
 * L'activer :  localStorage.setItem('tk_sync', 'on')  puis recharger.
 * La couper :  localStorage.removeItem('tk_sync')
 */

const SYNC_FLAG = 'tk_sync';

export function isSyncEnabled(): boolean {
  try {
    return localStorage.getItem(SYNC_FLAG) === 'on';
  } catch {
    return false;
  }
}

export function setSyncEnabled(enabled: boolean): void {
  try {
    if (enabled) localStorage.setItem(SYNC_FLAG, 'on');
    else localStorage.removeItem(SYNC_FLAG);
    logDebug('sync', enabled ? 'activée par l\'utilisateur' : 'désactivée par l\'utilisateur');
  } catch {
    // Mode privé ou quota : l'interrupteur reste fermé, ce qui est le défaut sûr.
  }
}

/**
 * Le dessin actuellement ouvert dans l'éditeur, s'il y en a un.
 *
 * **La synchronisation ne doit jamais y toucher.** L'éditeur tient ses couches
 * en mémoire et les réécrit périodiquement : si une passe remplace la ligne
 * IndexedDB pendant ce temps, soit les traits en cours disparaissent à la
 * prochaine lecture, soit l'enregistrement suivant écrase ce qui vient d'être
 * descendu. Dans les deux cas on perd du travail, et c'est le mécanisme le plus
 * probable derrière les ajouts disparus de l'essai du 2026-12-18.
 *
 * Variable de module et non état React : la valeur doit être lisible
 * synchroniquement par le moteur, qui ne vit pas dans l'arbre React.
 */
let activeDrawingId: string | null = null;

export function setActiveDrawing(id: string | null): void {
  activeDrawingId = id;
  logDebug('sync', id ? `dessin ouvert : ${id} (protégé)` : 'aucun dessin ouvert');
}

export function getActiveDrawing(): string | null {
  return activeDrawingId;
}
