/**
 * Cron Engine — Scheduled automations
 *
 * Pianificazione (lib/jobs/schedule.ts): i job a intervallo partono 30 s dopo
 * il boot e poi ogni `everyMs` dalla fine del run; quelli giornalieri e
 * settimanali girano a un'ora fissa nel fuso Europe/Rome (prima: ora del
 * container, cioè UTC in produzione).
 *
 * Ogni run è registrato in job_runs (lib/jobs/report.ts): esito, durata ed
 * errore, anche quando il job intercetta l'errore e lo segnala con
 * reportJobProblem(). Le eccezioni vanno ancora a Bugsink come prima.
 *
 * Recupero all'avvio: se l'API riparte dopo l'ora di un job giornaliero e
 * oggi quel job non ha girato, lo esegue una volta, ma solo per i job in cui
 * un run in ritardo è innocuo (catchUp, scelta e motivo per ogni job qui sotto).
 */

import { captureException } from '../lib/bugsink';
import { runDomainAlerts } from './domain-alerts';
import { runQuoteExpiry } from './quote-expiry';
import { purgeExpiredProjects } from '../lib/projects/trash';
import { runDailyDigest } from './daily-digest';
import { runBrainAnalysis } from './brain-analysis';
import { runWorkflowScheduler } from './workflow-scheduler';
import { runMailSync } from './mail-sync';
import { runBookingReminders } from './booking-reminders';
import { runLeadAuditSequence } from '../jobs/lead-audit-sequence';
import { runLeadPaletteSequence } from '../jobs/lead-palette-sequence';
import { cleanupPaletteKit, runPaletteKitSender } from '../lib/palette-kit';
import { runAnalyticsRetention } from './analytics-retention';
import { runAnalyticsPartitionMaintenance } from './analytics-partition-maintenance';
import { runAnalyticsGeoRefresh } from './analytics-geo-refresh';
import { runDunningEngine } from './dunning-engine';
import { runIcsPull } from './ics-pull';
import { calendarRadicaleConfigured, runCalendarHorizon, runCalendarMigrationReaper, runCalendarNightlyAudit, runCalendarReverseSweep } from './calendar-radicale';
import { runShadowHourlyParity, runShadowNightly, SHADOW_NIGHTLY_HOUR } from '../lib/calendar/migration/shadow';
import { runWhatsAppMediaFetch } from './whatsapp-media-fetch';
import { runWhatsAppWatchdog } from './whatsapp-watchdog';
import { runQuoteScheduledSend } from './quote-scheduled-send';
import { retryUndeliveredSignedCopies } from '../lib/quotes/sign';
import { runWhatsAppScheduled } from './whatsapp-scheduled';
import { runWhatsAppContactsSync } from './whatsapp-contacts-sync';
import { runDataRetention } from './data-retention';
import { runItalianHolidays } from './italian-holidays';
import { runKbS4Sync } from './kb-sync';
import { runMarketingAudienceSync } from './marketing-audience-sync';
import { runMarketingSend } from './marketing-send';
import { runMarketingSendWhatsApp } from './marketing-send-whatsapp';
import { runMarketingAutomations } from './marketing-automations';
import { runDeviceNotesTranscription } from './device-notes';
import { calendarApiLevelBlocked } from '../lib/calendar/api-level';
import { isWhatsAppConfigured } from '../lib/whatsapp';
import { isTelegramConfigured } from '../lib/telegram';
import { WORKFLOW_EVENT_JOB } from '../lib/workflow/engine';
import { closeInterruptedRuns, isJobRunning, recordJobRun, slotHistory, type JobRunOutcome, type JobTrigger } from '../lib/jobs/report';
import {
  dailyAt,
  decideCatchUp,
  every,
  isCalendarSchedule,
  nextSlotAfter,
  onEvent,
  weeklyAt,
  type CalendarSchedule,
  type CatchUpDecision,
  type CatchUpPolicy,
  type IntervalSchedule,
} from '../lib/jobs/schedule';
import type { JobDefinitionView } from '../lib/jobs/status';
import { logger } from '../lib/logger';
import { einvoiceProviderConfigured, runEInvoiceSync } from '../lib/einvoice/sdi';

