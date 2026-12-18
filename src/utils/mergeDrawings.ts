import type { Drawing, DrawLayer } from '../types';

/**
 * Fusion à trois voies de deux versions d'un même dessin.
 *
 * Appliquée quand deux terminaux ont modifié le même dessin chacun hors ligne.
 * La règle, décidée dans `docs/tracking.md` :
 *
 * - modifications portant sur des **couches différentes** → fusion silencieuse ;
 * - modifications portant sur les **mêmes couches** → on demande à l'utilisateur.
 *
 * **Pourquoi un ancêtre commun est indispensable.** Une couche présente d'un
 * côté et absente de l'autre est ambiguë : *ajoutée ici* ou *effacée là-bas* ?
 * Les deux produisent la même différence et appellent des décisions opposées.
 * D'où `base`, l'empreinte de l'état depuis lequel les deux ont divergé.
 *
 * **Pourquoi des empreintes et non une copie du dessin.** Conserver l'ancêtre
 * entier doublerait l'occupation IndexedDB — et c'est elle qui a déjà été
 * évincée une fois sur un terminal. Un dictionnaire `id → empreinte` pèse
 * quelques octets par couche au lieu des tableaux de points, et suffit : croisé
 * avec les deux versions complètes, il donne exactement qui a fait quoi.
 *
 * Ce module est **pur** : aucune E/S, aucun accès réseau. Il décide, il
 * n'applique rien.
 */

/** L'ancêtre commun, réduit à ce qu'il faut pour comparer. */
export type LayerFingerprints = Record<string, string>;

export interface MergeInput {
  /** Empreintes de l'état depuis lequel les deux versions ont divergé. */
  base: LayerFingerprints;
  /** La version de cet appareil. */
  local: Drawing;
  /** La version que le serveur détient. */
  remote: Drawing;
}

export type MergeOutcome =
  /** Rien à faire : les deux versions disent la même chose. */
  | { status: 'identical' }
  /** Fusion réussie, personne n'a rien perdu. */
  | { status: 'merged'; drawing: Drawing }
  /**
   * Les deux ont touché aux mêmes couches. On ne devine pas : `overlapping`
   * nomme les couches en cause, pour que l'écran d'arbitrage puisse les
   * désigner plutôt que de parler d'un conflit abstrait.
   */
  | { status: 'conflict'; overlapping: string[] };

/**
 * Empreinte d'une couche — stable, synchrone, et compatible Chrome 69.
 *
 * `crypto.subtle.digest` serait plus robuste mais est asynchrone, ce qui
 * contaminerait tous les appelants pour un gain nul ici : on compare des
 * couches qu'on détient déjà, on ne se défend contre personne. Deux fonctions
 * 32 bits indépendantes (FNV-1a et djb2) sont concaténées : 64 bits de sortie,
 * assez pour que deux couches distinctes ne se confondent jamais en pratique.
 */
export function fingerprint(layer: DrawLayer): string {
  return hash(layer);
}

function hash(value: unknown): string {
  const text = stableStringify(value);
  return fnv1a(text).toString(16) + '-' + djb2(text).toString(16);
}

export function fingerprintAll(layers: DrawLayer[]): LayerFingerprints {
  const out: LayerFingerprints = {};
  for (const layer of layers) out[layer.id] = fingerprint(layer);
  return out;
}

/**
 * Empreinte des champs **sans structure interne** du dessin.
 *
 * Ils ne participent pas à la fusion — ils sont arbitrés au dernier écrivain —
 * mais ils doivent être détectés comme un changement : sans cela, renommer un
 * dessin ou changer son fond ne déclencherait aucune synchronisation, et la
 * modification resterait sur l'appareil indéfiniment.
 *
 * `session` en est exclu à dessein : zoom, outil courant et palettes sont
 * propres à cet appareil et ne voyagent pas. Les y inclure déclencherait une
 * synchronisation à chaque changement de zoom.
 */
export function fingerprintMeta(drawing: Drawing): string {
  return hash({
    name: drawing.name,
    background: drawing.background,
    showGrid: drawing.showGrid,
    gridSettings: drawing.gridSettings,
    canvasConfig: drawing.canvasConfig,
  });
}

export function mergeDrawings({ base, local, remote }: MergeInput): MergeOutcome {
  const localPrints = fingerprintAll(local.layers);
  const remotePrints = fingerprintAll(remote.layers);

  // Les deux versions disent déjà la même chose — y compris lorsqu'elles ont
  // divergé de l'ancêtre *de la même façon*, ce qui arrive à chaque fois qu'un
  // terminal reprend une fusion publiée par l'autre. Sortir ici évite de
  // republier un contenu identique, ce qui consommerait une révision et
  // forcerait un échange inutile à tous les autres terminaux.
  if (sameFingerprints(localPrints, remotePrints) && fingerprintMeta(local) === fingerprintMeta(remote)) {
    return { status: 'identical' };
  }

  const localChanges = changesAgainst(base, localPrints);
  const remoteChanges = changesAgainst(base, remotePrints);

  // Les deux ont fait exactement la même chose à une couche : ce n'est pas un
  // désaccord. Le cas se produit à chaque reprise d'une fusion déjà publiée par
  // l'autre terminal — sans cette exemption, la synchronisation ne convergerait
  // jamais, chaque appareil redemandant un arbitrage sur le travail de l'autre.
  const overlapping = [...localChanges].filter(
    id => remoteChanges.has(id) && localPrints[id] !== remotePrints[id],
  );

  if (overlapping.length > 0) {
    return { status: 'conflict', overlapping: overlapping.sort() };
  }

  return { status: 'merged', drawing: buildMerged(base, local, remote, localChanges, remoteChanges) };
}

