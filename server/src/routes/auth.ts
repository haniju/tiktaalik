import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config, isAuthConfigured } from '../config.js';
import { startLogin, completeLogin, refreshTokens, needsRefresh, type PendingLogin } from '../oidc.js';
import type { Session } from '../sessions.js';

/** Cookie de session : identifiant opaque, rien d'autre. */
const SESSION_COOKIE = 'tk_sid';
/** Cookie éphémère portant les secrets d'une tentative de connexion en cours. */
const PENDING_COOKIE = 'tk_oidc';

const SESSION_MAX_AGE_S = 30 * 24 * 60 * 60;
/** Une connexion non terminée en 10 minutes est abandonnée. */
const PENDING_MAX_AGE_S = 10 * 60;

const COOKIE_BASE = {
  httpOnly: true,
  // `lax` et non `strict` : au retour d'Authentik, le navigateur suit une
  // redirection depuis un autre site. En `strict`, le cookie ne serait pas
  // envoyé et la session paraîtrait perdue aussitôt créée.
  sameSite: 'lax' as const,
  secure: config.cookieSecure,
  path: '/',
  signed: true,
} as const;

export async function authRoutes(app: FastifyInstance): Promise<void> {
  if (!isAuthConfigured) {
    app.log.warn(
      'OIDC non configuré (OIDC_ISSUER / CLIENT_ID / CLIENT_SECRET / REDIRECT_URI) — routes /auth désactivées',
    );
  }

  /** Refuse proprement quand l'authentification n'est pas configurée. */
  const guard = (reply: FastifyReply): boolean => {
    if (isAuthConfigured) return false;
    reply.code(503).send({ error: 'auth_not_configured' });
    return true;
  };

  app.get('/auth/login', async (request, reply) => {
    if (guard(reply)) return;

    try {
      const { url, pending } = await startLogin();

      reply.setCookie(PENDING_COOKIE, JSON.stringify(pending), {
        ...COOKIE_BASE,
        maxAge: PENDING_MAX_AGE_S,
      });

      return reply.redirect(url.href, 302);
    } catch (err) {
      request.log.error({ err }, "échec de la découverte OIDC — l'IdP est-il joignable ?");
      return reply.code(502).send({ error: 'idp_unreachable' });
    }
  });

  app.get('/auth/callback', async (request, reply) => {
    if (guard(reply)) return;

    const raw = request.cookies[PENDING_COOKIE];
    // Le cookie est consommé quoi qu'il arrive : une tentative de connexion ne
    // se rejoue pas, et un `code_verifier` qui traîne est un secret de trop.
    reply.clearCookie(PENDING_COOKIE, { path: '/' });

    if (!raw) {
      return reply.code(400).send({ error: 'login_expired' });
    }

    const unsigned = reply.unsignCookie(raw);
    if (!unsigned.valid || unsigned.value === null) {
      request.log.warn('cookie de connexion invalide ou falsifié');
      return reply.code(400).send({ error: 'login_invalid' });
    }

    let pending: PendingLogin;
    try {
      pending = JSON.parse(unsigned.value) as PendingLogin;
    } catch {
      return reply.code(400).send({ error: 'login_invalid' });
    }

    try {
      const search = request.url.includes('?') ? request.url.slice(request.url.indexOf('?')) : '';
      const { sub, data } = await completeLogin(search, pending);
      const session = app.sessions.create(sub, data);

      reply.setCookie(SESSION_COOKIE, session.id, {
        ...COOKIE_BASE,
        maxAge: SESSION_MAX_AGE_S,
      });

      // Retour à l'application, pas de corps JSON : c'est une navigation.
      return reply.redirect('/', 302);
    } catch (err) {
      request.log.error({ err }, "échec de l'échange du code d'autorisation");
      return reply.code(400).send({ error: 'login_failed' });
    }
  });

  app.post('/auth/logout', async (request, reply) => {
    const session = readSession(app, request);
    if (session) app.sessions.destroy(session.id);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return reply.code(204).send();
  });

  app.get('/api/me', async (request, reply) => {
    const session = readSession(app, request);
    if (!session) return reply.code(401).send({ error: 'not_authenticated' });

    const fresh = await ensureFreshTokens(app, session, request);
    if (!fresh) {
      // Refresh token refusé : la session ne vaut plus rien.
      app.sessions.destroy(session.id);
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return reply.code(401).send({ error: 'session_expired' });
    }

    return reply.send({
      sub: session.userSub,
      email: fresh.email ?? null,
      name: fresh.name ?? null,
      // Le front ne connaît pas l'issuer — c'est une variable serveur. Sans ce
      // champ il devrait coder en dur l'URL d'Authentik dans le bundle.
      accountUrl: config.oidc.accountUrl || null,
    });
  });
}

/** Lit et valide le cookie de session. Null si absent, falsifié ou expiré. */
export function readSession(app: FastifyInstance, request: FastifyRequest): Session | null {
  const raw = request.cookies[SESSION_COOKIE];
  if (!raw) return null;

  const unsigned = request.unsignCookie(raw);
  if (!unsigned.valid || unsigned.value === null) return null;

  return app.sessions.get(unsigned.value);
}

/**
 * Renouvelle l'access token si nécessaire — « refresh paresseux ».
 *
 * Déclenché par l'usage plutôt que par une minuterie : rien ne sert de
 * maintenir vivants les jetons d'un utilisateur absent, et une tâche de fond
 * multiplierait les appels à l'IdP sans bénéfice.
 */
async function ensureFreshTokens(
  app: FastifyInstance,
  session: Session,
  request: FastifyRequest,
): Promise<Session['data'] | null> {
  if (!needsRefresh(session.data)) return session.data;
  if (!session.data.refreshToken) return null;

  try {
    const data = await refreshTokens(session.data.refreshToken);
    app.sessions.update(session.id, data);
    return data;
  } catch (err) {
    request.log.warn({ err }, 'refresh token refusé par l\'IdP');
    return null;
  }
}
