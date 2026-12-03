/**
 * Stato dei job per il pannello Sistema (GET /api/system/jobs): definizioni
 * dello scheduler (cron/index.ts) più l'ultimo run, l'ultimo successo,
 * l'ultimo fallimento e i fallimenti consecutivi letti da job_runs.
 *
 * Stato di un job:
 *  - running: un run è in corso;
 *  - never: nessun run registrato;
 *  - error: l'ultimo run è finito non ok (eccezione o problemi segnalati);
 *  - late: il job non parte da più di quanto dovrebbe (intervallo: due volte
 *    l'intervallo, almeno intervallo + 10 minuti; orario fisso: nessun run
 *    dallo slot di oggi passati 30 minuti);
 *  - ok.
 */

import { sql } from '../../db';
import {
  describeSchedule,
  isCalendarSchedule,
  JOB_TIMEZONE,
  nextSlotAfter,
  previousSlot,
  SLOT_MARGIN_MS,
  type CatchUpPolicy,
  type JobSchedule,
} from './schedule';

export type JobStatus = 'ok' | 'error' | 'never' | 'late' | 'running';

/** Job come lo descrive lo scheduler (o un job su evento). */
export interface JobDefinitionView {
  name: string;
  /** Nome in italiano per il pannello. */
  label: string;
  schedule: JobSchedule;
  /** false quando il servizio che il job usa non è configurato (il job gira ma non fa nulla). */
  enabled: boolean;
  catchUp?: CatchUpPolicy;
  /** Run in corso in questo processo. */
  running: boolean;
  /** Prossimo avvio armato dallo scheduler di questo processo (null se qui il cron non gira). */
  nextRunAt: Date | null;
}

interface RunRow {
  id: string;
  job_name: string;
  started_at: Date;
  finished_at: Date | null;
  ok: boolean | null;
  error: string | null;
  duration_ms: number | null;
  details: Record<string, unknown> | null;
}

export interface JobRunView {
  id: number;
  started_at: string;
  finished_at: string | null;
  ok: boolean | null;
  error: string | null;
  duration_ms: number | null;
  trigger: string | null;
  details: Record<string, unknown>;
}

export interface JobOverview {
  name: string;
  label: string;
  schedule: {
    kind: JobSchedule['kind'];
    description: string;
    timezone: string | null;
    every_ms: number | null;
    hour: number | null;
    minute: number | null;
    weekday: number | null;
  };
  enabled: boolean;
  catch_up: { mode: CatchUpPolicy['mode']; within_hours: number | null; note: string } | null;
  status: JobStatus;
  running: boolean;
  last_run: JobRunView | null;
  last_success: { started_at: string; finished_at: string | null } | null;
  last_failure: { started_at: string; finished_at: string | null; error: string | null } | null;
  consecutive_failures: number;
  next_run_at: string | null;
}

export interface JobsOverviewResponse {
  generated_at: string;
  timezone: string;
  engine: { running: boolean; started_at: string | null };
  jobs: JobOverview[];
}

/** Ritardo oltre il quale un job a orario fisso senza run dallo slot è "in ritardo". */
const CALENDAR_LATE_GRACE_MS = 30 * 60_000;
/** Job non registrati nello scheduler ma con righe recenti (es. nome cambiato): mostrati per 7 giorni. */
const EXTRA_JOBS_WINDOW_DAYS = 7;

function iso(d: Date | null | undefined): string | null {
  return d ? new Date(d).toISOString() : null;
}

export function toRunView(row: RunRow): JobRunView {
  const details = (row.details ?? {}) as Record<string, unknown>;
  return {
    id: Number(row.id),
    started_at: iso(row.started_at)!,
    finished_at: iso(row.finished_at),
    ok: row.ok,
    error: row.error,
    duration_ms: row.duration_ms,
    trigger: typeof details.trigger === 'string' ? details.trigger : null,
    details,
  };
}

