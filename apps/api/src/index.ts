import { config } from 'dotenv';
import { fileURLToPath } from 'url';
import path from 'path';

// Load root monorepo .env (single source of truth)
const __dirname = path.dirname(fileURLToPath(import.meta.url));
config({ path: path.resolve(__dirname, '../../../.env') });

// NOTE (BK-14): boot/shutdown messages below intentionally stay on console.*.
// They run outside the request lifecycle and several are immediately followed
// by process.exit(), where pino's async transport could truncate the write.
// console.* is synchronous and guaranteed to flush — exactly what fail-fast
// boot diagnostics need. The structured logger covers the running server.

// Validate required environment variables before starting.
// WEBHOOK_ENCRYPTION_KEY: needed for envelope-encrypting stored webhook secrets;
// without it the server used to boot and crash at the first webhook event —
// fail fast here instead (finding BK-07).
const REQUIRED_ENV = ['JWT_SECRET', 'DATABASE_URL', 'WEBHOOK_ENCRYPTION_KEY'];
for (const key of REQUIRED_ENV) {
  if (!process.env[key]) {
    console.error(`FATAL: Missing required environment variable: ${key}`);
    process.exit(1);
  }
}

// JWT_SECRET length floor — same key signs HS256 JWTs, HMACs booking-cancel
// tokens (lib/calendar/token.ts), HMACs private-file URLs (lib/private-files.ts)
// and keys the OTP hashes (lib/signing). HMAC-SHA256 with a <32-byte key drops
// well below the algorithm's security margin. Fail fast in any mode — letting a
// dev secret like "changeme" through has been the root cause of two prior
// near-incidents (audit E-003). Set BOOKING_TOKEN_SECRET +
// PRIVATE_FILE_SIGNING_SECRET when you want to rotate per-purpose.
if ((process.env.JWT_SECRET ?? '').length < 32) {
  console.error('FATAL: JWT_SECRET must be at least 32 characters (HMAC-SHA256 key floor).');
  process.exit(1);
}

// MAIL_ENC_KEY is not strictly required (mail-sync silently skips and so does
// the admin mailbox UI), but a non-development deploy without it means the
// inbox feature is silently dead. Warn at boot so it's visible (audit E-012).
if (process.env.NODE_ENV !== 'development' && !process.env.MAIL_ENC_KEY) {
  console.warn('⚠️  MAIL_ENC_KEY not set — mail-sync cron will skip and the admin mailbox UI will fail at every account open. Run scripts/generate-mail-enc-key.ts and add to .env if mail features are needed.');
}

// COOKIE_DOMAIN sanity check (audit B-024). The portal + admin login flow
// POSTs cookies cross-origin (sito → api on different subdomains). With
// SameSite=Lax (our default) the browser DROPS the Set-Cookie from a CORS
// XHR unless the cookie is scoped to a shared parent domain. If we see
// ≥2 distinct origins in CORS_ORIGINS in a non-dev deploy and COOKIE_DOMAIN
// is unset, warn — silent cookie-not-sticking is a deploy nightmare to debug.
if (process.env.NODE_ENV !== 'development') {
  const origins = (process.env.CORS_ORIGINS || '')
    .split(',').map((o) => o.trim()).filter(Boolean);
  if (origins.length >= 2 && !process.env.COOKIE_DOMAIN) {
    console.warn(
      '⚠️  CORS_ORIGINS lists multiple origins but COOKIE_DOMAIN is unset. '
        + 'Cross-origin auth cookies (portal / admin login) may be silently dropped by the browser. '
        + 'Set COOKIE_DOMAIN=.your-etld-plus-one and ensure SameSite=None for portal_token in production.',
    );
  }
}

// Apply pending DB migrations in-process BEFORE app/cron modules load
// (incident 2026-07-16/17: the one-off compose `migrate` service is only
// re-run when its container gets recreated — a deploy that skips it leaves
// the running code ahead of its schema, "column does not exist" at runtime).
// Ledger-based → normally a fast no-op. Fail-fast on error: serving traffic
// against a stale schema is worse than a visible failed boot. Opt out with
// AUTO_MIGRATE=false (e.g. when only the one-off service should migrate).
if (process.env.AUTO_MIGRATE !== 'false') {
  try {
    const { runPendingMigrations } = await import('./lib/db-migrate');
    const { applied } = await runPendingMigrations();
    console.log(applied > 0 ? `✅ Applied ${applied} pending DB migration(s)` : '✅ DB schema up to date');
  } catch (err) {
    // Connection AggregateErrors carry an empty message — never log blank.
    const e = err as { message?: string; code?: string };
    const msg = e.message || e.code || String(err);
    console.error(`FATAL: DB migration failed at boot: ${msg}`);
    try {
      const { notifyTelegram } = await import('./lib/telegram');
      await notifyTelegram('🛑 API non partita: migrazione DB fallita', msg.slice(0, 500));
    } catch { /* telegram not configured — the healthcheck will surface it */ }
    process.exit(1);
  }
}

// Fetch the gitignored AI knowledge bases from object storage (MEGA S4) BEFORE
// any module that reads them is loaded. The dynamic imports below guarantee
// that lib/agent (which reads the pricing KB at module load) is evaluated only
// after bootstrapKBs() has placed the files. No-op in local dev (S4_* unset).
const { bootstrapKBs } = await import('./lib/agent/kb-bootstrap');
await bootstrapKBs();

