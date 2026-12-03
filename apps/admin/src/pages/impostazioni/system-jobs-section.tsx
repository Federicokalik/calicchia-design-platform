import { Fragment, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ChevronDown, ChevronRight, History, RefreshCw, Timer } from 'lucide-react';
import { Badge, type BadgeProps } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { apiFetch } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * Sistema → Job in background: le attività automatiche dell'API (cron interno
 * più i workflow su evento) con l'esito dell'ultimo run, letti da job_runs
 * (GET /api/system/jobs, migrazione 176). Un job che intercetta un errore e
 * prosegue (email non partita, account IMAP rifiutato) risulta comunque in
 * errore. Orari in ora italiana.
 */

type JobStatus = 'ok' | 'error' | 'never' | 'late' | 'running';

interface JobRun {
  id: number;
  started_at: string;
  finished_at: string | null;
  ok: boolean | null;
  error: string | null;
  duration_ms: number | null;
  trigger: string | null;
  details: {
    problems?: Array<{ message: string; at: string }>;
    problem_count?: number;
    warnings?: Array<{ message: string; at: string }>;
    warning_count?: number;
    late_problems?: Array<{ message: string; at: string }>;
    interrupted?: boolean;
    standalone?: boolean;
  };
}

interface JobOverview {
  name: string;
  label: string;
  schedule: { kind: 'interval' | 'daily' | 'weekly' | 'event'; description: string; timezone: string | null };
  enabled: boolean;
  catch_up: { mode: 'if-no-success' | 'if-not-run' | 'never'; within_hours: number | null; note: string } | null;
  status: JobStatus;
  running: boolean;
  last_run: JobRun | null;
  last_success: { started_at: string; finished_at: string | null } | null;
  last_failure: { started_at: string; finished_at: string | null; error: string | null } | null;
  consecutive_failures: number;
  next_run_at: string | null;
}

interface JobsOverview {
  generated_at: string;
  timezone: string;
  engine: { running: boolean; started_at: string | null };
  jobs: JobOverview[];
}

const STATUS: Record<JobStatus, { label: string; variant: NonNullable<BadgeProps['variant']>; order: number }> = {
  error: { label: 'Errore', variant: 'danger', order: 0 },
  late: { label: 'In ritardo', variant: 'warning', order: 1 },
  running: { label: 'In corso', variant: 'info', order: 2 },
  never: { label: 'Mai eseguito', variant: 'neutral', order: 3 },
  ok: { label: 'OK', variant: 'success', order: 4 },
};

/** Etichette del riepilogo in testa ("2 in errore", "13 ok"). */
const SUMMARY_LABELS: Record<JobStatus, string> = {
  error: 'in errore',
  late: 'in ritardo',
  running: 'in corso',
  never: 'mai eseguiti',
  ok: 'ok',
};

/** Prossimo avvio: una stima già passata (job in attesa del suo giro) si legge "a breve". */
function nextRunText(job: JobOverview): string {
  if (job.running) return 'in corso';
  if (!job.next_run_at) return job.schedule.kind === 'event' ? 'su evento' : '—';
  return new Date(job.next_run_at).getTime() <= Date.now() ? 'a breve' : relative(job.next_run_at);
}

const TRIGGER_LABELS: Record<string, string> = {
  schedule: 'pianificato',
  'catch-up': 'recupero all\'avvio',
  manual: 'manuale',
  event: 'su evento',
};

const CATCH_UP_LABELS: Record<NonNullable<JobOverview['catch_up']>['mode'], string> = {
  'if-no-success': 'rifatto all\'avvio se oggi non è riuscito',
  'if-not-run': 'rifatto all\'avvio solo se oggi non è partito',
  never: 'mai recuperato all\'avvio',
};

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Rome' });
}

