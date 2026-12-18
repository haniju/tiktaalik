import { AwsClient } from 'aws4fetch';
import { config, isStorageConfigured } from './config.js';

/**
 * Stockage des contenus de dessins, sur Garage (API S3).
 *
 * **Le payload est opaque pour le serveur.** Il n'est jamais ouvert, ni parsé,
 * ni fusionné : c'est un sac d'octets désigné par une clé. C'est le corollaire
 * de la décision « fusion côté client » (`docs/tracking.md`) — le BFF ignore ce
 * qu'est une couche, et une évolution du format du front n'impose aucun
 * déploiement serveur coordonné.
 *
 * **Les contenus transitent par le BFF, ils ne vont pas directement à Garage.**
 * Ce n'est pas un choix de confort : Garage n'est joignable que depuis le réseau
 * Docker interne, sans TLS et sans exposition publique. Des URL pré-signées
 * remises au navigateur pointeraient sur une adresse qu'il ne peut pas
 * atteindre. Si Garage est un jour exposé publiquement, le pré-signage
 * deviendra possible et soulagera le BFF — mais il faudra alors du TLS.
 */

/** Ce qu'on relit : les octets et ce qu'il faut pour les servir. */
export interface StoredObject {
  body: Buffer;
  contentType: string;
  size: number;
}

export interface ObjectStore {
  put(key: string, body: Buffer, contentType?: string): Promise<void>;
  get(key: string): Promise<StoredObject | null>;
  delete(key: string): Promise<void>;
  /** Existence et taille, sans rapatrier le contenu. */
  head(key: string): Promise<{ size: number } | null>;
}

/**
 * Clé d'un contenu, **toujours calculée par le serveur**.
 *
 * `userSub` en tête n'est pas décoratif : c'est le cloisonnement, prolongé du
 * SQL jusqu'aux octets. Une clé reçue d'un client ne doit jamais être écrite
 * telle quelle — `drawings/<sub d'autrui>/…` lirait le dessin du voisin, et la
 * clé primaire composite n'y pourrait rien, le contrôle ayant lieu avant elle.
 * Voir `ownsKey` pour la vérification à l'entrée.
 *
 * `token` rend la clé immuable : une nouvelle version d'un dessin écrit un
 * nouvel objet plutôt que d'écraser l'ancien. Deux terminaux qui publient en
 * même temps ne peuvent donc pas se corrompre mutuellement en cours d'envoi, et
 * la métadonnée ne désigne jamais un objet à moitié réécrit. Le prix est le
 * ménage : l'objet remplacé devient orphelin et devra être libéré.
 */
export function payloadKey(userSub: string, drawingId: string, token: string): string {
  return `drawings/${encodeKeySegment(userSub)}/${encodeKeySegment(drawingId)}/${encodeKeySegment(token)}.json`;
}

/** Cette clé appartient-elle bien à ce compte ? À vérifier sur toute clé reçue. */
export function ownsKey(userSub: string, key: string): boolean {
  return key.startsWith(`drawings/${encodeKeySegment(userSub)}/`);
}

/**
 * Un `sub` OIDC et un identifiant de dessin sont opaques : rien ne garantit
 * qu'ils ne contiennent ni `/` ni `..`. Sans échappement, un segment forgé
 * sortirait du préfixe de son propriétaire — exactement ce que le préfixe est
 * censé garantir.
 */
function encodeKeySegment(value: string): string {
  return encodeURIComponent(value);
}

class StorageUnavailableError extends Error {
  constructor() {
    super(
      'Stockage S3 non configuré — renseigner S3_ENDPOINT, S3_BUCKET, ' +
        'S3_ACCESS_KEY_ID et S3_SECRET_ACCESS_KEY.',
    );
    this.name = 'StorageUnavailableError';
  }
}

export interface StorageOptions {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export function createObjectStore(options: StorageOptions): ObjectStore {
  const client = new AwsClient({
    accessKeyId: options.accessKeyId,
    secretAccessKey: options.secretAccessKey,
    // Explicites : aws4fetch les déduit du nom d'hôte pour AWS, ce qu'un
    // `garage-garage-1` ne permet pas. Mal devinés, ils produiraient un 403
    // indiscernable d'une mauvaise clé.
    service: 's3',
    region: options.region,
  });

  // Adressage « path-style » (`/bucket/clé`) et non « virtual-hosted »
  // (`bucket.hôte/clé`) : ce dernier exigerait un DNS joker, que le réseau
  // Docker interne n'a pas.
  const base = options.endpoint.replace(/\/+$/, '');
  const urlFor = (key: string) => `${base}/${encodeURIComponent(options.bucket)}/${key}`;

  return {
    async put(key, body, contentType = 'application/json') {
      const response = await client.fetch(urlFor(key), {
        method: 'PUT',
        body,
        headers: { 'content-type': contentType },
      });
      if (!response.ok) throw await storageError('PUT', key, response);
    },

    async get(key) {
      const response = await client.fetch(urlFor(key), { method: 'GET' });
      // Absent n'est pas une panne : un contenu peut avoir été purgé alors que
      // la métadonnée survit. L'appelant doit pouvoir le distinguer.
      if (response.status === 404) return null;
      if (!response.ok) throw await storageError('GET', key, response);

      const body = Buffer.from(await response.arrayBuffer());
      return {
        body,
        contentType: response.headers.get('content-type') ?? 'application/octet-stream',
        size: body.byteLength,
      };
    },

    async delete(key) {
      const response = await client.fetch(urlFor(key), { method: 'DELETE' });
      // S3 rend 204 sur une clé absente : supprimer est idempotent, et doit le
      // rester — une reprise de ménage ne doit pas échouer sur ce qu'elle a
      // déjà fait.
      if (!response.ok && response.status !== 404) {
        throw await storageError('DELETE', key, response);
      }
    },

    async head(key) {
      const response = await client.fetch(urlFor(key), { method: 'HEAD' });
      if (response.status === 404) return null;
      if (!response.ok) throw await storageError('HEAD', key, response);
      return { size: Number(response.headers.get('content-length') ?? 0) };
    },
  };
}

/**
 * Le corps d'erreur de S3 est un XML qui nomme la cause (`SignatureDoesNotMatch`,
 * `NoSuchBucket`…). Sans lui, tout se ressemble : un 403 de clé invalide et un
 * 403 de permission manquante sur le bucket sont le même code.
 */
async function storageError(method: string, key: string, response: Response): Promise<Error> {
  let detail = '';
  try {
    detail = (await response.text()).slice(0, 500);
  } catch {
    // Corps illisible : le code de statut reste informatif.
  }
  return new Error(`S3 ${method} ${key} → HTTP ${response.status}${detail ? ` : ${detail}` : ''}`);
}

/**
 * Magasin partagé, ou `null` si le stockage n'est pas configuré.
 *
 * `null` plutôt qu'un magasin qui échouerait à l'usage : l'appelant doit décider
 * explicitement quoi faire sans stockage distant — répondre « sauvegarde
 * indisponible » sans empêcher l'app de fonctionner, le dessin vivant d'abord
 * en local.
 */
export const objectStore: ObjectStore | null = isStorageConfigured
  ? createObjectStore(config.s3)
  : null;

export function requireObjectStore(): ObjectStore {
  if (objectStore === null) throw new StorageUnavailableError();
  return objectStore;
}
