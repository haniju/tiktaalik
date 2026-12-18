import type { Drawing } from '../types';

/**
 * Client des routes de synchronisation (`server/src/routes/drawings.ts`).
 *
 * Deux principes gouvernent ce fichier :
 *
 * - **Un `409` n'est pas une erreur.** C'est une réponse attendue, porteuse de
 *   l'information dont la fusion a besoin. Le traiter comme une panne — par un
 *   `throw` — ferait réessayer indéfiniment un envoi qui ne passera jamais.
 * - **Une panne réseau n'est pas un échec de l'application.** Elle est rendue
 *   comme un état (`offline`), pas levée : la synchronisation est opportuniste,
 *   le dessin vit d'abord en local.
 */

/** Métadonnées rendues par le serveur. La clé S3 n'en fait jamais partie. */
export interface RemoteDrawingMeta {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  rev: number;
  payloadSize: number | null;
  thumbnail: string | null;
}

export type ListResult =
  | { kind: 'ok'; drawings: RemoteDrawingMeta[]; latestRev: number; storageAvailable: boolean }
  /** Session perdue ou expirée : il faut se reconnecter, pas réessayer. */
  | { kind: 'unauthenticated' }
  /** Serveur injoignable, ou pas de serveur du tout (build statique). */
  | { kind: 'offline' };

export type PushResult =
  | { kind: 'ok'; status: 'created' | 'updated'; drawing: RemoteDrawingMeta }
  /** Le serveur a avancé : `drawing` porte son état courant, de quoi fusionner. */
  | { kind: 'conflict'; drawing: RemoteDrawingMeta }
  | { kind: 'unauthenticated' }
  | { kind: 'offline' }
  /** Le stockage distant n'est pas configuré côté serveur. Inutile d'insister. */
  | { kind: 'storage_unavailable' };

export type PullResult =
  | { kind: 'ok'; payload: unknown }
  | { kind: 'missing' }
  | { kind: 'unauthenticated' }
  | { kind: 'offline' };

/** Ce qu'on envoie : les métadonnées, le contenu, et la révision de départ. */
export interface PushInput {
  drawing: Drawing;
  /** `undefined` signifie « je crois que ce dessin n'existe pas chez toi ». */
  baseRev: number | undefined;
}

export async function listDrawings(sinceRev?: number): Promise<ListResult> {
  const query = sinceRev === undefined ? '' : `?since=${sinceRev}`;
  try {
    const response = await fetch(`/api/drawings${query}`, { credentials: 'same-origin' });
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (!response.ok) return { kind: 'offline' };

    const body = await response.json();
    // Un hébergement statique peut rendre 200 avec de l'HTML : sans ce garde,
    // l'app croirait avoir reçu une liste vide et conclurait que le compte n'a
    // aucun dessin — avec le risque d'en effacer localement.
    if (!body || !Array.isArray(body.drawings)) return { kind: 'offline' };

    return {
      kind: 'ok',
      drawings: body.drawings as RemoteDrawingMeta[],
      latestRev: typeof body.latestRev === 'number' ? body.latestRev : 0,
      storageAvailable: body.storageAvailable !== false,
    };
  } catch {
    return { kind: 'offline' };
  }
}

export async function pushDrawing({ drawing, baseRev }: PushInput): Promise<PushResult> {
  try {
    const response = await fetch(`/api/drawings/${encodeURIComponent(drawing.id)}`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: drawing.id,
        name: drawing.name,
        createdAt: drawing.createdAt,
        updatedAt: drawing.updatedAt,
        baseRev,
        thumbnail: drawing.thumbnail ?? null,
        payload: toPayload(drawing),
      }),
    });

    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 503) return { kind: 'storage_unavailable' };
    if (response.status === 409) {
      const body = await response.json();
      return { kind: 'conflict', drawing: body.drawing as RemoteDrawingMeta };
    }
    if (!response.ok) return { kind: 'offline' };

    const body = await response.json();
    return { kind: 'ok', status: body.status, drawing: body.drawing as RemoteDrawingMeta };
  } catch {
    return { kind: 'offline' };
  }
}

export async function pullPayload(id: string): Promise<PullResult> {
  try {
    const response = await fetch(`/api/drawings/${encodeURIComponent(id)}/payload`, {
      credentials: 'same-origin',
    });
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 404) return { kind: 'missing' };
    if (!response.ok) return { kind: 'offline' };

    return { kind: 'ok', payload: await response.json() };
  } catch {
    return { kind: 'offline' };
  }
}

export async function deleteDrawing(id: string): Promise<'ok' | 'missing' | 'unauthenticated' | 'offline'> {
  try {
    const response = await fetch(`/api/drawings/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    });
    if (response.status === 401) return 'unauthenticated';
    if (response.status === 404) return 'missing';
    return response.ok ? 'ok' : 'offline';
  } catch {
    return 'offline';
  }
}

/**
 * Le contenu envoyé au serveur : le dessin **moins** ce qui ne voyage pas.
 *
 * - `session` (zoom, outil courant, palettes) est propre à cet appareil :
 *   l'envoyer imposerait le cadrage d'un terminal à l'autre.
 * - `thumbnail` part comme métadonnée, pour que la galerie d'un autre terminal
 *   affiche les vignettes sans télécharger tous les contenus.
 * - Les champs legacy (`strokes`, `airbrushStrokes`, `textBoxes`) sont déjà
 *   migrés vers `layers` au chargement : les republier ressusciterait un format
 *   mort et doublerait le volume.
 */
export function toPayload(drawing: Drawing): Record<string, unknown> {
  return {
    layers: drawing.layers,
    background: drawing.background,
    showGrid: drawing.showGrid,
    gridSettings: drawing.gridSettings,
    canvasConfig: drawing.canvasConfig,
    imageKeys: drawing.imageKeys,
  };
}

/**
 * Reconstruit un `Drawing` complet à partir d'un contenu distant et de ses
 * métadonnées. L'état de travail local, s'il existe, est préservé.
 */
export function fromPayload(
  meta: RemoteDrawingMeta,
  payload: unknown,
  localSession?: Drawing['session'],
): Drawing {
  const p = (payload ?? {}) as Record<string, unknown>;
  return {
    id: meta.id,
    name: meta.name,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    thumbnail: meta.thumbnail ?? undefined,
    layers: Array.isArray(p.layers) ? (p.layers as Drawing['layers']) : [],
    background: typeof p.background === 'string' ? p.background : '#ffffff',
    showGrid: p.showGrid as boolean | undefined,
    gridSettings: p.gridSettings as Drawing['gridSettings'],
    canvasConfig: p.canvasConfig as Drawing['canvasConfig'],
    imageKeys: Array.isArray(p.imageKeys) ? (p.imageKeys as string[]) : undefined,
    session: localSession,
  };
}
