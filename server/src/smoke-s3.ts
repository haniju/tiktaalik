/**
 * Test de fumée du stockage, contre le vrai Garage.
 *
 * Les tests unitaires de `storage.test.ts` simulent `fetch` : ils vérifient la
 * forme des requêtes, jamais que la clé est valide ni que le bucket est
 * autorisé en écriture. Seul un aller-retour réel le prouve.
 *
 *   docker compose exec tiktaalik node dist/smoke-s3.js
 *
 * N'affiche jamais le secret, pour rester lançable sans précaution dans un
 * terminal dont l'historique est conservé.
 */
import { config, isStorageConfigured } from './config.js';
import { createObjectStore, payloadKey } from './storage.js';

const CONTENU = Buffer.from(JSON.stringify({ smoke: true, at: Date.now() }));

async function main(): Promise<void> {
  if (!isStorageConfigured) {
    console.error('✗ Stockage non configuré. Variables manquantes parmi :');
    for (const [name, value] of [
      ['S3_ENDPOINT', config.s3.endpoint],
      ['S3_BUCKET', config.s3.bucket],
      ['S3_ACCESS_KEY_ID', config.s3.accessKeyId],
      ['S3_SECRET_ACCESS_KEY', config.s3.secretAccessKey],
    ] as const) {
      console.error(`  ${value === '' ? '✗ absente' : '✓ présente'}  ${name}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(`endpoint : ${config.s3.endpoint}`);
  console.log(`bucket   : ${config.s3.bucket}`);
  console.log(`région   : ${config.s3.region}`);
  console.log(`clé      : ${config.s3.accessKeyId}`); // l'identifiant est public, le secret non
  console.log('');

  const store = createObjectStore(config.s3);
  const key = payloadKey('smoke-test', 'aller-retour', String(Date.now()));

  try {
    await store.put(key, CONTENU);
    console.log(`✓ PUT    ${key} (${CONTENU.byteLength} octets)`);

    const meta = await store.head(key);
    assert(meta !== null, 'HEAD ne trouve pas l\'objet qui vient d\'être écrit');
    assert(
      meta.size === CONTENU.byteLength,
      `taille incohérente : ${meta.size} au lieu de ${CONTENU.byteLength}`,
    );
    console.log(`✓ HEAD   ${meta.size} octets`);

    const object = await store.get(key);
    assert(object !== null, 'GET ne trouve pas l\'objet qui vient d\'être écrit');
    assert(object.body.equals(CONTENU), 'le contenu relu diffère du contenu écrit');
    console.log('✓ GET    contenu identique');

    await store.delete(key);
    assert(await store.head(key) === null, 'l\'objet survit à sa suppression');
    console.log('✓ DELETE objet absent après suppression');

    console.log('\nStockage opérationnel.');
  } catch (error) {
    console.error(`\n✗ Échec : ${(error as Error).message}`);
    console.error(diagnostic(error as Error));
    // Laisser le témoin derrière soi plutôt que de masquer l'échec par un
    // ménage qui pourrait lui-même échouer.
    process.exitCode = 1;
  }
}

/** Les causes fréquentes, et où regarder — un code S3 seul n'aide personne. */
function diagnostic(error: Error): string {
  const m = error.message;
  if (m.includes('SignatureDoesNotMatch')) {
    return '  → S3_SECRET_ACCESS_KEY ne correspond pas à S3_ACCESS_KEY_ID.\n' +
      '    Garage ne réaffiche jamais un secret : créer une nouvelle clé.';
  }
  if (m.includes('AccessDenied') || m.includes('403')) {
    return '  → La clé n\'a pas les droits sur ce bucket. Sur l\'hôte Garage :\n' +
      `    /garage bucket allow --read --write ${config.s3.bucket} --key <nom de la clé>`;
  }
  if (m.includes('NoSuchBucket') || m.includes('404')) {
    return `  → Le bucket « ${config.s3.bucket} » n'existe pas.\n` +
      `    /garage bucket create ${config.s3.bucket}`;
  }
  if (m.includes('ECONNREFUSED') || m.includes('EAI_AGAIN') || m.includes('fetch failed')) {
    return '  → Garage injoignable depuis ce conteneur. Vérifier que les deux sont\n' +
      '    sur le réseau Docker `services`, et que S3_ENDPOINT nomme le conteneur.';
  }
  return '  → Cause non reconnue. Le corps rendu par Garage est ci-dessus.';
}

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

await main();
