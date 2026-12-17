/**
 * Demande à l'agent utilisateur de marquer le stockage de l'origine comme
 * « persistant ».
 *
 * Sans ce marquage, IndexedDB est en mode « best-effort » : Android/Chrome peut
 * purger la base sans prévenir quand l'appareil manque de place, et un nettoyage
 * de cache système suffit à tout effacer. C'est ce qui a fait disparaître les
 * dessins d'un terminal beta (base vidée, 1761 octets restants).
 *
 * Sur un PWA installé, Chrome accorde généralement la permission sans prompt.
 * En onglet simple elle peut être refusée — on ne peut alors rien forcer, d'où
 * l'importance de l'export manuel en complément.
 */

export type PersistResult = 'persisted' | 'denied' | 'unsupported';

export async function requestPersistentStorage(): Promise<PersistResult> {
  // Chrome 69 : navigator.storage existe, mais persist() peut manquer selon le
  // contexte (http non sécurisé notamment).
  if (!navigator.storage || typeof navigator.storage.persist !== 'function') {
    return 'unsupported';
  }

  try {
    // Déjà accordé lors d'un lancement précédent : ne pas redemander.
    if (typeof navigator.storage.persisted === 'function') {
      const already = await navigator.storage.persisted();
      if (already) return 'persisted';
    }

    const granted = await navigator.storage.persist();
    return granted ? 'persisted' : 'denied';
  } catch {
    return 'unsupported';
  }
}
