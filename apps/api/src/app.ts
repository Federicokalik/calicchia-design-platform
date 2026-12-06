import { Hono } from 'hono';
import type { MiddlewareHandler } from 'hono';
import { cors } from 'hono/cors';
import { logger as honoLogger } from 'hono/logger';
import { prettyJSON } from 'hono/pretty-json';
import { bodyLimit } from 'hono/body-limit';
import { RequestValidationError } from './lib/validation';
import { ProformaError } from './lib/proforma/service';
import { MailDeliveryError } from './lib/mail/outbound';
import { HTTPException } from 'hono/http-exception';
import { serveStatic } from '@hono/node-server/serve-static';
import { mkdirSync } from 'fs';

import { createHmac, timingSafeEqual } from 'crypto';

import { initBugsink, captureException } from './lib/bugsink';
import { authMiddleware } from './middleware/auth';
import { AUTH_BASE_PATH, authHandler } from './lib/auth/better-auth';
import { sql } from './db';
import { decryptSecret, isEncryptedSecret } from './lib/crypto';
import { logger } from './lib/logger';
import { mapDbError } from './lib/db-errors';

const log = logger.child({ scope: 'http' });

// Initialize error tracking
initBugsink();
import { createRateLimit } from './middleware/rate-limit';
import { auth } from './routes/auth';
import { customers } from './routes/customers';
import { subscriptions } from './routes/subscriptions';
import { invoices } from './routes/invoices';
import { domains } from './routes/domains';
import { proformas } from './routes/proformas';
import { media } from './routes/media';
import { newsletter } from './routes/newsletter';
import { blog } from './routes/blog';
import { caseStudies } from './routes/case-studies';
import { contacts } from './routes/contacts';
import { geoAudit } from './routes/geo-audit';
import { palette, paletteAdmin } from './routes/palette';
import { paletteKit } from './routes/palette-kit';
import { publicLeads } from './routes/public-leads';
import { analytics } from './routes/analytics';
import { keys } from './routes/keys';
import { health } from './routes/health';
import { files } from './routes/files';
import { search } from './routes/search';
import { exportRoutes } from './routes/export';
import { importRoutes } from './routes/import';
import { stripeWebhook } from './routes/stripe-webhook';
import { paypalWebhook } from './routes/paypal-webhook';
import { einvoices, einvoiceWebhook } from './routes/einvoices';
import { specialAgreements } from './routes/special-agreements';
import { people, customerPeople } from './routes/people';
import { paypal } from './routes/paypal';
import { publicPay } from './routes/public-pay';
import { clientProjects } from './routes/client-projects';
import { projectTasks } from './routes/project-tasks';
import { milestones } from './routes/milestones';
import { timeEntries } from './routes/time-entries';
import { projectComments } from './routes/project-comments';
import { calendarPublic } from './routes/calendar/public';
import { calendarAdmin } from './routes/calendar/admin';
import { calendarFeed } from './routes/calendar/feed';
import { caldavBackend } from './routes/calendar/caldav-backend';
import { calendarHealth } from './routes/calendar/health';
import { calendarMigration } from './routes/calendar/migration';
import { calendarAdminV2 } from './routes/calendar/admin-v2';
import { domainCron } from './routes/domain-cron';
import { notifications } from './routes/notifications';
import { dashboard } from './routes/dashboard';
import { auditLogs } from './routes/audit-logs';
import { publicRoutes } from './routes/public';
import { publicCapacity } from './routes/public-capacity';
import { cmsPublic } from './routes/cms-public';
import { cmsAdmin } from './routes/cms-admin';
import { settings } from './routes/settings';
import { payments } from './routes/payments';
import { services } from './routes/services';
import { deliverables } from './routes/deliverables';
import { websites } from './routes/websites';
import { marketing } from './routes/marketing';
import { emailMarketing } from './routes/email-marketing';
import { leads } from './routes/leads';
import { customerNotes } from './routes/customer-notes';
import { paymentTracker } from './routes/payment-tracker';
import { money } from './routes/money';
import { quotesV2 } from './routes/quotes-v2';
import { quotePublic } from './routes/quote-public';
import { signables } from './routes/signables';
import { signablesPublic } from './routes/signables-public';
import { tax } from './routes/tax';
import { ai } from './routes/ai';
import { invoiceOcr } from './routes/invoice-ocr';
import { expenses } from './routes/expenses';
import { telegram } from './routes/telegram';
import { workflows } from './routes/workflows';
import { notes as notesRoutes } from './routes/notes';
import { boards as boardsRoutes } from './routes/boards';
import { aiKnowledge } from './routes/ai-knowledge';
import { adminKb } from './routes/admin-kb';
import { knowledge } from './routes/knowledge';
import { brain } from './routes/brain';
import { collaboratorsV2 } from './routes/collaborators-v2';
import { portal } from './routes/portal/index';
import { cookieConsent } from './routes/cookie-consent';
import { gdprRequests } from './routes/gdpr-requests';
import { portalAdmin } from './routes/portal-admin';
import { home } from './routes/home';
import { mail } from './routes/mail';
import { mcp } from './routes/mcp';
import { mcpTokens } from './routes/mcp-tokens';
import { caldavTokens } from './routes/caldav-tokens';
import { device } from './routes/device';
import { backup } from './routes/backup';
import { system } from './routes/system';
import { analyticsTrack } from './routes/analytics-track';
import { monitoring } from './routes/monitoring';
import { mcpAuthMiddleware } from './middleware/mcp-auth';
import { setGatewayApp } from './lib/mcp/api-gateway';
import { caldavServiceAuth } from './middleware/caldav-service-auth';
import { whatsappPublic, whatsappAdmin } from './routes/whatsapp';
import { preferencesPublic } from './routes/preferences-public';
import { mktTrack } from './routes/mkt-track';
import { mktFormsPublic } from './routes/mkt-forms-public';

