import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { syncOnce, type SyncReport } from '../utils/syncEngine';
import { dbGetAllDrawings, dbPutDrawing, dbDeleteDrawing } from '../utils/db';
import { useAuth } from './useAuth';
import { isSyncEnabled } from '../utils/syncSettings';
import { logDebug } from '../utils/debugLog';

/**
 * Pilotage de la synchronisation : quand, et pas comment.
 *
 * Le « comment » est dans `syncEngine.ts`, pur et testable. Ici ne vivent que
 * les déclencheurs et l'état visible.
 *
 * **La cadence n'est pas périodique.** Un envoi toutes les 10–15 secondes
 * tiendrait la radio du téléphone éveillée en permanence — c'est la « traîne »
 * LTE qui coûte, pas les octets : chaque réveil maintient la radio allumée
 * plusieurs secondes au-delà de l'échange. On déclenche donc sur des moments
 * qui *signifient* quelque chose, et on s'appuie sur un filet périodique
 * nettement plus lâche.
 *
 * ⚠️ Une synchronisation n'est **jamais** un préalable à l'enregistrement d'un
 * dessin : l'écriture IndexedDB reste autonome et bloquante, la montée est
 * opportuniste. Un dessin fait entre deux passes est en sécurité localement, y
 * compris après fermeture et réouverture de l'app.
 */

/** Filet de sécurité, pas la cadence principale. */
const PERIODIC_MS = 15 * 60 * 1000;

/** Deux passes trop rapprochées ne diraient rien de neuf. */
const MIN_INTERVAL_MS = 20 * 1000;

export type SyncStatus = 'idle' | 'syncing' | 'offline' | 'conflicts' | 'disabled';

interface SyncContextValue {
  status: SyncStatus;
  /** Dernier compte rendu, pour le diagnostic et l'écran d'arbitrage. */
  lastReport: SyncReport | null;
  /** Identifiants des dessins en attente d'arbitrage. */
  conflicts: string[];
  /** Déclenche une passe maintenant. Ignorée si une passe est en cours. */
  sync: () => Promise<void>;
}

const SyncContext = createContext<SyncContextValue | null>(null);

export function SyncProvider({ children }: { children: ReactNode }) {
  const { status: authStatus } = useAuth();
  // Lu une seule fois : changer l'interrupteur demande un rechargement, et
  // c'est voulu — on ne veut pas qu'une passe démarre au milieu d'une session.
  const [enabled] = useState(isSyncEnabled);
  const [status, setStatus] = useState<SyncStatus>(enabled ? 'idle' : 'disabled');
  const [lastReport, setLastReport] = useState<SyncReport | null>(null);

  // Refs et non state : une passe en cours ne doit pas provoquer de rendu, et
  // surtout le garde anti-concurrence doit être lu de façon synchrone — deux
  // déclencheurs peuvent arriver dans le même tick (retour au premier plan et
  // événement `online` se suivent souvent).
  const running = useRef(false);
  const lastRunAt = useRef(0);
  const authRef = useRef(authStatus);
  authRef.current = authStatus;

  const sync = useCallback(async () => {
    // Sans session, rien à synchroniser : le serveur répondrait 401 et on
    // afficherait un « hors ligne » trompeur.
    if (!enabled) return;
    if (authRef.current !== 'authenticated') return;
    if (running.current) {
      logDebug('sync', 'passe ignorée — une autre est en cours');
      return;
    }

    running.current = true;
    setStatus('syncing');
    try {
      const report = await syncOnce({
        getAllDrawings: dbGetAllDrawings,
        putDrawing: dbPutDrawing,
        deleteLocalDrawing: dbDeleteDrawing,
      });
      setLastReport(report);
      setStatus(
        report.conflicts.length > 0 ? 'conflicts'
          : report.stoppedBecause !== null ? 'offline'
            : 'idle',
      );
    } catch (error) {
      // Une panne de synchronisation ne doit jamais remonter à l'app : les
      // dessins sont en local, l'utilisateur continue de travailler.
      logDebug('sync', 'passe en échec', { message: String((error as Error)?.message ?? error) });
      setStatus('offline');
    } finally {
      running.current = false;
      lastRunAt.current = Date.now();
    }
  }, [enabled]);

  /** Déclencheur raisonné : ignore ce qui serait trop rapproché. */
  const syncIfDue = useCallback(() => {
    if (Date.now() - lastRunAt.current < MIN_INTERVAL_MS) return;
    void sync();
  }, [sync]);

  // Au moment où l'identité devient disponible — à l'ouverture, ou après une
  // connexion. C'est le moment où un autre terminal peut avoir du neuf.
  useEffect(() => {
    if (authStatus === 'authenticated') void sync();
  }, [authStatus, sync]);

  useEffect(() => {
    if (!enabled) logDebug('sync', 'désactivée (localStorage tk_sync absent)');
  }, [enabled]);

  useEffect(() => {
    // `visibilitychange` → `hidden` est le seul signal de fermeture fiable sur
    // mobile : `beforeunload` ne se déclenche pas quand le système tue l'app en
    // arrière-plan, ce qui est le cas ordinaire sur Android.
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') void sync();
      else syncIfDue();
    };
    const onOnline = () => { void sync(); };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    const timer = window.setInterval(syncIfDue, PERIODIC_MS);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      window.clearInterval(timer);
    };
  }, [sync, syncIfDue]);

  return (
    <SyncContext.Provider value={{ status, lastReport, conflicts: lastReport?.conflicts ?? [], sync }}>
      {children}
    </SyncContext.Provider>
  );
}

export function useSync(): SyncContextValue {
  const context = useContext(SyncContext);
  if (!context) throw new Error('useSync doit être utilisé dans un SyncProvider');
  return context;
}
