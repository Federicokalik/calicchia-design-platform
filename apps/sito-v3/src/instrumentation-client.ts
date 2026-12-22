import * as Sentry from '@sentry/nextjs';
import type { ErrorEvent, EventHint } from '@sentry/nextjs';
import {
  claimChunkReload,
  isChunkLoadError,
  isTranslatedPage,
  isTranslationNoise,
} from '@calicchia/shared/site-errors';
import { scrubEvent } from '@/lib/sentry-scrub';

const DSN = process.env.NEXT_PUBLIC_BUGSINK_DSN;
const RELEASE = process.env.NEXT_PUBLIC_APP_RELEASE ?? '@calicchia/sito-v3@0.1.0';

// Lingua resa dal server, letta prima che un traduttore del browser la cambi.
const RENDERED_LANG = typeof document !== 'undefined' ? document.documentElement.getAttribute('lang') : null;

function pageIsTranslated(): boolean {
  return typeof document !== 'undefined' && isTranslatedPage(document.documentElement, RENDERED_LANG);
}

function sessionStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function eventMessage(event: ErrorEvent, hint: EventHint): string {
  const original = hint.originalException;
  if (original instanceof Error) return original.message;
  return event.exception?.values?.[0]?.value ?? event.message ?? '';
}

/**
 * Filtro prima dell'invio (dopo lo scrub dei dati personali):
 * - ChunkLoadError: un chunk JS non si è caricato (rete, navigazione
 *   interrotta). Ricarichiamo la pagina una volta per percorso e scartiamo
 *   l'evento; se si ripete subito dopo la ricarica, viene segnalato.
 * - Pagina tradotta dal browser: idratazione (#418) e removeChild sono effetti
 *   del traduttore che sposta i nodi del DOM, non bug nostri. Gli altri errori
 *   partono con il tag `translated`.
 */
function beforeSend(event: ErrorEvent, hint: EventHint): ErrorEvent | null {
  const scrubbed = scrubEvent(event, hint);
  if (!scrubbed || typeof window === 'undefined') return scrubbed;

  const original = hint.originalException;
  const chunkError = isChunkLoadError(original)
    || scrubbed.exception?.values?.some((v) => v.type === 'ChunkLoadError') === true;
  if (chunkError && claimChunkReload(sessionStore(), window.location.pathname, Date.now())) {
    window.location.reload();
    return null;
  }

  if (pageIsTranslated()) {
    if (isTranslationNoise(eventMessage(scrubbed, hint))) return null;
    scrubbed.tags = { ...scrubbed.tags, translated: 'true' };
  }
  return scrubbed;
}

/**
 * Traduttori del browser (Google Translate) sostituiscono i nodi di testo che
 * React gestisce: al commit successivo removeChild/insertBefore lanciano
 * NotFoundError e la pagina si rompe (facebook/react#11538). Solo sulle pagine
 * tradotte trasformiamo l'operazione impossibile in un no-op; altrove il
 * comportamento resta quello nativo, così i bug veri emergono.
 */
function installTranslationDomGuard(): void {
  const proto = Node.prototype as Node & { __caldesTranslateGuard?: boolean };
  if (proto.__caldesTranslateGuard) return;
  proto.__caldesTranslateGuard = true;

  const originalRemoveChild = Node.prototype.removeChild;
  Node.prototype.removeChild = function removeChild<T extends Node>(this: Node, child: T): T {
    if (child.parentNode !== this && pageIsTranslated()) return child;
    return originalRemoveChild.call(this, child) as T;
  };

  const originalInsertBefore = Node.prototype.insertBefore;
  Node.prototype.insertBefore = function insertBefore<T extends Node>(this: Node, node: T, reference: Node | null): T {
    if (reference && reference.parentNode !== this && pageIsTranslated()) return node;
    return originalInsertBefore.call(this, node, reference) as T;
  };
}

Sentry.init({
  dsn: DSN,
  enabled: Boolean(DSN),
  // Gli errori passano dal nostro dominio (/api/monitoring inoltra al
  // collettore): gli adblock bloccano le richieste dirette con sentry_key.
  tunnel: '/api/monitoring',
  release: RELEASE,
  environment: process.env.NODE_ENV,
  integrations: [],
  tracesSampleRate: 0,
  // Drop errors that originate in browser extensions / injected third-party
  // scripts rather than our code. We saw a burst of `Cannot read properties of
  // null (reading '_ensureSize')` and `... (reading 'document')` from a single
  // mobile UA across unrelated routes — none of these symbols exist in our
  // bundle (our only iframe access, ProjectPreviewEmbed/SitePreviewFrame, is
  // optional-chained). Matched by InboundFilters (a default integration;
  // `integrations: []` adds nothing, it does not disable defaults).
  ignoreErrors: [
    "Cannot read properties of null (reading '_ensureSize')",
    "null is not an object (evaluating",
    'contentWindow is null',
    "can't access property \"document\"",
    'ResizeObserver loop limit exceeded',
    'ResizeObserver loop completed with undelivered notifications',
    // Promise rifiutate con un Event di caricamento risorsa (img/script di
    // terze parti): nessuno stack né messaggio utilizzabile.
    /^Event `Event` \(type=error\) captured as promise rejection$/,
    /^Non-Error promise rejection captured with value: \[object Event\]$/,
  ],
  denyUrls: [
    /^chrome-extension:\/\//i,
    /^moz-extension:\/\//i,
    /^safari-(web-)?extension:\/\//i,
    /^chrome:\/\//i,
    /extensions\//i,
  ],
  // PII scrubber: removes email, phone, tokens, IP, etc. from every event
  // before it leaves the browser. Documented in cookie-policy as the safeguard
  // that lets us run error tracking on legitimate-interest basis (GDPR
  // art. 6(1)(f)) without explicit consent.
  beforeSend,
});

// Errori globali e promise non gestite li cattura già l'integrazione
// GlobalHandlers di Sentry (attiva di default): niente listener manuali,
// raddoppierebbero ogni evento (prima: ogni ChunkLoadError arrivava due
// volte, e i rifiuti con un Event diventavano "Error: [object Event]").
if (typeof window !== 'undefined') installTranslationDomGuard();

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;

export function reportEvent(name: string, extra: Record<string, unknown> = {}): void {
  Sentry.captureMessage(name, {
    level: 'info',
    tags: {
      app: 'sito-v3',
      event: name,
    },
    extra,
  });
}
