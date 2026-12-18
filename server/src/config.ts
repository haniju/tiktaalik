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

// Échoue bruyamment plutôt que de coercer : une valeur mal orthographiée qui
// retomberait silencieusement sur `false` désactiverait le flag Secure du cookie
// de session en production.
function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  throw new Error(
    `Variable d'environnement ${name} invalide : "${raw}" n'est pas un booléen (true/false/1/0)`,
  );
}

const nodeEnv = envStr('NODE_ENV', 'development');

export const isProduction = nodeEnv === 'production';

export const config = {
  nodeEnv,
  // Défaut volontairement sur la loopback : le process n'est jamais exposé
  // directement, c'est le reverse proxy qui porte le TLS et la façade publique.
  // ⚠️ En conteneur derrière Traefik, il FAUT passer HOST=0.0.0.0 : depuis un
  // autre conteneur, la loopback n'est pas joignable.
  host: envStr('HOST', '127.0.0.1'),
  port: envInt('PORT', 3000),
  logLevel: envStr('LOG_LEVEL', 'info'),
  staticDir: path.resolve(envStr('STATIC_DIR', path.join(repoRoot, 'dist'))),

  // Flag `Secure` du cookie de session — consommé en phase 2.
  //
  // Piloté par l'environnement et NON par `request.protocol` / X-Forwarded-Proto,
  // bien que `trustProxy` rende ce dernier disponible : cet en-tête est falsifiable
  // par quiconque atteint le process sans passer par Traefik, et surtout un cookie
  // de session qui perdrait silencieusement son `Secure` en production serait une
  // régression invisible. L'environnement, lui, échoue de façon déterministe.
  //
  // Défaut : actif en production, inactif ailleurs — en dev le front est servi sur
  // http://localhost:5173, où un cookie `Secure` serait purement et simplement
  // refusé par le navigateur.
  cookieSecure: envBool('COOKIE_SECURE', isProduction),

  // Défaut relatif à la racine du dépôt, qui vaut `/app` dans le conteneur :
  // accordé au volume monté sur `/app/data` par docker-compose.yml.
  databasePath: resolveDatabasePath(envStr('DATABASE_PATH', path.join(repoRoot, 'data', 'tiktaalik.db'))),

  sessionSecret: requireInProduction('SESSION_SECRET'),

  oidc: {
    issuer: envStr('OIDC_ISSUER', ''),
    clientId: envStr('OIDC_CLIENT_ID', ''),
    clientSecret: envStr('OIDC_CLIENT_SECRET', ''),
    redirectUri: envStr('OIDC_REDIRECT_URI', ''),
    scopes: envStr('OIDC_SCOPES', 'openid email profile offline_access'),

    // Où l'utilisateur gère son compte — mot de passe, MFA, sessions.
    //
    // Cette page appartient à l'IdP, jamais à Tiktaalik : en OIDC l'application
    // ne voit pas le mot de passe, et c'est précisément ce qu'on achète. Le
    // changer depuis le BFF supposerait un jeton d'administration Authentik et
    // court-circuiterait ses flows, son MFA et ses politiques.
    accountUrl: envStr('ACCOUNT_URL', defaultAccountUrl(envStr('OIDC_ISSUER', ''))),
  },

  s3: {
    // Adresse interne au réseau Docker `services` en production
    // (`http://garage-garage-1:3900`) : le trafic ne quitte pas l'hôte, d'où
    // l'absence de TLS. Variable plutôt que constante parce que Garage pourra
    // être exposé publiquement — et devra alors passer en https.
    endpoint: envStr('S3_ENDPOINT', ''),
    // Garage n'a pas de notion de région, mais SigV4 en exige une dans la portée
    // de signature. Elle doit seulement être identique des deux côtés.
    region: envStr('S3_REGION', 'garage'),
    bucket: envStr('S3_BUCKET', ''),
    accessKeyId: envStr('S3_ACCESS_KEY_ID', ''),
    secretAccessKey: envStr('S3_SECRET_ACCESS_KEY', ''),
  },
} as const;

/**
 * `:memory:` est un nom spécial de SQLite, pas un chemin.
 *
 * Le résoudre en produirait un fichier bien réel — `…/server/:memory:` — qui
 * survivrait d'une exécution à l'autre. Le symptôme est déroutant : une base
 * qu'on croit vierge arrive peuplée par les essais précédents.
 */
function resolveDatabasePath(value: string): string {
  return value === ':memory:' ? value : path.resolve(value);
}

/**
 * Page « mon compte » d'Authentik, déduite de l'origine de l'issuer.
 *
 * Chemin propre à Authentik (`/if/user/`), d'où la variable d'échappement
 * `ACCOUNT_URL` : un autre IdP, ou une version qui déplacerait cette page, se
 * règle par configuration plutôt que par un correctif.
 */
function defaultAccountUrl(issuer: string): string {
  if (issuer === '') return '';
  try {
    return new URL(issuer).origin + '/if/user/#/settings';
  } catch {
    // Un issuer malformé est signalé par la découverte OIDC, avec un message qui
    // désigne sa cause. Inutile d'échouer ici sur un lien d'agrément.
    return '';
  }
}

/**
 * L'authentification ne s'active que si les quatre valeurs sont présentes.
 *
 * Tout ou rien, volontairement : une configuration à moitié renseignée produit
 * des échecs au milieu du parcours de connexion — après la redirection vers
 * l'IdP, là où l'utilisateur ne peut plus rien faire. Mieux vaut un service qui
 * annonce franchement que l'authentification est hors service.
 */
export const isAuthConfigured: boolean =
  config.oidc.issuer !== '' &&
  config.oidc.clientId !== '' &&
  config.oidc.clientSecret !== '' &&
  config.oidc.redirectUri !== '';

/**
 * Le stockage des contenus ne s'active que si les quatre valeurs sont présentes.
 *
 * Même raison que pour OIDC : une configuration à moitié renseignée échouerait
 * au moment de l'envoi d'un dessin, après que l'utilisateur a dessiné. Mieux
 * vaut que le service annonce d'emblée que la sauvegarde distante est hors
 * service — le dessin reste de toute façon en local, la synchronisation est
 * opportuniste.
 */
export const isStorageConfigured: boolean =
  config.s3.endpoint !== '' &&
  config.s3.bucket !== '' &&
  config.s3.accessKeyId !== '' &&
  config.s3.secretAccessKey !== '';

/**
 * Obligatoire en production, vide ailleurs.
 *
 * Un secret de session absent ne doit pas se traduire par une valeur par
 * défaut : des cookies signés avec une clé connue — ou vide — se forgent. En
 * développement l'absence est tolérée, le trafic n'ayant rien à protéger.
 */
function requireInProduction(name: string): string {
  const value = envStr(name, '');
  if (isProduction && value === '') {
    throw new Error(
      `Variable d'environnement ${name} manquante — obligatoire en production. ` +
        'La générer avec : openssl rand -base64 32',
    );
  }
  return value;
}
