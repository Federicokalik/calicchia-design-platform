import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckSquare, Plus, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/shared/empty-state';
import { EntityView } from '@/components/entity-view';
import { buildTasksConfig } from '@/components/tasks/task-entity-config';
import { PhaseProposalDialog } from '@/components/projects/phase-proposal-dialog';
import { ProjectPhasesPanel } from '@/components/projects/project-phases-panel';
import { apiFetch } from '@/lib/api';
import { projectKeys } from '@/lib/projects';
import type { ProjectDetail, ProjectPhase, ProjectTask, TaskStatus } from '@/types/projects';

/**
 * Tab Lavoro: fasi (ordine, stato, date, avanzamento) e task raggruppati per
 * fase, con la bacheca per stato a un clic. Per i progetti di prima, il
 * banner apre la proposta di fasi.
 */
export function ProjectWorkTab({
  project,
  tasks,
  phases,
  onOpenTask,
}: {
  project: ProjectDetail;
  tasks: ProjectTask[];
  phases: ProjectPhase[];
  onOpenTask: (taskId: string) => void;
}) {
  const queryClient = useQueryClient();
  const [proposalOpen, setProposalOpen] = useState(false);
  const detailKey = projectKeys.detail(project.id);

  const reorderMutation = useMutation({
    mutationFn: (payload: Array<{ id: string; sort_order: number; status?: string }>) =>
      apiFetch('/api/project-tasks/reorder', { method: 'PATCH', body: JSON.stringify({ tasks: payload }) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: detailKey }),
    onError: (err: Error) => toast.error(err.message || 'Ordine dei task non salvato'),
  });

  const createTaskMutation = useMutation({
    mutationFn: (body: { title: string; status: TaskStatus }) =>
      apiFetch('/api/project-tasks', { method: 'POST', body: JSON.stringify({ ...body, project_id: project.id }) }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: detailKey });
      toast.success('Task creato');
    },
    onError: (err: Error) => toast.error(err.message || 'Task non creato'),
  });

  const updateTaskMutation = useMutation({
    mutationFn: ({ taskId, patch }: { taskId: string; patch: Partial<ProjectTask> }) =>
      apiFetch(`/api/project-tasks/${taskId}`, { method: 'PUT', body: JSON.stringify(patch) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: detailKey }),
    onError: (err: Error) => toast.error(err.message || 'Aggiornamento non riuscito'),
  });

  return (
    <div className="space-y-4">
      {project.has_phase_proposal && (
        <div className="flex flex-col gap-3 rounded-md border border-dashed border-border-strong bg-card px-4 py-3 sm:flex-row sm:items-center">
          <Sparkles className="hidden h-4 w-4 shrink-0 text-muted-foreground sm:block" />
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-medium">Organizza in fasi</p>
            <p className="text-xs text-muted-foreground">
              Questo progetto usava i passi e i prefissi nei titoli dei task (es. "M1:"). C'è una proposta di fasi pronta da
              controllare: niente cambia finché non la applichi.
            </p>
          </div>
          <Button size="sm" onClick={() => setProposalOpen(true)}>
            <Sparkles /> Organizza in fasi
          </Button>
        </div>
      )}

      <ProjectPhasesPanel projectId={project.id} phases={phases} />

      <section aria-labelledby="project-tasks-title" className="space-y-1">
        <h3 id="project-tasks-title" className="flex items-center gap-2 text-sm font-medium">
          <CheckSquare className="h-4 w-4" /> Task
          <span className="text-xs font-normal text-muted-foreground">
            {tasks.filter((t) => t.status === 'done').length}/{tasks.length} chiusi
          </span>
        </h3>
        {tasks.length === 0 ? (
          <EmptyState title="Nessun task" description="Aggiungi il primo task del progetto: poi lo assegni a una fase." icon={CheckSquare}>
            <Button
              size="sm"
              disabled={createTaskMutation.isPending}
              onClick={() => createTaskMutation.mutate({ title: 'Nuovo task', status: 'todo' })}
            >
              <Plus /> Aggiungi task
            </Button>
          </EmptyState>
        ) : (
          <EntityView<ProjectTask>
            scope="tasks"
            config={buildTasksConfig({
              tasks,
              phases,
              projectStart: project.start_date,
              projectEnd: project.target_end_date,
              onCreate: (title, ctx) => createTaskMutation.mutate({ title, status: (ctx.status as TaskStatus) || 'todo' }),
              onReorder: (payload) => reorderMutation.mutate(payload),
              onItemClick: (t) => onOpenTask(t.id),
              onUpdate: (taskId, patch) => updateTaskMutation.mutate({ taskId, patch }),
            })}
          />
        )}
      </section>

      {project.has_phase_proposal && (
        <PhaseProposalDialog projectId={project.id} open={proposalOpen} onOpenChange={setProposalOpen} />
      )}
    </div>
  );
}