// Ensure uploads directory exists
const UPLOAD_DIR = process.env.UPLOAD_DIR || './uploads';
mkdirSync(UPLOAD_DIR, { recursive: true });

const isDev = process.env.NODE_ENV !== 'production';

export const app = new Hono();

// Global middleware
if (isDev) {
  app.use('*', honoLogger());
  app.use('*', prettyJSON());
}

// Body size limits. The global 10MB cap is applied via a wrapper that SKIPS the
// routes declaring a larger limit below: a plain app.use('*', bodyLimit()) runs
// first and would 413 large uploads before their own limit ran (finding HN-01).
// WhatsApp admin media upload accepts up to 16MB (UPLOAD_MAX_BYTES in
// routes/whatsapp.ts). Without listing the prefix here, the global 10MB cap
// hit first and 413'd 10–16MB files before the route's own limit ran
// (audit J-K-16).
// Audit E-016: portal upload was inheriting the 10MB cap → 4K phone shots /
// scans > 10MB silently 413'd in the customer face. Aligned to /api/media/* cap.
// Audit E-015: prefix match was case-sensitive. Both sides toLowerCase'd so a
// CDN/proxy that uppercase-normalises (rare but documented in nginx) doesn't
// drop into the global limit. Path-based skipping is a fragile design (one
// missed entry = wrong limit) — invariant documented here.
const LARGE_BODY_PREFIXES = [
  '/api/media/',
  '/api/ai/extract-invoice',
  '/api/backup/import',
  '/api/whatsapp-admin/conversations/',
  '/api/portal/upload',
  // Archivio della Fase 0 dello strumento di migrazione del calendario: fino a
  // 20 MB, limite applicato dal router (routes/calendar/migration.ts, contratto
  // f3-modules §10.2).
  '/api/admin/calendar/migration/phase0/archive',
  // Posta con allegati: fino a 20 MB di file (lib/mail/attachments.ts), che in
  // JSON base64 diventano ~27 MB.
  '/api/mail/send',
  '/api/mail/drafts',
  // Import dello storico delle fatture elettroniche (zip di XML): fino a 100 MB.
  '/api/einvoices/import',
];
app.use('*', async (c, next) => {
  const path = c.req.path.toLowerCase();
  if (LARGE_BODY_PREFIXES.some((p) => path.startsWith(p))) return next();
  return bodyLimit({ maxSize: 10 * 1024 * 1024 })(c, next);
});
app.use('/api/media/*', bodyLimit({ maxSize: 50 * 1024 * 1024 }));
app.use('/api/einvoices/import/*', bodyLimit({ maxSize: 100 * 1024 * 1024 }));
app.use('/api/ai/extract-invoice', bodyLimit({ maxSize: 20 * 1024 * 1024 }));
app.use('/api/whatsapp-admin/conversations/*', bodyLimit({ maxSize: 16 * 1024 * 1024 }));
app.use('/api/portal/upload', bodyLimit({ maxSize: 50 * 1024 * 1024 }));
app.use('/api/portal/upload/*', bodyLimit({ maxSize: 50 * 1024 * 1024 }));
app.use('/api/mail/send', bodyLimit({ maxSize: 32 * 1024 * 1024 }));
app.use('/api/mail/drafts', bodyLimit({ maxSize: 32 * 1024 * 1024 }));
app.use('/api/mail/drafts/*', bodyLimit({ maxSize: 32 * 1024 * 1024 }));
// Full database restore uploads can be large; allow up to 200MB.
app.use('/api/backup/import', bodyLimit({ maxSize: 200 * 1024 * 1024 }));
// Refuse to start outside development without an explicit allowlist —
// silently falling back to localhost would either break browser auth or
// accidentally expose dev origins. Using !== 'development' (instead of
// === 'production') also catches staging/preview/test deploys that conventionally
// use NODE_ENV=staging (audit E-012).
if (process.env.NODE_ENV !== 'development' && !process.env.CORS_ORIGINS) {
  throw new Error('CORS_ORIGINS environment variable is required when NODE_ENV is not "development"');
}