function sameFingerprints(a: LayerFingerprints, b: LayerFingerprints): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/** Les identifiants dont l'état diffère de l'ancêtre : ajoutés, retirés ou modifiés. */
function changesAgainst(base: LayerFingerprints, now: LayerFingerprints): Set<string> {
  const changed = new Set<string>();
  for (const id of Object.keys(now)) {
    if (base[id] !== now[id]) changed.add(id);
  }
  for (const id of Object.keys(base)) {
    if (!(id in now)) changed.add(id); // retirée
  }
  return changed;
}

function buildMerged(
  base: LayerFingerprints,
  local: Drawing,
  remote: Drawing,
  localChanges: Set<string>,
  remoteChanges: Set<string>,
): Drawing {
  const localById = byId(local.layers);
  const remoteById = byId(remote.layers);

  /**
   * Une couche de l'ancêtre a-t-elle été retirée par l'un des deux ?
   *
   * Il suffit d'un seul : effacer est une intention explicite, et la
   * ressusciter parce que l'autre terminal l'a simplement conservée sans y
   * toucher reviendrait à annuler une décision de l'utilisateur.
   */
  const removed = (id: string) =>
    (localChanges.has(id) && !localById.has(id)) ||
    (remoteChanges.has(id) && !remoteById.has(id));

  /** La version retenue : celle du côté qui l'a modifiée. */
  const pick = (id: string): DrawLayer | undefined =>
    (localChanges.has(id) ? localById.get(id) : undefined) ??
    (remoteChanges.has(id) ? remoteById.get(id) : undefined) ??
    remoteById.get(id) ??
    localById.get(id);

  const layers: DrawLayer[] = [];
  const placed = new Set<string>();

  // 1. Les couches de l'ancêtre, dans l'ordre de l'ancêtre. L'ordre de pile est
  //    le z-index réel : le préserver, c'est préserver le dessin tel qu'il était.
  //    `remote` sert de référence d'ordre, les deux côtés partageant l'ancêtre.
  const baseOrder = remote.layers.filter(l => l.id in base).map(l => l.id);
  for (const id of baseOrder) {
    if (removed(id)) continue;
    const layer = pick(id);
    if (layer) { layers.push(layer); placed.add(id); }
  }

  // 2. Puis les nouvelles couches : celles du serveur, puis les locales.
  //
  //    L'ordre importe moins que son **déterminisme**. Celui-ci converge :
  //    l'appareil qui publie cette fusion la verra reprise telle quelle par
  //    l'autre, dont les ajouts y figurent déjà — la seconde fusion ne trouve
  //    plus rien de neuf et ne réordonne donc rien. Une règle qui dépendrait de
  //    l'horloge ou du hasard ferait diverger les deux piles, et chaque
  //    synchronisation relancerait un conflit contre elle-même.
  for (const source of [remote.layers, local.layers]) {
    for (const layer of source) {
      if (placed.has(layer.id) || layer.id in base || removed(layer.id)) continue;
      layers.push(layer);
      placed.add(layer.id);
    }
  }

  // Les valeurs uniques n'ont pas de structure interne : aucune fusion n'a de
  // sens. Dernier écrivain — elles se voient d'un coup d'œil et se corrigent en
  // deux secondes, contrairement à un tracé perdu.
  const latest = remote.updatedAt > local.updatedAt ? remote : local;

  return {
    ...latest,
    id: local.id,
    layers,
    // La création appartient au dessin, pas à la version qui gagne l'arbitrage.
    createdAt: Math.min(local.createdAt, remote.createdAt),
    updatedAt: Math.max(local.updatedAt, remote.updatedAt),
    // Les clés d'images des deux côtés : une image dont la clé disparaîtrait
    // serait nettoyée comme orpheline alors qu'une couche la référence encore.
    imageKeys: unique([...(local.imageKeys ?? []), ...(remote.imageKeys ?? [])]),
    // État de travail propre à cet appareil (zoom, outil courant) : il ne se
    // synchronise pas, et celui d'en face n'a rien à faire ici.
    session: local.session,
  };
}

function byId(layers: DrawLayer[]): Map<string, DrawLayer> {
  const map = new Map<string, DrawLayer>();
  for (const layer of layers) map.set(layer.id, layer);
  return map;
}

function unique(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (!seen.has(value)) { seen.add(value); out.push(value); }
  }
  return out;
}

/**
 * JSON aux clés triées.
 *
 * `JSON.stringify` suit l'ordre d'insertion des propriétés : deux couches
 * identiques construites par des chemins de code différents produiraient des
 * chaînes différentes, donc des empreintes différentes, donc un conflit
 * fantôme. Le tri rend l'empreinte indépendante de la provenance.
 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return '{' + keys
    .filter(k => record[k] !== undefined)
    .map(k => JSON.stringify(k) + ':' + stableStringify(record[k]))
    .join(',') + '}';
}

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    // Équivalent de `hash *= 16777619` en arithmétique 32 bits, sans dépasser
    // la précision des entiers flottants.
    hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
  }
  return hash >>> 0;
}

function djb2(text: string): number {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = (((hash << 5) + hash) ^ text.charCodeAt(i)) >>> 0;
  }
  return hash >>> 0;
}
