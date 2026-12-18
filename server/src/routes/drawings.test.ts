import test, { describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';

// ⚠️ Avant tout import de `config.js`, qui lit l'environnement au chargement du
// module. D'où les imports dynamiques plus bas : un `import` statique serait
// hissé au-dessus de ces affectations et les rendrait sans effet.
process.env.DATABASE_PATH = ':memory:';
process.env.SESSION_SECRET = 'secret-de-test-pour-signer-les-cookies';
process.env.S3_ENDPOINT = 'http://garage-de-test:3900';
process.env.S3_BUCKET = 'tiktaalik-test';
process.env.S3_ACCESS_KEY_ID = 'GKtest';
process.env.S3_SECRET_ACCESS_KEY = 'secret-de-test';
process.env.STATIC_DIR = '/dev/null/absent'; // pas de front à servir ici

const { buildApp } = await import('../app.js');

const ALICE = 'sub-alice';
const BOB = 'sub-bob';

/** Garage simulé : un dictionnaire clé → octets, et les requêtes vues. */
let bucket: Map<string, Buffer>;
let s3Calls: Array<{ method: string; key: string }>;
/** Posé par un test pour faire échouer Garage à volonté. */
let s3Failure: number | null;
const realFetch = globalThis.fetch;

let app: FastifyInstance;

beforeEach(async () => {
  bucket = new Map();
  s3Calls = [];
  s3Failure = null;

  globalThis.fetch = (async (request: Request) => {
    const key = decodeURIComponent(new URL(request.url).pathname.split('/').slice(2).join('/'));
    s3Calls.push({ method: request.method, key });
    if (s3Failure !== null) return new Response('<Error><Code>Boom</Code></Error>', { status: s3Failure });

    switch (request.method) {
      case 'PUT':
        bucket.set(key, Buffer.from(await request.arrayBuffer()));
        return new Response('', { status: 200 });
      case 'GET': {
        const body = bucket.get(key);
        return body
          ? new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })
          : new Response('', { status: 404 });
      }
      case 'HEAD': {
        const body = bucket.get(key);
        return body
          ? new Response('', { status: 200, headers: { 'content-length': String(body.byteLength) } })
          : new Response('', { status: 404 });
      }
      case 'DELETE':
        bucket.delete(key);
        // `null` et non `''` : une réponse 204 sans corps est la seule que la
        // spécification autorise, et `undici` refuse l'autre.
        return new Response(null, { status: 204 });
      default:
        return new Response('', { status: 405 });
    }
  }) as typeof fetch;

  app = await buildApp();
  await app.ready();
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  await app.close();
});

/** Cookie de session signé, comme le navigateur le renverrait après connexion. */
function cookieFor(userSub: string): string {
  const session = app.sessions.create(userSub, {
    accessToken: 'at',
    accessTokenExpiresAt: Date.now() + 3_600_000,
  });
  return `tk_sid=${app.signCookie(session.id)}`;
}

function body(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Paysage',
    createdAt: 1_000,
    updatedAt: 1_000,
    payload: { layers: [{ id: 'L1', tool: 'pen' }] },
    ...overrides,
  };
}

async function put(cookie: string, id: string, overrides: Record<string, unknown> = {}) {
  return app.inject({
    method: 'PUT',
    url: `/api/drawings/${id}`,
    headers: { cookie },
    payload: body(overrides),
  });
}

/** Envoi par un terminal à jour : il annonce la révision qu'il détient. */
async function putCurrent(
  cookie: string,
  userSub: string,
  id: string,
  overrides: Record<string, unknown> = {},
) {
  return put(cookie, id, { baseRev: app.drawings.get(userSub, id)?.rev, ...overrides });
}

describe('authentification', () => {
  test('sans session, tout est refusé', async () => {
    for (const [method, url] of [
      ['GET', '/api/drawings'],
      ['GET', '/api/drawings/d1/payload'],
      ['PUT', '/api/drawings/d1'],
      ['DELETE', '/api/drawings/d1'],
    ] as const) {
      const res = await app.inject({ method, url, payload: method === 'PUT' ? body() : undefined });
      assert.equal(res.statusCode, 401, `${method} ${url}`);
    }
  });

  test('un cookie falsifié ne vaut pas une session', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/drawings',
      headers: { cookie: 'tk_sid=identifiant-inventé.signature-bidon' },
    });
    assert.equal(res.statusCode, 401);
  });
});

