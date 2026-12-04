import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent, type Modifier,
} from '@dnd-kit/core';
import {
  arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  CalendarRange, Check, EyeOff, GripVertical, Layers, Loader2, MoreHorizontal, Pencil, Plus, Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { SectionCard } from '@/components/money/money-ui';
import { useConfirm } from '@/hooks/use-confirm';
import { romeToday } from '@/lib/money';
import { cn } from '@/lib/utils';
import { formatProjectDate, projectApi, projectKeys } from '@/lib/projects';
import {
  PHASE_STATUSES,
  PHASE_STATUS_CONFIG,
  type PhaseInput,
  type PhaseStatus,
  type ProjectDetailResponse,
  type ProjectPhase,
} from '@/types/projects';

/** Trascinamento solo in verticale (senza la dipendenza @dnd-kit/modifiers). */
const restrictToVerticalAxis: Modifier = ({ transform }) => ({ ...transform, x: 0 });

function phaseDates(phase: Pick<ProjectPhase, 'starts_on' | 'due_on'>): string | null {
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
  if (phase.starts_on && phase.due_on) return `${formatProjectDate(phase.starts_on, opts)} → ${formatProjectDate(phase.due_on, opts)}`;
  if (phase.due_on) return `entro il ${formatProjectDate(phase.due_on, opts)}`;
  if (phase.starts_on) return `dal ${formatProjectDate(phase.starts_on, opts)}`;
  return null;
}

/** Aggiorna le fasi nella cache della scheda (le risposte dell'API le danno tutte). */
function usePhasesCache(projectId: string) {
  const queryClient = useQueryClient();
  return (phases: ProjectPhase[]) =>
    queryClient.setQueryData<ProjectDetailResponse>(projectKeys.detail(projectId), (prev) =>
      prev ? { ...prev, phases } : prev,
    );
}

function PhaseRow({
  phase,
  index,
  busy,
  onStatus,
  onEdit,
  onDelete,
}: {
  phase: ProjectPhase;
  index: number;
  busy: boolean;
  onStatus: (status: PhaseStatus) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: phase.id });
  const dates = phaseDates(phase);
  const progress = phase.total_tasks > 0 ? Math.round((phase.done_tasks / phase.total_tasks) * 100) : 0;
  const overdue = phase.status !== 'completed' && phase.due_on !== null && phase.due_on < romeToday();

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition, zIndex: isDragging ? 10 : undefined }}
      className={cn(
        'relative flex flex-col gap-3 bg-card px-3 py-3 sm:flex-row sm:items-center sm:gap-4',
        isDragging && 'shadow-lg ring-1 ring-border-strong',
      )}
      data-testid="phase-row"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <button
          type="button"
          className="cursor-grab touch-none rounded-sm p-1 text-muted-foreground/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
          aria-label={`Sposta la fase ${phase.name}`}
          {...attributes}
          {...listeners}
        >
          <GripVertical className="h-4 w-4" />
        </button>
        <span
          className={cn(
            'flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums',
            phase.status === 'completed' && 'bg-status-success text-background',
            phase.status === 'active' && 'bg-status-info text-background',
            phase.status === 'pending' && 'bg-muted text-muted-foreground',
          )}
        >
          {phase.status === 'completed' ? <Check className="h-3.5 w-3.5" /> : index + 1}
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 truncate text-sm font-medium">
            <span className="truncate">{phase.name}</span>
            {!phase.visible_to_client && (
              <EyeOff className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="Non visibile al cliente" />
            )}
          </p>
          <p className={cn('flex items-center gap-1 text-xs text-muted-foreground', overdue && 'text-status-danger-foreground')}>
            {dates ? (
              <>
                <CalendarRange className="h-3 w-3" /> {dates}
                {overdue && ' · in ritardo'}
              </>
            ) : (
              'Senza date'
            )}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-3 pl-9 sm:pl-0">
        <div className="flex w-36 items-center gap-2" title={`${phase.done_tasks} task chiusi su ${phase.total_tasks}`}>
          <Progress value={progress} className="h-1.5 flex-1" />
          <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">
            {phase.done_tasks}/{phase.total_tasks}
          </span>
        </div>
        <Select value={phase.status} onValueChange={(v) => onStatus(v as PhaseStatus)} disabled={busy}>
          <SelectTrigger className="h-8 w-[8.5rem] text-xs" aria-label={`Stato della fase ${phase.name}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PHASE_STATUSES.map((s) => (
              <SelectItem key={s} value={s}>{PHASE_STATUS_CONFIG[s].label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Azioni sulla fase ${phase.name}`}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onEdit}><Pencil /> Modifica</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-status-danger-foreground" onSelect={onDelete}>
              <Trash2 /> Elimina fase
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}

