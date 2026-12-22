/**
 * Utilità pure per gli errori del sito (proxy Next e Sentry nel browser).
 * Niente DOM né Next qui: le funzioni ricevono ciò che serve, così si testano
 * in Node (`pnpm --filter @calicchia/shared test`).
 */

// ─── Redirect verso l'host interno ───────────────────

const LOOPBACK_HOSTS = new Set(['localhost', '0.0.0.0', '127.0.0.1']);

/**
 * Riporta sull'origin pubblica i redirect che puntano all'host interno.
 * next-intl (es. /it → /, localePrefix 'as-needed') costruisce il Location
 * dall'URL della richiesta, che dietro il reverse proxy porta la porta del
 * container: `Location: https://calicchia.design:3000/` → timeout nel browser.
 * Riscrive solo i Location dello stesso hostname (o di loopback) con origin
 * diversa; i redirect verso host esterni restano intatti. Senza
 * `publicSiteUrl` (dev locale) non tocca nulla.
 */
export function withPublicOrigin<T extends Response>(res: T, publicSiteUrl: string | undefined): T {
  const location = res.headers.get('location');
  if (!location || !publicSiteUrl) return res;
  let pub: URL;
  let target: URL;
  try {
    pub = new URL(publicSiteUrl);
    target = new URL(location, pub);
  } catch {
    return res;
  }
  if (target.origin === pub.origin) return res;
  if (target.hostname !== pub.hostname && !LOOPBACK_HOSTS.has(target.hostname)) return res;
  res.headers.set('location', `${pub.origin}${target.pathname}${target.search}${target.hash}`);
  return res;
}

// ─── ChunkLoadError ───────────────────

/** Errore di caricamento di un chunk JS (Turbopack/webpack/import dinamico). */
export function isChunkLoadError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const { name, message } = err as { name?: unknown; message?: unknown };
  if (name === 'ChunkLoadError') return true;
  const text = typeof message === 'string' ? message : '';
  return /Loading chunk [\w-]+ failed|Failed to load chunk|Failed to fetch dynamically imported module|Importing a module script failed/i.test(text);
}

/** Finestra in cui una seconda ChunkLoadError sulla stessa pagina non ricarica più. */
export const CHUNK_RELOAD_WINDOW_MS = 60_000;

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Decide se ricaricare la pagina dopo una ChunkLoadError: una volta sola per
 * percorso ogni CHUNK_RELOAD_WINDOW_MS. Se la ricarica è già avvenuta da poco
 * (l'errore si ripete), restituisce false: l'errore va segnalato.
 * Registra il tentativo nello store; se lo store non è scrivibile (modalità
 * privata, quota) non ricarica, per non rischiare un ciclo.
 */
export function claimChunkReload(store: KeyValueStore | null, path: string, now: number): boolean {
  if (!store) return false;
  const key = `caldes:chunk-reload:${path}`;
  try {
    const last = Number(store.getItem(key));
    if (Number.isFinite(last) && last > 0 && now - last < CHUNK_RELOAD_WINDOW_MS) return false;
    store.setItem(key, String(now));
    return store.getItem(key) === String(now);
  } catch {
    return false;
  }
}

// ─── Pagine tradotte dal browser ───────────────────

export interface RootElementLike {
  className?: string | null;
  getAttribute(name: string): string | null;
}

/**
 * La pagina è stata tradotta dal browser (Google Translate in Chrome aggiunge
 * `translated-ltr`/`translated-rtl` all'<html>; altri traduttori cambiano
 * `lang`). `renderedLang` è la lingua resa dal server.
 */
export function isTranslatedPage(root: RootElementLike | null | undefined, renderedLang: string | null | undefined): boolean {
  if (!root) return false;
  const cls = typeof root.className === 'string' ? root.className : '';
  if (/\btranslated-(ltr|rtl)\b/.test(cls)) return true;
  const lang = (root.getAttribute('lang') ?? '').toLowerCase();
  const rendered = (renderedLang ?? '').toLowerCase();
  if (!lang || !rendered) return false;
  return lang.split('-')[0] !== rendered.split('-')[0];
}

/**
 * Errori che la traduzione automatica provoca in React: mancata idratazione
 * (#418/#423/#425) e manipolazioni del DOM su nodi spostati dal traduttore.
 */
export function isTranslationNoise(message: string | null | undefined): boolean {
  if (!message) return false;
  return /Minified React error #(418|423|425)\b|Hydration failed|hydrat/i.test(message)
    || /Failed to execute '(removeChild|insertBefore)' on 'Node'/i.test(message);
}
