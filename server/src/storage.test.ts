import test, { describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createObjectStore, payloadKey, ownsKey, type ObjectStore } from './storage.js';

const OPTIONS = {
  endpoint: 'http://garage-garage-1:3900',
  region: 'garage',
  bucket: 'tiktaalik',
  accessKeyId: 'GKtest',
  secretAccessKey: 'secret-de-test',
};

/** Requêtes vues par le faux `fetch`, pour les inspecter après coup. */
let seen: Request[] = [];
let reply: (request: Request) => Response;
const realFetch = globalThis.fetch;

beforeEach(() => {
  seen = [];
  reply = () => new Response('', { status: 200 });
  // aws4fetch signe puis appelle le `fetch` global : c'est le seul point
  // d'injection disponible, la bibliothèque n'en offrant pas.
  globalThis.fetch = (async (input: Request) => {
    seen.push(input);
    return reply(input);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

function store(): ObjectStore {
  return createObjectStore(OPTIONS);
}

describe('clés de contenu', () => {
  test('le compte propriétaire préfixe la clé', () => {
    const key = payloadKey('sub-alice', 'd1', 'tok');
    assert.equal(key, 'drawings/sub-alice/d1/tok.json');
    assert.ok(ownsKey('sub-alice', key));
  });

  test('une clé d\'autrui est rejetée', () => {
    assert.equal(ownsKey('sub-bob', payloadKey('sub-alice', 'd1', 'tok')), false);
  });

  // Le point sensible : sans échappement, un identifiant forgé sortirait du
  // préfixe de son propriétaire et le cloisonnement tomberait.
  test('un segment contenant des séparateurs ne sort pas du préfixe', () => {
    const key = payloadKey('sub-alice', '../../sub-bob/d1', 'tok');
    assert.ok(!key.includes('../'));
    assert.ok(key.startsWith('drawings/sub-alice/'));
    assert.equal(ownsKey('sub-bob', key), false);
  });

  // Un `sub` est opaque : Authentik pourrait en émettre un contenant une barre
  // oblique sans violer la spécification.
  test('un sub contenant une barre oblique reste un seul segment', () => {
    const key = payloadKey('a/b', 'd1', 'tok');
    assert.ok(ownsKey('a/b', key));
    assert.equal(ownsKey('a', key), false);
  });
});

describe('adressage', () => {
  test('path-style : le bucket est dans le chemin, pas dans le nom d\'hôte', async () => {
    await store().put('drawings/sub/d1/tok.json', Buffer.from('{}'));

    const url = new URL(seen[0].url);
    assert.equal(url.host, 'garage-garage-1:3900');
    assert.equal(url.pathname, '/tiktaalik/drawings/sub/d1/tok.json');
  });

  test('la requête est signée', async () => {
    await store().put('k', Buffer.from('{}'));

    const auth = seen[0].headers.get('authorization') ?? '';
    assert.ok(auth.startsWith('AWS4-HMAC-SHA256'), `en-tête inattendu : ${auth}`);
    // Portée de signature : mal devinée, elle rendrait un 403 indiscernable
    // d'une mauvaise clé.
    assert.ok(auth.includes('/garage/s3/aws4_request'), auth);
  });

  test('une barre oblique finale sur l\'endpoint ne double pas le séparateur', async () => {
    await createObjectStore({ ...OPTIONS, endpoint: 'http://garage-garage-1:3900/' })
      .put('k', Buffer.from('{}'));

    assert.ok(!seen[0].url.includes('3900//'));
  });
});

describe('lecture', () => {
  test('rend le contenu et sa taille', async () => {
    reply = () => new Response('{"a":1}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

    const object = await store().get('k');
    assert.equal(object?.body.toString(), '{"a":1}');
    assert.equal(object?.size, 7);
    assert.equal(object?.contentType, 'application/json');
  });

  // Absent n'est pas une panne : un contenu peut être purgé alors que la
  // métadonnée survit, et l'appelant doit pouvoir le distinguer d'une erreur.
  test('un contenu absent rend null plutôt que de lever', async () => {
    reply = () => new Response('', { status: 404 });
    assert.equal(await store().get('k'), null);
  });

  test('une vraie erreur lève, en nommant la cause rendue par S3', async () => {
    reply = () => new Response('<Error><Code>SignatureDoesNotMatch</Code></Error>', { status: 403 });

    await assert.rejects(store().get('k'), (e: Error) => {
      assert.match(e.message, /403/);
      assert.match(e.message, /SignatureDoesNotMatch/);
      return true;
    });
  });
});

describe('suppression', () => {
  // Une reprise de ménage ne doit pas échouer sur ce qu'elle a déjà fait.
  test('supprimer est idempotent : une clé absente n\'est pas une erreur', async () => {
    reply = () => new Response('', { status: 404 });
    await store().delete('k');
  });

  test('une erreur de permission, elle, remonte', async () => {
    reply = () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 });
    await assert.rejects(store().delete('k'), /AccessDenied/);
  });
});

describe('existence', () => {
  test('rend la taille sans rapatrier le contenu', async () => {
    reply = () => new Response('', { status: 200, headers: { 'content-length': '4242' } });

    assert.deepEqual(await store().head('k'), { size: 4242 });
    assert.equal(seen[0].method, 'HEAD');
  });

  test('rend null sur une clé absente', async () => {
    reply = () => new Response('', { status: 404 });
    assert.equal(await store().head('k'), null);
  });
});
