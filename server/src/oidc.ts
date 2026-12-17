import * as client from 'openid-client';
import { config } from './config.js';
import type { SessionData } from './sessions.js';

/**
 * Découverte paresseuse de la configuration de l'IdP.
 *
 * Volontairement pas au démarrage : le BFF ne doit pas dépendre de la
 * disponibilité d'Authentik pour servir le front. Si l'IdP est éteint, seules
 * les routes d'authentification échouent — l'application reste accessible.
 */
let discovered: Promise<client.Configuration> | null = null;

export function getOidcConfig(): Promise<client.Configuration> {
  if (!discovered) {
    discovered = client
      .discovery(new URL(config.oidc.issuer), config.oidc.clientId, config.oidc.clientSecret)
      // Un échec ne doit PAS être mémorisé : sinon une indisponibilité
      // passagère d'Authentik condamnerait l'authentification jusqu'au
      // prochain redémarrage du conteneur.
      .catch((err: unknown) => {
        discovered = null;
        throw err;
      });
  }
  return discovered;
}

export interface PendingLogin {
  /** `code_verifier` PKCE, à ne jamais exposer au navigateur en clair. */
  verifier: string;
  state: string;
}

/** Prépare une tentative de connexion : URL d'autorisation + secrets à conserver. */
export async function startLogin(): Promise<{ url: URL; pending: PendingLogin }> {
  const oidc = await getOidcConfig();

  const verifier = client.randomPKCECodeVerifier();
  const challenge = await client.calculatePKCECodeChallenge(verifier);
  const state = client.randomState();

  const url = client.buildAuthorizationUrl(oidc, {
    redirect_uri: config.oidc.redirectUri,
    scope: config.oidc.scopes,
    code_challenge: challenge,
    // S256 explicitement : Authentik annonce aussi `plain`, qui n'offre
    // aucune protection réelle — le vérifieur y circule en clair.
    code_challenge_method: 'S256',
    state,
  });

  return { url, pending: { verifier, state } };
}

export interface CompletedLogin {
  sub: string;
  data: SessionData;
}

/**
 * Termine la connexion : valide la réponse et échange le code contre des jetons.
 *
 * `currentUrl` doit porter la query string reçue. Elle est reconstruite à
 * partir de `OIDC_REDIRECT_URI` plutôt que des en-têtes de la requête : ceux-ci
 * sont contrôlés par le client, et la redirect URI doit correspondre au
 * caractère près à ce qui a été déclaré côté Authentik.
 */
export async function completeLogin(search: string, pending: PendingLogin): Promise<CompletedLogin> {
  const oidc = await getOidcConfig();

  const currentUrl = new URL(config.oidc.redirectUri);
  currentUrl.search = search;

  const tokens = await client.authorizationCodeGrant(oidc, currentUrl, {
    pkceCodeVerifier: pending.verifier,
    expectedState: pending.state,
    idTokenExpected: true,
  });

  const claims = tokens.claims();
  if (!claims?.sub) {
    throw new Error("Réponse de l'IdP sans identifiant d'utilisateur (claim `sub`).");
  }

  return {
    sub: claims.sub,
    data: toSessionData(tokens),
  };
}

/** Renouvelle l'access token à partir du refresh token. */
export async function refreshTokens(refreshToken: string): Promise<SessionData> {
  const oidc = await getOidcConfig();
  const tokens = await client.refreshTokenGrant(oidc, refreshToken);
  const data = toSessionData(tokens);

  // Authentik peut ne pas renvoyer de refresh token quand il le juge encore
  // valide : conserver l'ancien plutôt que de perdre la session.
  if (!data.refreshToken) data.refreshToken = refreshToken;

  return data;
}

type TokenResponse = Awaited<ReturnType<typeof client.refreshTokenGrant>>;

function toSessionData(tokens: TokenResponse): SessionData {
  const claims = tokens.claims();
  const expiresIn = tokens.expiresIn();

  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    // `expires_in` est une durée relative ; on la fige en date absolue, seule
    // forme exploitable après un stockage en base.
    accessTokenExpiresAt: Date.now() + (expiresIn !== undefined ? expiresIn * 1000 : 0),
    email: typeof claims?.email === 'string' ? claims.email : undefined,
    name: typeof claims?.name === 'string' ? claims.name : undefined,
  };
}

/**
 * Marge avant expiration réelle.
 *
 * Un jeton valable encore deux secondes expirerait pendant l'appel qu'on allait
 * en faire. On le renouvelle avant qu'il ne pose problème.
 */
export const REFRESH_MARGIN_MS = 30_000;

export function needsRefresh(data: SessionData, now: number = Date.now()): boolean {
  return data.accessTokenExpiresAt - now <= REFRESH_MARGIN_MS;
}
