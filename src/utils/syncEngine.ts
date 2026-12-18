import type { Drawing } from '../types';
import { mergeDrawings } from './mergeDrawings';
import {
  listDrawings,
  pullPayload,
  pushDrawing,
  deleteDrawing,
  fromPayload,
  type RemoteDrawingMeta,
} from './syncApi';
import { logDebug } from './debugLog';
import { getActiveDrawing } from './syncSettings';
import {
  getAllSyncStates,
  rememberSync,
  forgetSync,
  setConflict,
  hasLocalChanges,
} from './syncState';

/**
 * Une passe de synchronisation.
 *
 * **Rien ici ne supprime un dessin local pour simplifier un cas.** La règle
 * tenue de bout en bout : en cas de doute, on garde. Un dessin dupliqué se
 * supprime en deux secondes, un dessin perdu ne revient pas — et cette
 * bibliothèque a déjà disparu une fois.
 *
 * Les accès au stockage local sont injectés plutôt qu'importés : le moteur est
 * ainsi testable sans IndexedDB, et sa logique — la partie délicate — se lit
 * sans montage.
 */

export interface SyncDeps {
  getAllDrawings: () => Promise<Drawing[]>;
  putDrawing: (drawing: Drawing) => Promise<void>;
  deleteLocalDrawing: (id: string) => Promise<void>;
}

export interface SyncReport {
  /** Dessins descendus du serveur (nouveaux ou mis à jour). */
  pulled: string[];
  /** Dessins envoyés au serveur. */
  pushed: string[];
  /** Dessins fusionnés sans intervention. */
  merged: string[];
  /** Suppressions appliquées localement, venues d'un autre terminal. */
  deletedLocally: string[];
  /** Dessins en attente d'arbitrage — rien n'a été perdu, rien n'est parti. */
  conflicts: string[];
  /** Dessins volontairement laissés de côté : ouverts dans l'éditeur. */
  skipped: string[];
  /**
   * Pourquoi la passe s'est arrêtée, si elle s'est arrêtée.
   * `null` = elle est allée au bout.
   */
  stoppedBecause: 'offline' | 'unauthenticated' | 'storage_unavailable' | null;
}

function emptyReport(): SyncReport {
  return { pulled: [], pushed: [], merged: [], deletedLocally: [], conflicts: [], skipped: [], stoppedBecause: null };
}

