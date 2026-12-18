import { useAuth } from '../hooks/useAuth';

/**
 * Témoin d'état réseau et de synchronisation, logé dans la barre de version.
 *
 * Trois états, et **aucun au repos** : un témoin permanent qui ne dit jamais
 * rien finit par ne plus être lu, et l'absence de signe est elle-même une
 * information — tout va bien.
 *
 * ⚠️ **La synchronisation des dessins n'existe pas encore** (phase 3/4). Le
 * témoin reflète aujourd'hui la seule chose réellement observable : l'état de
 * la session. Il ne tourne donc que pendant une revalidation. Quand la
 * synchronisation arrivera, c'est ici qu'elle se branchera — en remplaçant la
 * source `revalidating` par un état de synchronisation, sans toucher au reste.
 * Ne pas faire tourner ce témoin pour une synchronisation qui n'a pas lieu :
 * un indicateur qui ment sur l'état des données est pire que pas d'indicateur.
 */
export function SyncIndicator() {
  const { status, revalidating } = useAuth();

  if (revalidating) {
    return (
      <span style={styles.wrap} title="Vérification de la session…" aria-label="Vérification en cours">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" style={styles.spin}>
          <path d="M21 12a9 9 0 1 1-6.2-8.6" />
        </svg>
      </span>
    );
  }

  if (status === 'unavailable') {
    return (
      <span style={{ ...styles.wrap, color: '#c9a227' }} title="Hors ligne — travail enregistré sur cet appareil" aria-label="Hors ligne">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M17.5 19H9a7 7 0 1 1 6.7-9" />
          <line x1="3" y1="3" x2="21" y2="21" />
        </svg>
      </span>
    );
  }

  return null;
}

const styles: Record<string, React.CSSProperties> = {
  wrap: {
    position: 'absolute', right: 14, top: '50%', transform: 'translateY(-50%)',
    display: 'flex', alignItems: 'center', color: '#bbb',
  },
  // L'animation elle-même est déclarée dans le CSS global injecté par App.tsx :
  // les keyframes ne s'expriment pas en styles inline.
  spin: { animation: 'spin 0.9s linear infinite' },
};
