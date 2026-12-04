import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Lightbulb, Loader2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { projectApi, projectKeys } from '@/lib/projects';
import {
  PROJECT_STATUS_CONFIG,
  PROJECT_TRANSITION_LABELS,
  projectStatusLabel,
  type ProjectDetail,
  type ProjectDetailResponse,
  type ProjectStatus,
} from '@/types/projects';

/** Badge dello stato del progetto (stessi colori ovunque). */
export function ProjectStatusBadge({ status, className }: { status: string; className?: string }) {
  const cfg = PROJECT_STATUS_CONFIG[status as ProjectStatus];
  return (
    <Badge variant={cfg?.variant ?? 'neutral'} className={className} title={cfg?.hint}>
      {projectStatusLabel(status)}
    </Badge>
  );
}

/** Cambio di stato con l'API: aggiorna subito la scheda, l'errore (409) arriva in un toast. */
function useChangeProjectStatus(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (to: ProjectStatus) => projectApi.changeStatus(projectId, to),
    onSuccess: (res) => {
      queryClient.setQueryData<ProjectDetailResponse>(projectKeys.detail(projectId), (prev) =>
        prev ? { ...prev, project: res.project } : prev,
      );
      toast.success(`Progetto: ${projectStatusLabel(res.change.to)}`);
    },
    onError: (err: Error) => toast.error(err.message || 'Cambio di stato non riuscito'),
  });
}

/**
 * Badge di stato con il menu dei soli passaggi ammessi (`allowed_transitions`
 * dall'API): il resto della macchina a stati la decide l'API.
 */
export function ProjectStatusMenu({ project }: { project: ProjectDetail }) {
  const change = useChangeProjectStatus(project.id);
  const cfg = PROJECT_STATUS_CONFIG[project.status];
  const transitions = project.allowed_transitions ?? [];

  if (transitions.length === 0) return <ProjectStatusBadge status={project.status} />;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={change.isPending}
          aria-label={`Stato del progetto: ${projectStatusLabel(project.status)}. Cambia stato`}
          className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        >
          <Badge variant={cfg?.variant ?? 'neutral'} className="cursor-pointer gap-1 py-1 pl-2 pr-1.5 text-xs">
            {projectStatusLabel(project.status)}
            {change.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <ChevronDown className="h-3 w-3" />}
          </Badge>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          {cfg?.hint ?? 'Stato del progetto'}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {transitions.map((to) => (
          <DropdownMenuItem key={to} onSelect={() => change.mutate(to)} className="flex items-center justify-between gap-3">
            <span>{PROJECT_TRANSITION_LABELS[to] ?? projectStatusLabel(to)}</span>
            <ProjectStatusBadge status={to} />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Proposta del sistema (`status_suggestion`): il sistema non cambia mai lo
 * stato da solo. "Ignora" vale solo qui, finché non cambiano stato o proposta.
 */
export function ProjectStatusSuggestion({ project }: { project: ProjectDetail }) {
  const change = useChangeProjectStatus(project.id);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const suggestion = project.status_suggestion;
  if (!suggestion) return null;
  const key = `${project.status}>${suggestion.to}`;
  if (dismissed === key) return null;
  const allowed = (project.allowed_transitions ?? []).includes(suggestion.to);

  return (
    <div
      role="status"
      className="flex flex-col gap-3 rounded-md border border-status-info/30 bg-status-info-soft px-4 py-3 sm:flex-row sm:items-center"
    >
      <Lightbulb className="hidden h-4 w-4 shrink-0 text-status-info-foreground sm:block" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-medium text-foreground">{suggestion.reason}</p>
        <p className="text-xs text-muted-foreground">
          Proposta: da <strong className="font-medium">{projectStatusLabel(project.status)}</strong> a{' '}
          <strong className="font-medium">{projectStatusLabel(suggestion.to)}</strong>. Lo stato cambia solo se lo confermi.
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {allowed && (
          <Button size="sm" onClick={() => change.mutate(suggestion.to)} disabled={change.isPending}>
            {change.isPending && <Loader2 className="animate-spin" />}
            {PROJECT_TRANSITION_LABELS[suggestion.to]}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          className={cn('text-muted-foreground')}
          onClick={() => setDismissed(key)}
          aria-label="Ignora la proposta"
        >
          <X /> Ignora
        </Button>
      </div>
    </div>
  );
}