const log = logger.child({ scope: 'cron' });

interface LongTimer {
  clear: () => void;
}

/**
 * Job che toccano il calendario: con l'immagine sotto api_min_version (F4R-TR-5,
 * design §16.6) non girano. Il blocco si decide al boot, prima di startCronEngine().
 */
function unlessCalendarLevelBlocked(run: () => Promise<void>): () => Promise<void> {
  return async () => {
    if (calendarApiLevelBlocked()) return;
    await run();
  };
}

interface CronJob {
  name: string;
  /** Nome in italiano per il pannello Sistema. */
  label: string;
  schedule: IntervalSchedule | CalendarSchedule;
  run: () => Promise<void>;
  /** Solo per i job a orario fisso: recupero dello slot di oggi perso per un riavvio. */
  catchUp?: CatchUpPolicy;
  /** false se il servizio usato dal job non è configurato (il job gira e non fa nulla). */
  enabled?: () => boolean;
  timer?: LongTimer;
  nextRunAt?: Date | null;
}

// Node's setTimeout stores the delay in a 32-bit signed int. A delay greater
// than this is NOT honoured — it silently wraps to 1ms and emits a
// TimeoutOverflowWarning, turning a long-interval job into a busy-loop (this
// is exactly what happened to analytics-geo-refresh: a ~30-day interval fired
// every ~1ms). Chain timers so any delay, however long, is respected.
const MAX_TIMEOUT_MS = 2_147_483_647; // 2^31 - 1 ≈ 24.8 days

