import { useState, type ReactNode } from 'react';
import { useAuth } from '../hooks/useAuth';
import { isPairingFresh } from '../utils/localSession';
import { buildBackup, downloadBackup } from '../utils/libraryBackup';

const IS_BETA = __IS_BETA__;
const AUTH_REQUIRED = __AUTH_REQUIRED__;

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
 * | `unavailable` + appairage frais | passe | appareil déjà appairé : il travaille sur ses propres dessins |
 * | `unavailable` + appairage absent ou périmé | verrou | rien ne rattache cet appareil à un compte |
 * | `unavailable` + build sans backend | passe | aucun serveur à interroger, jamais |
 * | `checking` | attente | ne jamais trancher avant de savoir |
 *
 * `AUTH_REQUIRED` distingue le dernier cas : un build servi en statique n'a
 * aucun serveur à joindre, et `unavailable` y est l'état normal et permanent.
 * Sans cette distinction, exiger un appairage le condamnerait, personne ne
 * pouvant jamais en obtenir un.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const { status, knownUser, login, refresh } = useAuth();

  // Porte de sortie pour le diagnostic : `#/debug` reste atteignable quel que
  // soit l'état d'authentification. C'est précisément quand on ne peut pas
  // entrer qu'on a besoin de lire le journal. Sans conséquence de sécurité —
  // ce garde n'en est pas un (voir docs/authentication.md), et l'écran de
  // diagnostic ne montre aucune donnée de dessin.
  if (window.location.hash.indexOf('#/debug') === 0) return <>{children}</>;

  if (status === 'authenticated') return <>{children}</>;

  if (status === 'unavailable') {
    // Aucun backend dans ce build, ou appareil appairé récemment : on travaille
    // en local sur les dessins de l'appareil.
    if (!AUTH_REQUIRED || isPairingFresh(knownUser)) return <>{children}</>;
    return <OfflineLocked expired={knownUser !== null} onRetry={refresh} />;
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

/**
 * Verrou hors ligne : serveur injoignable et appareil non appairé.
 *
 * ⚠️ **Cet écran peut se dresser devant des dessins que l'utilisateur n'a nulle
 * part ailleurs.** D'où la sauvegarde de secours : elle ne lit que l'IndexedDB
 * locale, ne demande aucun réseau, et évite le seul scénario vraiment grave —
 * des dessins pris au piège derrière un écran de connexion qu'on ne peut pas
 * franchir. Elle n'affaiblit rien : les données sont déjà sur l'appareil, et le
 * verrou n'a jamais eu vocation à les protéger.
 */
function OfflineLocked({ expired, onRetry }: { expired: boolean; onRetry: () => void }) {
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const handleBackup = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const backup = await buildBackup();
      if (backup.drawings.length === 0) {
        setSaveError('Aucun dessin à sauvegarder sur cet appareil.');
      } else {
        downloadBackup(backup);
      }
    } catch {
      setSaveError('La sauvegarde a échoué — le stockage de l\'appareil n\'a pas répondu.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={styles.screen}>
      <div style={styles.card}>
        <p style={styles.logo}>
          Tiktaalik
          {IS_BETA && <span style={styles.beta}>BETA</span>}
        </p>

        <p style={styles.title}>Serveur injoignable</p>
        <p style={styles.text}>
          {expired
            ? 'Cet appareil n\'a pas été connecté depuis plus de 30 jours. Il faut une connexion au serveur pour rouvrir l\'accès.'
            : 'Cet appareil n\'est rattaché à aucun compte. Connecte-toi une première fois, avec du réseau, pour pouvoir ensuite travailler hors ligne.'}
        </p>

        <button style={styles.primaryBtn} onClick={onRetry}>Réessayer</button>

        <div style={styles.separator} />

        <p style={styles.footnote}>
          Tes dessins sont intacts sur cet appareil. Tu peux les sauvegarder dans
          un fichier dès maintenant, sans connexion.
        </p>
        <button style={styles.secondaryBtn} disabled={saving} onClick={handleBackup}>
          {saving ? 'Sauvegarde en cours…' : 'Sauvegarder mes dessins'}
        </button>
        {saveError && <p style={styles.error}>{saveError}</p>}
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
  separator: { height: 1, background: '#eee', width: '100%', margin: '8px 0 2px' },
  error: { fontSize: 12, color: '#e63946', lineHeight: 1.45, margin: 0 },
};
