import type { Db } from './db.js';

/**
 * Métadonnées des dessins, cloisonnées par compte.
 *
 * **Ce module est un magasin, pas une politique.** Il n'arbitre aucun conflit :
 * la règle qui décide, entre deux versions d'un même dessin, laquelle gagne
 * n'est pas tranchée (voir `docs/tracking.md`). Elle vivra dans la couche HTTP,
 * qui dispose du contexte pour le faire. Ici, `upsert` écrit ce qu'on lui donne
 * et rend l'état précédent, précisément pour qu'une telle règle puisse être
 * appliquée au-dessus sans réécrire ce fichier.
 *
 * Toutes les méthodes prennent `userSub` en premier argument : ce n'est pas une
 * commodité mais le cloisonnement lui-même, accordé à la clé primaire composite
 * `(user_sub, id)`. Il n'existe pas de chemin d'accès qui ne nomme pas son
 * propriétaire.
 */

export interface DrawingMeta {
  id: string;
  name: string;
  createdAt: number;
  /** Horodatage du client : c'est lui qui a vu la modification. */
  updatedAt: number;
  /** Non nul si le dessin est supprimé. */
  deletedAt: number | null;
  /** Révision serveur, strictement croissante par compte. */
  rev: number;
  payloadKey: string | null;
  payloadSize: number | null;
  thumbnail: string | null;
}

/** Ce qu'un client envoie. `rev` est attribué par le serveur, jamais reçu. */
export interface DrawingInput {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  payloadKey?: string | null;
  payloadSize?: number | null;
  thumbnail?: string | null;
}

interface DrawingRow {
  id: string;
  name: string;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  rev: number;
  payload_key: string | null;
  payload_size: number | null;
  thumbnail: string | null;
}

export interface ListOptions {
  /**
   * Ne rendre que ce qui a changé au-delà de cette révision.
   *
   * Les dessins supprimés sont inclus : sans eux, un client hors ligne ne
   * pourrait jamais apprendre qu'un dessin a disparu depuis un autre terminal.
   */
  sinceRev?: number;
  /** Inclure les supprimés même lors d'une liste complète. Défaut : non. */
  includeDeleted?: boolean;
}

export interface DrawingStore {
  list(userSub: string, options?: ListOptions): DrawingMeta[];
  get(userSub: string, id: string): DrawingMeta | null;
  /**
   * Pas de paramètre d'horloge : `updated_at` vient du client, qui seul a vu la
   * modification se produire, et `rev` donne déjà l'ordre côté serveur.
   */
  upsert(userSub: string, input: DrawingInput): { meta: DrawingMeta; previous: DrawingMeta | null };
  softDelete(userSub: string, id: string, now?: number): DrawingMeta | null;
  /** Plus haute révision attribuée à ce compte. 0 si le compte n'a rien. */
  latestRev(userSub: string): number;
  countForUser(userSub: string): number;
}

function toMeta(row: DrawingRow): DrawingMeta {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    rev: row.rev,
    payloadKey: row.payload_key,
    payloadSize: row.payload_size,
    thumbnail: row.thumbnail,
  };
}

const COLUMNS = `id, name, created_at, updated_at, deleted_at, rev, payload_key, payload_size, thumbnail`;