function longTimeout(fn: () => void, delayMs: number): LongTimer {
  let timer: ReturnType<typeof setTimeout>;
  const arm = (remaining: number) => {
    if (remaining <= MAX_TIMEOUT_MS) {
      timer = setTimeout(fn, Math.max(0, remaining));
    } else {
      timer = setTimeout(() => arm(remaining - MAX_TIMEOUT_MS), MAX_TIMEOUT_MS);
    }
  };
  arm(delayMs);
  return { clear: () => clearTimeout(timer) };
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const radicaleReady = () => calendarRadicaleConfigured() && !calendarApiLevelBlocked();

const jobs: CronJob[] = [
  {
    name: 'lead-audit-sequence',
    label: 'Sequenza email lead (audit)',
    schedule: every(HOUR),
    run: runLeadAuditSequence,
  },
  {
    name: 'lead-palette-sequence',
    label: 'Sequenza email lead (palette)',
    schedule: every(HOUR),
    run: runLeadPaletteSequence,
  },
  {
    // Brand kit in PDF: invii in coda dopo la conferma (di solito partono già
    // alla conferma; qui i nuovi tentativi).
    name: 'palette-kit-sender',
    label: 'Invio brand kit in PDF',
    schedule: every(MINUTE),
    run: runPaletteKitSender,
  },
  {
    name: 'palette-kit-cleanup',
    label: 'Pulizia brand kit',
    schedule: every(HOUR),
    run: cleanupPaletteKit,
  },
  {
    name: 'domain-alerts',
    label: 'Avvisi scadenza domini',
    schedule: dailyAt(8),
    run: runDomainAlerts,
    catchUp: {
      mode: 'if-not-run',
      withinHours: 12,
      note: 'Recuperato fino alle 20 solo se il run delle 8 non è partito: un run già partito, anche fallito, non si ripete perché il riepilogo Telegram arriverebbe due volte (gli avvisi ai workflow sono già deduplicati per milestone).',
    },
  },
  {
    name: 'quote-expiry',
    label: 'Scadenza preventivi',
    schedule: dailyAt(0),
    run: runQuoteExpiry,
    catchUp: { mode: 'if-no-success', note: 'Idempotente: segna scaduti i preventivi oltre la validità.' },
  },
  {
    // Cestino dei progetti: definitivi dopo 30 giorni (task, fasi, messaggi,
    // file su S4). Incassi, crediti e fatture restano, scollegati.
    name: 'project-trash',
    label: 'Cestino progetti',
    schedule: dailyAt(3),
    run: async () => { await purgeExpiredProjects(); },
    catchUp: { mode: 'if-no-success', note: 'Idempotente: elimina i progetti nel cestino da oltre 30 giorni.' },
  },
  {
    name: 'daily-digest',
    label: 'Riepilogo giornaliero su Telegram',
    schedule: dailyAt(8),
    run: runDailyDigest,
    enabled: isTelegramConfigured,
    catchUp: {
      mode: 'if-not-run',
      withinHours: 4,
      note: 'Riepilogo del mattino: recuperato fino a mezzogiorno e solo se non è già partito, per non mandarlo due volte.',
    },
  },
  {
    name: 'brain-analysis',
    label: 'Analisi Brain (AI)',
    schedule: every(6 * HOUR),
    run: runBrainAnalysis,
  },
  {
    name: 'workflow-scheduler',
    label: 'Workflow pianificati',
    schedule: every(5 * MINUTE),
    run: runWorkflowScheduler,
  },
  {
    name: 'mail-sync',
    label: 'Sincronizzazione posta (IMAP)',
    schedule: every(5 * MINUTE),
    run: runMailSync,
    enabled: () => Boolean(process.env.MAIL_ENC_KEY),
  },
  {
    name: 'booking-reminders',
    label: 'Promemoria prenotazioni',
    schedule: every(15 * MINUTE),
    run: runBookingReminders,
  },
  {
    name: 'analytics-retention',
    label: 'Retention analytics',
    schedule: dailyAt(3),
    run: runAnalyticsRetention,
    catchUp: { mode: 'if-no-success', note: 'Idempotente: elimina le partizioni oltre i 13 mesi.' },
  },
  {
    name: 'analytics-partition-maintenance',
    label: 'Partizioni analytics',
    schedule: dailyAt(2),
    run: runAnalyticsPartitionMaintenance,
    catchUp: { mode: 'if-no-success', note: 'Idempotente; senza la partizione del mese successivo gli eventi analytics non si salverebbero.' },
  },
  {
    // MaxMind pubblica GeoLite2 il martedì e il venerdì: il mercoledì prende quella del martedì.
    name: 'analytics-geo-refresh',
    label: 'Aggiornamento database GeoIP',
    schedule: weeklyAt(3, 4),
    run: runAnalyticsGeoRefresh,
    catchUp: { mode: 'if-no-success', note: 'Riscarica il database GeoLite2: idempotente, recuperato se nella settimana non è riuscito.' },
  },
  {
    // Fatture elettroniche (fase 4): esiti SDI delle fatture in viaggio e
    // fatture passive nuove. Il webhook del provider anticipa il giro; questo
    // recupera webhook persi. Spento senza INVOICETRONIC_API_KEY.
    name: 'einvoice-sync',
    label: 'Fatture elettroniche: esiti SDI e passive',
    schedule: every(HOUR),
    run: runEInvoiceSync,
    enabled: einvoiceProviderConfigured,
  },
  {
    name: 'dunning-engine',
    label: 'Solleciti abbonamenti',
    schedule: dailyAt(9),
    run: runDunningEngine,
    catchUp: {
      mode: 'if-not-run',
      withinHours: 10,
      note: 'Invia email di sollecito: recuperato fino alle 19 solo se il run delle 9 non è mai partito (i promemoria cadono in giorni precisi di ritardo e un giorno saltato li perderebbe). Un run partito e fallito non si ripete da solo: potrebbe aver già inviato email.',
    },
  },
  {
    // Iscrizioni ICS: pull legacy e, con lo store postgres, pull verso
    // l'indice delle iscrizioni con sidecar (F3: sostituisce il cron
    // calendar-subscriptions-index della F2).
    name: 'ics-pull',
    label: 'Iscrizioni calendario (ICS)',
    schedule: every(15 * MINUTE),
    run: unlessCalendarLevelBlocked(runIcsPull),
    enabled: () => !calendarApiLevelBlocked(),
  },
  {
    // Calendario su Radicale (F2, design §6.9): estensione giornaliera
    // dell'orizzonte dell'indice dal testo già indicizzato, senza I/O verso
    // Radicale. Spento senza RADICALE_URL.
    name: 'calendar-horizon',
    label: 'Orizzonte indice calendario',
    schedule: dailyAt(1),
    run: runCalendarHorizon,
    enabled: calendarRadicaleConfigured,
    catchUp: { mode: 'if-no-success', note: 'Idempotente e senza I/O verso Radicale.' },
  },
  {
    // Calendario su Radicale (F2, design §6.8): auditor notturno (volume
    // contro indice, identità, policy, sidecar, orizzonte, retention di
    // versioni e job). Spento senza RADICALE_URL.
    name: 'calendar-audit',
    label: 'Controllo notturno calendario',
    schedule: dailyAt(4),
    run: runCalendarNightlyAudit,
    enabled: calendarRadicaleConfigured,
    catchUp: { mode: 'never', note: 'Audit completo del volume, pesante: in orario di lavoro non serve, basta il giro della notte dopo.' },
  },
  {
    // Strumento di migrazione del calendario (F3, contratto f3-modules §5.2):
    // run rimasti senza esecutore chiusi come `interrupted`. Spento senza
    // RADICALE_URL.
    name: 'calendar-migration-reaper',
    label: 'Migrazione calendario: run orfani',
    schedule: every(5 * MINUTE),
    run: runCalendarMigrationReaper,
    enabled: calendarRadicaleConfigured,
  },
  {
    // Shadow mirror (F3, design §13.8, contratto f3-modules §9.5): apply
    // completo con verifica V1-V5 di tutti i calendari dalle opzioni
    // dell'ultima anteprima. Salta con lo shadow spento o senza Radicale; con
    // un run in corso riprova ogni 10 minuti per al più 3 ore.
    name: 'calendar-shadow-nightly',
    label: 'Shadow calendario: giro notturno',
    schedule: dailyAt(SHADOW_NIGHTLY_HOUR),
    run: unlessCalendarLevelBlocked(async () => {
      await runShadowNightly();
    }),
    enabled: radicaleReady,
    catchUp: { mode: 'never', note: 'Apply completo con verifica: ha già i suoi tentativi notturni; di giorno si sovrapporrebbe alla parità oraria.' },
  },
  {
    // Shadow mirror (F3): giro orario della parità, verifica V4 sui prossimi
    // 14 giorni. Stesse condizioni del giro notturno, più nessuna partenza fra
    // 5 minuti prima e 15 dopo l'ora del notturno (non lo fa saltare).
    name: 'calendar-shadow-parity',
    label: 'Shadow calendario: parità oraria',
    schedule: every(HOUR),
    run: unlessCalendarLevelBlocked(runShadowHourlyParity),
    enabled: radicaleReady,
  },
  {
    // Passaggio a Radicale (F4, contratto f4-modules §10): giro di backstop
    // della proiezione inversa (Radicale → calendar_events) nella finestra di
    // rollback. Non fa nulla fuori da mode radicale o senza RADICALE_URL.
    name: 'calendar-reverse-sweep',
    label: 'Calendario: proiezione inversa',
    schedule: every(15 * MINUTE),
    run: unlessCalendarLevelBlocked(runCalendarReverseSweep),
    enabled: radicaleReady,
  },
  {
    name: 'whatsapp-media-fetch',
    label: 'Download media WhatsApp',
    schedule: every(30 * 1000),
    run: runWhatsAppMediaFetch,
    enabled: isWhatsAppConfigured,
  },
  {
    // Watchdog sessione GOWA: alert Telegram sulle transizioni down/up.
    name: 'whatsapp-watchdog',
    label: 'Controllo sessione WhatsApp',
    schedule: every(2 * MINUTE),
    run: runWhatsAppWatchdog,
    enabled: isWhatsAppConfigured,
  },
  {
    // Copia firmata (PDF + email) dei preventivi firmati non consegnata: riprova.
    name: 'quote-signed-copy',
    label: 'Copie firmate dei preventivi',
    schedule: every(5 * MINUTE),
    run: async () => { await retryUndeliveredSignedCopies(); },
  },
  {
    // Invii programmati dei preventivi (email/WhatsApp).
    name: 'quote-scheduled-send',
    label: 'Invii programmati preventivi',
    schedule: every(MINUTE),
    run: runQuoteScheduledSend,
  },
  {
    name: 'whatsapp-scheduled',
    label: 'Messaggi WhatsApp programmati',
    schedule: every(MINUTE),
    run: runWhatsAppScheduled,
    enabled: isWhatsAppConfigured,
  },
  {
    // Nomi rubrica WhatsApp (GOWA /user/my/contacts): sync giornaliero.
    name: 'whatsapp-contacts-sync',
    label: 'Rubrica WhatsApp',
    schedule: dailyAt(6),
    run: async () => { await runWhatsAppContactsSync(); },
    enabled: isWhatsAppConfigured,
    catchUp: { mode: 'if-no-success', note: 'Idempotente: aggiorna i nomi dalla rubrica.' },
  },
  {
    name: 'data-retention',
    label: 'Retention dati (GDPR)',
    schedule: dailyAt(5),
    run: runDataRetention,
    catchUp: { mode: 'if-no-success', note: 'Idempotente: anonimizza e cancella i dati oltre i periodi di conservazione.' },
  },
  {
    // Festività nazionali italiane: a intervallo → prima esecuzione ~30s
    // dopo il boot (seed immediato al deploy), poi settimanale. Idempotente,
    // mantiene una finestra mobile di 6 anni (Pasqua inclusa, auto-calcolata).
    name: 'italian-holidays',
    label: 'Festività italiane',
    schedule: every(7 * DAY),
    run: unlessCalendarLevelBlocked(runItalianHolidays),
    enabled: () => !calendarApiLevelBlocked(),
  },
  {
    // KB → S4 backup: retries a pending push (admin edit that didn't reach S4).
    // No-op when nothing is owed; re-alerts on Telegram daily if S4 stays down.
    name: 'kb-s4-sync',
    label: 'Backup Knowledge Base su S4',
    schedule: dailyAt(7),
    run: runKbS4Sync,
    catchUp: {
      mode: 'if-not-run',
      withinHours: 12,
      note: 'Con S4 giù rimanda l\'avviso Telegram: recuperato solo se il run delle 7 non è partito, per non duplicare l\'avviso.',
    },
  },
  {
    // Marketing audience projection: CRM (subscribers/leads/customers) → mkt_contacts.
    // Daily; the newsletter-confirm escalation happens inline. Idempotent.
    name: 'marketing-audience-sync',
    label: 'Pubblico marketing',
    schedule: dailyAt(4),
    run: runMarketingAudienceSync,
    catchUp: { mode: 'if-no-success', note: 'Idempotente: proietta il CRM nel pubblico marketing.' },
  },
  {
    // Marketing send queue drainer (email). Throttled batches per campaign.
    name: 'marketing-send',
    label: 'Invio campagne email',
    schedule: every(MINUTE),
    run: runMarketingSend,
  },
  {
    // WhatsApp broadcast drainer — conservative cadence (anti-ban).
    name: 'marketing-send-whatsapp',
    label: 'Invio campagne WhatsApp',
    schedule: every(2 * MINUTE),
    run: runMarketingSendWhatsApp,
    enabled: isWhatsAppConfigured,
  },
  {
    // Marketing automation drip engine — advances due enrollments.
    name: 'marketing-automations',
    label: 'Automazioni marketing',
    schedule: every(MINUTE),
    run: runMarketingAutomations,
  },
  {
    // Trascrizione note vocali ePaper: claim -> Gemini -> notes. 30s per
    // dare feedback rapido al dispositivo (poll su GET /device/notes/:id).
    name: 'device-notes-transcribe',
    label: 'Trascrizione note vocali',
    schedule: every(30 * 1000),
    run: runDeviceNotesTranscription,
  },
];

/** Job non pianificati che registrano i loro run (pannello Sistema). */
const EVENT_JOBS: Array<{ name: string; label: string }> = [
  { name: WORKFLOW_EVENT_JOB, label: 'Workflow su evento e webhook' },
];

/** Primo run dei job a intervallo dopo il boot. */
const FIRST_INTERVAL_RUN_MS = 30_000;
/** Recupero all'avvio: dopo il boot (migrazioni, calendario) e prima dei giri pesanti. */
const CATCH_UP_DELAY_MS = 60_000;

let engineStartedAt: Date | null = null;
let stopped = false;
let catchUpTimer: LongTimer | null = null;

/** Esegue un run registrato; mai due run dello stesso job insieme (null = saltato). */
async function executeJob(job: CronJob, trigger: JobTrigger): Promise<JobRunOutcome | null> {
  if (isJobRunning(job.name)) {
    log.warn(`${job.name} — run precedente ancora in corso, avvio saltato`);
    return null;
  }
  log.info(`Running: ${job.name}${trigger === 'schedule' ? '' : ` (${trigger})`}`);
  const outcome = await recordJobRun(job.name, job.run, { trigger });
  if (outcome.thrown) {
    const err = outcome.error;
    log.error({ err }, `Error in ${job.name}`);
    // Report to Bugsink — cron failures are otherwise invisible in prod (BK-05).
    captureException(err instanceof Error ? err : new Error(String(err)), {
      source: 'cron',
      job: job.name,
    });
  }
  return outcome;
}

/**
 * Esegue subito un job dello scheduler con lo stesso wrapper dei run
 * pianificati (registro, Bugsink). Null se il job è già in corso.
 */
export async function runCronJobNow(name: string, trigger: JobTrigger = 'manual'): Promise<JobRunOutcome | null> {
  const job = jobs.find((j) => j.name === name);
  if (!job) throw new Error(`Job sconosciuto: ${name}`);
  return executeJob(job, trigger);
}

function arm(job: CronJob, delayMs: number, fn: () => Promise<void>): void {
  if (stopped) return;
  job.nextRunAt = new Date(Date.now() + Math.max(0, delayMs));
  job.timer = longTimeout(() => {
    job.nextRunAt = null;
    void fn();
  }, delayMs);
}

/** Esegue il run pianificato; qualunque cosa succeda, il job viene ripianificato. */
async function runScheduled(job: CronJob, rearm: () => void): Promise<void> {
  try {
    await executeJob(job, 'schedule');
  } catch (err) {
    log.error({ err }, `cron: run di ${job.name} non gestito`);
  } finally {
    rearm();
  }
}

function scheduleJob(job: CronJob): void {
  const schedule = job.schedule;
  if (schedule.kind === 'interval') {
    const tick = () => runScheduled(job, () => arm(job, schedule.everyMs, tick));
    arm(job, FIRST_INTERVAL_RUN_MS, tick);
  } else {
    // Orario fisso: il prossimo slot si calcola da quello appena eseguito (non
    // da "adesso"), così né la durata del run né il cambio d'ora lo spostano.
    const armSlot = (slot: Date) => {
      arm(job, slot.getTime() - Date.now(), () => runScheduled(job, () => armSlot(nextSlotAfter(schedule, slot))));
    };
    armSlot(nextSlotAfter(schedule, new Date()));
  }
  const next = job.nextRunAt;
  log.info(`${job.name} — next run ${next ? `in ${Math.round((next.getTime() - Date.now()) / 60000)}min` : 'n/d'}`);
}

/** Decisione di recupero di ogni job a orario fisso, alla data indicata (esposta per i test). */
export async function catchUpPlan(now: Date = new Date()): Promise<Array<{ name: string; decision: CatchUpDecision }>> {
  const plan: Array<{ name: string; decision: CatchUpDecision }> = [];
  for (const job of jobs) {
    if (!isCalendarSchedule(job.schedule)) continue;
    const decision = await decideCatchUp({
      schedule: job.schedule,
      policy: job.catchUp,
      now,
      history: (since) => slotHistory(job.name, since),
    });
    plan.push({ name: job.name, decision });
  }
  return plan;
}

/** Al boot: chiude i run rimasti aperti dal processo precedente, poi recupera gli slot persi. */
async function bootTasks(bootAt: Date): Promise<void> {
  try {
    const closed = await closeInterruptedRuns(bootAt);
    if (closed.length) log.warn({ jobs: closed }, 'run interrotti dal riavvio chiusi come falliti');
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'registro dei job non disponibile: run aperti non chiusi');
  }

  await new Promise<void>((resolve) => {
    catchUpTimer = longTimeout(resolve, CATCH_UP_DELAY_MS);
  });
  if (stopped) return;

  let plan: Array<{ name: string; decision: CatchUpDecision }>;
  try {
    plan = await catchUpPlan();
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'recupero all\'avvio saltato: registro dei job non leggibile');
    return;
  }
  // In sequenza: niente picco di carico al boot.
  for (const { name, decision } of plan) {
    if (stopped) return;
    if (!decision.run) continue;
    const job = jobs.find((j) => j.name === name);
    if (!job) continue;
    log.info({ job: name, slot: decision.slot?.toISOString() }, 'recupero all\'avvio: lo slot di oggi non ha girato');
    try {
      await executeJob(job, 'catch-up');
    } catch (err) {
      log.error({ err }, `recupero all'avvio di ${name} non gestito`);
    }
  }
}

