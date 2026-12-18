import { describe, it, expect } from 'vitest';
import { mergeDrawings, fingerprint, fingerprintAll } from './mergeDrawings';
import type { Drawing, DrawLayer, Stroke } from '../types';

function stroke(id: string, points: number[] = [0, 0, 1, 1]): Stroke {
  return { id, tool: 'pen', color: '#000', width: 2, points, opacity: 1 };
}

function drawing(layers: DrawLayer[], overrides: Partial<Drawing> = {}): Drawing {
  return {
    id: 'd1',
    name: 'Paysage',
    layers,
    background: '#fff',
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  };
}

describe('empreintes', () => {
  it('une couche inchangée garde son empreinte', () => {
    expect(fingerprint(stroke('L1'))).toBe(fingerprint(stroke('L1')));
  });

  it('un point déplacé change l\'empreinte', () => {
    expect(fingerprint(stroke('L1', [0, 0]))).not.toBe(fingerprint(stroke('L1', [0, 1])));
  });

  // Sans tri des clés, deux couches identiques construites par des chemins de
  // code différents produiraient un conflit fantôme.
  it('l\'ordre des propriétés n\'a aucune influence', () => {
    const a = { id: 'L1', tool: 'pen', color: '#000', width: 2, points: [0, 0], opacity: 1 } as Stroke;
    const b = { opacity: 1, points: [0, 0], width: 2, color: '#000', tool: 'pen', id: 'L1' } as Stroke;
    expect(fingerprint(a)).toBe(fingerprint(b));
  });
});

describe('fusion sans recouvrement', () => {
  it('les ajouts des deux côtés sont conservés', () => {
    const base = fingerprintAll([stroke('L1')]);
    const result = mergeDrawings({
      base,
      local: drawing([stroke('L1'), stroke('L-tel')]),
      remote: drawing([stroke('L1'), stroke('L-tab')]),
    });

    expect(result.status).toBe('merged');
    if (result.status !== 'merged') return;
    expect(result.drawing.layers.map(l => l.id)).toEqual(['L1', 'L-tab', 'L-tel']);
  });

  it('une modification d\'un côté et un ajout de l\'autre coexistent', () => {
    const base = fingerprintAll([stroke('L1'), stroke('L2')]);
    const result = mergeDrawings({
      base,
      local: drawing([stroke('L1', [9, 9]), stroke('L2')]),
      remote: drawing([stroke('L1'), stroke('L2'), stroke('L3')]),
    });

    expect(result.status).toBe('merged');
    if (result.status !== 'merged') return;
    expect(result.drawing.layers.map(l => l.id)).toEqual(['L1', 'L2', 'L3']);
    // La version modifiée l'emporte sur la version inchangée.
    expect((result.drawing.layers[0] as Stroke).points).toEqual([9, 9]);
  });

  // Effacer est une intention explicite. La ressusciter parce que l'autre
  // terminal l'a simplement conservée annulerait une décision de l'utilisateur.
  it('une couche effacée d\'un seul côté reste effacée', () => {
    const base = fingerprintAll([stroke('L1'), stroke('L2')]);
    const result = mergeDrawings({
      base,
      local: drawing([stroke('L1')]),
      remote: drawing([stroke('L1'), stroke('L2')]),
    });

    expect(result.status).toBe('merged');
    if (result.status !== 'merged') return;
    expect(result.drawing.layers.map(l => l.id)).toEqual(['L1']);
  });

  it('l\'ordre de pile de l\'ancêtre est préservé', () => {
    const base = fingerprintAll([stroke('A'), stroke('B'), stroke('C')]);
    const result = mergeDrawings({
      base,
      local: drawing([stroke('A'), stroke('B'), stroke('C'), stroke('D')]),
      remote: drawing([stroke('A'), stroke('B'), stroke('C')]),
    });

    if (result.status !== 'merged') throw new Error(result.status);
    expect(result.drawing.layers.map(l => l.id)).toEqual(['A', 'B', 'C', 'D']);
  });
});

