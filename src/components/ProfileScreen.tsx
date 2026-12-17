import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';

/**
 * Écran « Mon compte ».
 *
 * Il n'y a ici aucun formulaire de mot de passe, et ce n'est pas un oubli :
 * avec OIDC, Tiktaalik ne voit jamais le mot de passe de l'utilisateur. Le
 * modifier depuis cette application supposerait un jeton d'administration de
 * l'IdP et court-circuiterait ses flows, son MFA et ses politiques. L'écran
 * renvoie donc vers la page compte de l'IdP, qui en est seule responsable.
 */
export function ProfileScreen() {
  const navigate = useNavigate();
  const { status, user, login, logout } = useAuth();
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogout = async () => {
    if (leaving) return;
    setLeaving(true);
    setError(null);
    const ok = await logout();
    setLeaving(false);
    if (ok) {
      navigate('/');
    } else {
      setError('La déconnexion n\'a pas abouti — tu es toujours connecté. Vérifie ta connexion réseau et réessaie.');
    }
  };

  return (
    <div style={styles.screen}>
      <div style={styles.topBar}>
        <button style={styles.backBtn} onClick={() => navigate('/')} aria-label="Retour">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </button>
        <span style={styles.title}>Mon compte</span>
      </div>

      <div style={styles.body}>
        {status === 'checking' && <p style={styles.muted}>Vérification…</p>}

        {status === 'unavailable' && (
          <div style={styles.card}>
            <p style={styles.cardTitle}>Comptes indisponibles</p>
            <p style={styles.cardText}>
              Cette installation de Tiktaalik ne gère pas de compte, ou le serveur
              ne répond pas. Tes dessins sont enregistrés sur cet appareil et
              restent accessibles normalement.
            </p>
          </div>
        )}

        {status === 'anonymous' && (
          <div style={styles.card}>
            <p style={styles.cardTitle}>Pas connecté</p>
            <p style={styles.cardText}>
              Tiktaalik s'utilise sans compte : tes dessins vivent sur cet
              appareil. Te connecter prépare la sauvegarde en ligne, qui n'est
              pas encore en service — pour l'instant, le seul filet reste
              « Sauvegarder mes dessins » depuis l'accueil.
            </p>
            <button style={styles.primaryBtn} onClick={login}>Se connecter</button>
          </div>
        )}

        {status === 'authenticated' && user && (
          <>
            <div style={styles.card}>
              <p style={styles.cardTitle}>{user.name || user.email || 'Connecté'}</p>
              {user.email && <p style={styles.cardText}>{user.email}</p>}
              <p style={styles.identifier}>{user.sub}</p>
            </div>

            <div style={styles.card}>
              <p style={styles.cardTitle}>Mot de passe et sécurité</p>
              <p style={styles.cardText}>
                Ton mot de passe, la double authentification et tes sessions sont
                gérés par le service de connexion, pas par Tiktaalik — qui ne voit
                jamais ton mot de passe.
              </p>
              {user.accountUrl ? (
                <a
                  style={styles.linkBtn}
                  href={user.accountUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Gérer mon compte
                </a>
              ) : (
                <p style={styles.muted}>
                  L'adresse de gestion du compte n'est pas configurée sur ce serveur.
                </p>
              )}
            </div>

            <div style={styles.card}>
              <p style={styles.cardText}>
                Te déconnecter ne supprime aucun dessin : ils restent sur cet appareil.
              </p>
              <button style={styles.dangerBtn} disabled={leaving} onClick={handleLogout}>
                {leaving ? 'Déconnexion…' : 'Se déconnecter'}
              </button>
              {error && <p style={styles.error}>{error}</p>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  screen: { width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: '#f5f5f5', overflowY: 'auto' },
  topBar: { display: 'flex', alignItems: 'center', background: '#fff', borderBottom: '1px solid #e8e8e8', padding: '12px 16px', gap: 8, flexShrink: 0 },
  backBtn: { display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', cursor: 'pointer', padding: '8px 10px', borderRadius: 8, color: '#555' },
  title: { flex: 1, fontSize: 18, fontWeight: 700, color: '#1a1a1a' },
  body: { display: 'flex', flexDirection: 'column', gap: 12, padding: 12 },
  card: { background: '#fff', borderRadius: 12, padding: '16px 18px', boxShadow: '0 2px 8px rgba(0,0,0,0.06)', display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' },
  cardTitle: { fontSize: 15, fontWeight: 700, color: '#1a1a1a', margin: 0 },
  cardText: { fontSize: 13, color: '#555', lineHeight: 1.5, margin: 0 },
  identifier: { fontSize: 11, color: '#aaa', margin: 0, wordBreak: 'break-all', fontFamily: 'monospace' },
  muted: { fontSize: 13, color: '#888', margin: 0 },
  error: { fontSize: 13, color: '#e63946', lineHeight: 1.45, margin: 0 },
  primaryBtn: { background: '#118ab2', border: 'none', borderRadius: 10, padding: '10px 20px', color: '#fff', fontWeight: 700, fontSize: 15, cursor: 'pointer', marginTop: 4 },
  linkBtn: { background: '#118ab2', borderRadius: 10, padding: '10px 20px', color: '#fff', fontWeight: 700, fontSize: 15, textDecoration: 'none', marginTop: 4, display: 'inline-block' },
  dangerBtn: { background: '#e63946', border: 'none', borderRadius: 10, padding: '10px 20px', color: '#fff', fontWeight: 700, fontSize: 15, cursor: 'pointer', marginTop: 4 },
};