function relative(iso: string | null): string {
  if (!iso) return '—';
  const seconds = Math.round((new Date(iso).getTime() - Date.now()) / 1_000);
  const abs = Math.abs(seconds);
  if (abs < 5) return 'adesso';
  const text = abs < 60
    ? `${abs} s`
    : abs < 3_600 ? `${Math.round(abs / 60)} min`
      : abs < 48 * 3_600 ? `${Math.round(abs / 3_600)} ore`
        : `${Math.round(abs / 86_400)} giorni`;
  return seconds >= 0 ? `fra ${text}` : `${text} fa`;
}

function formatDuration(ms: number | null): string {
  if (ms === null) return '';
  if (ms < 1_000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1_000).toLocaleString('it-IT', { maximumFractionDigits: 1 })} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1_000)} s`;
}

function StatusBadge({ status }: { status: JobStatus }) {
  const s = STATUS[status];
  return <Badge variant={s.variant}>{s.label}</Badge>;
}

function RunOutcome({ run }: { run: JobRun }) {
  if (run.ok === null) return <Badge variant="info">In corso</Badge>;
  if (run.ok) return <Badge variant="success">OK</Badge>;
  return <Badge variant="danger">{run.details.interrupted ? 'Interrotto' : 'Errore'}</Badge>;
}

/** Problemi, problemi arrivati dopo la fine e avvisi di un run. */
function RunNotes({ run }: { run: JobRun }) {
  const problems = [...(run.details.problems ?? []), ...(run.details.late_problems ?? [])];
  const hiddenProblems = Math.max(0, (run.details.problem_count ?? 0) - (run.details.problems?.length ?? 0));
  const warnings = run.details.warnings ?? [];
  const showError = run.error && !problems.some((p) => p.message === run.error) && !run.error.startsWith(problems[0]?.message ?? '\u0000');
  if (!showError && !problems.length && !warnings.length) return null;
  return (
    <div className="mt-1.5 space-y-1 pl-1 text-[11px] leading-relaxed">
      {showError && <p className="text-status-danger-foreground break-words">{run.error}</p>}
      {problems.map((p, i) => (
        <p key={`p${i}`} className="text-status-danger-foreground break-words">• {p.message}</p>
      ))}
      {hiddenProblems > 0 && <p className="text-muted-foreground">… e altri {hiddenProblems} problemi</p>}
      {warnings.map((w, i) => (
        <p key={`w${i}`} className="text-status-warning-foreground break-words">Avviso: {w.message}</p>
      ))}
    </div>
  );
}

function JobHistory({ job, onClose }: { job: JobOverview; onClose: () => void }) {
  const { data, isLoading, error, refetch, isFetching } = useQuery<{ job: string; runs: JobRun[] }>({
    queryKey: ['system-job-runs', job.name],
    queryFn: () => apiFetch(`/api/system/jobs/${encodeURIComponent(job.name)}/runs?limit=50`),
    meta: { skipGlobalRefetch: true },
  });
  const runs = data?.runs ?? [];

  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent className="flex w-full flex-col gap-3 overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2 text-base"><History className="h-4 w-4" /> {job.label}</SheetTitle>
          <SheetDescription>
            {job.schedule.description}
            {job.schedule.timezone ? ' (ora italiana)' : ''}
            {job.catch_up ? ` · ${CATCH_UP_LABELS[job.catch_up.mode]}` : ''}
          </SheetDescription>
        </SheetHeader>
        {job.catch_up?.note && <p className="text-xs text-muted-foreground">{job.catch_up.note}</p>}

        <div className="flex items-center justify-between">
          <p className="text-xs font-medium">Ultimi run</p>
          <Button type="button" size="sm" variant="ghost" onClick={() => { void refetch(); }} disabled={isFetching}>
            <RefreshCw className={cn('h-3.5 w-3.5', isFetching && 'animate-spin')} /> Aggiorna
          </Button>
        </div>
        {isLoading && <p className="text-xs text-muted-foreground">Caricamento…</p>}
        {error && <p className="text-xs text-status-danger-foreground">Storico non leggibile: {(error as Error).message}</p>}
        {data && runs.length === 0 && <p className="text-xs text-muted-foreground">Nessun run registrato.</p>}
        <ul className="divide-y">
          {runs.map((run) => (
            <li key={run.id} className="py-2" data-testid="system-job-run">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="tabular-nums">{formatDateTime(run.started_at)}</span>
                <RunOutcome run={run} />
                {run.trigger && <span className="text-muted-foreground">{TRIGGER_LABELS[run.trigger] ?? run.trigger}</span>}
                {run.duration_ms !== null && <span className="text-muted-foreground tabular-nums">· {formatDuration(run.duration_ms)}</span>}
                {run.details.standalone && <span className="text-muted-foreground">· segnalato fuori da un run</span>}
              </div>
              <RunNotes run={run} />
            </li>
          ))}
        </ul>
        <p className="text-[10px] text-muted-foreground">
          Si conservano gli ultimi 200 run e gli ultimi 50 errori di ogni job, per al più 30 giorni.
        </p>
      </SheetContent>
    </Sheet>
  );
}

export function SystemJobsSection() {
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [historyOf, setHistoryOf] = useState<JobOverview | null>(null);
  const { data, isLoading, error, refetch, isFetching } = useQuery<JobsOverview>({
    queryKey: ['system-jobs'],
    queryFn: () => apiFetch('/api/system/jobs'),
    refetchInterval: 30_000,
    meta: { skipGlobalRefetch: true },
  });

  const jobs = useMemo(() => {
    const list = [...(data?.jobs ?? [])];
    list.sort((a, b) => STATUS[a.status].order - STATUS[b.status].order || a.label.localeCompare(b.label, 'it'));
    return list;
  }, [data]);
  const counts = useMemo(() => {
    const c: Record<JobStatus, number> = { ok: 0, error: 0, never: 0, late: 0, running: 0 };
    for (const j of jobs) c[j.status]++;
    return c;
  }, [jobs]);
  const visible = onlyProblems ? jobs.filter((j) => j.status === 'error' || j.status === 'late') : jobs;

  const toggle = (name: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  return (
    <>
      <div>
        <h2 className="text-lg font-semibold">Job in background</h2>
        <p className="text-sm text-muted-foreground">
          Le attività automatiche dell&apos;API: sincronizzazioni, invii programmati, solleciti, pulizie.
          Anche gli errori che un job intercetta e supera (un&apos;email non partita, una casella non raggiungibile)
          risultano qui. Orari in ora italiana.
        </p>
      </div>

      <div className="rounded-xl border bg-card p-4 space-y-3" data-testid="system-jobs-section">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {(['error', 'late', 'running', 'never', 'ok'] as JobStatus[]).map((s) => (counts[s] > 0 ? (
              <Badge key={s} variant={STATUS[s].variant}>{counts[s]} {SUMMARY_LABELS[s]}</Badge>
            ) : null))}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={onlyProblems ? 'secondary' : 'ghost'}
              aria-pressed={onlyProblems}
              onClick={() => setOnlyProblems((v) => !v)}
            >
              <AlertTriangle className="h-3.5 w-3.5" /> Solo problemi
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { void refetch(); }} disabled={isFetching}>
              <RefreshCw className={cn('h-3.5 w-3.5', isFetching && 'animate-spin')} /> Aggiorna
            </Button>
          </div>
        </div>

        {data && !data.engine.running && (
          <div className="flex items-start gap-2 rounded-lg border border-status-warning/40 bg-status-warning-soft px-3 py-2 text-xs text-status-warning-foreground">
            <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
            <p>Lo scheduler non risulta attivo in questa istanza dell&apos;API: gli esiti qui sotto vengono dal registro, i prossimi avvii sono stimati.</p>
          </div>
        )}

        {isLoading ? (
          <p className="text-xs text-muted-foreground">Caricamento…</p>
        ) : error ? (
          <p className="text-xs text-status-danger-foreground">Stato dei job non leggibile: {(error as Error).message}</p>
        ) : visible.length === 0 ? (
          <p className="text-xs text-muted-foreground">{onlyProblems ? 'Nessun job in errore o in ritardo.' : 'Nessun job registrato.'}</p>
        ) : (
          <Table className="text-xs">
            <TableHeader>
              <TableRow>
                <TableHead className="w-8 px-2" />
                <TableHead className="px-2">Stato</TableHead>
                <TableHead className="px-2">Job</TableHead>
                <TableHead className="px-2">Ultimo run</TableHead>
                <TableHead className="px-2">Prossimo</TableHead>
                <TableHead className="w-10 px-2"><span className="sr-only">Storico</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((job) => {
                const failure = job.last_failure;
                const canExpand = Boolean(failure?.error);
                const open = canExpand && expanded.has(job.name);
                const lastRunAt = job.last_run?.finished_at ?? job.last_run?.started_at ?? null;
                return (
                  <Fragment key={job.name}>
                    <TableRow data-testid="system-job-row" data-job={job.name} className={cn(open && 'border-b-0')}>
                      <TableCell className="px-2 py-2">
                        {canExpand && (
                          <button
                            type="button"
                            onClick={() => toggle(job.name)}
                            className="inline-flex text-muted-foreground hover:text-foreground"
                            aria-expanded={open}
                            aria-label={open ? 'Nascondi l\'ultimo errore' : 'Mostra l\'ultimo errore'}
                          >
                            {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                          </button>
                        )}
                      </TableCell>
                      <TableCell className="px-2 py-2 whitespace-nowrap">
                        <StatusBadge status={job.status} />
                        {job.consecutive_failures > 1 && (
                          <span className="ml-1 text-[10px] text-status-danger-foreground tabular-nums" title="Run falliti di fila">×{job.consecutive_failures}</span>
                        )}
                      </TableCell>
                      <TableCell className="px-2 py-2">
                        <div className="font-medium">{job.label}</div>
                        <div className="text-[10px] text-muted-foreground">
                          {job.schedule.description}
                          {!job.enabled && ' · non configurato'}
                          {job.label !== job.name && <code className="ml-1 opacity-70">{job.name}</code>}
                        </div>
                      </TableCell>
                      <TableCell className="px-2 py-2 whitespace-nowrap" title={formatDateTime(lastRunAt)}>
                        {lastRunAt ? relative(lastRunAt) : 'mai'}
                        {job.last_run?.duration_ms != null && (
                          <span className="text-muted-foreground tabular-nums"> · {formatDuration(job.last_run.duration_ms)}</span>
                        )}
                      </TableCell>
                      <TableCell className="px-2 py-2 whitespace-nowrap text-muted-foreground" title={formatDateTime(job.next_run_at)}>
                        {nextRunText(job)}
                      </TableCell>
                      <TableCell className="px-2 py-2">
                        <Button type="button" size="icon" variant="ghost" className="h-7 w-7" onClick={() => setHistoryOf(job)} aria-label={`Storico di ${job.label}`}>
                          <Timer className="h-3.5 w-3.5" />
                        </Button>
                      </TableCell>
                    </TableRow>
                    {open && failure && (
                      <TableRow className="hover:bg-transparent">
                        <TableCell />
                        <TableCell colSpan={5} className="px-2 pb-3 pt-0">
                          <div className="rounded-md bg-status-danger-soft px-3 py-2 text-[11px] text-status-danger-foreground">
                            <p className="font-medium">
                              Ultimo errore {relative(failure.finished_at ?? failure.started_at)} ({formatDateTime(failure.started_at)})
                              {job.status !== 'error' && ' · i run successivi sono riusciti'}
                            </p>
                            <p className="mt-0.5 whitespace-pre-wrap break-words">{failure.error}</p>
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        )}
        {data && (
          <p className="text-[10px] text-muted-foreground">
            Aggiornato {relative(data.generated_at)}
            {data.engine.started_at ? ` · scheduler attivo dal ${formatDateTime(data.engine.started_at)}` : ''}
          </p>
        )}
      </div>

      {historyOf && <JobHistory job={historyOf} onClose={() => setHistoryOf(null)} />}
    </>
  );
}
