/**
 * Registro delle esecuzioni dei job in background (tabella job_runs, migr. 176).
 *
 * - recordJobRun(name, fn): registra un run (riga all'avvio, esito alla fine)
 *   e lo rende "corrente" per il codice che esegue (AsyncLocalStorage). Lo usa
 *   il wrapper del cron (cron/index.ts) e chi esegue job fuori dal cron
 *   (workflow avviati da eventi).
 * - reportJobProblem(name, message, details?): per i job che intercettano gli
 *   errori e proseguono (email non partita, account IMAP in errore...). Marca
 *   il run corrente come fallito senza interromperlo. Chiamato dopo la fine
 *   del run (lavoro lanciato senza attenderlo) aggiorna la riga del run che lo
 *   ha avviato; senza nessun run crea una riga a sé (details.standalone).
 * - reportJobWarning(name, message, details?): annotazione che non cambia l'esito.
 * - onJobFailure(listener): evento in-process quando un run finisce non ok.
 *   È il punto d'aggancio per notify() (canale unico delle notifiche): qui
 *   non si notifica nulla, si scrive solo nel log.
 *
 * Niente di questo modulo lancia verso il job: un errore del registro (database
 * giù, tabella assente) finisce nel log e il job gira comunque.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { jsonb, sql } from '../../db';
import { logger } from '../logger';

const log = logger.child({ scope: 'jobs' });

/** Chi ha avviato il run. */
export type JobTrigger = 'schedule' | 'catch-up' | 'event' | 'manual';

export interface JobProblem {
  message: string;
  at: string;
  details?: Record<string, unknown>;
}

export interface JobFailureEvent {
  jobName: string;
  /** Riga di job_runs (null se il registro non è scrivibile). */
  runId: number | null;
  trigger: JobTrigger;
  startedAt: Date;
  finishedAt: Date;
  durationMs: number;
  /** Riassunto: messaggio dell'eccezione o del primo problema segnalato. */
  error: string;
  /** Il job ha lanciato un'eccezione (altrimenti ha segnalato problemi). */
  thrown: boolean;
  problems: JobProblem[];
  /** Run falliti di fila, questo compreso (null se il conteggio non è riuscito). */
  consecutiveFailures: number | null;
  /** Problema arrivato dopo la fine del run, che era già stato registrato. */
  late: boolean;
  /** Problema segnalato senza nessun run in corso (riga a sé). */
  standalone: boolean;
}

export type JobFailureListener = (event: JobFailureEvent) => void | Promise<void>;

export interface JobRunOutcome {
  ok: boolean;
  runId: number | null;
  durationMs: number;
  /** L'eccezione lanciata dal job, se c'è stata (il chiamante decide se riportarla). */
  error: unknown;
  thrown: boolean;
  problems: JobProblem[];
}

interface RunContext {
  jobName: string;
  trigger: JobTrigger;
  startedAt: Date;
  problems: JobProblem[];
  warnings: JobProblem[];
  problemCount: number;
  warningCount: number;
  finished: boolean;
  /** Id della riga inserita all'avvio (null se l'inserimento non è riuscito). */
  runId: Promise<number | null>;
  /** Risolta quando la riga è stata chiusa con l'esito. */
  closed: Promise<void>;
}

/** Problemi e avvisi elencati per run (oltre si contano soltanto). */
const MAX_LISTED = 20;
const MAX_MESSAGE = 1_000;
const MAX_DETAILS_JSON = 4_000;

/** Retention: per job le ultime 200 righe più gli ultimi 50 fallimenti, mai oltre 30 giorni. */
export interface JobRunsRetention {
  keepPerJob: number;
  keepFailures: number;
  maxAgeDays: number;
}
export const JOB_RUNS_RETENTION: Readonly<JobRunsRetention> = Object.freeze({ keepPerJob: 200, keepFailures: 50, maxAgeDays: 30 });
const PRUNE_EVERY_MS = 60 * 60_000;

const storage = new AsyncLocalStorage<RunContext>();
/** Run in corso per nome: ripiego quando il contesto asincrono si è perso. */
const activeRuns = new Map<string, Set<RunContext>>();
const listeners = new Set<JobFailureListener>();
const pending = new Set<Promise<unknown>>();
let lastPruneAt = 0;

