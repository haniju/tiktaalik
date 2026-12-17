import { randomBytes } from 'node:crypto';
import type { Db } from './db.js';

/**
 * Sessions du pattern BFF.
 *
 * Le navigateur ne détient qu'un identifiant opaque. Les jetons OIDC — dont le
 * refresh token, valable 30 jours — restent ici, hors de portée de tout script
 * s'exécutant dans la page. C'est la raison d'être du BFF : un refresh token
 * dans le stockage du navigateur serait exposé à la moindre faille XSS.
 */

/** 30 jours, accordé à la validité du refresh token côté Authentik. */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * En deçà, une session consultée n'est pas prolongée en base.
 *
 * Sans ce seuil, chaque requête déclencherait une écriture pour repousser
 * l'expiration de quelques millisecondes — coûteux et sans effet utile. Une
 * heure de granularité sur une fenêtre de 30 jours est indécelable.
 */
export const TOUCH_INTERVAL_MS = 60 * 60 * 1000;

export interface SessionData {
  accessToken: string;
  refreshToken?: string;
  /** Expiration du seul access token, en millisecondes epoch. */
  accessTokenExpiresAt: number;
  email?: string;
  name?: string;
}

export interface Session {
  id: string;
  userSub: string;
  data: SessionData;
  createdAt: number;
  expiresAt: number;
}

interface SessionRow {
  id: string;
  user_sub: string;
  data: string;
  created_at: number;
  touched_at: number;
  expires_at: number;
}

/**
 * 256 bits d'aléa cryptographique.
 *
 * Volontairement pas `randomUUID()` : un UUID v4 ne porte que 122 bits
 * d'entropie et annonce son format. Un identifiant de session est deviné ou ne
 * l'est pas — autant ne pas rogner sur la marge.
 */
export function newSessionId(): string {
  return randomBytes(32).toString('hex');
}

export interface SessionStore {
  create(userSub: string, data: SessionData, now?: number): Session;
  get(id: string, now?: number): Session | null;
  update(id: string, data: SessionData): void;
  destroy(id: string): void;
  destroyAllForUser(userSub: string): number;
  purgeExpired(now?: number): number;
}

export function createSessionStore(db: Db): SessionStore {
  const insert = db.prepare(
    `INSERT INTO sessions (id, user_sub, data, created_at, touched_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const selectById = db.prepare('SELECT * FROM sessions WHERE id = ?');
  const touch = db.prepare('UPDATE sessions SET touched_at = ?, expires_at = ? WHERE id = ?');
  const updateData = db.prepare('UPDATE sessions SET data = ? WHERE id = ?');
  const deleteById = db.prepare('DELETE FROM sessions WHERE id = ?');
  const deleteByUser = db.prepare('DELETE FROM sessions WHERE user_sub = ?');
  const deleteExpired = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');

  const toSession = (row: SessionRow): Session => ({
    id: row.id,
    userSub: row.user_sub,
    data: JSON.parse(row.data) as SessionData,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  });

  return {
    create(userSub, data, now = Date.now()) {
      const session: Session = {
        id: newSessionId(),
        userSub,
        data,
        createdAt: now,
        expiresAt: now + SESSION_TTL_MS,
      };
      insert.run(session.id, userSub, JSON.stringify(data), now, now, session.expiresAt);
      return session;
    },

    get(id, now = Date.now()) {
      const row = selectById.get(id) as SessionRow | undefined;
      if (!row) return null;

      // Expirée : on la supprime au passage plutôt que d'attendre la purge.
      // Une session expirée qui traîne est une session qu'un vol d'identifiant
      // pourrait encore désigner si l'horloge reculait.
      if (row.expires_at <= now) {
        deleteById.run(id);
        return null;
      }

      // Fenêtre glissante : tant que l'utilisateur revient, la session ne
      // meurt pas. C'est ce qui évite une reconnexion complète tous les 30
      // jours, quel que soit l'usage réel.
      if (now - row.touched_at >= TOUCH_INTERVAL_MS) {
        const expiresAt = now + SESSION_TTL_MS;
        touch.run(now, expiresAt, id);
        row.touched_at = now;
        row.expires_at = expiresAt;
      }

      return toSession(row);
    },

    update(id, data) {
      updateData.run(JSON.stringify(data), id);
    },

    destroy(id) {
      deleteById.run(id);
    },

    destroyAllForUser(userSub) {
      return deleteByUser.run(userSub).changes;
    },

    purgeExpired(now = Date.now()) {
      return deleteExpired.run(now).changes;
    },
  };
}
