import { Drawing, DrawLayer, ImageLayer } from '../types';
import { logDebug } from './debugLog';

const DB_NAME = 'tiktaalik_db';
// v2 : ajout du store `sync`. Une montée de version n'ouvre `onupgradeneeded`
// que pour créer ce qui manque — les dessins et images existants ne sont ni
// relus ni réécrits, donc jamais exposés à une perte.
const DB_VERSION = 2;
const STORE_DRAWINGS = 'drawings';
const STORE_IMAGES = 'images';
/** État de synchronisation par dessin — voir `src/utils/syncState.ts`. */
export const STORE_SYNC = 'sync';

// Clés localStorage utilisées par l'ancienne implémentation
const LS_DRAWINGS_KEY = 'sketchpad_drawings';
const LS_IMAGE_PREFIX = 'img_';
const LS_MIGRATED_FLAG = 'idb_migrated';

// Singleton — une seule connexion ouverte
let dbInstance: IDBDatabase | null = null;

/**
 * Ouverture en cours, partagée par tous les appelants.
 *
 * ⚠️ Sans elle, `if (dbInstance)` ne protège qu'**après** qu'une connexion est
 * établie : tous les appels faits pendant l'ouverture — et au démarrage il y en
 * a plusieurs en parallèle (galerie, synchronisation, états de sync) — lancent
 * chacun leur propre `indexedDB.open`. On se retrouve avec N connexions dont
 * une seule est mémorisée ; les autres restent ouvertes et oubliées. Or une
 * connexion oubliée est précisément ce qui bloque la prochaine montée de
 * version, indéfiniment et sans erreur.
 */
let opening: Promise<IDBDatabase> | null = null;

// ────────────────────────────────────────────
// Ouverture / création de la base
// ────────────────────────────────────────────

export function openDB(): Promise<IDBDatabase> {
  if (dbInstance) return Promise.resolve(dbInstance);
  if (opening) return opening;

  opening = new Promise<IDBDatabase>((resolve, reject) => {
    logDebug('db', 'ouverture demandée', { version: DB_VERSION });
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_DRAWINGS)) {
        db.createObjectStore(STORE_DRAWINGS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_IMAGES)) {
        db.createObjectStore(STORE_IMAGES, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_SYNC)) {
        db.createObjectStore(STORE_SYNC, { keyPath: 'id' });
      }
      logDebug('db', 'montée de version effectuée', { vers: DB_VERSION });
    };

    req.onsuccess = () => {
      dbInstance = req.result;
      // Réinitialiser le singleton si la connexion se ferme
      dbInstance.onclose = () => { dbInstance = null; };

      // ⚠️ Indispensable dès qu'il existe plus d'une version du schéma : une
      // autre page qui demande une montée de version est BLOQUÉE tant que
      // cette connexion reste ouverte. Sans ce gestionnaire, l'autre onglet —
      // ou la PWA installée — attend indéfiniment. On libère donc la place.
      dbInstance.onversionchange = () => {
        dbInstance?.close();
        dbInstance = null;
      };

      logDebug('db', 'ouverte', {
        version: dbInstance.version,
        stores: [...dbInstance.objectStoreNames],
      });
      resolve(dbInstance);
    };

    // ⚠️ `blocked` n'est PAS `error` : sans ce gestionnaire la promesse ne se
    // résout jamais, et l'écran reste sur « Chargement » sans rien signaler.
    // C'est arrivé au passage de la v1 à la v2 (ajout du store `sync`).
    //
    // On échoue franchement plutôt que d'attendre : l'appelant affiche une
    // erreur et un bouton « Réessayer », qui fonctionnera dès que l'autre page
    // aura relâché la base. Attendre en silence est la seule issue dont
    // l'utilisateur ne peut pas sortir.
    req.onblocked = () => {
      logDebug('db', 'BLOQUÉE par une autre connexion');
      reject(new Error(
        'Base de données verrouillée par une autre fenêtre de Tiktaalik. ' +
        'Fermez les autres onglets ou l\'application installée, puis réessayez.',
      ));
    };

    req.onerror = () => {
      logDebug('db', 'erreur d\'ouverture', { message: String(req.error?.message ?? req.error) });
      reject(req.error);
    };
  });

  // Quoi qu'il arrive, l'ouverture cesse d'être « en cours ». Sur échec, le
  // prochain appel retentera franchement — c'est ce qui rend le bouton
  // « Réessayer » de la galerie réellement efficace.
  opening.catch(() => undefined).then(() => { opening = null; });

  return opening;
}

// ────────────────────────────────────────────
// Helpers internes
// ────────────────────────────────────────────

export function tx(store: string, mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return openDB().then(db => db.transaction(store, mode).objectStore(store));
}


export function reqToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// ────────────────────────────────────────────
// CRUD Drawings
// ────────────────────────────────────────────

export async function dbGetAllDrawings(): Promise<Drawing[]> {
  const store = await tx(STORE_DRAWINGS, 'readonly');
  return reqToPromise(store.getAll());
}

