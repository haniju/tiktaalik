import { tx, reqToPromise, STORE_SYNC } from './db';
import { fingerprintAll, fingerprintMeta, type LayerFingerprints } from './mergeDrawings';
import type { Drawing } from '../types';

/**
 * Ce que cet appareil sait du dernier état **partagé** d'un dessin.
 *
 * C'est l'ancêtre commun de la fusion (`mergeDrawings.ts`) : sans lui, une
 * couche présente d'un côté et absente de l'autre est indécidable — ajoutée ici
 * ou effacée là-bas ?
 *
 * Volontairement **séparé du dessin lui-même**. Écrire l'empreinte dans
 * l'objet `Drawing` obligerait à le réécrire en entier à chaque synchronisation,
 * et surtout mêlerait un état propre à cet appareil aux données du dessin, qui
 * voyagent. Un store à part se lit, s'écrit et se purge sans jamais toucher aux
 * tracés.
 */
export interface SyncState {
  /** Identifiant du dessin — clé du store. */
  id: string;
  /**
   * Révision serveur de l'état décrit par `fingerprints`.
   *
   * C'est elle qu'on annonce en `baseRev` : « j'ai travaillé à partir de ta
   * révision N ». Le serveur refuse si elle est dépassée.
   */
  rev: number;
  /** L'ancêtre commun, réduit à `id de couche → empreinte`. */
  fingerprints: LayerFingerprints;
  /**
   * Empreinte des champs sans structure (nom, fond, grille, canevas).
   *
   * Sans elle, renommer un dessin ne serait pas détecté comme un changement et
   * ne partirait jamais : la fusion n'arbitre que des couches.
   */
  meta: string;
  /** `updatedAt` du dessin au moment où cet état a été partagé. */
  updatedAt: number;
  /** Quand ce terminal a constaté cet accord, pour le diagnostic. */
  syncedAt: number;
  /**
   * Le dessin a été supprimé ici, et le serveur ne le sait pas encore.
   *
   * L'état survit à la disparition du dessin, et c'est le but : une suppression
   * faite hors ligne doit pouvoir partir au retour du réseau. Sans cette trace,
   * la prochaine descente verrait un dessin présent côté serveur et absent ici,
   * le prendrait pour une nouveauté — et le ferait réapparaître.
   */
  pendingDelete?: boolean;
  /**
   * Fusion impossible : les deux côtés ont touché aux mêmes couches.
   *
   * Conservé en base pour que l'arbitrage survive à une fermeture de l'app, et
   * pour que la synchronisation cesse de réessayer un envoi qui sera refusé.
   */
  conflict?: { remoteRev: number; overlapping: string[]; seenAt: number };
}

export async function getSyncState(id: string): Promise<SyncState | null> {
  const store = await tx(STORE_SYNC, 'readonly');
  const found = await reqToPromise<SyncState | undefined>(store.get(id));
  return found ?? null;
}

export async function getAllSyncStates(): Promise<SyncState[]> {
  const store = await tx(STORE_SYNC, 'readonly');
  return reqToPromise<SyncState[]>(store.getAll());
}

/**
 * Enregistre l'accord atteint avec le serveur sur ce dessin.
 *
 * À appeler **après** une écriture acceptée ou une descente appliquée, jamais
 * avant : l'empreinte dit « voici ce que le serveur et moi avons en commun ».
 * L'écrire d'avance ferait croire à un accord qui n'existe pas, et la prochaine
 * fusion prendrait les modifications d'autrui pour les siennes — en les perdant
 * silencieusement.
 */
export async function rememberSync(
  drawing: Drawing,
  rev: number,
  now: number = Date.now(),
): Promise<void> {
  const store = await tx(STORE_SYNC, 'readwrite');
  const state: SyncState = {
    id: drawing.id,
    rev,
    fingerprints: fingerprintAll(drawing.layers),
    meta: fingerprintMeta(drawing),
    updatedAt: drawing.updatedAt,
    syncedAt: now,
  };
  await reqToPromise(store.put(state));
}

export async function forgetSync(id: string): Promise<void> {
  const store = await tx(STORE_SYNC, 'readwrite');
  await reqToPromise(store.delete(id));
}

/**
 * Note qu'un dessin déjà partagé vient d'être supprimé ici.
 *
 * Sans effet si le dessin n'avait jamais été partagé : le serveur n'en a jamais
 * entendu parler, il n'y a rien à lui dire.
 */
export async function markPendingDelete(id: string): Promise<void> {
  const store = await tx(STORE_SYNC, 'readwrite');
  const existing = await reqToPromise<SyncState | undefined>(store.get(id));
  if (!existing) return;
  await reqToPromise(store.put({ ...existing, pendingDelete: true }));
}

/** Mémorise un conflit, ou l'efface quand il est résolu. */
export async function setConflict(
  id: string,
  conflict: SyncState['conflict'],
): Promise<void> {
  const store = await tx(STORE_SYNC, 'readwrite');
  const existing = await reqToPromise<SyncState | undefined>(store.get(id));
  if (!existing) return;

  const updated: SyncState = { ...existing, conflict };
  // `undefined` dans un objet structuré-cloné par IndexedDB reste une clé
  // présente : la retirer franchement évite qu'un conflit résolu continue
  // d'exister sous forme de champ vide.
  if (!conflict) delete updated.conflict;

  await reqToPromise(store.put(updated));
}

/**
 * Ce dessin a-t-il changé depuis le dernier accord avec le serveur ?
 *
 * `updatedAt` seul ne suffit pas : il est touché par des enregistrements qui ne
 * changent rien au contenu, et republier un dessin identique consommerait une
 * révision, forçant tous les autres terminaux à un échange inutile. On compare
 * donc les empreintes — la seule question qui compte est « le contenu
 * diffère-t-il ? ».
 */
export function hasLocalChanges(drawing: Drawing, state: SyncState | null): boolean {
  if (state === null) return true; // jamais partagé : tout est nouveau
  if (fingerprintMeta(drawing) !== state.meta) return true;

  const now = fingerprintAll(drawing.layers);
  const ids = Object.keys(now);
  if (ids.length !== Object.keys(state.fingerprints).length) return true;

  for (const id of ids) {
    if (state.fingerprints[id] !== now[id]) return true;
  }
  return false;
}
