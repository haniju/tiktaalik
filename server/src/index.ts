import { buildApp } from './app.js';
import { config } from './config.js';

const app = await buildApp();

// Arrêt propre : systemd envoie SIGTERM à chaque redéploiement, on laisse les
// requêtes en vol se terminer plutôt que de couper les connexions.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.log.info(`${signal} reçu — arrêt du serveur`);
    app.close().then(
      () => process.exit(0),
      (err: unknown) => {
        app.log.error(err);
        process.exit(1);
      },
    );
  });
}

try {
  await app.listen({ port: config.port, host: config.host });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