export async function dbGetDrawing(id: string): Promise<Drawing | undefined> {
  const store = await tx(STORE_DRAWINGS, 'readonly');
  return reqToPromise(store.get(id));
}

export async function dbPutDrawing(drawing: Drawing): Promise<void> {
  const store = await tx(STORE_DRAWINGS, 'readwrite');
  await reqToPromise(store.put(drawing));
}

export async function dbDeleteDrawing(id: string): Promise<void> {
  const store = await tx(STORE_DRAWINGS, 'readwrite');
  await reqToPromise(store.delete(id));
}

// ────────────────────────────────────────────
// CRUD Images (stockées en Blob)
// ────────────────────────────────────────────

export async function dbPutImage(key: string, blob: Blob): Promise<void> {
  const store = await tx(STORE_IMAGES, 'readwrite');
  await reqToPromise(store.put({ key, blob }));
}

export async function dbGetImage(key: string): Promise<Blob | null> {
  const store = await tx(STORE_IMAGES, 'readonly');
  const record: { key: string; blob: Blob } | undefined = await reqToPromise(store.get(key));
  return record?.blob ?? null;
}

export async function dbDeleteImage(key: string): Promise<void> {
  const store = await tx(STORE_IMAGES, 'readwrite');
  await reqToPromise(store.delete(key));
}

export async function dbDeleteImages(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const db = await openDB();
  const transaction = db.transaction(STORE_IMAGES, 'readwrite');
  const store = transaction.objectStore(STORE_IMAGES);
  for (const key of keys) {
    store.delete(key);
  }
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

// ────────────────────────────────────────────
// Estimation de quota
// ────────────────────────────────────────────

const MIN_AVAILABLE_BYTES = 5 * 1024 * 1024; // 5 Mo de marge

export async function estimateStorageAvailable(): Promise<{ allowed: boolean; reason?: string }> {
  if (navigator.storage?.estimate) {
    try {
      const { quota, usage } = await navigator.storage.estimate();
      if (quota && usage && (quota - usage) < MIN_AVAILABLE_BYTES) {
        return { allowed: false, reason: 'Stockage plein — supprime des dessins ou images pour libérer de l\'espace.' };
      }
    } catch {
      // API indisponible — on laisse passer
    }
  }
  return { allowed: true };
}

// ────────────────────────────────────────────
// Conversion dataUrl ↔ Blob
// ────────────────────────────────────────────

export function dataUrlToBlob(dataUrl: string): Blob {
  const [header, b64] = dataUrl.split(',');
  const mime = header.match(/:(.*?);/)?.[1] ?? 'application/octet-stream';
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// ────────────────────────────────────────────
// Migration localStorage → IndexedDB (one-shot)
// ────────────────────────────────────────────

export function isMigrationDone(): boolean {
  try {
    return localStorage.getItem(LS_MIGRATED_FLAG) === '1';
  } catch {
    return false;
  }
}

export async function migrateFromLocalStorage(): Promise<void> {
  if (isMigrationDone()) return;

  // Vérifier s'il y a des données à migrer
  let hasData = false;

  try {
    // Migrer les dessins
    const raw = localStorage.getItem(LS_DRAWINGS_KEY);
    if (raw) {
      hasData = true;
      const drawings: Drawing[] = JSON.parse(raw);
      for (const drawing of drawings) {
        await dbPutDrawing(drawing);
      }
    }

    // Migrer les images (clés img_*)
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(LS_IMAGE_PREFIX)) continue;

      hasData = true;
      const dataUrl = localStorage.getItem(key);
      if (!dataUrl) continue;

      // Retirer le préfixe img_ pour obtenir la clé IndexedDB
      const imageKey = key.slice(LS_IMAGE_PREFIX.length);
      const blob = dataUrlToBlob(dataUrl);
      await dbPutImage(imageKey, blob);
    }

    // Marquer la migration comme terminée
    localStorage.setItem(LS_MIGRATED_FLAG, '1');

    // Nettoyer localStorage pour libérer l'espace
    if (hasData) {
      localStorage.removeItem(LS_DRAWINGS_KEY);
      // Supprimer les clés img_* (itérer à l'envers car removeItem modifie l'index)
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(LS_IMAGE_PREFIX)) keysToRemove.push(key);
      }
      for (const key of keysToRemove) {
        localStorage.removeItem(key);
      }
      console.log('[db] migration localStorage → IndexedDB terminée, espace libéré');
    }
  } catch (e) {
    console.error('[db] migration échouée — sera retentée au prochain lancement', e);
    // Ne pas poser le flag : la migration sera retentée
  }
}

// ────────────────────────────────────────────
// Helper : extraire les clés image d'une liste de layers
// ────────────────────────────────────────────

export function getImageKeysFromLayers(layers: DrawLayer[]): string[] {
  return layers
    .filter((l): l is ImageLayer => l.tool === 'image')
    .map(l => l.imageStorageKey);
}