// ─── Utilità ───────────────────────────────

function truncate(text: string, max = MAX_MESSAGE): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function errorText(err: unknown): string {
  if (err instanceof Error) return truncate(err.message || err.name || 'Errore');
  if (typeof err === 'string') return truncate(err);
  try {
    return truncate(JSON.stringify(err) ?? String(err));
  } catch {
    return truncate(String(err));
  }
}

/** Dettagli serializzabili e di dimensione limitata (mai un'eccezione). */
function safeDetails(details: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!details) return undefined;
  try {
    const json = JSON.stringify(details, (_key, value: unknown) => (value instanceof Error ? value.message : value));
    if (json === undefined) return undefined;
    if (json.length > MAX_DETAILS_JSON) return { truncated: true, preview: json.slice(0, 500) };
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return { unserializable: true };
  }
}

function makeProblem(message: string, details?: Record<string, unknown>): JobProblem {
  const problem: JobProblem = { message: truncate(String(message || 'Problema senza descrizione')), at: new Date().toISOString() };
  const clean = safeDetails(details);
  if (clean) problem.details = clean;
  return problem;
}

/** Tiene traccia del lavoro lanciato senza attenderlo (flushJobReports lo attende). */
function track(promise: Promise<unknown>): void {
  const p = promise.catch((err: unknown) => log.error({ err: errorText(err) }, 'registro dei job: operazione non riuscita'));
  pending.add(p);
  void p.finally(() => pending.delete(p));
}

/** Attende le scritture del registro ancora in corso (test e spegnimento). */
export async function flushJobReports(): Promise<void> {
  while (pending.size) await Promise.allSettled([...pending]);
}

function summarize(problems: JobProblem[], count: number): string {
  const first = problems[0]?.message ?? 'Problema segnalato dal job';
  return count > 1 ? truncate(`${first} (e altri ${count - 1})`) : first;
}

// ─── Evento di fallimento ───────────────────────────────

/**
 * Registra un ascoltatore dei run finiti non ok (in-process). Restituisce la
 * funzione che lo rimuove. Un ascoltatore che lancia o rifiuta finisce nel
 * log e non tocca né il job né gli altri ascoltatori.
 */
