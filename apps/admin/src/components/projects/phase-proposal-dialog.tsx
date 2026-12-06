import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Loader2, Plus, Sparkles, X } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { useConfirm } from '@/hooks/use-confirm';
import { cn } from '@/lib/utils';
import { fetchPhaseProposal, projectApi, projectKeys } from '@/lib/projects';
import {
  PHASE_STATUSES,
  PHASE_STATUS_CONFIG,
  TASK_STATUS_CONFIG,
  type PhaseProposal,
  type PhaseStatus,
  type TaskStatus,
} from '@/types/projects';
import { plural } from '@/lib/format';

const NO_PHASE = '__none__';

interface DraftPhase {
  key: string;
  name: string;
  status: PhaseStatus;
  prefix: string | null;
  task_ids: string[];
}

interface ProposalTask {
  id: string;
  title: string;
  status: TaskStatus;
}

function draftFrom(proposal: PhaseProposal): DraftPhase[] {
  return proposal.phases.map((p, i) => ({
    key: `p${i}`,
    name: p.name,
    status: p.status,
    prefix: p.prefix,
    task_ids: [...p.task_ids],
  }));
}

/**
 * Proposta di fasi per un progetto di prima (passi e prefissi "M1:" dei
 * task). L'admin la corregge e la applica, oppure la ignora: niente diventa
 * fase da solo.
 */