// Outer middleware: strip Access-Control-Allow-Credentials from /api/track responses.
// This guarantees the cookieless invariant — the browser never sends cookies on
// tracker requests. Registered BEFORE the global cors so its post-next runs LAST.
app.use('/api/track', async (c, next) => {
  await next();
  c.res.headers.delete('Access-Control-Allow-Credentials');
});

// Embeddable marketing forms are dropped on arbitrary external landing pages, so
// their public endpoints need permissive (origin-reflecting, credential-less)
// CORS — registered BEFORE the global cors, which is then skipped for this prefix
// (the per-form origin allowlist is enforced inside the handler). Open redirect /
// abuse is bounded by the slug + captcha + rate-limit, not by CORS.
app.use('/api/mkt-forms/*', cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'OPTIONS'],
  allowHeaders: ['Content-Type'],
}));

app.use('*', async (c, next) => {
  if (c.req.path.startsWith('/api/mkt-forms/')) return next();
  return cors({
    origin: (process.env.CORS_ORIGINS || 'http://localhost:5173,http://localhost:3000').split(',').map((s) => s.trim()).filter(Boolean),
    credentials: true,
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'Accept-Language'],
  })(c, next);
});

// Security headers (GDPR + OWASP)
app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  // Frame/CSP defaults are set ONLY if the route didn't set its own: running
  // after next(), an unconditional set would clobber per-route relaxations
  // (quote-sign /document iframe, trust-index embed in public.ts) — which is
  // exactly the bug that blocked the sign-page document embed (2026-07-17).
  if (!c.res.headers.has('X-Frame-Options')) c.header('X-Frame-Options', 'DENY');
  c.header('X-XSS-Protection', '0'); // Deprecated but harmless
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  // CSP (SEC-08): the API only returns JSON and static files — none of which
  // load sub-resources — so a deny-all policy is safe and blocks any HTML the
  // API might ever serve (e.g. error pages) from executing scripts.
  if (!c.res.headers.has('Content-Security-Policy')) {
    c.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  }
  // SEC-13: COOP isolates the browsing context; CORP must stay 'cross-origin'
  // because /media/* images are embedded by sito-v3 on another origin.
  c.header('Cross-Origin-Opener-Policy', 'same-origin');
  c.header('Cross-Origin-Resource-Policy', 'cross-origin');
  if (process.env.NODE_ENV === 'production') {
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
});

// Serve uploaded files as static assets
app.use('/media/*', serveStatic({ root: UPLOAD_DIR, rewriteRequestPath: (path) => path.replace('/media', '') }));

// Bundled static assets (quote PDF/preview fonts). Public by design — the
// admin preview iframe loads them cross-process via the Vite/reverse proxy.
// NOT in protectedPaths: fonts are not sensitive.
app.use('/api/assets/*', serveStatic({ root: './assets', rewriteRequestPath: (path) => path.replace('/api/assets', '') }));

// Tunnel degli errori del browser (admin): gli adblock bloccano il collettore
// diretto. Pubblico, solo verso gli host consentiti; 60 envelope al minuto per IP.
app.use('/api/monitoring', bodyLimit({ maxSize: 1024 * 1024 }));
app.use('/api/monitoring', createRateLimit(60, 60 * 1000));
app.route('/api/monitoring', monitoring);

// Health check (no auth required)
app.route('/api/health', health);
// Salute del calendario (F2, design §16.5): stato pubblico, dettaglio con JWT admin.
app.route('/api/health/calendar', calendarHealth);

// Private files (SEC-10): quote PDFs / receipts / WhatsApp media. Public route —
// access is gated by the signed URL, not by a session. Must stay OUT of the
// protected-paths list below.
app.route('/api/files', files);

// Auth routes (no auth required)
app.route('/api/auth', auth);
// Better Auth (fase 2): login con passkey o password + TOTP, sessioni,
// passkey e TOTP dell'admin. Origine e rate limit nel config.
app.on(['GET', 'POST'], `${AUTH_BASE_PATH}/*`, (c) => authHandler(c.req.raw));

