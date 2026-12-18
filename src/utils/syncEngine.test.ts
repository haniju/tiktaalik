import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Drawing, DrawLayer, Stroke } from '../types';
import { fingerprintAll, fingerprintMeta } from './mergeDrawings';
import type { SyncState } from './syncState';
import type { RemoteDrawingMeta } from './syncApi';

// Le réseau et IndexedDB sont simulés : ce qu'on teste ici est l'enchaînement
// des décisions, pas le transport ni le stockage.
vi.mock('./syncApi', () => ({
  listDrawings: vi.fn(),
  pullPayload: vi.fn(),
  pushDrawing: vi.fn(),
  deleteDrawing: vi.fn(),
  // Les deux conversions sont pures : on garde les vraies.
  fromPayload: (meta: RemoteDrawingMeta, payload: unknown, session?: Drawing['session']) => ({
    background: '#fff',
    ...(payload as object),
    id: meta.id,
    name: meta.name,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    session,
  }),
}));

vi.mock('./syncState', () => ({
  getAllSyncStates: vi.fn(),
  rememberSync: vi.fn(),
  forgetSync: vi.fn(),
  setConflict: vi.fn(),
  hasLocalChanges: vi.fn(),
}));

const api = await import('./syncApi');
const state = await import('./syncState');
const { syncOnce } = await import('./syncEngine');

function stroke(id: string, points: number[] = [0, 0]): Stroke {
  return { id, tool: 'pen', color: '#000', width: 2, points, opacity: 1 };
}

function drawing(id: string, layers: DrawLayer[] = [stroke('L1')], overrides: Partial<Drawing> = {}): Drawing {
  return { id, name: id, layers, background: '#fff', createdAt: 1_000, updatedAt: 1_000, ...overrides };
}

function meta(id: string, rev: number, overrides: Partial<RemoteDrawingMeta> = {}): RemoteDrawingMeta {
  return {
    id, name: id, createdAt: 1_000, updatedAt: 1_000,
    deletedAt: null, rev, payloadSize: null, thumbnail: null, ...overrides,
  };
}

function syncState(d: Drawing, rev: number, overrides: Partial<SyncState> = {}): SyncState {
  return {
    id: d.id, rev, fingerprints: fingerprintAll(d.layers), meta: fingerprintMeta(d),
    updatedAt: d.updatedAt, syncedAt: 1_000, ...overrides,
  };
}

/** Le stockage local, remplacé par des tableaux en mémoire. */
let stored: Map<string, Drawing>;
let deleted: string[];

function deps() {
  return {
    getAllDrawings: async () => [...stored.values()],
    putDrawing: async (d: Drawing) => { stored.set(d.id, d); },
    deleteLocalDrawing: async (id: string) => { stored.delete(id); deleted.push(id); },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  stored = new Map();
  deleted = [];
  vi.mocked(state.getAllSyncStates).mockResolvedValue([]);
  vi.mocked(state.hasLocalChanges).mockReturnValue(false);
  vi.mocked(api.listDrawings).mockResolvedValue({ kind: 'ok', drawings: [], latestRev: 0, storageAvailable: true });
  vi.mocked(api.pushDrawing).mockResolvedValue({ kind: 'ok', status: 'created', drawing: meta('x', 1) });
  vi.mocked(api.pullPayload).mockResolvedValue({ kind: 'ok', payload: { layers: [stroke('L1')] } });
  vi.mocked(api.deleteDrawing).mockResolvedValue('ok');
});

describe('arrêts', () => {
  it.each(['offline', 'unauthenticated'] as const)('%s interrompt la passe sans rien toucher', async kind => {
    vi.mocked(api.listDrawings).mockResolvedValue({ kind });
    stored.set('d1', drawing('d1'));

    const report = await syncOnce(deps());

    expect(report.stoppedBecause).toBe(kind);
    expect(api.pushDrawing).not.toHaveBeenCalled();
    expect(stored.has('d1')).toBe(true);
  });

  // Insister enverrait en boucle des requêtes vouées à être refusées.
  it('un stockage serveur indisponible arrête la passe', async () => {
    vi.mocked(api.pushDrawing).mockResolvedValue({ kind: 'storage_unavailable' });
    stored.set('d1', drawing('d1'));

    const report = await syncOnce(deps());
    expect(report.stoppedBecause).toBe('storage_unavailable');
  });
});

