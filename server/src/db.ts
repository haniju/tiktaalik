import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export type Db = Database.Database;

/**
 * Migrations appliquées dans l'ordre, une fois chacune.
 *
 * `user_version` est un entier stocké dans le fichier SQLite lui-même : pas de
 * table de suivi à gérer, et la valeur survit à toute copie du fichier. Ajouter
 * une migration = ajouter une entrée à la fin de ce tableau, jamais modifier
 * une entrée existante — une base déjà migrée ne la rejouerait pas.
 */
const MIGRATIONS: string[] = [
  // 1 — sessions du pattern BFF. Les jetons OIDC restent côté serveur ; le
  // navigateur ne reçoit qu'un identifiant opaque.
  `
  CREATE TABLE sessions (
    id            TEXT PRIMARY KEY,
    user_sub      TEXT NOT NULL,
    data          TEXT NOT NULL,
    created_at    INTEGER NOT NULL,
    touched_at    INTEGER NOT NULL,
    expires_at    INTEGER NOT NULL
  );
  CREATE INDEX idx_sessions_expires_at ON sessions (expires_at);
  CREATE INDEX idx_sessions_user_sub   ON sessions (user_sub);
  `,
];

/**
 * Ouvre la base et applique les migrations manquantes.
 *
 * Le dossier parent est créé si besoin : dans le conteneur, `/app/data` est un
 * volume monté dont le contenu n'est pas celui de l'image.
 */
export function openDatabase(file: string): Db {
  if (file !== ':memory:') {
    mkdirSync(path.dirname(file), { recursive: true });
  }

  const db = new Database(file);

  // WAL : les lectures ne bloquent plus les écritures. Sur un volume Docker à
  // un seul process c'est surtout une protection contre la corruption en cas
  // d'arrêt brutal du conteneur.
  db.pragma('journal_mode = WAL');
  // Sans clé étrangère active, SQLite accepte silencieusement les références
  // orphelines — comportement par défaut hérité, à désactiver explicitement.
  db.pragma('foreign_keys = ON');

  migrate(db);
  return db;
}

export function migrate(db: Db): number {
  const current = db.pragma('user_version', { simple: true }) as number;

  for (let version = current; version < MIGRATIONS.length; version++) {
    const sql = MIGRATIONS[version];
    // Une migration partiellement appliquée laisserait la base dans un état
    // qu'aucune exécution ultérieure ne rattraperait : tout ou rien.
    db.transaction(() => {
      db.exec(sql);
      db.pragma(`user_version = ${version + 1}`);
    })();
  }

  return MIGRATIONS.length;
}