// Public routes (no auth required)
// Public-form rate limit (3 / 10 min). Applied to POST submissions only — the
// same path prefixes also serve admin GET endpoints which must not be throttled
// (HN-04) — and mounted on /api/newsletter/* so it covers the real subscribe
// endpoint POST /api/newsletter/subscribe (HN-02).
const publicFormRateLimit = createRateLimit(3, 10 * 60 * 1000);
const postOnly = (mw: MiddlewareHandler): MiddlewareHandler =>
  (c, next) => (c.req.method === 'POST' ? mw(c, next) : next());
app.use('/api/contacts', postOnly(publicFormRateLimit));
// Invariant: /api/contacts/:id/* sub-paths are admin-only via inline
// authMiddleware in contacts.ts. No public sub-paths exist that bypass the
// rate-limit; if you add one, switch this mount to a wildcard.
app.use('/api/public-leads', postOnly(publicFormRateLimit));
app.use('/api/newsletter/*', postOnly(publicFormRateLimit));
// Defense-in-depth rate-limit on the GET token paths (audit C-008). UUIDs have
// 122-bit entropy so brute-force is astronomic — this just keeps the DB out
// of the bottleneck if a fuzzer probes the namespace at 60 req/s.
app.use('/api/newsletter/confirm', createRateLimit(20, 60 * 1000));
app.use('/api/newsletter/unsubscribe', createRateLimit(20, 60 * 1000));
// Both the exact mount and the wildcard are required: app.use(path) without
// a trailing /* matches ONLY the exact path under Hono, so cancel/reschedule
// at /api/calendar/bookings/:uid/* were entirely unthrottled despite the
// surface looking guarded (audit E-005, same pattern fix as /api/backup).
app.use('/api/calendar/bookings', postOnly(publicFormRateLimit));
app.use('/api/calendar/bookings/*', postOnly(publicFormRateLimit));
// GET pubbliche del calendario: /event-types/:slug/slots esegue il calcolo
// completo slot+capacity+busy (query pesanti) senza auth — 30/min per IP è
// ampio per l'uso reale (SlotPicker = 1 chiamata per pagina; le fetch SSR di
// sito-v3 sono cached con revalidate 60-300s) ma chiude il DoS gratuito.
const calendarReadRateLimit = createRateLimit(30, 60 * 1000);
const getOnly = (mw: MiddlewareHandler): MiddlewareHandler =>
  (c, next) => (c.req.method === 'GET' ? mw(c, next) : next());
