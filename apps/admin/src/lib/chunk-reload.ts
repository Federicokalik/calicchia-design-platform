import { lazy, type ComponentType } from 'react';

/**
 * Pagine caricate su richiesta (code splitting) e versioni nuove dell'admin.
 *
 * Dopo un deploy i chunk della build precedente non esistono più: chi ha
 * l'admin aperto da prima, aprendo una pagina non ancora visitata, chiede un
 * file che risponde 404 e l'import dinamico fallisce. In quel caso si ricarica
 * la pagina una volta sola (index.html nuovo, chunk nuovi). Se il caricamento
 * fallisce di nuovo entro un minuto non si ricarica più: l'errore arriva al
 * boundary, che lo spiega e offre il pulsante per riprovare.
 */

const RELOAD_KEY = 'admin.chunk-reload-at';
const RELOAD_WINDOW_MS = 60_000;

const CHUNK_ERROR_RE =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|ChunkLoadError|Loading chunk [\w-]+ failed/i;

/** Errore di caricamento di un modulo della build (chunk mancante o rete). */
export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return CHUNK_ERROR_RE.test(text);
}

/**
 * Ricarica la pagina se non è già stato fatto nell'ultimo minuto. Restituisce
 * true se la ricarica è partita. Senza sessionStorage (finestra privata con
 * storage bloccato) non ricarica: senza memoria si rischierebbe un ciclo.
 */
export function reloadOnceForNewVersion(): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last < RELOAD_WINDOW_MS) return false;
    window.sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

/**
 * `React.lazy` per pagine e pannelli: se il chunk non si carica perché la versione è
 * cambiata, ricarica una volta invece di mostrare l'errore.
 */
export function lazyWithReload<T extends ComponentType<any>>(factory: () => Promise<{ default: T }>) {
  return lazy(() =>
    factory().catch((error: unknown) => {
      if (isChunkLoadError(error) && reloadOnceForNewVersion()) {
        // La pagina si sta ricaricando: niente errore a schermo nel frattempo.
        return new Promise<{ default: T }>(() => undefined);
      }
      throw error;
    }),
  );
}

/**
 * Vite segnala con `vite:preloadError` i chunk precaricati che non arrivano
 * (anche quelli importati da un chunk già caricato): stessa ricarica unica.
 */
export function installChunkErrorReload(): void {
  window.addEventListener('vite:preloadError', (event) => {
    if (reloadOnceForNewVersion()) event.preventDefault();
  });
}