export function startCronEngine() {
  log.info(`Starting ${jobs.length} scheduled jobs (fuso Europe/Rome)`);
  stopped = false;
  engineStartedAt = new Date();
  for (const job of jobs) {
    scheduleJob(job);
  }
  bootTasks(engineStartedAt).catch((err) => log.error({ err }, 'cron: operazioni di avvio non riuscite'));
}

export function stopCronEngine() {
  stopped = true;
  catchUpTimer?.clear();
  for (const job of jobs) {
    if (job.timer) job.timer.clear();
    job.nextRunAt = null;
  }
}

/** Il cron gira in questo processo (e da quando). */
export function getCronEngineInfo(): { running: boolean; startedAt: Date | null } {
  return { running: engineStartedAt !== null && !stopped, startedAt: engineStartedAt };
}

/** Definizioni dei job per il pannello Sistema (GET /api/system/jobs). */
export function listCronJobs(): JobDefinitionView[] {
  const scheduled = jobs.map((j): JobDefinitionView => {
    let enabled = true;
    try {
      enabled = j.enabled ? j.enabled() : true;
    } catch {
      enabled = false;
    }
    return {
      name: j.name,
      label: j.label,
      schedule: j.schedule,
      enabled,
      catchUp: j.catchUp,
      running: isJobRunning(j.name),
      nextRunAt: j.nextRunAt ?? null,
    };
  });
  const events = EVENT_JOBS.map((e): JobDefinitionView => ({
    name: e.name,
    label: e.label,
    schedule: onEvent(),
    enabled: true,
    running: isJobRunning(e.name),
    nextRunAt: null,
  }));
  return [...scheduled, ...events];
}