app.use('/api/calendar/event-types', getOnly(calendarReadRateLimit));
app.use('/api/calendar/event-types/*', getOnly(calendarReadRateLimit));
app.route('/api/newsletter', newsletter);
app.route('/api/contacts', contacts);
// GEO Audit tool (public). Scan is analysis-only (no lead, no side effects) so
// it's more permissive — legit users behind shared/corporate NAT test several
// sites. Unlock creates a lead and is captcha-gated, so a tighter limit. GET
// /by-lead is admin-only (inline authMiddleware) and must not be throttled,
// hence postOnly on the POST endpoints only.
app.use('/api/geo-audit/scan', postOnly(createRateLimit(15, 10 * 60 * 1000)));
app.use('/api/geo-audit/unlock', postOnly(createRateLimit(5, 10 * 60 * 1000)));
app.route('/api/geo-audit', geoAudit);
// Tool "Palette di settore" (public). La ricerca libera consuma quota Unsplash
// (50/ora in demo, condivisa con le copertine del blog): oltre a questo limite
// per IP la route applica un tetto globale orario e una cache di 24 h.
// /download registra l'uso delle foto (linee guida Unsplash); /unsubscribe è il
// link firmato delle email palette-onboarding. GET /api/palette/searches è
// admin-only: router separato (paletteAdmin) dopo i protectedPaths.
app.use('/api/palette/search', getOnly(createRateLimit(20, 10 * 60 * 1000)));
app.use('/api/palette/download', postOnly(createRateLimit(30, 10 * 60 * 1000)));
app.use('/api/palette/unsubscribe', createRateLimit(20, 60 * 1000));
// Brand kit in PDF (fase 2): richiesta con captcha, conferma in POST dalla
// pagina servita dall'API (i link in GET li aprono anche gli antivirus).
app.use('/api/palette/kit', postOnly(createRateLimit(5, 10 * 60 * 1000)));
app.use('/api/palette/kit/confirm', createRateLimit(20, 60 * 1000));
app.route('/api/palette/kit', paletteKit);
app.route('/api/palette', palette);
app.route('/api/public-leads', publicLeads);
app.route('/api/calendar', calendarPublic);
// ICS feed pubblico per subscription esterne (iPhone/macOS Calendar/Outlook)
app.route('/api/calendar/feed', calendarFeed);
// Webhook ingress rate limits: defense in depth before signature verify.
// Real Stripe/PayPal traffic burstiness fits comfortably in 100 req/min/IP —
// they retry with backoff and never overlap multiple deliveries per second.
const paymentWebhookRateLimit = createRateLimit(100, 60 * 1000);
app.use('/api/stripe/webhook', paymentWebhookRateLimit);
app.use('/api/paypal-webhook', paymentWebhookRateLimit);
app.route('/api/stripe/webhook', stripeWebhook);
app.route('/api/paypal-webhook', paypalWebhook);
// Esiti SDI dal provider (fase 4): pubblico, firma HMAC verificata nella rotta.
app.use('/api/einvoice-webhook/*', paymentWebhookRateLimit);
app.route('/api/einvoice-webhook', einvoiceWebhook);
app.route('/api/cron/domains', domainCron);
app.route('/api/public', publicRoutes);
// CMS public reads — mount under /api/public/cms to inherit the public
// rate-limit posture without going through any auth middleware.
app.route('/api/public/cms', cmsPublic);
const capacityRateLimit = createRateLimit(10, 60 * 1000);
app.use('/api/public/capacity', capacityRateLimit);
app.route('/api/public/capacity', publicCapacity);
// Quote public signing endpoints (no auth). Rate-limited identically to /api/sign/*
// to deny brute-force of the 6-digit OTP — see audit J-01. OTPs are stored as
// keyed hashes and burned after OTP_MAX_ATTEMPTS wrong submissions per code.
const signRateLimit = createRateLimit(10, 60 * 1000);
app.use('/api/quote-sign/*', signRateLimit);
app.route('/api/quote-sign', quotePublic);
app.use('/api/sign/*', signRateLimit);
app.route('/api/sign', signablesPublic);
// PayPal client-token generation is unauthenticated by design (the token is a
// browser-SDK capability, not a money-mover). Each call still costs us an
// OAuth roundtrip to PayPal, so cap per-IP to avoid abuse.
app.use('/api/paypal/client-token', createRateLimit(10, 60 * 1000));
app.route('/api/paypal', paypal);
// public-pay capability endpoints (UUID-as-capability) — rate-limited because
// each /checkout call performs a Stripe/PayPal OAuth roundtrip (audit E-008,
// same rationale as /api/paypal/client-token above). 20 req/min is generous
// for legitimate 3DS-redirect retry loops while making URL probing pointless.
app.use('/api/public-pay/*', createRateLimit(20, 60 * 1000));
app.route('/api/public-pay', publicPay);
// Telegram webhook (no auth — verified by bot secret token).
// BK-14: rate-limited so a leaked/guessed webhook path can't be flooded.
app.use('/api/telegram/*', createRateLimit(30, 60 * 1000));
app.route('/api/telegram', telegram);
// Workflow webhook (no auth — identified by webhookId + HMAC signature)
const webhookRateLimit = createRateLimit(10, 60 * 1000);
app.use('/api/wh/*', webhookRateLimit);
app.post('/api/wh/:webhookId', async (c) => {
  const { webhookId } = c.req.param();
  // Generic 404 for invalid format → no enumeration (valid vs malformed)
  if (!/^[a-f0-9-]{36}$/.test(webhookId)) return c.json({ error: 'Not Found' }, 404);

  // Lookup + decrypt MUST stay inside try/catch (audit E-013): the previous
  // version let decryptSecret throw on a tampered/legacy payload, which surfaced
  // as 500 via app.onError — distinguishable from the 404 returned on
  // invalid/unknown webhookId, leaking webhook existence to a probe.
  let workflowId: string;
  let secret: string;
  try {
    const rows = await sql`
      SELECT id, status, trigger_config FROM workflows
      WHERE trigger_type = 'webhook'
        AND trigger_config->>'webhook_id' = ${webhookId}
        AND status = 'active'
      LIMIT 1
    ` as Array<{ id: string; status: string; trigger_config: any }>;
    if (!rows.length) return c.json({ error: 'Not Found' }, 404);

    const config = typeof rows[0].trigger_config === 'string'
      ? JSON.parse(rows[0].trigger_config)
      : rows[0].trigger_config;
    const storedSecret: string | undefined = config?.webhook_secret;
    const resolved = storedSecret && isEncryptedSecret(storedSecret)
      ? decryptSecret(storedSecret)
      : storedSecret;
    if (!resolved) {
      // Workflow legacy without secret — reject and force regen via admin
      return c.json({ error: 'Not Found' }, 404);
    }
    workflowId = rows[0].id;
    secret = resolved;
  } catch (err) {
    // Log for operators (decrypt failures may indicate key rotation or
    // tampering) but never differentiate the HTTP shape from the miss path.
    log.warn({ err, webhookId }, 'webhook lookup/decrypt failed');
    return c.json({ error: 'Not Found' }, 404);
  }

  const rawBody = await c.req.text();
  const sigHeader = c.req.header('X-Webhook-Signature') || '';
  const expected = 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(sigHeader);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return c.json({ error: 'Not Found' }, 404);
  }

  let body: any = {};
  try { body = rawBody ? JSON.parse(rawBody) : {}; } catch {}
  const { executeWorkflow } = await import('./lib/workflow/engine');
  const result = await executeWorkflow(workflowId, { webhook: true, ...body });
  return c.json(result);
});
app.route('/api/portal', portal);
// GDPR cookie consent log — public endpoint, rate-limited 10 req / 60s per IP
// (audit J-03). Schema-validated in the route handler with strict zod object.
// postOnly: il limite vale per la registrazione pubblica, non per la lista
// admin (filtri e refetch la portavano in 429).
app.use('/api/cookie-consent', postOnly(createRateLimit(10, 60 * 1000)));
app.route('/api/cookie-consent', cookieConsent);
// postOnly so the 3 req / 10 min cap throttles only the public submission,
// not the admin GET listing (audit E-006: admin loading the queue 3x burned
// the limit and got 429).
app.use('/api/gdpr-requests', postOnly(publicFormRateLimit));
app.route('/api/gdpr-requests', gdprRequests);