/** Il job non è partito quando doveva (vedi testa del file). */
export function isJobLate(schedule: JobSchedule, lastStartedAt: Date, now: Date): boolean {
  if (schedule.kind === 'interval') {
    const tolerance = Math.max(2 * schedule.everyMs, schedule.everyMs + 10 * 60_000);
    return now.getTime() - lastStartedAt.getTime() > tolerance;
  }
  if (isCalendarSchedule(schedule)) {
    const slot = previousSlot(schedule, now);
    return now.getTime() - slot.getTime() > CALENDAR_LATE_GRACE_MS
      && lastStartedAt.getTime() < slot.getTime() - SLOT_MARGIN_MS;
  }
  return false;
}

export function computeJobStatus(args: {
  schedule: JobSchedule;
  running: boolean;
  lastRun: { started_at: Date; ok: boolean | null } | null;
  now: Date;
}): JobStatus {
  if (args.running) return 'running';
  if (!args.lastRun) return 'never';
  if (args.lastRun.ok === false) return 'error';
  if (isJobLate(args.schedule, args.lastRun.started_at, args.now)) return 'late';
  // Riga aperta senza run in questo processo: in corso altrove (deploy a rotazione).
  if (args.lastRun.ok === null) return 'running';
  return 'ok';
}

/** Prossimo avvio: quello armato dallo scheduler, altrimenti quello atteso dalla pianificazione. */
export function expectedNextRun(schedule: JobSchedule, armed: Date | null, lastFinishedAt: Date | null, now: Date): Date | null {
  if (armed) return armed;
  if (isCalendarSchedule(schedule)) return nextSlotAfter(schedule, now);
  if (schedule.kind === 'interval' && lastFinishedAt) return new Date(lastFinishedAt.getTime() + schedule.everyMs);
  return null;
}

function scheduleView(schedule: JobSchedule): JobOverview['schedule'] {
  return {
    kind: schedule.kind,
    description: describeSchedule(schedule),
    timezone: isCalendarSchedule(schedule) ? JOB_TIMEZONE : null,
    every_ms: schedule.kind === 'interval' ? schedule.everyMs : null,
    hour: isCalendarSchedule(schedule) ? schedule.hour : null,
    minute: isCalendarSchedule(schedule) ? schedule.minute : null,
    weekday: schedule.kind === 'weekly' ? schedule.weekday : null,
  };
}

interface SummaryRow {
  name: string;
  last_id: string | null;
  last_started_at: Date | null;
  last_finished_at: Date | null;
  last_ok: boolean | null;
  last_error: string | null;
  last_duration_ms: number | null;
  last_details: Record<string, unknown> | null;
  success_started_at: Date | null;
  success_finished_at: Date | null;
  failure_started_at: Date | null;
  failure_finished_at: Date | null;
  failure_error: string | null;
  consecutive_failures: number;
}

/** Ultimo run, ultimo successo, ultimo fallimento e fallimenti di fila per ogni nome (una query). */
async function readSummaries(names: string[]): Promise<Map<string, SummaryRow>> {
  if (!names.length) return new Map();
  const rows = await sql<SummaryRow[]>`
    SELECT n.name,
           l.id AS last_id, l.started_at AS last_started_at, l.finished_at AS last_finished_at,
           l.ok AS last_ok, l.error AS last_error, l.duration_ms AS last_duration_ms, l.details AS last_details,
           s.started_at AS success_started_at, s.finished_at AS success_finished_at,
           f.started_at AS failure_started_at, f.finished_at AS failure_finished_at, f.error AS failure_error,
           (
             SELECT count(*)::int FROM job_runs c
             WHERE c.job_name = n.name AND c.ok = false
               AND c.started_at > COALESCE(s.started_at, '-infinity'::timestamptz)
           ) AS consecutive_failures
    FROM unnest(${names}::text[]) AS n(name)
    LEFT JOIN LATERAL (
      SELECT id, started_at, finished_at, ok, error, duration_ms, details
      FROM job_runs WHERE job_name = n.name
      ORDER BY started_at DESC, id DESC LIMIT 1
    ) l ON true
    LEFT JOIN LATERAL (
      SELECT started_at, finished_at FROM job_runs
      WHERE job_name = n.name AND ok = true
      ORDER BY started_at DESC LIMIT 1
    ) s ON true
    LEFT JOIN LATERAL (
      SELECT started_at, finished_at, error FROM job_runs
      WHERE job_name = n.name AND ok = false
      ORDER BY started_at DESC LIMIT 1
    ) f ON true
  `;
  return new Map(rows.map((r) => [r.name, r]));
}