export function onJobFailure(listener: JobFailureListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emitFailure(event: JobFailureEvent): void {
  log.warn(
    { job: event.jobName, runId: event.runId, error: event.error, consecutiveFailures: event.consecutiveFailures, late: event.late, standalone: event.standalone },
    `job ${event.jobName} non riuscito`,
  );
  for (const listener of [...listeners]) {
    try {
      const result = listener(event);
      if (result && typeof (result as Promise<void>).then === 'function') {
        (result as Promise<void>).then(undefined, (err: unknown) => log.error({ err: errorText(err), job: event.jobName }, 'ascoltatore di onJobFailure non riuscito'));
      }
    } catch (err) {
      log.error({ err: errorText(err), job: event.jobName }, 'ascoltatore di onJobFailure non riuscito');
    }
  }
}

// ─── Scritture del registro ───────────────────────────────

async function insertOpenRun(ctx: RunContext): Promise<number | null> {
  try {
    const [row] = await sql<Array<{ id: string }>>`
      INSERT INTO job_runs (job_name, started_at, details)
      VALUES (${ctx.jobName}, ${ctx.startedAt}, ${sql.json({ trigger: ctx.trigger })})
      RETURNING id
    `;
    return row ? Number(row.id) : null;
  } catch (err) {
    log.warn({ err: errorText(err), job: ctx.jobName }, 'registro dei job: avvio del run non registrato');
    return null;
  }
}

function runDetails(ctx: RunContext): Record<string, unknown> {
  const details: Record<string, unknown> = { trigger: ctx.trigger };
  if (ctx.problemCount) {
    details.problems = ctx.problems;
    details.problem_count = ctx.problemCount;
  }
  if (ctx.warningCount) {
    details.warnings = ctx.warnings;
    details.warning_count = ctx.warningCount;
  }
  return details;
}

async function closeRun(
  ctx: RunContext,
  outcome: { ok: boolean; error: string | null; finishedAt: Date; durationMs: number },
): Promise<number | null> {
  const details = runDetails(ctx);
  const runId = await ctx.runId;
  try {
    if (runId !== null) {
      await sql`
        UPDATE job_runs
        SET finished_at = ${outcome.finishedAt},
            ok = ${outcome.ok},
            error = ${outcome.error},
            duration_ms = ${outcome.durationMs},
            details = details || ${jsonb(details)}
        WHERE id = ${runId}
      `;
      return runId;
    }
    // Avvio non registrato (database giù in quel momento): riga completa alla fine.
    const [row] = await sql<Array<{ id: string }>>`
      INSERT INTO job_runs (job_name, started_at, finished_at, ok, error, duration_ms, details)
      VALUES (${ctx.jobName}, ${ctx.startedAt}, ${outcome.finishedAt}, ${outcome.ok}, ${outcome.error}, ${outcome.durationMs}, ${jsonb(details)})
      RETURNING id
    `;
    return row ? Number(row.id) : null;
  } catch (err) {
    log.warn({ err: errorText(err), job: ctx.jobName, ok: outcome.ok, error: outcome.error }, 'registro dei job: esito del run non registrato');
    return runId;
  }
}

/** Run falliti di fila dall'ultimo successo (righe chiuse). */
export async function countConsecutiveFailures(jobName: string): Promise<number> {
  const [row] = await sql<Array<{ n: number }>>`
    SELECT count(*)::int AS n
    FROM job_runs
    WHERE job_name = ${jobName}
      AND ok = false
      AND started_at > COALESCE(
        (SELECT max(started_at) FROM job_runs WHERE job_name = ${jobName} AND ok = true),
        '-infinity'::timestamptz
      )
  `;
  return row?.n ?? 0;
}

async function safeConsecutiveFailures(jobName: string): Promise<number | null> {
  try {
    return await countConsecutiveFailures(jobName);
  } catch {
    return null;
  }
}

// ─── Run ───────────────────────────────

function addActive(ctx: RunContext): void {
  let set = activeRuns.get(ctx.jobName);
  if (!set) activeRuns.set(ctx.jobName, (set = new Set()));
  set.add(ctx);
}

function removeActive(ctx: RunContext): void {
  const set = activeRuns.get(ctx.jobName);
  if (!set) return;
  set.delete(ctx);
  if (!set.size) activeRuns.delete(ctx.jobName);
}

/** Il job ha un run in corso in questo processo. */
export function isJobRunning(jobName: string): boolean {
  return (activeRuns.get(jobName)?.size ?? 0) > 0;
}

/**
 * Esegue `fn` come run registrato di `jobName`. Non lancia mai: l'eccezione
 * del job torna nell'esito (`error`, `thrown`) e il chiamante decide se
 * riportarla (il cron la manda a Bugsink come prima).
 */
export async function recordJobRun(
  jobName: string,
  fn: () => Promise<unknown>,
  opts: { trigger?: JobTrigger } = {},
): Promise<JobRunOutcome> {
  let markClosed: () => void = () => {};
  const ctx: RunContext = {
    jobName,
    trigger: opts.trigger ?? 'schedule',
    startedAt: new Date(),
    problems: [],
    warnings: [],
    problemCount: 0,
    warningCount: 0,
    finished: false,
    runId: Promise.resolve(null),
    closed: new Promise<void>((resolve) => {
      markClosed = resolve;
    }),
  };
  // L'inserimento non ritarda il job: si attende solo alla chiusura.
  ctx.runId = insertOpenRun(ctx);
  addActive(ctx);

  let thrown = false;
  let error: unknown = undefined;
  try {
    await storage.run(ctx, fn);
  } catch (err) {
    thrown = true;
    error = err;
  } finally {
    ctx.finished = true;
    removeActive(ctx);
  }

  const finishedAt = new Date();
  const durationMs = Math.max(0, finishedAt.getTime() - ctx.startedAt.getTime());
  const ok = !thrown && ctx.problemCount === 0;
  const summary = thrown ? errorText(error) : ok ? null : summarize(ctx.problems, ctx.problemCount);
  let runId: number | null = null;
  try {
    runId = await closeRun(ctx, { ok, error: summary, finishedAt, durationMs });
  } finally {
    markClosed();
  }

  if (!ok) {
    emitFailure({
      jobName,
      runId,
      trigger: ctx.trigger,
      startedAt: ctx.startedAt,
      finishedAt,
      durationMs,
      error: summary ?? 'Errore',
      thrown,
      problems: [...ctx.problems],
      consecutiveFailures: await safeConsecutiveFailures(jobName),
      late: false,
      standalone: false,
    });
  }
  maybePrune();
  return { ok, runId, durationMs, error, thrown, problems: [...ctx.problems] };
}

/** Run a cui attribuire una segnalazione di `jobName`: quello del contesto asincrono o uno in corso. */
function contextFor(jobName: string): RunContext | undefined {
  const store = storage.getStore();
  if (store && store.jobName === jobName) return store;
  const set = activeRuns.get(jobName);
  if (!set?.size) return undefined;
  let last: RunContext | undefined;
  for (const ctx of set) last = ctx;
  return last;
}

/** Problema arrivato dopo la chiusura del run: la riga diventa fallita. */
async function applyLateProblem(ctx: RunContext, problem: JobProblem): Promise<void> {
  await ctx.closed;
  const runId = await ctx.runId;
  if (runId === null) {
    await insertStandalone(ctx.jobName, problem);
    return;
  }
  await sql`
    UPDATE job_runs
    SET ok = false,
        error = COALESCE(error, ${problem.message}),
        details = jsonb_set(
          details,
          '{late_problems}',
          COALESCE(details->'late_problems', '[]'::jsonb) || ${jsonb([problem])}
        )
    WHERE id = ${runId}
  `;
  const finishedAt = new Date();
  emitFailure({
    jobName: ctx.jobName,
    runId,
    trigger: ctx.trigger,
    startedAt: ctx.startedAt,
    finishedAt,
    durationMs: Math.max(0, finishedAt.getTime() - ctx.startedAt.getTime()),
    error: problem.message,
    thrown: false,
    problems: [problem],
    consecutiveFailures: await safeConsecutiveFailures(ctx.jobName),
    late: true,
    standalone: false,
  });
}

/** Problema senza run: riga a sé, chiusa e fallita. */
async function insertStandalone(jobName: string, problem: JobProblem): Promise<void> {
  const at = new Date(problem.at);
  const details = { trigger: 'event', standalone: true, problems: [problem], problem_count: 1 };
  const [row] = await sql<Array<{ id: string }>>`
    INSERT INTO job_runs (job_name, started_at, finished_at, ok, error, duration_ms, details)
    VALUES (${jobName}, ${at}, ${at}, false, ${problem.message}, 0, ${jsonb(details)})
    RETURNING id
  `;
  emitFailure({
    jobName,
    runId: row ? Number(row.id) : null,
    trigger: 'event',
    startedAt: at,
    finishedAt: at,
    durationMs: 0,
    error: problem.message,
    thrown: false,
    problems: [problem],
    consecutiveFailures: await safeConsecutiveFailures(jobName),
    late: false,
    standalone: true,
  });
  maybePrune();
}

/**
 * Segnala un problema del job `jobName` senza interromperlo: il run corrente
 * finirà con ok = false e il primo messaggio come errore. Non lancia mai.
 */
export function reportJobProblem(jobName: string, message: string, details?: Record<string, unknown>): void {
  try {
    const problem = makeProblem(message, details);
    log.warn({ job: jobName, problem: problem.message, details: problem.details }, 'problema segnalato dal job');
    const ctx = contextFor(jobName);
    if (ctx && !ctx.finished) {
      ctx.problemCount++;
      if (ctx.problems.length < MAX_LISTED) ctx.problems.push(problem);
      return;
    }
    track(ctx ? applyLateProblem(ctx, problem) : insertStandalone(jobName, problem));
  } catch (err) {
    log.error({ err: errorText(err), job: jobName }, 'reportJobProblem non riuscita');
  }
}

/** Annota un avviso sul run corrente di `jobName` senza cambiarne l'esito. Non lancia mai. */
export function reportJobWarning(jobName: string, message: string, details?: Record<string, unknown>): void {
  try {
    const warning = makeProblem(message, details);
    log.warn({ job: jobName, warning: warning.message, details: warning.details }, 'avviso dal job');
    const ctx = contextFor(jobName);
    if (ctx && !ctx.finished) {
      ctx.warningCount++;
      if (ctx.warnings.length < MAX_LISTED) ctx.warnings.push(warning);
    }
  } catch (err) {
    log.error({ err: errorText(err), job: jobName }, 'reportJobWarning non riuscita');
  }
}

// ─── Manutenzione ───────────────────────────────

/**
 * Chiude i run rimasti aperti da un processo precedente (API fermata durante
 * l'esecuzione): ok = false, details.interrupted. Se il processo vecchio è
 * ancora vivo (deploy a rotazione) e finisce il run, la sua chiusura riscrive
 * l'esito vero. Restituisce i job toccati.
 */
export async function closeInterruptedRuns(startedBefore: Date): Promise<string[]> {
  const rows = await sql<Array<{ job_name: string }>>`
    UPDATE job_runs
    SET finished_at = NOW(),
        ok = false,
        error = 'Interrotto: l''API si è fermata durante l''esecuzione',
        details = details || '{"interrupted": true}'::jsonb
    WHERE finished_at IS NULL
      AND started_at < ${startedBefore}
    RETURNING job_name
  `;
  return rows.map((r) => r.job_name);
}

/**
 * Retention del registro: per job tiene le ultime `keepPerJob` righe più gli
 * ultimi `keepFailures` fallimenti; oltre `maxAgeDays` giorni cancella tutto
 * tranne l'ultima riga di ogni job. Restituisce le righe cancellate.
 */
export async function pruneJobRuns(opts: Partial<JobRunsRetention> = {}): Promise<number> {
  const keepPerJob = opts.keepPerJob ?? JOB_RUNS_RETENTION.keepPerJob;
  const keepFailures = opts.keepFailures ?? JOB_RUNS_RETENTION.keepFailures;
  const maxAgeDays = opts.maxAgeDays ?? JOB_RUNS_RETENTION.maxAgeDays;
  const deleted = await sql`
    DELETE FROM job_runs j
    USING (
      SELECT id, ok, started_at,
             row_number() OVER (PARTITION BY job_name ORDER BY started_at DESC, id DESC) AS rn,
             row_number() OVER (PARTITION BY job_name, ok ORDER BY started_at DESC, id DESC) AS rn_outcome
      FROM job_runs
    ) r
    WHERE j.id = r.id
      AND r.ok IS NOT NULL
      AND (
        (r.started_at < NOW() - make_interval(days => ${maxAgeDays}) AND r.rn > 1)
        OR (r.rn > ${keepPerJob} AND NOT (r.ok = false AND r.rn_outcome <= ${keepFailures}))
      )
  `;
  return deleted.count ?? 0;
}

/** Retention al più una volta l'ora, dopo un run (mai in concorrenza con sé stessa). */
function maybePrune(): void {
  const now = Date.now();
  if (now - lastPruneAt < PRUNE_EVERY_MS) return;
  lastPruneAt = now;
  track(
    pruneJobRuns().then((n) => {
      if (n > 0) log.info({ deleted: n }, 'registro dei job: retention');
    }),
  );
}

/**
 * Run del job rispetto a `since` (recupero all'avvio, vedi SlotHistory in
 * schedule.ts). Le righe a sé (problemi senza run) non contano.
 */
export async function slotHistory(jobName: string, since: Date): Promise<{ ran: boolean; succeeded: boolean; recordedBefore: boolean }> {
  const [row] = await sql<Array<{ ran: boolean; succeeded: boolean; recorded_before: boolean }>>`
    SELECT count(*) > 0 AS ran,
           COALESCE(bool_or(ok), false) AS succeeded,
           EXISTS (
             SELECT 1 FROM job_runs b
             WHERE b.job_name = ${jobName} AND b.started_at < ${since}
               AND NOT (b.details @> '{"standalone": true}'::jsonb)
           ) AS recorded_before
    FROM job_runs
    WHERE job_name = ${jobName}
      AND started_at >= ${since}
      AND NOT (details @> '{"standalone": true}'::jsonb)
  `;
  return { ran: Boolean(row?.ran), succeeded: Boolean(row?.succeeded), recordedBefore: Boolean(row?.recorded_before) };
}