// WhatsApp (GOWA) — webhook ingress + endpoint pubblico preferences-by-token.
// Il webhook è verificato via HMAC (GOWA_WEBHOOK_SECRET); le preferences-by-token
// usano un token cifrato a 24 byte distribuito nei link "modifica preferenze".
const whatsappWebhookRateLimit = createRateLimit(60, 60 * 1000);
app.use('/api/whatsapp/webhook', whatsappWebhookRateLimit);
app.route('/api/whatsapp', whatsappPublic);
const preferencesPublicRateLimit = createRateLimit(20, 60 * 1000);
app.use('/api/preferences/*', preferencesPublicRateLimit);
app.route('/api/preferences', preferencesPublic);

// Public cookieless analytics tracker — rate-limited to 60 req/min per IP.
const trackRateLimit = createRateLimit(60, 60 * 1000);
app.use('/api/track', trackRateLimit);
// Markdown mirror tracking: chiamato server-to-server da sito-v3 (single IP),
// quindi limite più alto del tracker browser — un crawl AI intenso supera
// 60 req/min e perderebbe log.
app.use('/api/track/md', createRateLimit(240, 60 * 1000));
app.route('/api/track', analyticsTrack);

// Marketing tracking (open pixel / click redirect / unsubscribe) — PUBLIC,
// cookieless, must stay OUT of protectedPaths. Pixels and email clients can be
// chatty, so a generous per-IP cap (mirrors /api/track at 120/min).
app.use('/api/mkt-track/*', createRateLimit(120, 60 * 1000));
app.route('/api/mkt-track', mktTrack);

// Embeddable marketing forms — PUBLIC. POST submit throttled (3/10min) like the
// other public forms; embed.js / confirm GETs are not rate-limited by postOnly.
app.use('/api/mkt-forms/*', postOnly(publicFormRateLimit));
app.route('/api/mkt-forms', mktFormsPublic);

