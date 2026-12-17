import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchMe, logout } from './authApi';

/** Fabrique une réponse `fetch` minimale, sans dépendre de l'implémentation de jsdom. */
function respond(status: number, body?: unknown, contentType = 'application/json') {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null) },
    json: async () => {
      if (typeof body === 'string') throw new SyntaxError('Unexpected token');
      return body;
    },
  } as unknown as Response;
}

function stubFetch(impl: () => Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(impl));
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('fetchMe', () => {
  it('rend l\'utilisateur quand le serveur répond une identité', async () => {
    stubFetch(async () => respond(200, { sub: 'abc', email: 'a@b.fr', name: 'A', accountUrl: 'https://idp/' }));
    const result = await fetchMe();
    expect(result).toEqual({
      kind: 'user',
      user: { sub: 'abc', email: 'a@b.fr', name: 'A', accountUrl: 'https://idp/' },
    });
  });

  it('rend `anonymous` sur 401 — session absente ou expirée', async () => {
    stubFetch(async () => respond(401, { error: 'not_authenticated' }));
    expect(await fetchMe()).toEqual({ kind: 'anonymous' });
  });

  // Les trois cas suivants doivent se distinguer de `anonymous` : proposer une
  // connexion qui ne peut pas aboutir est pire que de ne rien proposer.
  it('rend `unavailable` sur 503 — BFF présent, OIDC non configuré', async () => {
    stubFetch(async () => respond(503, { error: 'auth_not_configured' }));
    expect(await fetchMe()).toEqual({ kind: 'unavailable' });
  });

  it('rend `unavailable` quand le réseau échoue', async () => {
    stubFetch(async () => { throw new TypeError('Failed to fetch'); });
    expect(await fetchMe()).toEqual({ kind: 'unavailable' });
  });

  it('rend `unavailable` quand un hébergement statique renvoie l\'index HTML en 200', async () => {
    stubFetch(async () => respond(200, '<!DOCTYPE html>', 'text/html; charset=utf-8'));
    expect(await fetchMe()).toEqual({ kind: 'unavailable' });
  });

  it('rend `unavailable` sur un JSON sans `sub` plutôt que de fabriquer un utilisateur', async () => {
    stubFetch(async () => respond(200, { email: 'a@b.fr' }));
    expect(await fetchMe()).toEqual({ kind: 'unavailable' });
  });
});

describe('logout', () => {
  it('confirme sur 204', async () => {
    stubFetch(async () => respond(204));
    expect(await logout()).toBe(true);
  });

  // Sans cette distinction, l'interface afficherait « déconnecté » alors que la
  // session vit toujours côté serveur.
  it('ne confirme pas quand le réseau échoue', async () => {
    stubFetch(async () => { throw new TypeError('Failed to fetch'); });
    expect(await logout()).toBe(false);
  });

  it('ne confirme pas sur une réponse d\'erreur', async () => {
    stubFetch(async () => respond(500, { error: 'boom' }));
    expect(await logout()).toBe(false);
  });
});
