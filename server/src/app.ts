import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyCookie from '@fastify/cookie';
import { config } from './config.js';
import { healthRoutes } from './routes/health.js';
import { authRoutes } from './routes/auth.js';
import { drawingRoutes } from './routes/drawings.js';
import { openDatabase, type Db } from './db.js';
import { createSessionStore, type SessionStore } from './sessions.js';
import { createDrawingStore, type DrawingStore } from './drawings.js';

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
    sessions: SessionStore;
    drawings: DrawingStore;
  }
}

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: config.logLevel },
    // Le process tourne derrière un reverse proxy : sans cette option, `request.protocol`
    // vaut "http" (le saut interne) au lieu de "https". La phase 2 en dépend pour poser
    // des cookies `Secure` et pour reconstruire la redirect URI exacte attendue par Authentik.
    trustProxy: true,
  });

  // Base ouverte au démarrage : une migration qui échoue doit empêcher le
  // service de démarrer, pas se manifester à la première requête authentifiée.
  const db = openDatabase(config.databasePath);
  app.decorate('db', db);
  app.decorate('sessions', createSessionStore(db));
  app.decorate('drawings', createDrawingStore(db));
  app.addHook('onClose', async () => { db.close(); });

  // Les sessions échues ne sont jamais lues (`get` les refuse), mais elles
  // occupent le volume indéfiniment. Un passage au démarrage suffit : le
  // conteneur redémarre à chaque déploiement.
  const purged = app.sessions.purgeExpired();
  if (purged > 0) app.log.info(`${purged} session(s) expirée(s) purgée(s)`);

  // Les cookies de session sont signés : une altération est détectée avant
  // toute lecture en base. En développement, faute de SESSION_SECRET, une clé
  // aléatoire par process — les sessions ne survivent pas à un redémarrage,
  // ce qui est sans conséquence hors production.
  await app.register(fastifyCookie, {
    secret: config.sessionSecret || randomBytes(32).toString('hex'),
  });

  // Enregistrés avant le statique : `@fastify/static` pose une route wildcard
  // qui capturerait sinon les chemins d'API et /auth/callback.
  await app.register(healthRoutes, { prefix: '/api' });
  await app.register(authRoutes);
  await app.register(drawingRoutes);

  // Le front est servi par ce même process — origine unique, donc cookie de session
  // first-party en phase 2.
  //
  // Pas de fallback SPA volontairement : le front utilise HashRouter (src/App.tsx),
  // ses routes vivent dans le fragment (`/#/sketch/:id`) que le serveur ne voit jamais.
  // Un catch-all renvoyant index.html n'apporterait rien et avalerait /auth/callback
  // en phase 2.
  if (existsSync(config.staticDir)) {
    await app.register(fastifyStatic, { root: config.staticDir });
  } else {
    app.log.warn(
      `Front absent (${config.staticDir}) — API servie seule. Lancer "npm run build" à la racine du dépôt.`,
    );
  }

  return app;
}