// Protected routes (auth required — admin gestionale).
// Audit D-013: a few public-form routes (/api/contacts, /api/newsletter,
// /api/gdpr-requests, /api/cookie-consent) intentionally DO NOT appear in this
// list — they expose both a public POST + admin GET/PUT/DELETE on the same
// prefix, and gate the admin handlers via inline `authMiddleware` per-route.
// Adding them here would block the public POST too. Don't add them.
const protectedPaths = [
  '/api/customers',
  '/api/subscriptions',
  '/api/invoices',
  '/api/expenses',
  '/api/tax',
  '/api/domains',
  '/api/proformas',
  '/api/media',
  '/api/blog',
  // Case study del portfolio (188); /api/projects resta come alias.
  '/api/case-studies',
  '/api/projects',
  '/api/analytics',
  '/api/keys',
  '/api/export',
  '/api/import',
  '/api/client-projects',
  '/api/project-tasks',
  '/api/milestones',
  '/api/time-entries',
  '/api/project-comments',
  '/api/admin/calendar',
  '/api/notifications',
  '/api/dashboard',
  '/api/quotes',
  '/api/audit-logs',
  '/api/collaborators',
  '/api/settings',
  '/api/payments',
  '/api/services',
  '/api/deliverables',
  '/api/websites',
  '/api/marketing',
  '/api/email-marketing',
  '/api/leads',
  '/api/customer-notes',
  '/api/payment-tracker',
  // Registro dei soldi (fase 3): incassi, crediti, KPI, import dello storico.
  '/api/money',
  // Fatture elettroniche (fase 4). Il webhook del provider è su /api/einvoice-webhook.
  '/api/einvoices',
  // Peperoni: lavori non fatturati da te, con il loro accordo (192).
  '/api/special-agreements',
  // Rubrica delle persone (fase 5).
  '/api/people',
  '/api/quotes-v2',
  '/api/signables',
  '/api/ai',
  '/api/workflows',
  '/api/collaborators-v2',
  '/api/search',
  '/api/notes',
  '/api/boards',
  // '/api/ai/knowledge' is shadowed by /api/ai/* (audit E-011) — removed.
  '/api/knowledge',
  '/api/brain',
  '/api/portal-admin',
  '/api/home',
  '/api/mail',
  '/api/mcp-tokens',
  '/api/caldav-tokens',
  '/api/backup',
  // Stato dei job in background (Impostazioni → Sistema).
  '/api/system',
  '/api/whatsapp-admin',
  '/api/admin/kb',
  '/api/cms',
  // Solo il registro admin: /api/palette/search, /download e /unsubscribe restano pubbliche.
  '/api/palette/searches',
];

// /api/track is intentionally NOT in protectedPaths — it's the cookieless
// ingestion endpoint; auth would defeat the purpose. See analytics-track.ts.

for (const path of protectedPaths) {
  app.use(`${path}`, authMiddleware);
  app.use(`${path}/*`, authMiddleware);
}

// Mount routes
app.route('/api/customers', customers);
// Persone del cliente e scheda 360° (fase 5), sotto lo stesso prefisso protetto.
app.route('/api/customers', customerPeople);
app.route('/api/subscriptions', subscriptions);
app.route('/api/invoices', invoices);
app.route('/api/expenses', expenses);
app.route('/api/tax', tax);
app.route('/api/domains', domains);
app.route('/api/proformas', proformas);
app.route('/api/media', media);
app.route('/api/blog', blog);
app.route('/api/case-studies', caseStudies);
app.route('/api/projects', caseStudies);
app.route('/api/analytics', analytics);
app.route('/api/keys', keys);
app.route('/api/export', exportRoutes);
app.route('/api/import', importRoutes);
app.route('/api/client-projects', clientProjects);
app.route('/api/project-tasks', projectTasks);
app.route('/api/milestones', milestones);
app.route('/api/time-entries', timeEntries);
app.route('/api/project-comments', projectComments);
// Strumento di migrazione del calendario a Radicale (F3, contratto f3-modules
// §10): montato PRIMA di /api/admin/calendar, stesso JWT admin (protectedPaths).
app.route('/api/admin/calendar/migration', calendarMigration);
app.route('/api/admin/calendar/v2', calendarAdminV2);
app.route('/api/admin/calendar', calendarAdmin);
app.route('/api/notifications', notifications);
app.route('/api/dashboard', dashboard);
app.all('/api/quotes', (c) => c.json({ error: 'API dismessa: usa /api/quotes-v2' }, 410));
app.all('/api/quotes/*', (c) => c.json({ error: 'API dismessa: usa /api/quotes-v2' }, 410));
app.route('/api/audit-logs', auditLogs);
// Collaboratori v1 (codici del portale deboli, Stripe): sostituiti dalla v2 (fase 5).
app.all('/api/collaborators', (c) => c.json({ error: 'API dismessa: usa /api/collaborators-v2' }, 410));
app.all('/api/collaborators/*', (c) => c.json({ error: 'API dismessa: usa /api/collaborators-v2' }, 410));
app.route('/api/settings', settings);
app.route('/api/payments', payments);
app.route('/api/services', services);
app.route('/api/deliverables', deliverables);
app.route('/api/websites', websites);
app.route('/api/marketing', marketing);
app.route('/api/email-marketing', emailMarketing);
app.route('/api/leads', leads);
app.route('/api/customer-notes', customerNotes);
app.route('/api/payment-tracker', paymentTracker);
app.route('/api/money', money);
app.route('/api/einvoices', einvoices);
app.route('/api/special-agreements', specialAgreements);
app.route('/api/people', people);
app.route('/api/quotes-v2', quotesV2);
app.route('/api/signables', signables);
app.route('/api/ai', ai);
app.route('/api/ai', invoiceOcr);
app.route('/api/workflows', workflows);
app.route('/api/collaborators-v2', collaboratorsV2);
app.route('/api/search', search);
app.route('/api/notes', notesRoutes);
app.route('/api/boards', boardsRoutes);
app.route('/api/ai/knowledge', aiKnowledge);
app.route('/api/knowledge', knowledge);
app.route('/api/brain', brain);
app.route('/api/portal-admin', portalAdmin);
app.route('/api/home', home);
app.route('/api/mail', mail);
app.route('/api/mcp-tokens', mcpTokens);
app.route('/api/device', device);  // auth device propria (Bearer dvt_*), NON in protectedPaths
app.route('/api/caldav-tokens', caldavTokens);
app.route('/api/whatsapp-admin', whatsappAdmin);
app.route('/api/admin/kb', adminKb);
app.route('/api/cms', cmsAdmin);
app.route('/api/palette/searches', paletteAdmin);

