import { useCallback, useEffect } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft, Calendar, Clock, FolderOpen, Layers, MessageSquare, MoreHorizontal, NotebookPen, Radio, Trash2, User, Wallet,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Progress } from '@/components/ui/progress';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { ProjectFilesPanel } from '@/components/projects/project-files-panel';
import { ProjectMessagesTab } from '@/components/projects/project-messages-tab';
import { ProjectMoneyPanel } from '@/components/projects/project-money-panel';
import { ProjectNotesTab } from '@/components/projects/project-notes-tab';
import { ProjectPortalTab } from '@/components/projects/project-portal-tab';
import { ProjectStatusMenu, ProjectStatusSuggestion } from '@/components/projects/project-status';
import { ProjectWorkTab } from '@/components/projects/project-work-tab';
import { TaskDetailDrawer } from '@/components/tasks/task-detail-drawer';
import { useSetAiEntityContext } from '@/hooks/use-ai-entity-context';
import { useTrashProject } from '@/hooks/use-project-trash';
import { useTopbar } from '@/hooks/use-topbar';
import {
  DEFAULT_PROJECT_TAB,
  fetchProject,
  formatProjectDate,
  projectKeys,
  resolveProjectTab,
  type ProjectTab,
} from '@/lib/projects';
import { projectStatusLabel } from '@/types/projects';
import { plural } from '@/lib/format';

const TAB_META: Record<ProjectTab, { label: string; icon: typeof Layers }> = {
  lavoro: { label: 'Lavoro', icon: Layers },
  messaggi: { label: 'Messaggi', icon: MessageSquare },
  file: { label: 'File', icon: FolderOpen },
  soldi: { label: 'Soldi', icon: Wallet },
  note: { label: 'Note', icon: NotebookPen },
  portale: { label: 'Portale', icon: Radio },
};

// key per id: gli input non controllati (defaultValue + salvataggio su blur)
// riusati passando da un record all'altro mostravano, e al blur salvavano,
// i valori del record precedente.
export default function ProgettoDetailRoute() {
  const { id } = useParams();
  return <ProgettoDetailPage key={id} />;
}

function ProgettoDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const trashProject = useTrashProject();
  const [searchParams, setSearchParams] = useSearchParams();
  const openTaskId = searchParams.get('task');

  // Tab nell'URL (?tab=): i link delle notifiche aprono la tab giusta e il
  // ricaricamento la mantiene. I valori di prima (tasks, incassi, portal…)
  // si leggono ancora: le notifiche già salvate li usano.
  const rawTab = searchParams.get('tab');
  const activeTab = resolveProjectTab(rawTab);
  const setActiveTab = useCallback(
    (value: string) =>
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        const tab = resolveProjectTab(value);
        if (tab === DEFAULT_PROJECT_TAB) next.delete('tab');
        else next.set('tab', tab);
        return next;
      }, { replace: true }),
    [setSearchParams],
  );

  // Un valore vecchio nell'URL diventa quello nuovo (il link resta valido).
  useEffect(() => {
    if (rawTab && rawTab !== activeTab) setActiveTab(activeTab);
  }, [rawTab, activeTab, setActiveTab]);

  const openTask = useCallback(
    (taskId: string | null) =>
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        if (taskId) next.set('task', taskId);
        else next.delete('task');
        return next;
      }, { replace: true }),
    [setSearchParams],
  );

  const { data, isLoading, error } = useQuery({
    queryKey: projectKeys.detail(id),
    queryFn: () => fetchProject(id),
    enabled: !!id,
  });

  const project = data?.project;
  const tasks = data?.tasks ?? [];
  const phases = data?.phases ?? [];

  useTopbar({ title: project?.name || 'Dettaglio progetto', subtitle: project?.customer_name || '' });
  useSetAiEntityContext(
    project
      ? {
          kind: 'progetto',
          id: project.id,
          title: project.name,
          summary: [
            `stato ${projectStatusLabel(project.status)}`,
            project.customer_name ? `cliente ${project.customer_name}` : null,
            phases.length ? `${plural(phases.length, 'fase', 'fasi')}${project.current_phase ? `, fase attuale ${project.current_phase}` : ''}` : null,
            tasks.length ? `${tasks.length} task` : null,
          ].filter(Boolean).join(', '),
        }
      : null,
  );

  if (isLoading) return <LoadingState />;
  if (!project) {
    return (
      <EmptyState
        title="Progetto non trovato"
        description={error instanceof Error && !/non trovato/i.test(error.message)
          ? error.message
          : 'Potrebbe essere stato spostato nel cestino: lo trovi in Progetti → Cestino.'}
      >
        <Button size="sm" variant="outline" onClick={() => navigate('/progetti?vista=cestino')}>
          <Trash2 /> Apri il cestino
        </Button>
      </EmptyState>
    );
  }

  const completedTasks = tasks.filter((t) => t.status === 'done').length;
  const dateOpts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' };

  return (
    <div className="space-y-5">
      {/* Intestazione */}
      <div className="flex items-start gap-3">
        <Button variant="ghost" size="icon" onClick={() => navigate('/progetti')} className="mt-0.5 shrink-0" aria-label="Torna ai progetti">
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate font-display text-2xl font-medium tracking-tight">{project.name}</h1>
            <ProjectStatusMenu project={project} />
            {!project.has_quote && (
              <Badge variant="warning" title="Lavoro non collegato a un preventivo">Esterno</Badge>
            )}
            {project.is_overdue && <Badge variant="danger">In ritardo</Badge>}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
            {project.customer_name && (
              <Link to={`/clienti/${project.customer_id}`} className="flex items-center gap-1 hover:text-foreground hover:underline">
                <User className="h-3.5 w-3.5" /> {project.customer_name}
              </Link>
            )}
            {(project.start_date || project.target_end_date) && (
              <span className="flex items-center gap-1">
                <Calendar className="h-3.5 w-3.5" />
                {project.start_date ? formatProjectDate(project.start_date, dateOpts) : 'Senza inizio'}
                {project.target_end_date && ` → ${formatProjectDate(project.target_end_date, dateOpts)}`}
              </span>
            )}
            {project.estimated_hours ? (
              <span className="flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" /> {project.actual_hours || 0}/{project.estimated_hours} h
              </span>
            ) : null}
            {project.current_phase && (
              <span className="flex items-center gap-1">
                <Layers className="h-3.5 w-3.5" /> Fase: {project.current_phase}
              </span>
            )}
          </div>
          <div className="flex max-w-xl items-center gap-3">
            <Progress value={project.progress_percentage} className="h-2 flex-1" aria-label="Avanzamento del progetto" />
            <span className="text-sm font-medium tabular-nums">{project.progress_percentage}%</span>
            <span className="text-xs text-muted-foreground">
              {completedTasks}/{tasks.length} task
              {phases.length > 0 && ` · ${phases.filter((p) => p.status === 'completed').length}/${phases.length} fasi`}
            </span>
          </div>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="shrink-0" aria-label="Altre azioni sul progetto">
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              className="text-status-danger-foreground"
              onSelect={async () => {
                if (await trashProject({ id: project.id, name: project.name })) navigate('/progetti');
              }}
            >
              <Trash2 /> Sposta nel cestino
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <ProjectStatusSuggestion project={project} />

      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <TabsList>
            {(Object.keys(TAB_META) as ProjectTab[]).map((tab) => {
              const { label, icon: Icon } = TAB_META[tab];
              return (
                <TabsTrigger key={tab} value={tab} className="gap-1.5">
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                  {tab === 'lavoro' && tasks.length > 0 && (
                    <Badge variant="secondary" className="ml-0.5">{tasks.length}</Badge>
                  )}
                  {tab === 'lavoro' && project.has_phase_proposal && (
                    <span className="h-1.5 w-1.5 rounded-full bg-status-info" aria-label="Proposta di fasi da controllare" />
                  )}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </div>

        <TabsContent value="lavoro" className="mt-0">
          <ProjectWorkTab project={project} tasks={tasks} phases={phases} onOpenTask={openTask} />
        </TabsContent>

        <TabsContent value="messaggi" className="mt-0">
          <ProjectMessagesTab projectId={project.id} customerEmail={project.customer_email} />
        </TabsContent>

        <TabsContent value="file" className="mt-0">
          <ProjectFilesPanel projectId={project.id} customerId={project.customer_id} onOpenPortal={() => setActiveTab('portale')} />
        </TabsContent>

        <TabsContent value="soldi" className="mt-0">
          <ProjectMoneyPanel
            projectId={project.id}
            customerId={project.customer_id}
            customerName={project.customer_name}
            estimatedHours={project.estimated_hours}
          />
        </TabsContent>

        <TabsContent value="note" className="mt-0">
          <ProjectNotesTab projectId={project.id} projectName={project.name} internalNotes={project.internal_notes ?? null} />
        </TabsContent>

        <TabsContent value="portale" className="mt-0">
          <ProjectPortalTab project={project} phases={phases} />
        </TabsContent>
      </Tabs>

      <TaskDetailDrawer
        taskId={openTaskId}
        tasks={tasks}
        phases={phases}
        projectId={project.id}
        onClose={() => openTask(null)}
      />
    </div>
  );
}