const { serve } = await import('@hono/node-server');
const { app } = await import('./app');
const { startCronEngine, stopCronEngine } = await import('./cron');
const { startCalendarControlPlane, stopCalendarControlPlane } = await import('./lib/calendar/radicale/heartbeat');
const { enforceCalendarApiLevelAtBoot } = await import('./lib/calendar/api-level');
const { startCalendarBackground, stopCalendarBackground } = await import('./cron/calendar-radicale');
const { assertKBsValid } = await import('./lib/quotes/generate');
const { sql } = await import('./db');

// Validate AI knowledge bases are present and well-formed. Soft-fail by design:
// the container starts anyway and the admin gets a banner + "Import from S4"
// + "Upload .md" in /impostazioni/knowledge-base. Per-request, the AI quote
// generator throws a clear error when called without valid KBs.
try {
  assertKBsValid();
  console.log('✅ AI knowledge bases validated');
} catch (err) {
  console.warn(`⚠️  AI knowledge base validation failed: ${(err as Error).message}`);
  console.warn('   AI quote generation will be unavailable until KBs are loaded.');
  console.warn('   Use admin → Impostazioni → Knowledge Base to import from S4 or upload manually.');
}

// Livello del protocollo calendario (F4, docs/calendar-radicale/contracts/
// f4-modules.md §3.4): un'immagine con CALENDAR_API_LEVEL più basso di
// calendar_backend_state.api_min_version (rollback d'immagine dopo il cutover)
// non serve il calendario (503 store_not_available): facade, prenotazioni,
// slots/busy, capacity, split dell'admin e job del cron lo rifiutano. Il
// controllo avviene PRIMA di serve() e del cron, e con livello insufficiente
// control-plane e background del calendario non partono: senza heartbeat i
// device vanno in frozen. Il resto dell'API (sito, admin, CRM) parte comunque.
let calendarLevelOk = true;
try {
  calendarLevelOk = await enforceCalendarApiLevelAtBoot();
} catch (err) {
  console.error(`⚠️  Calendar API level check failed: ${(err as Error).message}`);
}

const port = parseInt(process.env.PORT || '3001');

console.log(`🚀 API server starting on port ${port}`);

const server = serve({
  fetch: app.fetch,
  port,
});

// Start cron jobs
startCronEngine();

// TOTP dell'accesso precedente → Better Auth (fase 2). Idempotente; un errore
// resta nel log e non ferma l'avvio (la passkey funziona comunque).
{
  const { migrateLegacyMfa } = await import('./lib/auth/legacy-mfa');
  migrateLegacyMfa().catch((err) => {
    console.error(`⚠️  Migrazione del TOTP non riuscita: ${(err as Error).message}`);
  });
}

// Job non riusciti → campanella + Telegram (lib/notify/job-failures.ts).
{
  const { listCronJobs } = await import('./cron');
  const { registerJobFailureNotifications } = await import('./lib/notify/job-failures');
  const labels = new Map(listCronJobs().map((j) => [j.name, j.label]));
  registerJobFailureNotifications((name) => labels.get(name));
}

// Control-plane di Radicale (F1, docs/calendar-radicale/contracts/control-plane.md):
// policy.json derivata da calendar_backend_state e heartbeat.json ogni 30 s sul
// volume caldes_control. Attivo solo se il volume è montato (CALDES_CONTROL_PLANE);
// non blocca il boot e i suoi errori non fermano l'API.
if (calendarLevelOk) {
  startCalendarControlPlane().catch((err) => {
    console.error(`⚠️  Calendar control-plane not started: ${(err as Error).message}`);
  });
}

// Calendario su Radicale (F2, docs/calendar-radicale/contracts/f2-modules.md
// §12): listener del modo, handler e worker dei job, campanello e canary.
// Senza RADICALE_URL worker, campanello e canary restano spenti e la salute
// (/api/health/calendar) lo dichiara; in mode postgres lavorano in shadow.
// Non blocca il boot e i suoi errori non fermano l'API.
if (calendarLevelOk) {
  startCalendarBackground().catch((err) => {
    console.error(`⚠️  Calendar background not started: ${(err as Error).message}`);
  });
} else {
  console.error('⚠️  calendario fermo: livello API insufficiente, device in frozen per heartbeat assente');
}

console.log(`✅ API server running at http://localhost:${port}`);

// Graceful shutdown
function shutdown(signal: string) {
  console.log(`\n${signal} received — shutting down gracefully...`);
  stopCronEngine();
  // Ferma timer e LISTEN del control-plane e attende il giro in corso prima di
  // chiudere il pool (il giro usa il database).
  const controlPlaneStopped = stopCalendarControlPlane().catch(() => {});
  // Canary, campanello (con le sync in corso), worker dei job e
  // dell'indicizzatore, listener del modo; per ultimo il pool calendario.
  const calendarStopped = stopCalendarBackground().catch(() => {});
  server.close(async () => {
    await controlPlaneStopped;
    await calendarStopped;
    // Drain the Postgres pool so in-flight queries finish before exit (DBX-01).
    await sql.end({ timeout: 5 }).catch(() => {});
    await (await import('./lib/auth/better-auth')).closeAuthPool().catch(() => {});
    console.log('Server closed.');
    process.exit(0);
  });
  // Force exit after 10s if shutdown hangs
  setTimeout(() => {
    console.error('Forced shutdown after timeout.');
    process.exit(1);
  }, 10_000);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