/** Nomi con righe recenti che lo scheduler non conosce. */
async function readExtraNames(known: Set<string>): Promise<string[]> {
  const rows = await sql<Array<{ job_name: string }>>`
    SELECT DISTINCT job_name FROM job_runs
    WHERE started_at > NOW() - make_interval(days => ${EXTRA_JOBS_WINDOW_DAYS})
    ORDER BY job_name
  `;
  return rows.map((r) => r.job_name).filter((n) => !known.has(n));
}

export async function buildJobsOverview(
  definitions: JobDefinitionView[],
  opts: { engine: { running: boolean; startedAt: Date | null }; now?: Date },
): Promise<JobsOverviewResponse> {
  const now = opts.now ?? new Date();
  const known = new Set(definitions.map((d) => d.name));
  const extras: JobDefinitionView[] = (await readExtraNames(known)).map((name) => ({
    name,
    label: name,
    schedule: { kind: 'event' },
    enabled: true,
    running: false,
    nextRunAt: null,
  }));
  const all = [...definitions, ...extras];
  const summaries = await readSummaries(all.map((d) => d.name));

  const jobs = all.map((def): JobOverview => {
    const s = summaries.get(def.name);
    const lastRun = s?.last_id
      ? toRunView({
          id: s.last_id,
          job_name: def.name,
          started_at: s.last_started_at!,
          finished_at: s.last_finished_at,
          ok: s.last_ok,
          error: s.last_error,
          duration_ms: s.last_duration_ms,
          details: s.last_details,
        })
      : null;
    const status = computeJobStatus({
      schedule: def.schedule,
      running: def.running,
      lastRun: s?.last_id ? { started_at: s.last_started_at!, ok: s.last_ok } : null,
      now,
    });
    return {
      name: def.name,
      label: def.label,
      schedule: scheduleView(def.schedule),
      enabled: def.enabled,
      catch_up: def.catchUp
        ? { mode: def.catchUp.mode, within_hours: 'withinHours' in def.catchUp ? def.catchUp.withinHours ?? null : null, note: def.catchUp.note }
        : null,
      status,
      running: def.running,
      last_run: lastRun,
      last_success: s?.success_started_at ? { started_at: iso(s.success_started_at)!, finished_at: iso(s.success_finished_at) } : null,
      last_failure: s?.failure_started_at
        ? { started_at: iso(s.failure_started_at)!, finished_at: iso(s.failure_finished_at), error: s.failure_error }
        : null,
      consecutive_failures: s?.consecutive_failures ?? 0,
      next_run_at: iso(expectedNextRun(def.schedule, def.nextRunAt, s?.last_finished_at ?? null, now)),
    };
  });

  return {
    generated_at: now.toISOString(),
    timezone: JOB_TIMEZONE,
    engine: { running: opts.engine.running, started_at: iso(opts.engine.startedAt) },
    jobs,
  };
}

/** Storico dei run di un job, dal più recente. */
export async function listJobRuns(jobName: string, limit: number): Promise<JobRunView[]> {
  const rows = await sql<RunRow[]>`
    SELECT id, job_name, started_at, finished_at, ok, error, duration_ms, details
    FROM job_runs
    WHERE job_name = ${jobName}
    ORDER BY started_at DESC, id DESC
    LIMIT ${limit}
  `;
  return rows.map(toRunView);
}
