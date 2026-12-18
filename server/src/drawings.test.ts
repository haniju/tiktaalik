import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './db.js';
import { createDrawingStore, type DrawingInput } from './drawings.js';

const ALICE = 'sub-alice';
const BOB = 'sub-bob';

function store() {
  return createDrawingStore(openDatabase(':memory:'));
}

function input(id: string, overrides: Partial<DrawingInput> = {}): DrawingInput {
  return {
    id,
    name: 'Sans titre',
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  };
}

describe('cloisonnement par compte', () => {
  test('un compte ne voit pas les dessins d\'un autre', () => {
    const s = store();
    s.upsert(ALICE, input('d1'));
    s.upsert(BOB, input('d2'));

    assert.deepEqual(s.list(ALICE).map(d => d.id), ['d1']);
    assert.deepEqual(s.list(BOB).map(d => d.id), ['d2']);
  });

  test('un identifiant identique chez deux comptes reste deux dessins distincts', () => {
    const s = store();
    s.upsert(ALICE, input('meme-id', { name: 'chez Alice' }));
    s.upsert(BOB, input('meme-id', { name: 'chez Bob' }));

    assert.equal(s.get(ALICE, 'meme-id')?.name, 'chez Alice');
    assert.equal(s.get(BOB, 'meme-id')?.name, 'chez Bob');
  });

  test('on ne lit pas le dessin d\'autrui en devinant son identifiant', () => {
    const s = store();
    s.upsert(ALICE, input('secret'));
    assert.equal(s.get(BOB, 'secret'), null);
  });

  test('on ne supprime pas le dessin d\'autrui', () => {
    const s = store();
    s.upsert(ALICE, input('d1'));

    assert.equal(s.softDelete(BOB, 'd1'), null);
    assert.equal(s.get(ALICE, 'd1')?.deletedAt, null);
  });

  test('les révisions sont propres à chaque compte', () => {
    const s = store();
    s.upsert(ALICE, input('a1'));
    s.upsert(ALICE, input('a2'));
    s.upsert(BOB, input('b1'));

    assert.equal(s.latestRev(ALICE), 2);
    assert.equal(s.latestRev(BOB), 1);
  });
});

describe('upsert', () => {
  test('crée puis rend l\'état précédent à la réécriture', () => {
    const s = store();
    const first = s.upsert(ALICE, input('d1', { name: 'avant' }));
    assert.equal(first.previous, null);

    const second = s.upsert(ALICE, input('d1', { name: 'après', updatedAt: 2_000 }));
    assert.equal(second.previous?.name, 'avant');
    assert.equal(second.meta.name, 'après');
  });

  test('conserve la date de création d\'origine', () => {
    const s = store();
    s.upsert(ALICE, input('d1', { createdAt: 1_000 }));
    const { meta } = s.upsert(ALICE, input('d1', { createdAt: 9_999, updatedAt: 2_000 }));

    assert.equal(meta.createdAt, 1_000);
  });

  test('chaque écriture consomme une révision', () => {
    const s = store();
    assert.equal(s.upsert(ALICE, input('d1')).meta.rev, 1);
    assert.equal(s.upsert(ALICE, input('d1')).meta.rev, 2);
    assert.equal(s.upsert(ALICE, input('d2')).meta.rev, 3);
  });

  test('réécrire un dessin supprimé le ressuscite', () => {
    const s = store();
    s.upsert(ALICE, input('d1'));
    s.softDelete(ALICE, 'd1');

    const { meta } = s.upsert(ALICE, input('d1', { updatedAt: 3_000 }));
    assert.equal(meta.deletedAt, null);
    assert.deepEqual(s.list(ALICE).map(d => d.id), ['d1']);
  });

  test('accepte une métadonnée sans payload — le contenu peut arriver après', () => {
    const s = store();
    const { meta } = s.upsert(ALICE, input('d1'));
    assert.equal(meta.payloadKey, null);
    assert.equal(meta.payloadSize, null);
  });
});

describe('suppression douce', () => {
  test('retire de la liste sans effacer la ligne', () => {
    const s = store();
    s.upsert(ALICE, input('d1'));
    s.softDelete(ALICE, 'd1', 5_000);

    assert.deepEqual(s.list(ALICE), []);
    assert.equal(s.get(ALICE, 'd1')?.deletedAt, 5_000);
  });

  test('reste visible quand on demande les supprimés', () => {
    const s = store();
    s.upsert(ALICE, input('d1'));
    s.softDelete(ALICE, 'd1');

    assert.deepEqual(s.list(ALICE, { includeDeleted: true }).map(d => d.id), ['d1']);
  });

  test('supprimer un dessin inconnu ne crée rien', () => {
    const s = store();
    assert.equal(s.softDelete(ALICE, 'jamais-vu'), null);
    assert.equal(s.latestRev(ALICE), 0);
  });

  // Sinon un client qui réémet une suppression ferait avancer le curseur de
  // synchronisation de tous les autres sans rien leur apprendre.
  test('resupprimer ne consomme pas de révision', () => {
    const s = store();
    s.upsert(ALICE, input('d1'));
    const rev = s.softDelete(ALICE, 'd1')!.rev;

    assert.equal(s.softDelete(ALICE, 'd1')?.rev, rev);
    assert.equal(s.latestRev(ALICE), rev);
  });
});

describe('synchronisation incrémentale', () => {
  test('ne rend que ce qui a changé au-delà de la révision donnée', () => {
    const s = store();
    s.upsert(ALICE, input('d1'));
    const mark = s.latestRev(ALICE);
    s.upsert(ALICE, input('d2'));

    assert.deepEqual(s.list(ALICE, { sinceRev: mark }).map(d => d.id), ['d2']);
  });

  // Le point qui justifie la suppression douce : un terminal hors ligne doit
  // apprendre qu'un dessin a disparu ailleurs.
  test('inclut les suppressions survenues depuis', () => {
    const s = store();
    s.upsert(ALICE, input('d1'));
    const mark = s.latestRev(ALICE);
    s.softDelete(ALICE, 'd1', 7_000);

    const changes = s.list(ALICE, { sinceRev: mark });
    assert.equal(changes.length, 1);
    assert.equal(changes[0].id, 'd1');
    assert.equal(changes[0].deletedAt, 7_000);
  });

  test('rend les changements dans l\'ordre des révisions', () => {
    const s = store();
    s.upsert(ALICE, input('d1'));
    s.upsert(ALICE, input('d2'));
    s.upsert(ALICE, input('d1', { updatedAt: 2_000 }));

    assert.deepEqual(s.list(ALICE, { sinceRev: 0 }).map(d => d.id), ['d2', 'd1']);
  });

  test('rien de neuf depuis la dernière révision connue', () => {
    const s = store();
    s.upsert(ALICE, input('d1'));
    assert.deepEqual(s.list(ALICE, { sinceRev: s.latestRev(ALICE) }), []);
  });

  test('un compte vierge n\'a aucune révision', () => {
    const s = store();
    assert.equal(s.latestRev(ALICE), 0);
    assert.equal(s.countForUser(ALICE), 0);
  });
});