describe('cloisonnement', () => {
  // L'invariant qui compte : le sub vient de la session, jamais de l'URL.
  test('le dessin d\'Alice est introuvable pour Bob, même en devinant l\'identifiant', async () => {
    await put(cookieFor(ALICE), 'secret');

    const bob = cookieFor(BOB);
    assert.equal((await app.inject({ method: 'GET', url: '/api/drawings/secret/payload', headers: { cookie: bob } })).statusCode, 404);
    assert.equal((await app.inject({ method: 'DELETE', url: '/api/drawings/secret', headers: { cookie: bob } })).statusCode, 404);
    assert.deepEqual(JSON.parse((await app.inject({ url: '/api/drawings', headers: { cookie: bob } })).body).drawings, []);
  });

  test('un même identifiant chez deux comptes reste deux dessins', async () => {
    await put(cookieFor(ALICE), 'meme-id', { name: 'chez Alice' });
    await put(cookieFor(BOB), 'meme-id', { name: 'chez Bob' });

    const chezBob = await app.inject({ url: '/api/drawings', headers: { cookie: cookieFor(BOB) } });
    assert.equal(JSON.parse(chezBob.body).drawings[0].name, 'chez Bob');
  });
});

describe('envoi', () => {
  test('crée le dessin et range son contenu', async () => {
    const res = await put(cookieFor(ALICE), 'd1');

    assert.equal(res.statusCode, 201);
    const { status, drawing } = JSON.parse(res.body);
    assert.equal(status, 'created');
    assert.equal(drawing.rev, 1);
    assert.equal(bucket.size, 1);
  });

  // La clé est un détail d'implémentation : l'exposer inviterait un client à la
  // forger, et c'est précisément ce que `ownsKey` existe pour empêcher.
  test('la clé de stockage ne sort jamais', async () => {
    const res = await put(cookieFor(ALICE), 'd1');
    assert.equal(JSON.parse(res.body).drawing.payloadKey, undefined);
    assert.ok(!res.body.includes('drawings/'));
  });

  test('la clé est préfixée par le propriétaire', async () => {
    await put(cookieFor(ALICE), 'd1');
    assert.ok([...bucket.keys()][0].startsWith(`drawings/${ALICE}/d1/`));
  });

  test('le contenu relu est identique au contenu envoyé', async () => {
    const alice = cookieFor(ALICE);
    await put(alice, 'd1');

    const res = await app.inject({ url: '/api/drawings/d1/payload', headers: { cookie: alice } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(JSON.parse(res.body), body().payload);
  });

  test('une réécriture remplace le contenu et libère l\'ancien', async () => {
    const alice = cookieFor(ALICE);
    await put(alice, 'd1');
    const premiere = [...bucket.keys()][0];

    await putCurrent(alice, ALICE, 'd1', { name: 'retouché', updatedAt: 2_000 });

    assert.equal(bucket.size, 1, 'l\'ancien contenu aurait dû être libéré');
    assert.ok(!bucket.has(premiere));
  });
});

describe('conflit', () => {
  test('une écriture appuyée sur une révision dépassée est refusée', async () => {
    const alice = cookieFor(ALICE);
    await put(alice, 'd1', { name: 'origine' });
    const vue = app.drawings.get(ALICE, 'd1')!.rev;
    await putCurrent(alice, ALICE, 'd1', { name: 'depuis la tablette' });

    const res = await put(alice, 'd1', { name: 'depuis le téléphone', baseRev: vue });

    assert.equal(res.statusCode, 409);
    const { error, drawing } = JSON.parse(res.body);
    assert.equal(error, 'conflict');
    // Le client a besoin de l'état courant pour fusionner, et de sa révision
    // pour s'y rattacher ensuite.
    assert.equal(drawing.name, 'depuis la tablette');
    assert.equal(drawing.rev, 2);
  });

  // Le point qui justifie le pré-contrôle : un refus ne doit rien laisser
  // derrière lui dans Garage.
  test('un refus ne téléverse aucun contenu', async () => {
    const alice = cookieFor(ALICE);
    await put(alice, 'd1');
    const avant = bucket.size;
    s3Calls = [];

    await put(alice, 'd1', { baseRev: 0 });

    assert.equal(bucket.size, avant);
    assert.deepEqual(s3Calls, [], 'Garage n\'aurait pas dû être sollicité');
  });

  test('réécrire sans annoncer de révision est refusé', async () => {
    const alice = cookieFor(ALICE);
    await put(alice, 'd1');
    assert.equal((await put(alice, 'd1')).statusCode, 409);
  });
});

describe('suppression', () => {
  test('retire le dessin de la liste', async () => {
    const alice = cookieFor(ALICE);
    await put(alice, 'd1');

    const res = await app.inject({ method: 'DELETE', url: '/api/drawings/d1', headers: { cookie: alice } });
    assert.equal(res.statusCode, 200);
    assert.ok(JSON.parse(res.body).drawing.deletedAt > 0);

    const liste = await app.inject({ url: '/api/drawings', headers: { cookie: alice } });
    assert.deepEqual(JSON.parse(liste.body).drawings, []);
  });

  // La suppression doit pouvoir s'annuler, et le contenu ne peut être libéré
  // qu'une fois tous les terminaux au courant.
  test('le contenu survit à la suppression douce', async () => {
    const alice = cookieFor(ALICE);
    await put(alice, 'd1');
    await app.inject({ method: 'DELETE', url: '/api/drawings/d1', headers: { cookie: alice } });

    assert.equal(bucket.size, 1);
  });

  test('supprimer un dessin inconnu rend 404', async () => {
    const res = await app.inject({ method: 'DELETE', url: '/api/drawings/jamais-vu', headers: { cookie: cookieFor(ALICE) } });
    assert.equal(res.statusCode, 404);
  });
});

describe('synchronisation incrémentale', () => {
  test('ne rend que ce qui a changé au-delà du curseur', async () => {
    const alice = cookieFor(ALICE);
    await put(alice, 'd1');
    const { latestRev } = JSON.parse((await app.inject({ url: '/api/drawings', headers: { cookie: alice } })).body);
    await put(alice, 'd2');

    const res = await app.inject({ url: `/api/drawings?since=${latestRev}`, headers: { cookie: alice } });
    assert.deepEqual(JSON.parse(res.body).drawings.map((d: { id: string }) => d.id), ['d2']);
  });

  // Sans quoi un terminal hors ligne ne saurait jamais qu'un dessin a disparu.
  test('les suppressions sont incluses dans les changements', async () => {
    const alice = cookieFor(ALICE);
    await put(alice, 'd1');
    const { latestRev } = JSON.parse((await app.inject({ url: '/api/drawings', headers: { cookie: alice } })).body);
    await app.inject({ method: 'DELETE', url: '/api/drawings/d1', headers: { cookie: alice } });

    const res = await app.inject({ url: `/api/drawings?since=${latestRev}`, headers: { cookie: alice } });
    const [d] = JSON.parse(res.body).drawings;
    assert.equal(d.id, 'd1');
    assert.ok(d.deletedAt > 0);
  });

  test('un curseur illisible est refusé plutôt que deviné', async () => {
    const alice = cookieFor(ALICE);
    for (const since of ['abc', '-1', '1.5']) {
      const res = await app.inject({ url: `/api/drawings?since=${since}`, headers: { cookie: alice } });
      assert.equal(res.statusCode, 400, `since=${since}`);
    }
  });
});

describe('validation du corps', () => {
  const cas: Array<[string, Record<string, unknown>]> = [
    ['invalid_name', { name: 42 }],
    ['invalid_updatedAt', { updatedAt: '1000' }],
    ['invalid_createdAt', { createdAt: null }],
    ['invalid_baseRev', { baseRev: -1 }],
    ['missing_payload', { payload: undefined }],
    ['invalid_thumbnail', { thumbnail: 7 }],
    ['id_mismatch', { id: 'un-autre' }],
  ];

  for (const [attendu, overrides] of cas) {
    test(`${attendu} est refusé`, async () => {
      const res = await put(cookieFor(ALICE), 'd1', overrides);
      assert.equal(res.statusCode, 400);
      assert.equal(JSON.parse(res.body).error, attendu);
    });
  }

  // Coercer transformerait un bug du client en données fausses, visibles bien
  // plus tard dans l'ordre de la galerie.
  test('un corps invalide n\'écrit rien', async () => {
    await put(cookieFor(ALICE), 'd1', { updatedAt: '1000' });
    assert.equal(app.drawings.get(ALICE, 'd1'), null);
    assert.equal(bucket.size, 0);
  });

  test('une vignette trop lourde est refusée', async () => {
    const res = await put(cookieFor(ALICE), 'd1', { thumbnail: 'x'.repeat(300 * 1024) });
    assert.equal(JSON.parse(res.body).error, 'thumbnail_too_large');
  });
});

describe('panne de Garage', () => {
  // Le cas qui ne doit pas se traduire par « ce dessin n'existe pas » : le
  // client le supprimerait localement.
  test('contenu manquant pour une métadonnée existante : 502, pas 404', async () => {
    const alice = cookieFor(ALICE);
    await put(alice, 'd1');
    bucket.clear();

    const res = await app.inject({ url: '/api/drawings/d1/payload', headers: { cookie: alice } });
    assert.equal(res.statusCode, 502);
    assert.equal(JSON.parse(res.body).error, 'payload_missing');
  });

  test('un échec de téléversement n\'écrit pas de métadonnée', async () => {
    s3Failure = 403;
    const res = await put(cookieFor(ALICE), 'd1');

    assert.equal(res.statusCode, 500);
    assert.equal(app.drawings.get(ALICE, 'd1'), null);
  });
});
