import { useState, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  ExternalLink, FolderKanban, GanttChart as GanttIcon, Kanban, List, Plus, Search, Filter, Trash2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import { Progress } from '@/components/ui/progress';
import { RowContextMenu, type RowAction } from '@/components/ui/row-context-menu';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTopbar } from '@/hooks/use-topbar';
import { useTrashProject } from '@/hooks/use-project-trash';
import { EmptyState } from '@/components/shared/empty-state';
import { GanttChart } from '@/components/projects/gantt-chart';
import { ProjectStatusBadge } from '@/components/projects/project-status';
import { ProjectTrashView } from '@/components/projects/project-trash';
import { apiFetch } from '@/lib/api';
import { fetchProjects, fetchTrash, projectKeys } from '@/lib/projects';
import { cn } from '@/lib/utils';
import { LoadingState } from '@/components/shared/loading-state';
import type { ClientProjectView, ClientProjectsStats, ProjectStatus } from '@/types/projects';
import { PROJECT_STATUSES, PROJECT_STATUS_CONFIG, PROJECT_TYPE_LABELS } from '@/types/projects';
import { plural } from '@/lib/format';

type ViewMode = 'gantt' | 'kanban' | 'list';

const VIEW_ICONS: Record<ViewMode, typeof GanttIcon> = {
  gantt: GanttIcon,
  kanban: Kanban,
  list: List,
};

const VIEW_LABELS: Record<ViewMode, string> = {
  gantt: 'Gantt',
  kanban: 'Bacheca per stato',
  list: 'Elenco',
};

const EMPTY_STATS: ClientProjectsStats = {
  total: 0, active: 0, draft: 0, review: 0, on_hold: 0, completed: 0, cancelled: 0, overdue: 0,
};