// Full DB backup/restore — admin-only, rate-limited (3 req / 10 min).
// Solo export e import: limitare anche GET /info (letta a ogni apertura del
// tab Backup, al focus e dopo ogni salvataggio) esauriva i 3 tentativi e poi
// export/ripristino rispondevano 429 proprio quando servivano.
const backupRateLimit = createRateLimit(3, 10 * 60 * 1000);
app.use('/api/backup/export', backupRateLimit);
app.use('/api/backup/import', backupRateLimit);
// Backup coordinato su richiesta: limite proprio, non condiviso con export/import.
app.use('/api/backup/stack/run', createRateLimit(6, 60 * 60 * 1000));
app.route('/api/backup', backup);
app.route('/api/system', system);

// MCP endpoints (service-token auth, separato dal JWT admin)
app.use('/api/mcp', mcpAuthMiddleware);
app.use('/api/mcp/*', mcpAuthMiddleware);
app.route('/api/mcp', mcp);

// CalDAV backend — POST /verify-credentials per il plugin caldes_auth di
// Radicale (service-token auth, contratto control-plane §9.4). Path top-level
// (NON sotto /api/calendar, che è il router pubblico). Radicale lo chiama sulla
// rete interna caldav-int (CALDAV_BACKEND_URL=http://api-int:3001/...); il vhost
// pubblico dell'API inoltra anche questo path, quindi la protezione è il Bearer.
app.use('/api/caldav-backend', caldavServiceAuth);
app.use('/api/caldav-backend/*', caldavServiceAuth);
app.route('/api/caldav-backend', caldavBackend);

// Gateway API generico dell'MCP (tool api_catalog / api_request): esegue le
// route admin in-process. Registrato dopo tutti i mount così app.routes è
// completo; i prefissi admin sono gli stessi protetti da authMiddleware.
setGatewayApp(app, protectedPaths);

// 404 handler
app.notFound((c) => {
  return c.json({ error: 'Not Found' }, 404);
});

// Error handler
app.onError((err, c) => {
  // Validazione con dettagli per campo (lib/validation.ts): { error, details }.
  if (err instanceof RequestValidationError) {
    return c.json({ error: err.message, details: err.details }, 400);
  }
  // Proforma (stato non valido, numero già usato, dati mancanti) e consegna SMTP.
  if (err instanceof ProformaError) {
    return c.json({ error: err.message, ...err.extra }, err.status);
  }
  if (err instanceof MailDeliveryError) {
    return c.json({ error: `Invio fallito: ${err.message}` }, 502);
  }
  // HTTPException from fail() helper — expected errors (4xx)
  if (err instanceof HTTPException) {
    return c.json({ error: err.message }, err.status);
  }
  // DBX-04: database error boundary. Routes that run `sql` without a try/catch
  // would otherwise leak raw driver errors as opaque 500s. Map the known ones
  // (constraint violations → 4xx, connection/timeout failures → 503) to clean
  // responses. Routes that catch the error themselves re-throw via fail() and
  // are handled by the HTTPException branch above, so they keep full control.
  const dbError = mapDbError(err);
  if (dbError) {
    if (dbError.client) {
      log.warn({ err, url: c.req.url, method: c.req.method }, 'database constraint error');
    } else {
      log.error({ err, url: c.req.url, method: c.req.method }, 'database unavailable');
      captureException(err, { url: c.req.url, method: c.req.method, kind: 'db' });
    }
    return c.json({ error: dbError.message }, dbError.status);
  }
  // Unexpected errors (5xx) — log and report to Bugsink
  log.error({ err, url: c.req.url, method: c.req.method }, 'unhandled error');
  captureException(err, { url: c.req.url, method: c.req.method });
  return c.json({ error: 'Internal Server Error' }, 500);
});

export type AppType = typeof app;
