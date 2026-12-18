import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, migrate, type Db } from './db.js';
import {
  createSessionStore,
  newSessionId,
  SESSION_TTL_MS,
  TOUCH_INTERVAL_MS,
  type SessionData,
  type SessionStore,
} from './sessions.js';

// Base en mémoire : les tests exercent le vrai SQLite, pas une imitation.
let db: Db;
let store: SessionStore;

const T0 = 1_700_000_000_000;

const data = (over: Partial<SessionData> = {}): SessionData => ({
  accessToken: 'at',
  refreshToken: 'rt',
  accessTokenExpiresAt: T0 + 300_000,
  ...over,
});

beforeEach(() => {
  db = openDatabase(':memory:');
  store = createSessionStore(db);
});

describe('newSessionId', () => {
  test('produit 64 caractères hexadécimaux (256 bits)', () => {
    const id = newSessionId();
    assert.match(id, /^[0-9a-f]{64}$/);
  });

  test('ne se répète pas', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 1000; i++) ids.add(newSessionId());
    assert.equal(ids.size, 1000);
  });
});

describe('création et lecture', () => {
  test('relit une session telle qu\'elle a été créée', () => {
    const created = store.create('sub-1', data(), T0);
    const read = store.get(created.id, T0 + 1000);

    assert.ok(read);
    assert.equal(read.userSub, 'sub-1');
    assert.equal(read.data.accessToken, 'at');
    assert.equal(read.data.refreshToken, 'rt');
  });

  test('expire 30 jours après la création', () => {
    const s = store.create('sub-1', data(), T0);
    assert.equal(s.expiresAt, T0 + SESSION_TTL_MS);
  });

  test('retourne null sur un identifiant inconnu', () => {
    assert.equal(store.get(newSessionId(), T0), null);
  });
});

describe('expiration', () => {
  test('refuse une session dont la date est dépassée', () => {
    const s = store.create('sub-1', data(), T0);
    assert.equal(store.get(s.id, T0 + SESSION_TTL_MS + 1), null);
  });

  test('refuse à l\'instant exact de l\'expiration', () => {
    const s = store.create('sub-1', data(), T0);
    assert.equal(store.get(s.id, T0 + SESSION_TTL_MS), null);
  });

  test('supprime la ligne expirée au lieu de la laisser traîner', () => {
    const s = store.create('sub-1', data(), T0);
    store.get(s.id, T0 + SESSION_TTL_MS + 1);

    const row = db.prepare('SELECT COUNT(*) c FROM sessions WHERE id = ?').get(s.id) as { c: number };
    assert.equal(row.c, 0);
  });
});

describe('fenêtre glissante', () => {
  test('prolonge la session après le seuil', () => {
    const s = store.create('sub-1', data(), T0);
    const later = T0 + TOUCH_INTERVAL_MS;
    const read = store.get(s.id, later);

    assert.ok(read);
    assert.equal(read.expiresAt, later + SESSION_TTL_MS);
  });

  test('n\'écrit pas en base avant le seuil', () => {
    const s = store.create('sub-1', data(), T0);
    const read = store.get(s.id, T0 + TOUCH_INTERVAL_MS - 1);

    assert.ok(read);
    assert.equal(read.expiresAt, T0 + SESSION_TTL_MS, 'expiration inchangée');
  });

  test('une session consultée régulièrement ne meurt jamais', () => {
    const s = store.create('sub-1', data(), T0);
    let now = T0;

    // 10 visites espacées de 29 jours : toujours dans la fenêtre, à chaque fois.
    for (let i = 0; i < 10; i++) {
      now += 29 * 24 * 60 * 60 * 1000;
      assert.ok(store.get(s.id, now), `visite ${i + 1}`);
    }
  });

  test('une absence de plus de 30 jours la tue', () => {
    const s = store.create('sub-1', data(), T0);
    assert.equal(store.get(s.id, T0 + 31 * 24 * 60 * 60 * 1000), null);
  });
});

describe('mise à jour et destruction', () => {
  test('update remplace les jetons sans toucher à l\'expiration', () => {
    const s = store.create('sub-1', data(), T0);
    store.update(s.id, data({ accessToken: 'nouveau' }));

    const read = store.get(s.id, T0 + 1000);
    assert.ok(read);
    assert.equal(read.data.accessToken, 'nouveau');
    assert.equal(read.expiresAt, T0 + SESSION_TTL_MS);
  });

  test('destroy rend la session introuvable', () => {
    const s = store.create('sub-1', data(), T0);
    store.destroy(s.id);
    assert.equal(store.get(s.id, T0 + 1000), null);
  });

  test('destroyAllForUser ne touche pas aux autres utilisateurs', () => {
    const a1 = store.create('sub-a', data(), T0);
    const a2 = store.create('sub-a', data(), T0);
    const b1 = store.create('sub-b', data(), T0);

    assert.equal(store.destroyAllForUser('sub-a'), 2);
    assert.equal(store.get(a1.id, T0 + 1), null);
    assert.equal(store.get(a2.id, T0 + 1), null);
    assert.ok(store.get(b1.id, T0 + 1));
  });
});

describe('purgeExpired', () => {
  test('ne supprime que les sessions échues', () => {
    const vieille = store.create('sub-1', data(), T0 - SESSION_TTL_MS - 1);
    const fraiche = store.create('sub-2', data(), T0);

    assert.equal(store.purgeExpired(T0), 1);
    assert.equal(store.get(vieille.id, T0), null);
    assert.ok(store.get(fraiche.id, T0));
  });

  test('ne fait rien sur une base sans session expirée', () => {
    store.create('sub-1', data(), T0);
    assert.equal(store.purgeExpired(T0), 0);
  });
});

describe('migrations', () => {
  // La version attendue n'est pas écrite en dur : elle vaut le nombre de
  // migrations, que `migrate` rend. Sans cela, ajouter une migration ferait
  // échouer ces deux tests sans qu'aucune régression ait eu lieu.
  test('portent la base à la dernière version', () => {
    assert.equal(db.pragma('user_version', { simple: true }), migrate(db));
  });

  test('sont idempotentes : les rejouer n\'échoue pas et ne détruit rien', () => {
    const s = store.create('sub-1', data(), T0);

    // Sans le garde-fou sur `user_version`, ce second appel échouerait sur un
    // « table sessions already exists » — ou pire, recréerait la table vide.
    const version = migrate(db);

    assert.equal(db.pragma('user_version', { simple: true }), version);
    assert.ok(store.get(s.id, T0 + 1000), 'la session survit');
  });
});
