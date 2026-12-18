import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { readSession } from './auth.js';
import { payloadKey, requireObjectStore, objectStore } from '../storage.js';
import type { DrawingMeta } from '../drawings.js';

/**
 * Routes de synchronisation des dessins.
 *
 * Trois invariants gouvernent ce fichier :
 *
 * 1. **Aucune route ne nomme un dessin sans nommer son propriétaire.** Le `sub`
 *    vient toujours de la session, jamais du corps ni de l'URL. Un identifiant
 *    de dessin reçu d'un client n'est donc qu'un identifiant *dans son propre
 *    espace* — il ne peut pas désigner le dessin d'autrui.
 * 2. **Le serveur n'ouvre jamais un contenu.** Il le reçoit, le range, le rend.
 *    Voir `storage.ts`.
 * 3. **Rien n'est téléversé avant que le conflit soit écarté**, et ce qui l'a
 *    été malgré tout est repris. Voir `PUT` ci-dessous.
 */

/**
 * Un dessin chargé peut être volumineux : tracés au stylet échantillonnés à
 * ~120 Hz, images importées en base64. La limite par défaut de Fastify (1 Mio)
 * rejetterait des dessins ordinaires avec un message peu parlant. Posée par
 * route plutôt que globalement : les routes d'authentification n'ont aucune
 * raison d'accepter 16 Mio.
 */
const MAX_BODY_BYTES = 16 * 1024 * 1024;

/** La vignette vit en SQLite, pas dans S3 : elle doit rester petite. */
const MAX_THUMBNAIL_BYTES = 256 * 1024;

export async function drawingRoutes(app: FastifyInstance): Promise<void> {
  if (objectStore === null) {
    app.log.warn(
      'Stockage S3 non configuré — les dessins peuvent être listés, mais ni envoyés ni relus',
    );
  }

  /**
   * Le `sub` de l'appelant, ou `null` après avoir répondu 401.
   *
   * Pas de renouvellement de jeton OIDC ici, délibérément : la session locale
   * (fenêtre glissante de 30 jours) suffit à autoriser l'accès aux données, et
   * `/api/me` — appelé à l'ouverture puis toutes les 5 minutes — porte déjà ce
   * renouvellement. Le faire aussi à chaque requête de synchronisation
   * multiplierait les appels à Authentik sans rien apprendre de plus.
   */
  const requireUser = (request: FastifyRequest, reply: FastifyReply): string | null => {
    const session = readSession(app, request);
    if (!session) {
      reply.code(401).send({ error: 'not_authenticated' });
      return null;
    }
    return session.userSub;
  };

  app.get('/api/drawings', async (request, reply) => {
    const userSub = requireUser(request, reply);
    if (!userSub) return;

    const { since } = request.query as { since?: string };
    const sinceRev = parseSince(since);
    if (sinceRev === 'invalid') {
      return reply.code(400).send({ error: 'invalid_since' });
    }

    const drawings = app.drawings.list(
      userSub,
      sinceRev === null ? { includeDeleted: false } : { sinceRev },
    );

    return reply.send({
      drawings: drawings.map(toWire),
      // Le curseur à renvoyer au prochain appel. Pris APRÈS la liste : s'il
      // était pris avant, une écriture concurrente serait sautée pour toujours.
      latestRev: app.drawings.latestRev(userSub),
      // Un client qui ignore cela réessaierait indéfiniment des envois voués à
      // échouer, sans jamais comprendre pourquoi.
      storageAvailable: objectStore !== null,
    });
  });

  app.get('/api/drawings/:id/payload', async (request, reply) => {
    const userSub = requireUser(request, reply);
    if (!userSub) return;

    const { id } = request.params as { id: string };
    const meta = app.drawings.get(userSub, id);
    if (!meta || meta.deletedAt !== null || meta.payloadKey === null) {
      return reply.code(404).send({ error: 'not_found' });
    }

    let store;
    try {
      store = requireObjectStore();
    } catch {
      return reply.code(503).send({ error: 'storage_unavailable' });
    }

    const object = await store.get(meta.payloadKey);
    // Métadonnée présente, contenu absent : incohérence réelle, pas un 404
    // ordinaire. Le client ne doit surtout pas en conclure que le dessin
    // n'existe pas et le supprimer localement.
    if (!object) {
      request.log.error({ id, key: meta.payloadKey }, 'contenu manquant pour une métadonnée existante');
      return reply.code(502).send({ error: 'payload_missing' });
    }

    reply.header('content-type', object.contentType);
    // Les clés sont immuables : un contenu donné ne change jamais.
    reply.header('cache-control', 'private, max-age=31536000, immutable');
    return reply.send(object.body);
  });

  app.put<{ Params: { id: string } }>(
    '/api/drawings/:id',
    { bodyLimit: MAX_BODY_BYTES },
    async (request, reply) => {
      const userSub = requireUser(request, reply);
      if (!userSub) return;

      const { id } = request.params;
      const parsed = parseBody(request.body, id);
      if ('error' in parsed) return reply.code(400).send({ error: parsed.error });

      let store;
      try {
        store = requireObjectStore();
      } catch {
        return reply.code(503).send({ error: 'storage_unavailable' });
      }

      // Pré-contrôle : écarter le conflit AVANT de téléverser. Il ne remplace
      // pas celui du magasin — seul ce dernier, dans sa transaction, est à
      // l'abri d'une course — mais il évite d'écrire dans Garage un contenu
      // qu'on s'apprête à refuser, et donc d'y laisser un orphelin.
      const current = app.drawings.get(userSub, id);
      if (current && parsed.baseRev !== current.rev) {
        return reply.code(409).send({ error: 'conflict', drawing: toWire(current) });
      }

      const key = payloadKey(userSub, id, randomBytes(16).toString('hex'));
      await store.put(key, parsed.payload);

      const result = app.drawings.upsert(userSub, {
        id,
        name: parsed.name,
        createdAt: parsed.createdAt,
        updatedAt: parsed.updatedAt,
        baseRev: parsed.baseRev,
        payloadKey: key,
        payloadSize: parsed.payload.byteLength,
        thumbnail: parsed.thumbnail,
      });

      if (result.status === 'conflict') {
        // Course perdue entre le pré-contrôle et l'écriture : reprendre le
        // contenu qu'on vient d'écrire, il n'est référencé par rien.
        await discard(app, key, 'contenu orphelin après conflit concurrent');
        return reply.code(409).send({ error: 'conflict', drawing: toWire(result.meta) });
      }

      // L'ancien contenu n'est plus référencé. Au pire il survit en orphelin :
      // mieux vaut ça qu'un échec de ménage faisant échouer un envoi réussi.
      const stale = result.previous?.payloadKey;
      if (stale && stale !== key) {
        await discard(app, stale, 'contenu remplacé');
      }

      return reply.code(result.status === 'created' ? 201 : 200)
        .send({ status: result.status, drawing: toWire(result.meta) });
    },
  );

  app.delete('/api/drawings/:id', async (request, reply) => {
    const userSub = requireUser(request, reply);
    if (!userSub) return;

    const { id } = request.params as { id: string };
    const meta = app.drawings.softDelete(userSub, id);
    if (!meta) return reply.code(404).send({ error: 'not_found' });

    // Le contenu S3 n'est PAS supprimé ici. La suppression est douce : elle doit
    // pouvoir être annulée, et surtout le contenu ne peut être libéré qu'une
    // fois que tous les terminaux connus ont vu la suppression — sinon l'un
    // d'eux redemanderait un contenu disparu. Voir docs/tracking.md, la purge
    // reste à décider.
    return reply.send({ drawing: toWire(meta) });
  });
}

