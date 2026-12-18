/**
 * Journal de diagnostic.
 *
 * Né d'un blocage au démarrage qu'aucune console ne montrait : l'app restait
 * sur « Chargement » sans erreur, parce qu'une promesse ne se résolvait jamais.
 * Une promesse en attente ne laisse aucune trace — d'où ce journal, qui note ce
 * qui *commence* autant que ce qui finit. Une étape commencée sans fin est
 * exactement le symptôme qu'on cherchait à voir.
 *
 * Il vit en mémoire et se recopie dans `localStorage` : il doit survivre à un
 * rechargement, puisque le symptôme empêche souvent d'atteindre l'écran qui
 * l'afficherait. `localStorage` et non IndexedDB, délibérément — diagnostiquer
 * IndexedDB avec IndexedDB ne marcherait pas le jour où c'est elle qui est en
 * cause.
 *
 * Sur mobile il n'y a pas de console : `DebugScreen` affiche ce journal.
 */

export interface DebugEntry {
  at: number;
  scope: string;
  message: string;
  data?: unknown;
}

const STORAGE_KEY = 'tk_debug_log';
/** Assez pour couvrir plusieurs démarrages, assez peu pour ne pas peser. */
const MAX_ENTRIES = 300;

let entries: DebugEntry[] = load();
let flushTimer: number | null = null;

function load(): DebugEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * L'écriture est différée : une passe de synchronisation produit des dizaines
 * d'entrées, et `localStorage` est synchrone — l'écrire à chaque ligne
 * bloquerait le fil principal pendant le démarrage, précisément le moment qu'on
 * cherche à observer.
 */
function scheduleFlush(): void {
  if (flushTimer !== null) return;
  flushTimer = window.setTimeout(() => {
    flushTimer = null;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    } catch {
      // Quota plein : le journal n'est pas assez important pour empêcher quoi
      // que ce soit. Il reste disponible en mémoire pour cette session.
    }
  }, 400);
}

export function logDebug(scope: string, message: string, data?: unknown): void {
  entries.push({ at: Date.now(), scope, message, data: data === undefined ? undefined : safe(data) });
  if (entries.length > MAX_ENTRIES) entries = entries.slice(-MAX_ENTRIES);
  scheduleFlush();
}

/** Les objets du journal sont relus bien plus tard : on en fige une copie. */
function safe(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return String(value);
  }
}

export function getDebugLog(): DebugEntry[] {
  return entries.slice();
}

export function clearDebugLog(): void {
  entries = [];
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* sans conséquence */ }
}

/** Le journal en texte, prêt à être collé dans un message. */
export function formatDebugLog(): string {
  return entries
    .map(e => {
      const time = new Date(e.at).toISOString().slice(11, 23);
      const detail = e.data === undefined ? '' : ' ' + JSON.stringify(e.data);
      return `${time} [${e.scope}] ${e.message}${detail}`;
    })
    .join('\n');
}

/**
 * Accès console, pour un diagnostic depuis un ordinateur.
 *
 * Exposé sur `window` à dessein : au moment où l'on en a besoin, l'app est
 * souvent incapable d'afficher quoi que ce soit.
 */
declare global {
  interface Window {
    __tk?: {
      log: () => DebugEntry[];
      text: () => string;
      clear: () => void;
    };
  }
}

if (typeof window !== 'undefined') {
  window.__tk = {
    log: getDebugLog,
    text: () => {
      const text = formatDebugLog();
      console.log(text);
      return text;
    },
    clear: clearDebugLog,
  };
}