describe('recouvrement', () => {
  it('la même couche modifiée des deux côtés demande un arbitrage', () => {
    const base = fingerprintAll([stroke('L1')]);
    const result = mergeDrawings({
      base,
      local: drawing([stroke('L1', [1, 1])]),
      remote: drawing([stroke('L1', [2, 2])]),
    });

    expect(result).toEqual({ status: 'conflict', overlapping: ['L1'] });
  });

  it('effacée d\'un côté, modifiée de l\'autre : arbitrage', () => {
    const base = fingerprintAll([stroke('L1')]);
    const result = mergeDrawings({
      base,
      local: drawing([]),
      remote: drawing([stroke('L1', [5, 5])]),
    });

    expect(result).toEqual({ status: 'conflict', overlapping: ['L1'] });
  });

  // Le cas qui ferait boucler la synchronisation : sans cette exemption, chaque
  // appareil redemanderait un arbitrage sur le travail déjà publié par l'autre.
  // Le résultat est `identical` et non `merged` : les deux versions disent déjà
  // la même chose, republier consommerait une révision pour rien.
  it('la même modification des deux côtés n\'est pas un désaccord', () => {
    const base = fingerprintAll([stroke('L1')]);
    const result = mergeDrawings({
      base,
      local: drawing([stroke('L1', [7, 7])]),
      remote: drawing([stroke('L1', [7, 7])]),
    });

    expect(result).toEqual({ status: 'identical' });
  });

  it('toutes les couches en cause sont nommées', () => {
    const base = fingerprintAll([stroke('A'), stroke('B'), stroke('C')]);
    const result = mergeDrawings({
      base,
      local: drawing([stroke('A', [1]), stroke('B', [1]), stroke('C')]),
      remote: drawing([stroke('A', [2]), stroke('B', [2]), stroke('C')]),
    });

    expect(result).toEqual({ status: 'conflict', overlapping: ['A', 'B'] });
  });
});

describe('convergence', () => {
  // L'invariant qui empêche deux terminaux de se renvoyer indéfiniment un
  // conflit : refusionner un résultat déjà publié ne doit rien changer.
  it('refusionner le résultat publié ne produit rien de neuf', () => {
    const base = fingerprintAll([stroke('L1')]);
    const premiere = mergeDrawings({
      base,
      local: drawing([stroke('L1'), stroke('L-tel')]),
      remote: drawing([stroke('L1'), stroke('L-tab')]),
    });
    if (premiere.status !== 'merged') throw new Error(premiere.status);

    // Le second terminal, dont l'ajout figure déjà dans le résultat publié.
    const seconde = mergeDrawings({
      base,
      local: drawing([stroke('L1'), stroke('L-tab')]),
      remote: premiere.drawing,
    });

    if (seconde.status !== 'merged') throw new Error(seconde.status);
    expect(seconde.drawing.layers.map(l => l.id)).toEqual(
      premiere.drawing.layers.map(l => l.id),
    );
  });

  it('deux versions identiques ne déclenchent aucune écriture', () => {
    const layers = [stroke('L1')];
    const result = mergeDrawings({
      base: fingerprintAll(layers),
      local: drawing(layers),
      remote: drawing(layers),
    });

    expect(result).toEqual({ status: 'identical' });
  });
});

describe('champs sans structure', () => {
  it('le plus récemment modifié l\'emporte', () => {
    const base = fingerprintAll([stroke('L1')]);
    const result = mergeDrawings({
      base,
      local: drawing([stroke('L1'), stroke('L2')], { name: 'ancien', background: '#111', updatedAt: 1_000 }),
      remote: drawing([stroke('L1'), stroke('L3')], { name: 'récent', background: '#222', updatedAt: 5_000 }),
    });

    if (result.status !== 'merged') throw new Error(result.status);
    expect(result.drawing.name).toBe('récent');
    expect(result.drawing.background).toBe('#222');
  });

  it('la date de création est la plus ancienne des deux', () => {
    const base = fingerprintAll([stroke('L1')]);
    const result = mergeDrawings({
      base,
      local: drawing([stroke('L1'), stroke('L2')], { createdAt: 500 }),
      remote: drawing([stroke('L1'), stroke('L3')], { createdAt: 9_000, updatedAt: 9_000 }),
    });

    if (result.status !== 'merged') throw new Error(result.status);
    expect(result.drawing.createdAt).toBe(500);
  });

  // Une clé perdue ferait nettoyer comme orpheline une image encore référencée.
  it('les clés d\'images des deux côtés sont conservées', () => {
    const base = fingerprintAll([stroke('L1')]);
    const result = mergeDrawings({
      base,
      local: drawing([stroke('L1'), stroke('L2')], { imageKeys: ['img_a'] }),
      remote: drawing([stroke('L1'), stroke('L3')], { imageKeys: ['img_b'] }),
    });

    if (result.status !== 'merged') throw new Error(result.status);
    expect(result.drawing.imageKeys).toEqual(['img_a', 'img_b']);
  });

  // Zoom, outil courant, palettes : propres à cet appareil.
  it('l\'état de travail local n\'est pas écrasé par celui d\'en face', () => {
    const base = fingerprintAll([stroke('L1')]);
    const result = mergeDrawings({
      base,
      local: drawing([stroke('L1'), stroke('L2')], { session: { view: { zoomPct: 150, stageX: 0, stageY: 0 } } }),
      remote: drawing([stroke('L1'), stroke('L3')], {
        updatedAt: 9_000,
        session: { view: { zoomPct: 50, stageX: 99, stageY: 99 } },
      }),
    });

    if (result.status !== 'merged') throw new Error(result.status);
    expect(result.drawing.session?.view?.zoomPct).toBe(150);
  });
});
