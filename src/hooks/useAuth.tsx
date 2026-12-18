import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { fetchMe, logout as apiLogout, startLogin, type AuthUser } from '../utils/authApi';
import { forgetUser, getKnownUser, rememberUser, type KnownUser } from '../utils/localSession';

/**
 * État d'authentification, partagé par toute l'application.
 *
 * Quatre états distincts, et non un booléen : `checking` et `unavailable` sont
 * précisément ce qu'un `isLoggedIn` écraserait. On n'invite pas à se connecter
 * tant qu'on ne sait pas, ni quand aucun serveur ne peut répondre.
 */
export type AuthStatus = 'checking' | 'anonymous' | 'authenticated' | 'unavailable';

interface AuthContextValue {
  status: AuthStatus;
  user: AuthUser | null;
  /** Vrai dès que la connexion est possible — qu'on le soit déjà ou non. */
  available: boolean;
  /**
   * Dernier compte vu sur cet appareil, s'il y en a un.
   *
   * Sert hors ligne, là où `/api/me` ne peut pas répondre : un appareil déjà
   * appairé garde accès à ses dessins, un appareil inconnu non.
   */
  knownUser: KnownUser | null;
  login: () => void;
  logout: () => Promise<boolean>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('checking');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [knownUser, setKnownUser] = useState<KnownUser | null>(() => getKnownUser());

  const refresh = useCallback(async () => {
    const result = await fetchMe();
    if (result.kind === 'user') {
      setUser(result.user);
      setStatus('authenticated');
      rememberUser(result.user.sub, result.user.name || result.user.email);
      setKnownUser(getKnownUser());
    } else {
      setUser(null);
      setStatus(result.kind === 'anonymous' ? 'anonymous' : 'unavailable');
      // L'appairage n'est PAS effacé ici. Une session expirée ou un IdP
      // momentanément muet ne doit pas priver l'appareil de son accès hors
      // ligne : seule une déconnexion explicite rompt l'appairage.
    }
  }, []);

  // Au démarrage uniquement : le retour d'Authentik est une navigation pleine
  // page, qui remonte l'application et rejoue donc cet effet.
  useEffect(() => { refresh(); }, [refresh]);

  const logout = useCallback(async () => {
    const ok = await apiLogout();
    // Si le serveur n'a pas confirmé, la session vit toujours : afficher
    // « déconnecté » serait un mensonge, et l'utilisateur partirait en croyant
    // avoir fermé sa session.
    if (ok) {
      setUser(null);
      setStatus('anonymous');
      // Déconnexion explicite : l'appareil n'est plus appairé.
      forgetUser();
      setKnownUser(null);
    }
    return ok;
  }, []);

  const value: AuthContextValue = {
    status,
    user,
    knownUser,
    available: status !== 'unavailable' && status !== 'checking',
    login: startLogin,
    logout,
    refresh,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth doit être utilisé à l\'intérieur d\'un <AuthProvider>');
  }
  return context;
}