interface PhaseFormState {
  name: string;
  status: PhaseStatus;
  starts_on: string;
  due_on: string;
  visible_to_client: boolean;
}

const EMPTY_FORM: PhaseFormState = { name: '', status: 'pending', starts_on: '', due_on: '', visible_to_client: true };

function PhaseDialog({
  open,
  phase,
  pending,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  /** Fase da modificare; null per una nuova. */
  phase: ProjectPhase | null;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: PhaseInput & { name: string }) => void;
}) {
  const [form, setForm] = useState<PhaseFormState>(() =>
    phase
      ? {
          name: phase.name,
          status: phase.status,
          starts_on: phase.starts_on ?? '',
          due_on: phase.due_on ?? '',
          visible_to_client: phase.visible_to_client,
        }
      : EMPTY_FORM,
  );
  const datesInvalid = !!form.starts_on && !!form.due_on && form.due_on < form.starts_on;
  const canSubmit = form.name.trim().length > 0 && !datesInvalid && !pending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{phase ? 'Modifica fase' : 'Nuova fase'}</DialogTitle>
          <DialogDescription>
            Le fasi visibili compaiono al cliente nel portale, con le date e lo stato. Quando concludi una fase parte la successiva.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSubmit) return;
            onSubmit({
              name: form.name.trim(),
              status: form.status,
              starts_on: form.starts_on || null,
              due_on: form.due_on || null,
              visible_to_client: form.visible_to_client,
            });
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="phase-name">Nome</Label>
            <Input
              id="phase-name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="Es. Design, Sviluppo, Messa online"
              maxLength={200}
              autoFocus
            />
          </div>
          <div className="space-y-1.5">
            <Label>Stato</Label>
            <Select value={form.status} onValueChange={(v) => setForm({ ...form, status: v as PhaseStatus })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {PHASE_STATUSES.map((s) => (
                  <SelectItem key={s} value={s}>{PHASE_STATUS_CONFIG[s].label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="phase-start">Inizio</Label>
              <Input id="phase-start" type="date" value={form.starts_on} onChange={(e) => setForm({ ...form, starts_on: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="phase-due">Fine prevista</Label>
              <Input id="phase-due" type="date" value={form.due_on} onChange={(e) => setForm({ ...form, due_on: e.target.value })} />
            </div>
          </div>
          {datesInvalid && <p className="text-xs text-status-danger-foreground">La fine della fase è prima dell'inizio.</p>}
          <div className="flex items-center justify-between gap-3 rounded-md border px-3 py-2">
            <Label htmlFor="phase-visible" className="text-sm font-normal">Visibile al cliente nel portale</Label>
            <Switch
              id="phase-visible"
              checked={form.visible_to_client}
              onCheckedChange={(v) => setForm({ ...form, visible_to_client: v })}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Annulla</Button>
            <Button type="submit" disabled={!canSubmit}>
              {pending && <Loader2 className="animate-spin" />}
              {phase ? 'Salva' : 'Crea fase'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Fasi del progetto: ordine (trascinando), stato, date e avanzamento dei
 * task. Una fase conclusa fa partire la successiva (lo decide l'API).
 */
export function ProjectPhasesPanel({ projectId, phases }: { projectId: string; phases: ProjectPhase[] }) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const setPhases = usePhasesCache(projectId);
  const [dialog, setDialog] = useState<{ phase: ProjectPhase | null } | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const refreshDetail = () => queryClient.invalidateQueries({ queryKey: projectKeys.detail(projectId) });

  const createMutation = useMutation({
    mutationFn: (input: PhaseInput & { name: string }) => projectApi.createPhase(projectId, input),
    onSuccess: (res) => {
      setPhases(res.phases);
      setDialog(null);
      toast.success(`Fase "${res.phase.name}" creata`);
    },
    onError: (err: Error) => toast.error(err.message || 'Fase non creata'),
  });

  const updateMutation = useMutation({
    mutationFn: ({ phaseId, patch }: { phaseId: string; patch: PhaseInput }) => projectApi.updatePhase(projectId, phaseId, patch),
    onSuccess: (res, { patch }) => {
      setPhases(res.phases);
      setDialog(null);
      if (patch.status === 'completed') {
        const next = res.phases.find((p) => p.status === 'active');
        toast.success(next ? `Fase conclusa: ora è in corso "${next.name}"` : 'Fase conclusa');
      } else {
        toast.success('Fase aggiornata');
      }
    },
    onError: (err: Error) => toast.error(err.message || 'Fase non aggiornata'),
  });

  const deleteMutation = useMutation({
    mutationFn: (phaseId: string) => projectApi.deletePhase(projectId, phaseId),
    onSuccess: (res) => {
      setPhases(res.phases);
      toast.success('Fase eliminata: i suoi task restano senza fase');
    },
    onError: (err: Error) => toast.error(err.message || 'Fase non eliminata'),
  });

  const reorderMutation = useMutation({
    mutationFn: (ids: string[]) => projectApi.reorderPhases(projectId, ids),
    onSuccess: (res) => setPhases(res.phases),
    onError: (err: Error) => {
      toast.error(err.message || 'Ordine non salvato');
      void refreshDetail();
    },
  });

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = phases.findIndex((p) => p.id === active.id);
    const to = phases.findIndex((p) => p.id === over.id);
    if (from < 0 || to < 0) return;
    const reordered = arrayMove(phases, from, to).map((p, i) => ({ ...p, position: i }));
    setPhases(reordered); // subito, il server conferma
    reorderMutation.mutate(reordered.map((p) => p.id));
  };

  const askDelete = async (phase: ProjectPhase) => {
    const ok = await confirm({
      title: `Eliminare la fase "${phase.name}"?`,
      description:
        phase.total_tasks > 0
          ? `I suoi ${phase.total_tasks} task restano nel progetto, senza fase. La fase sparisce anche dal portale.`
          : 'La fase sparisce anche dal portale del cliente.',
      confirmText: 'Elimina fase',
      variant: 'destructive',
    });
    if (ok) deleteMutation.mutate(phase.id);
  };

  const busy = updateMutation.isPending || deleteMutation.isPending || reorderMutation.isPending;
  const completed = phases.filter((p) => p.status === 'completed').length;

  return (
    <SectionCard
      icon={Layers}
      title={
        <span className="flex items-center gap-2">
          Fasi
          {phases.length > 0 && <Badge variant="outline">{completed}/{phases.length}</Badge>}
        </span>
      }
      actions={
        <Button size="sm" variant="outline" onClick={() => setDialog({ phase: null })}>
          <Plus /> Nuova fase
        </Button>
      }
    >
      {phases.length === 0 ? (
        <p className="px-4 py-4 text-sm text-muted-foreground">
          Nessuna fase. Dividi il lavoro in fasi (es. Design, Sviluppo, Messa online): il cliente le segue nel portale e i task si raggruppano per fase.
        </p>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[restrictToVerticalAxis]} onDragEnd={handleDragEnd}>
          <SortableContext items={phases.map((p) => p.id)} strategy={verticalListSortingStrategy}>
            <ol className="divide-y">
              {phases.map((phase, index) => (
                <PhaseRow
                  key={phase.id}
                  phase={phase}
                  index={index}
                  busy={busy}
                  onStatus={(status) => updateMutation.mutate({ phaseId: phase.id, patch: { status } })}
                  onEdit={() => setDialog({ phase })}
                  onDelete={() => void askDelete(phase)}
                />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      )}

      {dialog && (
        <PhaseDialog
          key={dialog.phase?.id ?? 'new'}
          open
          phase={dialog.phase}
          pending={createMutation.isPending || updateMutation.isPending}
          onOpenChange={(open) => { if (!open) setDialog(null); }}
          onSubmit={(input) => {
            if (dialog.phase) updateMutation.mutate({ phaseId: dialog.phase.id, patch: input });
            else createMutation.mutate(input);
          }}
        />
      )}
    </SectionCard>
  );
}