describe('montée', () => {
  it('un dessin que le serveur ignore est envoyé', async () => {
    stored.set('d1', drawing('d1'));

    const report = await syncOnce(deps());

    expect(report.pushed).toEqual(['d1']);
    expect(vi.mocked(api.pushDrawing).mock.calls[0][0].baseRev).toBeUndefined();
    expect(state.rememberSync).toHaveBeenCalled();
  });

  it('un dessin inchangé depuis le dernier accord n\'est pas renvoyé', async () => {
    const d = drawing('d1');
    stored.set('d1', d);
    vi.mocked(state.getAllSyncStates).mockResolvedValue([syncState(d, 3)]);
    vi.mocked(api.listDrawings).mockResolvedValue({ kind: 'ok', drawings: [meta('d1', 3)], latestRev: 3, storageAvailable: true });

    const report = await syncOnce(deps());

    expect(api.pushDrawing).not.toHaveBeenCalled();
    expect(report.pushed).toEqual([]);
  });

  it('un dessin modifié localement est envoyé avec sa révision de départ', async () => {
    const d = drawing('d1');
    stored.set('d1', d);
    vi.mocked(state.getAllSyncStates).mockResolvedValue([syncState(d, 3)]);
    vi.mocked(state.hasLocalChanges).mockReturnValue(true);
    vi.mocked(api.listDrawings).mockResolvedValue({ kind: 'ok', drawings: [meta('d1', 3)], latestRev: 3, storageAvailable: true });

    await syncOnce(deps());

    expect(vi.mocked(api.pushDrawing).mock.calls[0][0].baseRev).toBe(3);
  });
});

describe('descente', () => {
  it('un dessin inconnu du terminal est téléchargé et écrit', async () => {
    vi.mocked(api.listDrawings).mockResolvedValue({ kind: 'ok', drawings: [meta('d9', 4)], latestRev: 4, storageAvailable: true });

    const report = await syncOnce(deps());

    expect(report.pulled).toEqual(['d9']);
    expect(stored.get('d9')?.layers.map(l => l.id)).toEqual(['L1']);
  });

  it('le serveur a avancé et rien n\'a bougé ici : on prend sa version', async () => {
    const d = drawing('d1');
    stored.set('d1', d);
    vi.mocked(state.getAllSyncStates).mockResolvedValue([syncState(d, 3)]);
    vi.mocked(api.listDrawings).mockResolvedValue({ kind: 'ok', drawings: [meta('d1', 7)], latestRev: 7, storageAvailable: true });
    vi.mocked(api.pullPayload).mockResolvedValue({ kind: 'ok', payload: { layers: [stroke('L1'), stroke('L2')] } });

    const report = await syncOnce(deps());

    expect(report.pulled).toEqual(['d1']);
    expect(stored.get('d1')?.layers.map(l => l.id)).toEqual(['L1', 'L2']);
    expect(api.pushDrawing).not.toHaveBeenCalled();
  });

  // Le cas qui ferait écraser du vrai travail par du vide.
  it('une métadonnée sans contenu n\'écrase rien', async () => {
    const d = drawing('d1', [stroke('A'), stroke('B')]);
    stored.set('d1', d);
    vi.mocked(state.getAllSyncStates).mockResolvedValue([syncState(d, 3)]);
    vi.mocked(api.listDrawings).mockResolvedValue({ kind: 'ok', drawings: [meta('d1', 7)], latestRev: 7, storageAvailable: true });
    vi.mocked(api.pullPayload).mockResolvedValue({ kind: 'missing' });

    await syncOnce(deps());

    expect(stored.get('d1')?.layers.map(l => l.id)).toEqual(['A', 'B']);
  });
});

describe('suppressions', () => {
  it('une suppression venue d\'un autre terminal est appliquée ici', async () => {
    const d = drawing('d1');
    stored.set('d1', d);
    vi.mocked(state.getAllSyncStates).mockResolvedValue([syncState(d, 3)]);
    vi.mocked(api.listDrawings).mockResolvedValue({ kind: 'ok', drawings: [meta('d1', 8, { deletedAt: 5_000 })], latestRev: 8, storageAvailable: true });

    const report = await syncOnce(deps());

    expect(report.deletedLocally).toEqual(['d1']);
    expect(deleted).toEqual(['d1']);
    expect(state.forgetSync).toHaveBeenCalledWith('d1');
  });

  // Un dessin local jamais partagé qui porterait par hasard le même identifiant
  // ne doit pas disparaître parce qu'un autre compte a supprimé le sien.
  it('un dessin local jamais partagé n\'est pas supprimé', async () => {
    stored.set('d1', drawing('d1'));
    vi.mocked(api.listDrawings).mockResolvedValue({ kind: 'ok', drawings: [meta('d1', 8, { deletedAt: 5_000 })], latestRev: 8, storageAvailable: true });

    const report = await syncOnce(deps());

    expect(report.deletedLocally).toEqual([]);
    expect(stored.has('d1')).toBe(true);
  });

  it('une suppression faite hors ligne part au retour du réseau', async () => {
    const d = drawing('d1');
    vi.mocked(state.getAllSyncStates).mockResolvedValue([syncState(d, 3, { pendingDelete: true })]);

    await syncOnce(deps());

    expect(api.deleteDrawing).toHaveBeenCalledWith('d1');
    expect(state.forgetSync).toHaveBeenCalledWith('d1');
  });

  // Sans cet ordre, la descente verrait le dessin encore vivant côté serveur,
  // le prendrait pour une nouveauté, et le ferait réapparaître.
  it('la suppression en attente passe avant la descente', async () => {
    const d = drawing('d1');
    vi.mocked(state.getAllSyncStates).mockResolvedValue([syncState(d, 3, { pendingDelete: true })]);
    vi.mocked(api.listDrawings).mockResolvedValue({ kind: 'ok', drawings: [meta('d1', 3)], latestRev: 3, storageAvailable: true });

    await syncOnce(deps());

    expect(stored.has('d1')).toBe(false);
    expect(api.pullPayload).not.toHaveBeenCalled();
  });
});