export default function ProgettiPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const trashProject = useTrashProject();
  const [searchParams, setSearchParams] = useSearchParams();
  const section = searchParams.get('vista') === 'cestino' ? 'cestino' : 'progetti';
  const setSection = (value: string) =>
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value === 'cestino') next.set('vista', 'cestino');
      else next.delete('vista');
      return next;
    }, { replace: true });

  const [view, setView] = useState<ViewMode>('gantt');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showNew, setShowNew] = useState(false);
  const [newForm, setNewForm] = useState({ name: '', customer_id: '', project_type: 'website', is_external: false });

  const { data, isLoading } = useQuery({
    queryKey: [...projectKeys.list, search, statusFilter],
    queryFn: () => {
      const params = new URLSearchParams();
      if (search) params.set('search', search);
      if (statusFilter !== 'all') params.set('status', statusFilter);
      return fetchProjects(params);
    },
  });

  // Solo il conteggio per il badge della tab Cestino (stessa cache della vista).
  const { data: trashData } = useQuery({ queryKey: projectKeys.trash, queryFn: fetchTrash });
  const trashCount = trashData?.projects.length ?? 0;

  const { data: customersData } = useQuery({
    queryKey: ['customers-select'],
    queryFn: () => apiFetch('/api/customers?limit=100'),
  });

  const createMutation = useMutation({
    mutationFn: async (body: Record<string, unknown>) =>
      apiFetch('/api/client-projects', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: projectKeys.list });
      setShowNew(false);
      setNewForm({ name: '', customer_id: '', project_type: 'website', is_external: false });
      toast.success('Progetto creato');
      if (res?.project?.id) navigate(`/progetti/${res.project.id}`);
    },
    onError: (err: Error) => toast.error(err.message || 'Errore nella creazione'),
  });

  const projects: ClientProjectView[] = data?.projects || [];
  const stats: ClientProjectsStats = data?.stats || EMPTY_STATS;
  const customers = customersData?.customers || [];

  const topbarActions = useMemo(() => (
    <Button onClick={() => setShowNew(true)} size="sm">
      <Plus className="h-4 w-4 mr-1.5" />
      Nuovo progetto
    </Button>
  ), []);

  useTopbar({
    title: 'Progetti',
    subtitle: `${plural(stats.total, 'progetto', 'progetti')} · ${plural(stats.active, 'attivo', 'attivi')} · ${stats.overdue} in ritardo`,
    actions: topbarActions,
  });

  const projectActions = (p: ClientProjectView): RowAction[] => [
    { label: 'Apri', icon: ExternalLink, onClick: () => navigate(`/progetti/${p.id}`) },
    { divider: true },
    { label: 'Sposta nel cestino', icon: Trash2, destructive: true, onClick: () => void trashProject({ id: p.id, name: p.name }) },
  ];

  /** Contatori per stato: cliccati filtrano l'elenco. */
  const statChips: Array<{ key: ProjectStatus | 'all'; label: string; value: number }> = [
    { key: 'all', label: 'Tutti', value: stats.total },
    { key: 'active', label: 'In corso', value: stats.active - stats.review },
    { key: 'review', label: 'In revisione', value: stats.review },
    { key: 'draft', label: 'Bozze', value: stats.draft },
    { key: 'on_hold', label: 'In pausa', value: stats.on_hold },
    { key: 'completed', label: 'Conclusi', value: stats.completed },
    { key: 'cancelled', label: 'Annullati', value: stats.cancelled },
  ];

  return (
    <Tabs value={section} onValueChange={setSection} className="space-y-4">
      <TabsList>
        <TabsTrigger value="progetti" className="gap-1.5">
          <FolderKanban className="h-3.5 w-3.5" /> Progetti
        </TabsTrigger>
        <TabsTrigger value="cestino" className="gap-1.5">
          <Trash2 className="h-3.5 w-3.5" /> Cestino
          {trashCount > 0 && <Badge variant="secondary" className="ml-0.5">{trashCount}</Badge>}
        </TabsTrigger>
      </TabsList>

      <TabsContent value="progetti" className="mt-0 space-y-4">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filtra per stato">
          {statChips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={() => setStatusFilter(chip.key)}
              aria-pressed={statusFilter === chip.key}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1 text-xs transition-colors hover:border-border-strong',
                statusFilter === chip.key ? 'border-border-strong bg-accent text-foreground' : 'bg-card text-muted-foreground',
              )}
            >
              {chip.label}
              <span className="font-semibold tabular-nums text-foreground">{chip.value}</span>
            </button>
          ))}
          {stats.overdue > 0 && (
            <Badge variant="danger" className="self-center">{stats.overdue} in ritardo</Badge>
          )}
        </div>

        {/* Toolbar */}
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Cerca progetto o cliente..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-[170px]">
              <Filter className="h-3.5 w-3.5 mr-1.5" />
              <SelectValue placeholder="Stato" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Tutti gli stati</SelectItem>
              {PROJECT_STATUSES.map((key) => (
                <SelectItem key={key} value={key}>{PROJECT_STATUS_CONFIG[key].label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          {/* View toggle */}
          <div className="flex gap-1 rounded-lg border p-0.5">
            {(Object.keys(VIEW_ICONS) as ViewMode[]).map((v) => {
              const Icon = VIEW_ICONS[v];
              return (
                <Button
                  key={v}
                  variant={view === v ? 'default' : 'ghost'}
                  size="sm"
                  className="h-7 w-7 p-0"
                  onClick={() => setView(v)}
                  aria-label={VIEW_LABELS[v]}
                  aria-pressed={view === v}
                  title={VIEW_LABELS[v]}
                >
                  <Icon className="h-3.5 w-3.5" />
                </Button>
              );
            })}
          </div>
        </div>

        {/* Content */}
        {isLoading ? (
          <LoadingState />
        ) : projects.length === 0 ? (
          <EmptyState title="Nessun progetto" description="Crea il primo progetto o converti un lead dalla pipeline" />
        ) : (
          <>
            {view === 'gantt' && <GanttChart projects={projects} />}

            {view === 'kanban' && (
              <div className="flex gap-3 overflow-x-auto pb-4">
                {PROJECT_STATUSES.map((status) => {
                  const cfg = PROJECT_STATUS_CONFIG[status];
                  const colProjects = projects.filter((p) => p.status === status);
                  return (
                    <div key={status} className="flex flex-col rounded-lg border bg-muted/30 min-w-[260px] w-[260px]">
                      <div className="flex items-center gap-2 px-3 py-2 border-b rounded-t-lg">
                        <ProjectStatusBadge status={status} />
                        <span className="rounded-full bg-background/80 px-1.5 py-0.5 text-xs font-medium text-muted-foreground">{colProjects.length}</span>
                      </div>
                      <div className="flex-1 p-2 space-y-2 max-h-[calc(100vh-320px)] overflow-y-auto scrollbar-thin">
                        {colProjects.map((p) => (
                          <RowContextMenu key={p.id} actions={projectActions(p)}>
                            <div
                              className="rounded-lg border bg-card p-3 shadow-sm hover:shadow-md cursor-pointer transition-shadow"
                              onClick={() => navigate(`/progetti/${p.id}`)}
                            >
                              <p className="text-sm font-medium truncate">{p.name}</p>
                              <p className="text-xs text-muted-foreground truncate mt-0.5">{p.customer_name || 'Nessun cliente'}</p>
                              {p.current_phase && (
                                <p className="text-[11px] text-muted-foreground truncate mt-0.5">Fase: {p.current_phase}</p>
                              )}
                              <div className="flex items-center gap-2 mt-2">
                                <Progress value={p.progress_percentage} className="h-1.5 flex-1" />
                                <span className="text-[10px] text-muted-foreground">{p.progress_percentage}%</span>
                              </div>
                            </div>
                          </RowContextMenu>
                        ))}
                        {colProjects.length === 0 && (
                          <div className="py-6 text-center text-xs text-muted-foreground" title={cfg.hint}>Nessun progetto</div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {view === 'list' && (
              <div className="rounded-lg border bg-card overflow-hidden">
                <div className="hidden sm:grid grid-cols-[1fr_1fr_120px_110px_80px] gap-4 px-4 py-2.5 border-b bg-muted/50 text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  <span>Progetto</span>
                  <span>Cliente</span>
                  <span>Avanzamento</span>
                  <span>Stato</span>
                  <span></span>
                </div>
                {projects.map((p) => (
                  <RowContextMenu key={p.id} actions={projectActions(p)}>
                    <div
                      className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_120px_110px_80px] gap-2 sm:gap-4 px-4 py-3 border-b last:border-b-0 hover:bg-muted/30 cursor-pointer transition-colors items-center"
                      onClick={() => navigate(`/progetti/${p.id}`)}
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium truncate">{p.name}</p>
                        <p className="text-xs text-muted-foreground truncate">
                          {PROJECT_TYPE_LABELS[p.project_type] || p.project_type}
                          {p.current_phase && ` · ${p.current_phase}`}
                        </p>
                      </div>
                      <p className="text-sm text-muted-foreground truncate">{p.customer_name || '—'}</p>
                      <div className="flex items-center gap-2">
                        <Progress value={p.progress_percentage} className="h-1.5 flex-1" />
                        <span className="text-xs text-muted-foreground w-8 text-right">{p.progress_percentage}%</span>
                      </div>
                      <div className="flex items-center gap-1">
                        <ProjectStatusBadge status={p.status} />
                        {p.is_overdue && <span className="h-1.5 w-1.5 rounded-full bg-status-danger" title="In ritardo" />}
                      </div>
                      <span className="hidden sm:block text-muted-foreground text-xs text-right">→</span>
                    </div>
                  </RowContextMenu>
                ))}
              </div>
            )}
          </>
        )}
      </TabsContent>

      <TabsContent value="cestino" className="mt-0">
        <ProjectTrashView />
      </TabsContent>

      {/* New project dialog */}
      <Dialog open={showNew} onOpenChange={setShowNew}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Nuovo progetto</DialogTitle></DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!newForm.name.trim() || !newForm.customer_id) return;
              createMutation.mutate({
                name: newForm.name.trim(),
                customer_id: newForm.customer_id || null,
                project_type: newForm.is_external ? (newForm.project_type || 'other') : newForm.project_type,
                // Un progetto nasce in bozza o già in corso (l'API rifiuta gli altri stati).
                status: newForm.is_external ? 'active' : 'draft',
                priority: 5,
              });
            }}
            className="space-y-3"
          >
            <div className="space-y-1.5">
              <Label htmlFor="new-project-name">Nome progetto *</Label>
              <Input id="new-project-name" value={newForm.name} onChange={(e) => setNewForm({ ...newForm, name: e.target.value })} autoFocus />
            </div>
            <div className="space-y-1.5">
              {/* client_projects.customer_id è NOT NULL: l'API risponde 400 senza cliente */}
              <Label>Cliente *</Label>
              <Select value={newForm.customer_id} onValueChange={(v) => setNewForm({ ...newForm, customer_id: v })}>
                <SelectTrigger><SelectValue placeholder="Seleziona cliente..." /></SelectTrigger>
                <SelectContent>
                  {customers.map((c: any) => (
                    <SelectItem key={c.id} value={c.id}>{c.contact_name}{c.company_name ? ` (${c.company_name})` : ''}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Tipo</Label>
              <Select value={newForm.project_type} onValueChange={(v) => setNewForm({ ...newForm, project_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {Object.entries(PROJECT_TYPE_LABELS).map(([key, label]) => (
                    <SelectItem key={key} value={key}>{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <label className="flex items-start gap-2 rounded-md border border-dashed border-amber-300 bg-amber-50/50 p-2.5 text-xs cursor-pointer dark:border-amber-700 dark:bg-amber-950/20">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 accent-amber-600"
                checked={newForm.is_external}
                onChange={(e) => setNewForm({ ...newForm, is_external: e.target.checked })}
              />
              <span className="flex-1">
                <span className="font-medium text-amber-800 dark:text-amber-300">Lavoro esterno (senza preventivo)</span>
                <br />
                <span className="text-muted-foreground">
                  Crea il progetto direttamente <em>In corso</em> invece che in <em>Bozza</em>. Adatto a lavori off-platform o ricevuti via referral.
                </span>
              </span>
            </label>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setShowNew(false)}>Annulla</Button>
              <Button type="submit" disabled={!newForm.name.trim() || !newForm.customer_id || createMutation.isPending}>Crea</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Tabs>
  );
}
