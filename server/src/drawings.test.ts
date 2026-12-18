import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './db.js';
import { createDrawingStore, type DrawingInput, type DrawingStore } from './drawings.js';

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

/**
 * Réécriture par un terminal **à jour** : il annonce la révision qu'il détient.
 * Sans cette annonce, le magasin signale un conflit — c'est tout l'objet du
 * contrôle, et la raison pour laquelle aucun test ne peut réécrire naïvement.
 */
function rewrite(
  s: DrawingStore,
  sub: string,
  id: string,
  overrides: Partial<DrawingInput> = {},
) {
  return s.upsert(sub, input(id, { baseRev: s.get(sub, id)?.rev, ...overrides }));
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

    const second = rewrite(s, ALICE, 'd1', { name: 'après', updatedAt: 2_000 });
    assert.equal(second.status, 'updated');
    assert.equal(second.previous?.name, 'avant');
    assert.equal(second.meta.name, 'après');
  });

  test('conserve la date de création d\'origine', () => {
    const s = store();
    s.upsert(ALICE, input('d1', { createdAt: 1_000 }));
    const { meta } = rewrite(s, ALICE, 'd1', { createdAt: 9_999, updatedAt: 2_000 });

    assert.equal(meta.createdAt, 1_000);
  });

  test('chaque écriture consomme une révision', () => {
    const s = store();
    assert.equal(s.upsert(ALICE, input('d1')).meta.rev, 1);
    assert.equal(rewrite(s, ALICE, 'd1').meta.rev, 2);
    assert.equal(s.upsert(ALICE, input('d2')).meta.rev, 3);
  });

  test('réécrire un dessin supprimé le ressuscite', () => {
    const s = store();
    s.upsert(ALICE, input('d1'));
    s.softDelete(ALICE, 'd1');

    const { meta } = rewrite(s, ALICE, 'd1', { updatedAt: 3_000 });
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

describe('détection de conflit', () => {
  test('une écriture appuyée sur une révision dépassée est refusée', () => {
    const s = store();
    s.upsert(ALICE, input('d1', { name: 'origine' }));
    const vue = s.get(ALICE, 'd1')!.rev; // ce que le téléphone a emporté hors ligne

    rewrite(s, ALICE, 'd1', { name: 'depuis la tablette' }); // la tablette publie

    const result = s.upsert(ALICE, input('d1', { name: 'depuis le téléphone', baseRev: vue }));
    assert.equal(result.status, 'conflict');
    assert.equal(s.get(ALICE, 'd1')?.name, 'depuis la tablette');
  });

  // Sans quoi le client n'aurait pas de quoi fusionner : il doit savoir sur quoi
  // il est tombé, et à quelle révision se rattacher ensuite.
  test('le refus rend l\'état serveur courant', () => {
    const s = store();
    s.upsert(ALICE, input('d1', { name: 'origine' }));
    rewrite(s, ALICE, 'd1', { name: 'à jour' });
    const courant = s.get(ALICE, 'd1')!;

    const result = s.upsert(ALICE, input('d1', { name: 'périmé', baseRev: 1 }));
    assert.deepEqual(result.meta, courant);
    assert.deepEqual(result.previous, courant);
  });

  test('un refus ne consomme pas de révision', () => {
    const s = store();
    s.upsert(ALICE, input('d1'));
    const avant = s.latestRev(ALICE);

    s.upsert(ALICE, input('d1', { baseRev: 0 }));
    assert.equal(s.latestRev(ALICE), avant);
  });

  // Un terminal qui croit créer alors que le serveur détient déjà le dessin a,
  // de fait, divergé — même si les deux contenus se révèlent identiques.
  test('réécrire sans annoncer de révision est un conflit', () => {
    const s = store();
    s.upsert(ALICE, input('d1'));

    assert.equal(s.upsert(ALICE, input('d1')).status, 'conflict');
  });

  test('une création n\'est jamais en conflit', () => {
    const s = store();
    assert.equal(s.upsert(ALICE, input('neuf')).status, 'created');
    assert.equal(s.upsert(ALICE, input('autre', { baseRev: 3 })).status, 'created');
  });

  // Le conflit est propre à un compte : la révision d'Alice ne régit pas Bob.
  test('la révision d\'un compte ne bloque pas l\'autre', () => {
    const s = store();
    s.upsert(ALICE, input('meme-id'));
    rewrite(s, ALICE, 'meme-id');

    assert.equal(s.upsert(BOB, input('meme-id')).status, 'created');
  });

  // C'est ainsi qu'un terminal resté hors ligne apprend la suppression plutôt
  // que de la piétiner.
  test('écrire sur un dessin supprimé ailleurs est un conflit', () => {
    const s = store();
    s.upsert(ALICE, input('d1'));
    const vue = s.get(ALICE, 'd1')!.rev;
    s.softDelete(ALICE, 'd1', 7_000);

    const result = s.upsert(ALICE, input('d1', { baseRev: vue }));
    assert.equal(result.status, 'conflict');
    assert.equal(result.meta.deletedAt, 7_000);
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
    rewrite(s, ALICE, 'd1', { updatedAt: 2_000 });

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
