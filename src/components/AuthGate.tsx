import { type ReactNode } from 'react';
import { useAuth } from '../hooks/useAuth';

const IS_BETA = __IS_BETA__;

/**
 * Verrou d'entrée : rien n'est accessible sans session.
 *
 * ⚠️ **Ce n'est pas une mesure de sécurité.** Un garde côté client se contourne
 * en coupant le réseau, et les dessins sont de toute façon déjà sur l'appareil.
 * Ce qui protégera réellement les données, c'est le cloisonnement par `sub` côté
 * serveur. Ce composant cadre l'usage, il ne défend rien.
 *
 * La frontière retenue n'est pas « avec ou sans réseau » mais **« cet appareil
 * connaît-il son propriétaire ? »** :
 *
 * | État | Décision | Pourquoi |
 * |---|---|---|
 * | `authenticated` | passe | — |
 * | `anonymous` | verrou | le serveur a répondu : la connexion est possible, donc exigible |
 * | `unavailable` | passe | hors ligne, ou installation sans comptes (hébergement statique) |
 * | `checking` | attente | ne jamais trancher avant de savoir |
 *
 * Le cas `unavailable` laisse volontairement passer, y compris sur un appareil
 * jamais appairé : le front ne peut pas distinguer « hors ligne une minute » de
 * « cette installation n'a pas de backend ». Verrouiller sur cette ambiguïté
 * rendrait l'application inutilisable là où elle est servie en statique, et
 * enfermerait l'utilisateur dehors avec ses dessins de l'autre côté — pour un
 * verrou qui, de toute manière, ne protège rien.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const { status, knownUser, login, refresh } = useAuth();

  if (status === 'authenticated' || status === 'unavailable') {
    return <>{children}</>;
  }

  if (status === 'checking') {
    return (
      <div style={styles.screen}>
        <p style={styles.muted}>Vérification…</p>
      </div>
    );
  }

  // status === 'anonymous'
  return (
    <div style={styles.screen}>
      <div style={styles.card}>
        <p style={styles.logo}>
          Tiktaalik
          {IS_BETA && <span style={styles.beta}>BETA</span>}
        </p>

        {knownUser ? (
          <>
            <p style={styles.title}>Session expirée</p>
            <p style={styles.text}>
              {knownUser.label
                ? `Reconnecte-toi en tant que ${knownUser.label} pour retrouver tes dessins.`
                : 'Reconnecte-toi pour retrouver tes dessins.'}
            </p>
          </>
        ) : (
          <>
            <p style={styles.title}>Connexion requise</p>
            <p style={styles.text}>
              Connecte-toi pour accéder à tes dessins.
            </p>
          </>
        )}

        <button style={styles.primaryBtn} onClick={login}>Se connecter</button>

        {/* Sortie de secours : si le retour de l'IdP a échoué, un nouveau clic
            sur « Se connecter » repartirait en boucle sans rien expliquer.
            Relire l'état permet de constater qu'une session existe déjà. */}
        <button style={styles.secondaryBtn} onClick={() => { refresh(); }}>
          Réessayer
        </button>

        <p style={styles.footnote}>
          Tes dessins restent enregistrés sur cet appareil : se connecter ne les
          déplace pas et ne les efface pas.
        </p>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  screen: {
    width: '100%', height: '100%', display: 'flex', alignItems: 'center',
    justifyContent: 'center', background: '#f5f5f5', padding: 24,
    boxSizing: 'border-box',
  },
  card: {
    background: '#fff', borderRadius: 16, padding: '28px 24px',
    width: 320, maxWidth: '100%', boxShadow: '0 4px 24px rgba(0,0,0,0.08)',
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10,
    textAlign: 'center',
  },
  logo: { fontSize: 20, fontWeight: 800, color: '#1a1a1a', margin: 0 },
  beta: {
    fontSize: 11, fontWeight: 600, color: '#fff', background: '#e63946',
    borderRadius: 6, padding: '2px 6px', marginLeft: 6, verticalAlign: 'middle',
  },
  title: { fontSize: 16, fontWeight: 700, color: '#1a1a1a', margin: '6px 0 0' },
  text: { fontSize: 14, color: '#555', lineHeight: 1.5, margin: 0 },
  muted: { fontSize: 14, color: '#888', margin: 0 },
  primaryBtn: {
    background: '#118ab2', border: 'none', borderRadius: 12,
    padding: '12px 28px', color: '#fff', fontWeight: 700, fontSize: 16,
    cursor: 'pointer', marginTop: 8, width: '100%',
  },
  secondaryBtn: {
    background: 'none', border: 'none', color: '#888', fontSize: 13,
    cursor: 'pointer', padding: '6px 10px', textDecoration: 'underline',
  },
  footnote: { fontSize: 12, color: '#999', lineHeight: 1.45, margin: '6px 0 0' },
};