/** Ménage au mieux : un échec ici ne doit jamais faire échouer la requête. */
async function discard(app: FastifyInstance, key: string, why: string): Promise<void> {
  try {
    await requireObjectStore().delete(key);
  } catch (err) {
    app.log.warn({ err, key }, `${why} — suppression impossible, orphelin laissé en place`);
  }
}

/** `payloadKey` est un détail d'implémentation du serveur : il ne sort jamais. */
function toWire(meta: DrawingMeta): Omit<DrawingMeta, 'payloadKey'> {
  const { payloadKey: _ignored, ...rest } = meta;
  return rest;
}

/** `null` = liste complète ; `'invalid'` = à refuser plutôt qu'à deviner. */
function parseSince(raw: string | undefined): number | null | 'invalid' {
  if (raw === undefined || raw === '') return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) return 'invalid';
  return value;
}

interface ParsedBody {
  name: string;
  createdAt: number;
  updatedAt: number;
  baseRev: number | undefined;
  thumbnail: string | null;
  payload: Buffer;
}

/**
 * Valide le corps reçu. Rien n'est coercé : un champ mal typé est refusé plutôt
 * que converti, faute de quoi un `updatedAt` reçu comme chaîne s'écrirait en
 * base et fausserait l'ordre de la galerie sans erreur visible.
 */
function parseBody(body: unknown, id: string): ParsedBody | { error: string } {
  if (typeof body !== 'object' || body === null) return { error: 'invalid_body' };
  const b = body as Record<string, unknown>;

  // Un corps qui nomme un autre dessin que l'URL est une incohérence du client,
  // pas une intention à interpréter.
  if (b.id !== undefined && b.id !== id) return { error: 'id_mismatch' };

  if (typeof b.name !== 'string') return { error: 'invalid_name' };
  if (!isTimestamp(b.createdAt)) return { error: 'invalid_createdAt' };
  if (!isTimestamp(b.updatedAt)) return { error: 'invalid_updatedAt' };

  if (b.baseRev !== undefined && (!Number.isInteger(b.baseRev) || (b.baseRev as number) < 0)) {
    return { error: 'invalid_baseRev' };
  }

  if (b.payload === undefined) return { error: 'missing_payload' };

  let thumbnail: string | null = null;
  if (b.thumbnail !== undefined && b.thumbnail !== null) {
    if (typeof b.thumbnail !== 'string') return { error: 'invalid_thumbnail' };
    if (Buffer.byteLength(b.thumbnail) > MAX_THUMBNAIL_BYTES) return { error: 'thumbnail_too_large' };
    thumbnail = b.thumbnail;
  }

  // Ré-sérialisé plutôt que transmis tel quel : le serveur ne regarde pas
  // DANS le contenu, mais il doit en produire des octets stables, et il ne peut
  // pas rendre la portion brute du corps que Fastify a déjà parsée.
  return {
    name: b.name,
    createdAt: b.createdAt as number,
    updatedAt: b.updatedAt as number,
    baseRev: b.baseRev as number | undefined,
    thumbnail,
    payload: Buffer.from(JSON.stringify(b.payload)),
  };
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
