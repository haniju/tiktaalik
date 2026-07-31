import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

// `src/` (exécuté par tsx) et `dist/` (compilé par tsc) sont au même niveau sous `server/` :
// la remontée vers la racine du dépôt est donc identique dans les deux modes.
const repoRoot = path.resolve(moduleDir, '..', '..');

function envStr(name: string, fallback: string): string {
  const raw = process.env[name];
  return raw === undefined || raw === '' ? fallback : raw;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) {
    throw new Error(`Variable d'environnement ${name} invalide : "${raw}" n'est pas un entier`);
  }
  return parsed;
}

export const config = {
  nodeEnv: envStr('NODE_ENV', 'development'),
  // Défaut volontairement sur la loopback : le process n'est jamais exposé
  // directement, c'est le reverse proxy qui porte le TLS et la façade publique.
  host: envStr('HOST', '127.0.0.1'),
  port: envInt('PORT', 3000),
  logLevel: envStr('LOG_LEVEL', 'info'),
  staticDir: path.resolve(envStr('STATIC_DIR', path.join(repoRoot, 'dist'))),
} as const;

export const isProduction = config.nodeEnv === 'production';
