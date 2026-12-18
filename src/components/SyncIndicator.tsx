import { useAuth } from '../hooks/useAuth';
import { useSync } from '../hooks/useSync';

/**
 * Témoin de synchronisation, logé dans la barre de version.
 *
 * **Aucun signe au repos.** Un témoin permanent qui ne dit jamais rien finit
 * par ne plus être lu, et l'absence de signe est elle-même une information :
 * tout est à jour.
 *
 * L'ordre de priorité des états n'est pas arbitraire — il va du plus actionnable
 * au moins urgent. Un conflit demande une décision ; être hors ligne ne demande
 * rien, puisque le travail est enregistré sur l'appareil de toute façon.
 */
export function SyncIndicator() {
  const { status: authStatus, revalidating } = useAuth();
  const { status: syncStatus, conflicts } = useSync();

  if (syncStatus === 'conflicts') {
    return (
      <Badge color="#c9602a" label={`${conflicts.length} dessin(s) à arbitrer`} title={
        `Modifié sur deux appareils : ${conflicts.length} dessin(s) attendent votre choix. Rien n'est perdu.`
      }>
        <path d="M12 9v4" /><path d="M12 17h.01" />
        <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
      </Badge>
    );
  }

  if (syncStatus === 'syncing' || revalidating) {
    return (
      <Badge color="#bbb" spin label="Synchronisation en cours" title="Synchronisation…">
        <path d="M21 12a9 9 0 1 1-6.2-8.6" />
      </Badge>
    );
  }

  // `unavailable` vient de la session, `offline` de la dernière passe : deux
  // sources, un seul message — on n'a pas pu joindre le serveur.
  if (syncStatus === 'offline' || authStatus === 'unavailable') {
    return (
      <Badge color="#c9a227" label="Hors ligne" title="Hors ligne — travail enregistré sur cet appareil">
        <path d="M17.5 19H9a7 7 0 1 1 6.7-9" />
        <line x1="3" y1="3" x2="21" y2="21" />
      </Badge>
    );
  }

  return null;
}

function Badge({ color, spin, label, title, children }: {
  color: string;
  spin?: boolean;
  label: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <span style={{ ...styles.wrap, color }} title={title} aria-label={label}>
      <svg
        width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"
        style={spin ? styles.spin : undefined}
      >
        {children}
      </svg>
    </span>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: {
    position: 'absolute', right: 14, top: '50%', transform: 'translateY(-50%)',
    display: 'flex', alignItems: 'center',
  },
  // Les keyframes ne s'expriment pas en styles inline : l'animation `spin` est
  // déclarée dans le CSS global injecté par App.tsx.
  spin: { animation: 'spin 0.9s linear infinite' },
};