export function createDrawingStore(db: Db): DrawingStore {
  const selectOne = db.prepare(
    `SELECT ${COLUMNS} FROM drawings WHERE user_sub = ? AND id = ?`,
  );
  const selectAll = db.prepare(
    `SELECT ${COLUMNS} FROM drawings WHERE user_sub = ? AND deleted_at IS NULL ORDER BY updated_at DESC`,
  );
  const selectAllWithDeleted = db.prepare(
    `SELECT ${COLUMNS} FROM drawings WHERE user_sub = ? ORDER BY updated_at DESC`,
  );
  const selectSince = db.prepare(
    `SELECT ${COLUMNS} FROM drawings WHERE user_sub = ? AND rev > ? ORDER BY rev ASC`,
  );
  const selectMaxRev = db.prepare(
    `SELECT COALESCE(MAX(rev), 0) AS rev FROM drawings WHERE user_sub = ?`,
  );
  const countRows = db.prepare(
    `SELECT COUNT(*) AS n FROM drawings WHERE user_sub = ? AND deleted_at IS NULL`,
  );
  const insert = db.prepare(
    `INSERT INTO drawings (user_sub, id, name, created_at, updated_at, deleted_at, rev, payload_key, payload_size, thumbnail)
     VALUES (@userSub, @id, @name, @createdAt, @updatedAt, NULL, @rev, @payloadKey, @payloadSize, @thumbnail)`,
  );
  const update = db.prepare(
    `UPDATE drawings
        SET name = @name, updated_at = @updatedAt, rev = @rev,
            payload_key = @payloadKey, payload_size = @payloadSize, thumbnail = @thumbnail,
            deleted_at = NULL
      WHERE user_sub = @userSub AND id = @id`,
  );
  const markDeleted = db.prepare(
    `UPDATE drawings SET deleted_at = ?, rev = ? WHERE user_sub = ? AND id = ?`,
  );

  /**
   * Prochaine révision du compte.
   *
   * Dérivée du maximum plutôt que d'un compteur séparé : une seule source de
   * vérité, et rien à réparer si une ligne est supprimée ou restaurée à la main.
   * Appelée dans la transaction de l'écriture, elle ne peut pas être doublée.
   */
  const nextRev = (userSub: string): number =>
    (selectMaxRev.get(userSub) as { rev: number }).rev + 1;

  return {
    list(userSub, options = {}) {
      if (options.sinceRev !== undefined) {
        return (selectSince.all(userSub, options.sinceRev) as DrawingRow[]).map(toMeta);
      }
      const statement = options.includeDeleted ? selectAllWithDeleted : selectAll;
      return (statement.all(userSub) as DrawingRow[]).map(toMeta);
    },

    get(userSub, id) {
      const row = selectOne.get(userSub, id) as DrawingRow | undefined;
      return row ? toMeta(row) : null;
    },

    upsert(userSub, input) {
      // Transaction : lire la révision courante puis écrire doivent être
      // indivisibles, sous peine d'attribuer deux fois la même à ce compte.
      const run = db.transaction(() => {
        const existingRow = selectOne.get(userSub, input.id) as DrawingRow | undefined;
        const previous = existingRow ? toMeta(existingRow) : null;
        const rev = nextRev(userSub);

        const params = {
          userSub,
          id: input.id,
          name: input.name,
          // `created_at` d'origine conservé : une réécriture n'invente pas une
          // nouvelle date de création.
          createdAt: previous ? previous.createdAt : input.createdAt,
          updatedAt: input.updatedAt,
          rev,
          payloadKey: input.payloadKey ?? null,
          payloadSize: input.payloadSize ?? null,
          thumbnail: input.thumbnail ?? null,
        };

        if (previous) {
          update.run(params);
        } else {
          insert.run(params);
        }

        const row = selectOne.get(userSub, input.id) as DrawingRow;
        return { meta: toMeta(row), previous };
      });

      return run();
    },

    softDelete(userSub, id, now = Date.now()) {
      const run = db.transaction(() => {
        const existing = selectOne.get(userSub, id) as DrawingRow | undefined;
        if (!existing) return null;
        // Déjà supprimé : ne pas consommer une révision pour une non-action,
        // sinon un client qui réémet une suppression ferait avancer le curseur
        // de synchronisation de tous les autres sans rien leur apprendre.
        if (existing.deleted_at !== null) return toMeta(existing);

        markDeleted.run(now, nextRev(userSub), userSub, id);
        return toMeta(selectOne.get(userSub, id) as DrawingRow);
      });

      return run();
    },

    latestRev(userSub) {
      return (selectMaxRev.get(userSub) as { rev: number }).rev;
    },

    countForUser(userSub) {
      return (countRows.get(userSub) as { n: number }).n;
    },
  };
}
