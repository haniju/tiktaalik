import { describe, it, expect } from 'vitest';
import { Drawing } from '../types';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  LibraryBackup,
  parseBackup,
  planImport,
  collectImageKeys,
  backupFilename,
} from './libraryBackup';

function makeDrawing(id: string, name = 'Dessin'): Drawing {
  return {
    id,
    name,
    layers: [],
    background: '#ffffff',
    createdAt: 1,
    updatedAt: 2,
  };
}

function makeBackup(drawings: Drawing[], extra: Partial<LibraryBackup> = {}): string {
  return JSON.stringify({
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: 1700000000000,
    drawings,
    images: {},
    order: [],
    ...extra,
  });
}

describe('parseBackup', () => {
  it('décode une sauvegarde valide', () => {
    const backup = parseBackup(makeBackup([makeDrawing('a'), makeDrawing('b')]));
    expect(backup.drawings).toHaveLength(2);
    expect(backup.format).toBe(BACKUP_FORMAT);
  });

  it('rejette un fichier qui n\'est pas du JSON', () => {
    expect(() => parseBackup('<svg></svg>')).toThrow(/JSON lisible/);
  });

  it('rejette un JSON qui n\'est pas une sauvegarde Tiktaalik', () => {
    expect(() => parseBackup('{"hello":"world"}')).toThrow(/pas une sauvegarde Tiktaalik/);
  });

  it('rejette un tableau JSON', () => {
    expect(() => parseBackup('[]')).toThrow(/ne contient pas une sauvegarde/);
  });

  it('refuse une sauvegarde issue d\'une version plus récente', () => {
    const text = makeBackup([], { version: BACKUP_VERSION + 1 });
    expect(() => parseBackup(text)).toThrow(/version plus récente/);
  });

  it('accepte une sauvegarde issue d\'une version antérieure', () => {
    const text = makeBackup([makeDrawing('a')], { version: 0 });
    expect(parseBackup(text).drawings).toHaveLength(1);
  });

  it('signale un dessin corrompu en donnant son rang', () => {
    const text = JSON.stringify({
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      drawings: [makeDrawing('a'), { id: 'b' }],
    });
    expect(() => parseBackup(text)).toThrow(/dessin n°2/);
  });

  it('tolère l\'absence des images et de l\'ordre', () => {
    const text = JSON.stringify({
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      drawings: [makeDrawing('a')],
    });
    const backup = parseBackup(text);
    expect(backup.images).toEqual({});
    expect(backup.order).toEqual([]);
  });
});

describe('planImport', () => {
  const backup: LibraryBackup = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: 0,
    drawings: [makeDrawing('a', 'Chat'), makeDrawing('b', 'Chien')],
    images: {},
    order: [],
  };

  it('importe tout quand la bibliothèque est vide', () => {
    const plan = planImport(backup, []);
    expect(plan.toImport).toHaveLength(2);
    expect(plan.skipped).toHaveLength(0);
  });

  it('ignore un dessin déjà présent plutôt que de l\'écraser', () => {
    const plan = planImport(backup, ['a']);
    expect(plan.toImport.map(d => d.id)).toEqual(['b']);
    expect(plan.skipped).toEqual([{ id: 'a', name: 'Chat' }]);
  });

  it('est idempotent : un second import du même fichier ne fait rien', () => {
    const plan = planImport(backup, ['a', 'b']);
    expect(plan.toImport).toHaveLength(0);
    expect(plan.skipped).toHaveLength(2);
  });

  it('nomme « sans nom » un dessin ignoré dont le nom est vide', () => {
    const plan = planImport({ ...backup, drawings: [makeDrawing('a', '')] }, ['a']);
    expect(plan.skipped[0].name).toBe('sans nom');
  });
});

describe('collectImageKeys', () => {
  it('réunit les clés des calques et celles déclarées', () => {
    const drawing = {
      ...makeDrawing('a'),
      imageKeys: ['k1', 'k2'],
      layers: [
        { tool: 'image', imageStorageKey: 'k2' },
        { tool: 'image', imageStorageKey: 'k3' },
        { tool: 'pen' },
      ],
    } as unknown as Drawing;

    expect(collectImageKeys(drawing)).toEqual(['k1', 'k2', 'k3']);
  });

  it('retourne un tableau vide pour un dessin sans image', () => {
    expect(collectImageKeys(makeDrawing('a'))).toEqual([]);
  });

  it('ignore les clés vides', () => {
    const drawing = { ...makeDrawing('a'), imageKeys: ['', 'k1'] } as unknown as Drawing;
    expect(collectImageKeys(drawing)).toEqual(['k1']);
  });
});

describe('backupFilename', () => {
  it('horodate le nom avec des nombres à deux chiffres', () => {
    expect(backupFilename(new Date(2026, 0, 5))).toBe('tiktaalik-bibliotheque-2026-01-05.json');
  });

  it('produit un nom triable par ordre alphabétique', () => {
    const janvier = backupFilename(new Date(2026, 0, 5));
    const octobre = backupFilename(new Date(2026, 9, 5));
    expect([octobre, janvier].sort()).toEqual([janvier, octobre]);
  });
});