export async function syncOnce(deps: SyncDeps): Promise<SyncReport> {
  const report = emptyReport();
  const protectedId = getActiveDrawing();
  const skipped = report.skipped;
  logDebug('sync', 'passe démarrée', { protege: protectedId });

  // ⚠️ `since=0` et non une liste complète : une liste complète EXCLUT les
  // dessins supprimés (`selectAll` côté serveur), si bien qu'une suppression
  // faite ailleurs n'arriverait jamais — pire, l'étape 3 verrait le dessin
  // local « absent du serveur » et le republierait, ressuscitant ce qui avait
  // été supprimé. `since=0` rend toutes les lignes, suppressions comprises.
  const listing = await listDrawings(0);
  if (listing.kind !== 'ok') {
    report.stoppedBecause = listing.kind;
    return report;
  }

  const locals = new Map((await deps.getAllDrawings()).map(d => [d.id, d]));
  const states = new Map((await getAllSyncStates()).map(s => [s.id, s]));
  const remotes = new Map(listing.drawings.map(m => [m.id, m]));

  // 1. Les suppressions locales en attente partent d'abord : inutile de
  //    descendre un dessin qu'on s'apprête à faire disparaître.
  for (const state of states.values()) {
    if (!state.pendingDelete) continue;
    const outcome = await deleteDrawing(state.id);
    if (outcome === 'unauthenticated' || outcome === 'offline') {
      report.stoppedBecause = outcome;
      return report;
    }
    // 'ok' comme 'missing' : le serveur n'a plus ce dessin vivant, la trace
    // locale n'a plus de raison d'être.
    await forgetSync(state.id);
    states.delete(state.id);
    remotes.delete(state.id);
  }

  // 2. Ce que le serveur annonce.
  for (const remote of remotes.values()) {
    // Le dessin ouvert dans l'éditeur est intouchable : l'écraser ferait
    // disparaître les traits en cours, ou les ferait réécrire par-dessus ce
    // qu'on vient de descendre. On le reprendra à la fermeture.
    if (remote.id === protectedId) {
      logDebug('sync', 'ignoré — ouvert dans l\'éditeur', { id: remote.id });
      skipped.push(remote.id);
      continue;
    }

    const local = locals.get(remote.id);
    const state = states.get(remote.id) ?? null;

    if (remote.deletedAt !== null) {
      // Supprimé ailleurs. On ne l'applique que si ce terminal avait connaissance
      // du dessin par la synchronisation : un dessin local jamais partagé qui
      // porterait par hasard le même identifiant ne doit pas disparaître.
      if (local && state) {
        await deps.deleteLocalDrawing(remote.id);
        await forgetSync(remote.id);
        report.deletedLocally.push(remote.id);
      }
      continue;
    }

    if (!local) {
      // Nouveau pour ce terminal — ou supprimé ici sans que le serveur l'ait su.
      // Ce second cas est couvert par l'étape 1 : s'il restait une trace
      // `pendingDelete`, elle a déjà été traitée et le dessin retiré de `remotes`.
      if (await applyRemote(deps, remote, undefined)) report.pulled.push(remote.id);
      else report.stoppedBecause = 'offline';
      if (report.stoppedBecause) return report;
      continue;
    }

    const localChanged = hasLocalChanges(local, state);
    const remoteAdvanced = state === null || state.rev !== remote.rev;

    if (!remoteAdvanced) {
      if (localChanged) {
        const outcome = await push(deps, local, state?.rev, report);
        if (outcome) return report;
      }
      continue;
    }

    if (!localChanged) {
      // Le serveur a du neuf, nous n'avons rien touché : on prend, sans fusion.
      if (await applyRemote(deps, remote, local.session)) report.pulled.push(remote.id);
      else { report.stoppedBecause = 'offline'; return report; }
      continue;
    }

    // Les deux ont bougé : seule la fusion peut trancher.
    if (state === null) {
      // Jamais partagé mais présent des deux côtés : aucun ancêtre, donc rien à
      // comparer. On ne devine pas — c'est un arbitrage.
      await flagConflict(remote.id, remote.rev, [], report);
      continue;
    }

    const pulled = await pullPayload(remote.id);
    if (pulled.kind !== 'ok') {
      // `missing` : métadonnée sans contenu. Ne rien faire est le bon choix —
      // le local est intact et la prochaine passe réessaiera.
      if (pulled.kind !== 'missing') { report.stoppedBecause = pulled.kind; return report; }
      continue;
    }

    const outcome = mergeDrawings({
      base: state.fingerprints,
      local,
      remote: fromPayload(remote, pulled.payload, local.session),
    });

    if (outcome.status === 'conflict') {
      await flagConflict(remote.id, remote.rev, outcome.overlapping, report);
      continue;
    }

    if (outcome.status === 'identical') {
      // Même contenu des deux côtés : il suffit d'acter l'accord. Republier
      // consommerait une révision et forcerait un échange inutile aux autres
      // terminaux.
      await rememberSync(local, remote.rev);
      continue;
    }

    await deps.putDrawing(outcome.drawing);
    const stopped = await push(deps, outcome.drawing, remote.rev, report);
    if (stopped) return report;
    report.merged.push(remote.id);
  }

  // 3. Ce que ce terminal a et que le serveur ignore.
  for (const local of locals.values()) {
    if (remotes.has(local.id)) continue;
    if (local.id === protectedId) { skipped.push(local.id); continue; }
    const state = states.get(local.id);
    // Un dessin connu du serveur mais absent de la liste a été supprimé là-bas
    // et déjà traité ci-dessus ; s'il reste un état, c'est qu'il est à envoyer.
    const stopped = await push(deps, local, state?.rev, report);
    if (stopped) return report;
  }

  logDebug('sync', 'passe terminée', {
    pulled: report.pulled.length, pushed: report.pushed.length,
    merged: report.merged.length, supprimes: report.deletedLocally.length,
    conflits: report.conflicts.length, ignores: report.skipped.length,
    arret: report.stoppedBecause,
  });
  return report;
}

/** Télécharge et écrit la version du serveur. `false` si le réseau a lâché. */
async function applyRemote(
  deps: SyncDeps,
  remote: RemoteDrawingMeta,
  localSession: Drawing['session'],
): Promise<boolean> {
  const pulled = await pullPayload(remote.id);
  // `missing` : la métadonnée existe sans son contenu. Ne rien écrire — un
  // dessin vide écraserait éventuellement mieux que rien.
  if (pulled.kind !== 'ok') return pulled.kind === 'missing';

  const drawing = fromPayload(remote, pulled.payload, localSession);
  await deps.putDrawing(drawing);
  await rememberSync(drawing, remote.rev);
  return true;
}

/** Envoie. Rend la raison d'arrêt si la passe doit s'interrompre. */
async function push(
  deps: SyncDeps,
  drawing: Drawing,
  baseRev: number | undefined,
  report: SyncReport,
): Promise<SyncReport['stoppedBecause']> {
  const result = await pushDrawing({ drawing, baseRev });

  switch (result.kind) {
    case 'ok':
      await rememberSync(drawing, result.drawing.rev);
      await setConflict(drawing.id, undefined);
      report.pushed.push(drawing.id);
      return null;

    case 'conflict':
      // Course perdue : le serveur a avancé entre la liste et l'envoi. Rien
      // n'est perdu — la prochaine passe repartira de son état courant et
      // fusionnera. Ne pas insister ici évite une boucle d'envois refusés.
      report.conflicts.push(drawing.id);
      return null;

    case 'storage_unavailable':
    case 'unauthenticated':
    case 'offline':
      report.stoppedBecause = result.kind;
      return result.kind;
  }
}

async function flagConflict(
  id: string,
  remoteRev: number,
  overlapping: string[],
  report: SyncReport,
): Promise<void> {
  await setConflict(id, { remoteRev, overlapping, seenAt: Date.now() });
  report.conflicts.push(id);
}