export function PhaseProposalDialog({
  projectId,
  open,
  onOpenChange,
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data, isLoading, error } = useQuery({
    queryKey: projectKeys.proposal(projectId),
    queryFn: () => fetchPhaseProposal(projectId),
    enabled: open,
    staleTime: 0,
  });
  const proposal = data?.proposal ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="h-4 w-4" /> Organizza in fasi
          </DialogTitle>
          <DialogDescription>
            Questo progetto è nato prima delle fasi. Qui sotto c'è una proposta ricavata dai passi e dai prefissi dei task
            (es. "M1:"): rinomina le fasi, sistema lo stato e sposta i task dove servono. Si applica solo quando confermi.
          </DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <LoadingState />
        ) : error ? (
          <p className="text-sm text-status-danger-foreground">{error instanceof Error ? error.message : 'Proposta non disponibile'}</p>
        ) : !proposal ? (
          <EmptyState
            title="Nessuna proposta"
            description="Il progetto ha già delle fasi o non c'è niente da cui partire: crea le fasi a mano dalla tab Lavoro."
          />
        ) : (
          <ProposalEditor key={projectId} projectId={projectId} proposal={proposal} onDone={() => onOpenChange(false)} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ProposalEditor({
  projectId,
  proposal,
  onDone,
}: {
  projectId: string;
  proposal: PhaseProposal;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [phases, setPhases] = useState<DraftPhase[]>(() => draftFrom(proposal));
  const [unassigned, setUnassigned] = useState<string[]>([]);
  const [stripPrefixes, setStripPrefixes] = useState(true);
  const [nextKey, setNextKey] = useState(proposal.phases.length);

  const tasksById = useMemo(() => {
    const map = new Map<string, ProposalTask>();
    for (const p of proposal.phases) for (const t of p.tasks) map.set(t.id, t);
    return map;
  }, [proposal]);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: projectKeys.detail(projectId) });
    queryClient.removeQueries({ queryKey: projectKeys.proposal(projectId) });
  };

  const applyMutation = useMutation({
    mutationFn: () =>
      projectApi.applyProposal(projectId, {
        phases: phases.map((p) => ({ name: p.name.trim(), status: p.status, task_ids: p.task_ids })),
        strip_prefixes: stripPrefixes,
      }),
    onSuccess: (res) => {
      refresh();
      toast.success(`Fasi create: ${res.phases.length}`);
      onDone();
    },
    onError: (err: Error) => toast.error(err.message || 'Proposta non applicata'),
  });

  const dismissMutation = useMutation({
    mutationFn: () => projectApi.dismissProposal(projectId),
    onSuccess: () => {
      refresh();
      toast.success('Proposta ignorata: le fasi si creano a mano dalla tab Lavoro');
      onDone();
    },
    onError: (err: Error) => toast.error(err.message || 'Operazione non riuscita'),
  });

  const update = (key: string, patch: Partial<DraftPhase>) =>
    setPhases((prev) => prev.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  const move = (index: number, delta: -1 | 1) =>
    setPhases((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });

  const removePhase = (key: string) => {
    const phase = phases.find((p) => p.key === key);
    if (!phase) return;
    setUnassigned((prev) => [...prev, ...phase.task_ids]);
    setPhases((prev) => prev.filter((p) => p.key !== key));
  };

  const addPhase = () => {
    setPhases((prev) => [...prev, { key: `n${nextKey}`, name: '', status: 'pending', prefix: null, task_ids: [] }]);
    setNextKey((n) => n + 1);
  };

  /** Sposta un task in un'altra fase (o fuori, NO_PHASE). */
  const moveTask = (taskId: string, toKey: string) => {
    setPhases((prev) =>
      prev.map((p) => {
        const without = p.task_ids.filter((id) => id !== taskId);
        return p.key === toKey ? { ...p, task_ids: [...without, taskId] } : { ...p, task_ids: without };
      }),
    );
    setUnassigned((prev) => {
      const without = prev.filter((id) => id !== taskId);
      return toKey === NO_PHASE ? [...without, taskId] : without;
    });
  };

  const applyStepNames = () =>
    setPhases((prev) => prev.map((p, i) => (i < proposal.steps.length ? { ...p, name: proposal.steps[i] } : p)));

  const askDismiss = async () => {
    const ok = await confirm({
      title: 'Ignorare la proposta?',
      description: 'Il progetto resta senza fasi e la proposta non comparirà più. Le fasi si possono sempre creare a mano.',
      confirmText: 'Ignora proposta',
      variant: 'default',
    });
    if (ok) dismissMutation.mutate();
  };

  const invalid = phases.length === 0 || phases.length > 30 || phases.some((p) => !p.name.trim());
  const pending = applyMutation.isPending || dismissMutation.isPending;
  const hasPrefixes = proposal.source === 'prefixes';
  const stepsListId = `phase-steps-${projectId}`;

  const taskSelect = (taskId: string, currentKey: string) => (
    <Select value={currentKey} onValueChange={(v) => moveTask(taskId, v)}>
      <SelectTrigger className="h-7 w-[11rem] text-xs" aria-label="Sposta il task">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {phases.map((p, i) => (
          <SelectItem key={p.key} value={p.key}>{`${i + 1}. ${p.name.trim() || 'Fase senza nome'}`}</SelectItem>
        ))}
        <SelectItem value={NO_PHASE}>Senza fase</SelectItem>
      </SelectContent>
    </Select>
  );

  const taskRow = (taskId: string, currentKey: string) => {
    const task = tasksById.get(taskId);
    if (!task) return null;
    const status = TASK_STATUS_CONFIG[task.status];
    return (
      <li key={taskId} className="flex items-center gap-2 py-1.5">
        <span className={cn('shrink-0 rounded-sm px-1.5 py-0.5 text-[10px] font-medium', status?.bgColor, status?.color)}>
          {status?.label ?? task.status}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm" title={task.title}>{task.title}</span>
        {taskSelect(taskId, currentKey)}
      </li>
    );
  };

  return (
    <div className="space-y-4">
      {proposal.steps.length > 0 && (
        <div className="rounded-md border bg-muted/30 px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground">Passi di prima (suggerimenti per i nomi)</p>
            {hasPrefixes && (
              <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={applyStepNames}>
                Usa questi nomi in ordine
              </Button>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {proposal.steps.map((step, i) => (
              <Badge key={`${step}-${i}`} variant="outline">{i + 1}. {step}</Badge>
            ))}
          </div>
          <datalist id={stepsListId}>
            {proposal.steps.map((step, i) => <option key={`${step}-${i}`} value={step} />)}
          </datalist>
        </div>
      )}

      <ol className="space-y-3">
        {phases.map((phase, index) => (
          <li key={phase.key} className="rounded-md border bg-card" data-testid="proposal-phase">
            <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold tabular-nums">
                {index + 1}
              </span>
              <Input
                value={phase.name}
                onChange={(e) => update(phase.key, { name: e.target.value })}
                placeholder="Nome della fase"
                aria-label={`Nome della fase ${index + 1}`}
                list={proposal.steps.length ? stepsListId : undefined}
                maxLength={200}
                className={cn('h-8 min-w-[12rem] flex-1', !phase.name.trim() && 'border-status-danger')}
              />
              {phase.prefix && <Badge variant="neutral" title="Prefisso dei task">{phase.prefix}</Badge>}
              <Select value={phase.status} onValueChange={(v) => update(phase.key, { status: v as PhaseStatus })}>
                <SelectTrigger className="h-8 w-[8.5rem] text-xs" aria-label={`Stato della fase ${index + 1}`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PHASE_STATUSES.map((s) => (
                    <SelectItem key={s} value={s}>{PHASE_STATUS_CONFIG[s].label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="flex items-center">
                <Button type="button" variant="ghost" size="icon" className="h-8 w-8" disabled={index === 0} onClick={() => move(index, -1)} aria-label="Sposta su">
                  <ArrowUp />
                </Button>
                <Button type="button" variant="ghost" size="icon" className="h-8 w-8" disabled={index === phases.length - 1} onClick={() => move(index, 1)} aria-label="Sposta giù">
                  <ArrowDown />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground hover:text-status-danger-foreground"
                  onClick={() => removePhase(phase.key)}
                  aria-label={`Togli la fase ${index + 1}`}
                  title="Togli la fase (i suoi task restano senza fase)"
                >
                  <X />
                </Button>
              </div>
            </div>
            {phase.task_ids.length === 0 ? (
              <p className="px-3 py-2 text-xs text-muted-foreground">Nessun task in questa fase.</p>
            ) : (
              <ul className="divide-y px-3">{phase.task_ids.map((id) => taskRow(id, phase.key))}</ul>
            )}
          </li>
        ))}
      </ol>

      <Button type="button" variant="outline" size="sm" onClick={addPhase} disabled={phases.length >= 30}>
        <Plus /> Aggiungi fase
      </Button>

      {(unassigned.length > 0 || proposal.unassigned_tasks > 0) && (
        <div className="rounded-md border border-dashed px-3 py-2">
          <p className="text-xs font-medium text-muted-foreground">Senza fase</p>
          {proposal.unassigned_tasks > 0 && (
            <p className="mt-0.5 text-xs text-muted-foreground">
              {proposal.unassigned_tasks === 1
                ? '1 task senza prefisso resta senza fase: potrai assegnarlo dopo, dalla scheda del task.'
                : `${proposal.unassigned_tasks} task senza prefisso restano senza fase: potrai assegnarli dopo, dalla scheda del task.`}
            </p>
          )}
          {unassigned.length > 0 && <ul className="divide-y">{unassigned.map((id) => taskRow(id, NO_PHASE))}</ul>}
        </div>
      )}

      {hasPrefixes && (
        <label className="flex cursor-pointer items-start gap-2 text-sm">
          <Checkbox checked={stripPrefixes} onCheckedChange={(v) => setStripPrefixes(v === true)} className="mt-0.5" />
          <span>
            Togli i prefissi dai titoli dei task
            <span className="block text-xs text-muted-foreground">
              "M1: Registrazione dominio" diventa "Registrazione dominio": la fase dice già a quale parte del lavoro appartiene.
            </span>
          </span>
        </label>
      )}

      <DialogFooter className="gap-2 sm:justify-between">
        <Button type="button" variant="ghost" onClick={() => void askDismiss()} disabled={pending}>
          {dismissMutation.isPending && <Loader2 className="animate-spin" />}
          Ignora proposta
        </Button>
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button type="button" variant="outline" onClick={onDone} disabled={pending}>Annulla</Button>
          <Button type="button" onClick={() => applyMutation.mutate()} disabled={invalid || pending}>
            {applyMutation.isPending && <Loader2 className="animate-spin" />}
            Applica {plural(phases.length, 'fase', 'fasi')}
          </Button>
        </div>
      </DialogFooter>
      {invalid && phases.length > 0 && (
        <p className="text-right text-xs text-status-danger-foreground">Ogni fase ha bisogno di un nome.</p>
      )}
    </div>
  );
}
