import { getStoredAdminLocale, toIntlLocale } from './i18n-storage';

// The admin app always talks to /api on its own origin. In dev, Vite proxies
// /api to apps/api; in production, nginx proxies /api to the API container.
export const API_BASE = '';

/**
 * Ultima risposta riuscita dell'API. La sessione (Better Auth, 90 giorni) si
 * rinnova lato server a ogni uso: non c'è più un timeout di inattività da
 * segnalare, il valore resta per chi lo legge (widget in tempo reale).
 */
export const sessionState = { lastActivity: Date.now() };

function isAuthRedirectExempt(): boolean {
  const path = window.location.pathname;
  return path === '/login' || path === '/setup' || path.startsWith('/firma/');
}

/**
 * Fetch wrapper that sends credentials (cookie-based auth) and auto-parses JSON.
 * Returns parsed JSON data directly.
 * Throws on non-ok responses. Redirects to /login on 401 (except on public pages).
 */
export async function apiFetch(
  endpoint: string,
  options: RequestInit = {},
  retryAuth = true
): Promise<any> {
  const headers = new Headers(options.headers);

  // Don't set Content-Type for FormData (browser sets it with boundary)
  if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  const locale = getStoredAdminLocale();
  headers.set('Accept-Language', toIntlLocale(locale));
  headers.set('X-Admin-Locale', locale);

  const res = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  // Parse JSON (or return empty object for non-JSON responses)
  let data: any;
  try {
    data = await res.json();
  } catch {
    data = {};
  }

  if (res.ok) {
    sessionState.lastActivity = Date.now();
    return data;
  }

  if (res.status === 401 && retryAuth && !isAuthRedirectExempt()) {
    const refreshed = await refreshAdminSession();
    if (refreshed) return apiFetch(endpoint, options, false);
  }

  if (res.status === 401 && !isAuthRedirectExempt()) {
    // Preserve where we were so the user lands back here after login.
    const back = window.location.pathname + window.location.search;
    window.location.assign(`/login?next=${encodeURIComponent(back)}`);
  }

  throw buildApiError(data, res.status);
}

/** Errore di apiFetch: messaggio del server, stato HTTP e corpo della risposta. */
export type ApiError = Error & { details?: unknown; status?: number; body?: unknown };

/**
 * Errore con il messaggio del server e, se presenti, i dettagli di
 * validazione ({ path, message }[]): con il solo "Validazione fallita"
 * l'utente non poteva sapere quale campo correggere. Stato e corpo restano
 * sull'errore per le risposte che portano altro (es. i 422 delle fatture
 * elettroniche con `send_errors` o `details.missing`).
 */
function buildApiError(data: unknown, status: number): ApiError {
  const body = (data && typeof data === 'object' ? data : {}) as { error?: unknown; details?: unknown };
  let message = typeof body.error === 'string' && body.error ? body.error : `HTTP ${status}`;
  if (Array.isArray(body.details) && body.details.length > 0) {
    const parts = body.details
      .map((d) => {
        if (!d || typeof d !== 'object') return null;
        const { path, message: m } = d as { path?: unknown; message?: unknown };
        if (typeof m !== 'string') return null;
        const p = Array.isArray(path) ? path.join('.') : typeof path === 'string' ? path : '';
        return p ? `${p}: ${m}` : m;
      })
      .filter((x): x is string => !!x);
    if (parts.length) message = `${message} — ${parts.slice(0, 3).join('; ')}`;
  }
  return Object.assign(new Error(message), { details: body.details, status, body: data });
}

/**
 * Same auth + 401-refresh flow as apiFetch, but returns the raw Response so the
 * caller can stream blobs / read non-JSON bodies. Audit D-005: lib/sdi.ts, the
 * backup-export button, knowledge-base downloads and the AI extract endpoints
 * all used raw fetch() and missed the 401 refresh path.
 */
export async function apiFetchRaw(
  endpoint: string,
  options: RequestInit = {},
  retryAuth = true,
): Promise<Response> {
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  const locale = getStoredAdminLocale();
  headers.set('Accept-Language', toIntlLocale(locale));
  headers.set('X-Admin-Locale', locale);

  const res = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (res.ok) {
    sessionState.lastActivity = Date.now();
    return res;
  }

  if (res.status === 401 && retryAuth && !isAuthRedirectExempt()) {
    const refreshed = await refreshAdminSession();
    if (refreshed) return apiFetchRaw(endpoint, options, false);
  }

  if (res.status === 401 && !isAuthRedirectExempt()) {
    const back = window.location.pathname + window.location.search;
    window.location.assign(`/login?next=${encodeURIComponent(back)}`);
  }

  // Try to surface a server-provided error message if the body is JSON.
  let message = `HTTP ${res.status}`;
  try {
    const data = await res.clone().json();
    if (data?.error) message = data.error;
  } catch { /* not json — fall through */ }
  throw new Error(message);
}

/**
 * Con Better Auth la sessione si rinnova lato server a ogni uso (90 giorni):
 * un 401 vuol dire sessione chiusa o revocata, non un token da rinfrescare.
 * Resta per i chiamanti che la usano prima di mandare al login: risponde
 * sempre false.
 */
export async function refreshAdminSession(): Promise<boolean> {
  return false;
}