describe('fusion', () => {
  it('des ajouts de part et d\'autre fusionnent et repartent', async () => {
    const ancetre = drawing('d1', [stroke('L1')]);
    stored.set('d1', drawing('d1', [stroke('L1'), stroke('L-local')]));
    vi.mocked(state.getAllSyncStates).mockResolvedValue([syncState(ancetre, 3)]);
    vi.mocked(state.hasLocalChanges).mockReturnValue(true);
    vi.mocked(api.listDrawings).mockResolvedValue({ kind: 'ok', drawings: [meta('d1', 7)], latestRev: 7, storageAvailable: true });
    vi.mocked(api.pullPayload).mockResolvedValue({ kind: 'ok', payload: { layers: [stroke('L1'), stroke('L-distant')] } });

    const report = await syncOnce(deps());

    expect(report.merged).toEqual(['d1']);
    expect(stored.get('d1')?.layers.map(l => l.id)).toEqual(['L1', 'L-distant', 'L-local']);
    // La fusion repart avec la révision serveur comme point de départ.
    expect(vi.mocked(api.pushDrawing).mock.calls[0][0].baseRev).toBe(7);
  });

  it('les mêmes couches des deux côtés : arbitrage, rien n\'est envoyé', async () => {
    const ancetre = drawing('d1', [stroke('L1', [0, 0])]);
    stored.set('d1', drawing('d1', [stroke('L1', [1, 1])]));
    vi.mocked(state.getAllSyncStates).mockResolvedValue([syncState(ancetre, 3)]);
    vi.mocked(state.hasLocalChanges).mockReturnValue(true);
    vi.mocked(api.listDrawings).mockResolvedValue({ kind: 'ok', drawings: [meta('d1', 7)], latestRev: 7, storageAvailable: true });
    vi.mocked(api.pullPayload).mockResolvedValue({ kind: 'ok', payload: { layers: [stroke('L1', [2, 2])] } });

    const report = await syncOnce(deps());

    expect(report.conflicts).toEqual(['d1']);
    expect(api.pushDrawing).not.toHaveBeenCalled();
    // Le travail local est intact : on ne perd rien en attendant l'arbitrage.
    expect((stored.get('d1')?.layers[0] as Stroke).points).toEqual([1, 1]);
    expect(state.setConflict).toHaveBeenCalledWith('d1', expect.objectContaining({ overlapping: ['L1'] }));
  });

  // Sans ancêtre, « ajouté ici » et « effacé là-bas » sont indiscernables.
  it('présent des deux côtés sans avoir jamais été partagé : arbitrage', async () => {
    stored.set('d1', drawing('d1', [stroke('L-local')]));
    vi.mocked(state.hasLocalChanges).mockReturnValue(true);
    vi.mocked(api.listDrawings).mockResolvedValue({ kind: 'ok', drawings: [meta('d1', 7)], latestRev: 7, storageAvailable: true });

    const report = await syncOnce(deps());

    expect(report.conflicts).toEqual(['d1']);
    expect(api.pushDrawing).not.toHaveBeenCalled();
  });

  it('contenus identiques de part et d\'autre : on acte l\'accord sans republier', async () => {
    const d = drawing('d1', [stroke('L1')]);
    stored.set('d1', d);
    vi.mocked(state.getAllSyncStates).mockResolvedValue([syncState(drawing('d1', [stroke('vieux')]), 3)]);
    vi.mocked(state.hasLocalChanges).mockReturnValue(true);
    vi.mocked(api.listDrawings).mockResolvedValue({ kind: 'ok', drawings: [meta('d1', 7)], latestRev: 7, storageAvailable: true });
    vi.mocked(api.pullPayload).mockResolvedValue({ kind: 'ok', payload: { layers: [stroke('L1')] } });

    await syncOnce(deps());

    expect(api.pushDrawing).not.toHaveBeenCalled();
    expect(state.rememberSync).toHaveBeenCalledWith(d, 7);
  });

  // Course perdue entre la liste et l'envoi : ne pas insister, la passe
  // suivante repartira de l'état courant.
  it('un 409 à l\'envoi est noté sans boucler', async () => {
    stored.set('d1', drawing('d1'));
    vi.mocked(api.pushDrawing).mockResolvedValue({ kind: 'conflict', drawing: meta('d1', 9) });

    const report = await syncOnce(deps());

    expect(report.conflicts).toEqual(['d1']);
    expect(report.stoppedBecause).toBeNull();
    expect(api.pushDrawing).toHaveBeenCalledTimes(1);
  });
});
