/**
 * Export et import de la bibliothèque complète, au format JSON.
 *
 * Raison d'être : c'est le seul filet réel contre une perte de dessins.
 * `navigator.storage.persist()` (voir persistentStorage.ts) réduit le risque
 * d'éviction par le système, il ne protège ni d'un effacement des données
 * applicatives, ni d'une désinstallation de la PWA, ni d'un changement
 * d'appareil. L'export multi-format existant (`export.ts`) produit des images :
 * il publie un dessin, il ne le restaure pas.
 *
 * Le format embarque TOUT ce qu'il faut pour reconstruire la bibliothèque :
 * les dessins, les images référencées par leurs calques, et l'ordre des
 * vignettes. Les images sont encodées en dataURL plutôt que mises dans une
 * archive séparée — un fichier unique ne peut pas être à moitié transmis.
 */

import { Drawing } from '../types';
import {
  dbGetAllDrawings,
  dbPutDrawing,
  dbPutImage,
  dbGetImage,
  dataUrlToBlob,
  blobToDataUrl,
  getImageKeysFromLayers,
} from './db';

export const BACKUP_FORMAT = 'tiktaalik-library';
export const BACKUP_VERSION = 1;

export interface LibraryBackup {
  format: string;
  version: number;
  exportedAt: number;
  drawings: Drawing[];
  /** clé de stockage → dataURL de l'image */
  images: Record<string, string>;
  /** ordre des vignettes sur la Home */
  order: string[];
}

export interface ImportPlan {
  toImport: Drawing[];
  /** Dessins déjà présents, laissés intacts */
  skipped: Array<{ id: string; name: string }>;
}

export interface ImportReport {
  imported: number;
  skipped: number;
  skippedNames: string[];
  imagesRestored: number;
  imagesMissing: number;
}

const ORDER_KEY = 'sketchpad_drawing_order';

// ─── Logique pure (testable sans IndexedDB) ──────────────────────────────────

/**
 * Valide et décode le contenu d'un fichier de sauvegarde.
 *
 * Échoue avec un message destiné à l'utilisateur : un import est une
 * manipulation de dernier recours, souvent faite dans l'urgence après une
 * perte. « Fichier invalide » n'aide personne ; il faut dire ce qui cloche.
 */
export function parseBackup(text: string): LibraryBackup {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Ce fichier n'est pas un JSON lisible. As-tu bien sélectionné le fichier de sauvegarde ?");
  }

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Contenu inattendu : le fichier ne contient pas une sauvegarde.');
  }

  const obj = raw as Record<string, unknown>;

  if (obj.format !== BACKUP_FORMAT) {
    throw new Error(
      "Ce fichier n'est pas une sauvegarde Tiktaalik. Les exports d'images (PNG, SVG…) ne peuvent pas être réimportés.",
    );
  }

  const version = typeof obj.version === 'number' ? obj.version : 0;
  if (version > BACKUP_VERSION) {
    throw new Error(
      `Sauvegarde créée par une version plus récente de l'application (format ${version}, cette version lit jusqu'à ${BACKUP_VERSION}). Mets l'application à jour avant de réessayer.`,
    );
  }

  if (!Array.isArray(obj.drawings)) {
    throw new Error('Sauvegarde incomplète : la liste des dessins est absente ou corrompue.');
  }

  const drawings = obj.drawings as Drawing[];
  for (let i = 0; i < drawings.length; i++) {
    const d = drawings[i];
    if (!d || typeof d.id !== 'string' || !Array.isArray(d.layers)) {
      throw new Error(`Sauvegarde corrompue : le dessin n°${i + 1} est inexploitable.`);
    }
  }

  const images = (typeof obj.images === 'object' && obj.images !== null && !Array.isArray(obj.images))
    ? (obj.images as Record<string, string>)
    : {};

  return {
    format: BACKUP_FORMAT,
    version,
    exportedAt: typeof obj.exportedAt === 'number' ? obj.exportedAt : 0,
    drawings,
    images,
    order: Array.isArray(obj.order) ? (obj.order as string[]) : [],
  };
}

/**
 * Décide quoi importer, sans rien modifier.
 *
 * Politique : un dessin dont l'identifiant existe déjà est IGNORÉ, jamais
 * écrasé. Un import ne doit en aucun cas détruire du travail présent — c'est
 * l'inverse du service qu'on attend de lui. Conséquence utile : réimporter deux
 * fois le même fichier est sans effet la seconde fois.
 */
export function planImport(backup: LibraryBackup, existingIds: string[]): ImportPlan {
  const existing: Record<string, true> = {};
  for (let i = 0; i < existingIds.length; i++) existing[existingIds[i]] = true;

  const toImport: Drawing[] = [];
  const skipped: Array<{ id: string; name: string }> = [];

  for (let i = 0; i < backup.drawings.length; i++) {
    const d = backup.drawings[i];
    if (existing[d.id]) skipped.push({ id: d.id, name: d.name || 'sans nom' });
    else toImport.push(d);
  }

  return { toImport, skipped };
}

/** Toutes les clés d'image référencées par un dessin, sans doublon. */
export function collectImageKeys(drawing: Drawing): string[] {
  const seen: Record<string, true> = {};
  const keys: string[] = [];

  const push = (k: string) => {
    if (typeof k === 'string' && k && !seen[k]) {
      seen[k] = true;
      keys.push(k);
    }
  };

  // `imageKeys` liste les clés allouées (y compris celles d'images retirées
  // d'un calque mais encore en base) ; les calques donnent celles réellement
  // utilisées. L'union des deux évite de perdre une image à l'export.
  if (Array.isArray(drawing.imageKeys)) drawing.imageKeys.forEach(push);
  if (Array.isArray(drawing.layers)) getImageKeysFromLayers(drawing.layers).forEach(push);

  return keys;
}

/** Nom de fichier horodaté, trié correctement par ordre alphabétique. */
export function backupFilename(now: Date = new Date()): string {
  const p = (n: number) => (n < 10 ? '0' + n : String(n));
  return `tiktaalik-bibliotheque-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}.json`;
}

// ─── Entrées-sorties ─────────────────────────────────────────────────────────

/** Rassemble la bibliothèque complète en mémoire. */
export async function buildBackup(): Promise<LibraryBackup> {
  const drawings = await dbGetAllDrawings();

  const images: Record<string, string> = {};
  for (let i = 0; i < drawings.length; i++) {
    const keys = collectImageKeys(drawings[i]);
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      if (images[key]) continue;
      try {
        const blob = await dbGetImage(key);
        // Une image manquante ne doit pas faire échouer tout l'export : mieux
        // vaut une sauvegarde amputée d'une image qu'aucune sauvegarde.
        if (blob) images[key] = await blobToDataUrl(blob);
      } catch (e) {
        console.warn('[backup] image illisible, ignorée', key, e);
      }
    }
  }

  let order: string[] = [];
  try {
    const raw = localStorage.getItem(ORDER_KEY);
    if (raw) order = JSON.parse(raw);
  } catch { /* ordre absent ou illisible : non bloquant */ }

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: Date.now(),
    drawings,
    images,
    order,
  };
}

/** Déclenche le téléchargement du fichier de sauvegarde. */
export function downloadBackup(backup: LibraryBackup, filename: string = backupFilename()): void {
  const blob = new Blob([JSON.stringify(backup)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Le révoquer immédiatement interromprait le téléchargement sur certains
  // navigateurs mobiles, qui lisent l'URL de façon asynchrone.
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** Lit un fichier choisi par l'utilisateur. `File.text()` n'existe pas sur Chrome 69. */
export function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Lecture du fichier impossible.'));
    reader.readAsText(file);
  });
}

/**
 * Écrit les dessins retenus dans IndexedDB.
 *
 * Les images sont restaurées AVANT leur dessin : si l'opération est
 * interrompue, on préfère une image orpheline — invisible et récupérable par
 * le nettoyage habituel — à un dessin dont les images manquent.
 */
export async function applyImport(backup: LibraryBackup, plan: ImportPlan): Promise<ImportReport> {
  let imagesRestored = 0;
  let imagesMissing = 0;

  for (let i = 0; i < plan.toImport.length; i++) {
    const drawing = plan.toImport[i];
    const keys = collectImageKeys(drawing);

    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      const dataUrl = backup.images[key];
      if (!dataUrl) { imagesMissing++; continue; }
      try {
        const existing = await dbGetImage(key);
        if (existing) { imagesRestored++; continue; }
        await dbPutImage(key, dataUrlToBlob(dataUrl));
        imagesRestored++;
      } catch (e) {
        console.error('[backup] restauration image échouée', key, e);
        imagesMissing++;
      }
    }

    await dbPutDrawing(drawing);
  }

  // L'ordre importé complète l'existant : les dessins déjà présents gardent
  // leur place, les nouveaux sont ajoutés à la suite.
  try {
    const raw = localStorage.getItem(ORDER_KEY);
    const current: string[] = raw ? JSON.parse(raw) : [];
    const known: Record<string, true> = {};
    for (let i = 0; i < current.length; i++) known[current[i]] = true;

    const appended = current.slice();
    const source = backup.order.length ? backup.order : plan.toImport.map(d => d.id);
    for (let i = 0; i < source.length; i++) {
      const id = source[i];
      if (!known[id]) { known[id] = true; appended.push(id); }
    }
    localStorage.setItem(ORDER_KEY, JSON.stringify(appended));
  } catch (e) {
    console.warn('[backup] ordre des vignettes non mis à jour', e);
  }

  return {
    imported: plan.toImport.length,
    skipped: plan.skipped.length,
    skippedNames: plan.skipped.map(s => s.name),
    imagesRestored,
    imagesMissing,
  };
}

/** Chaîne complète : lecture, validation, planification, écriture. */
export async function importFromFile(file: File): Promise<ImportReport> {
  const backup = parseBackup(await readFileAsText(file));
  const existing = await dbGetAllDrawings();
  const plan = planImport(backup, existing.map(d => d.id));
  return applyImport(backup, plan);
}
