import { LayoutList, Kanban as KanbanIcon, Calendar as CalendarIcon, BarChart3, ExternalLink, ArrowRight, Trash2, Layers } from 'lucide-react';
import { KanbanBoard } from '@/components/kanban/kanban-board';
import { TaskListView } from './task-list-view';
import { TaskCalendarView } from './task-calendar-view';
import { TaskGanttView } from './task-gantt-view';
import type { EntityViewConfig, GroupByOption } from '@/components/entity-view';
import type { RowAction } from '@/components/ui/row-context-menu';
import type { ProjectTask, ProjectPhase, TaskStatus } from '@/types/projects';
import { TASK_STATUS_CONFIG } from '@/types/projects';

const STATUS_ORDER: TaskStatus[] = ['todo', 'in_progress', 'review', 'done', 'blocked'];
const PRIORITY_LABELS: Record<number, string> = {
  1: 'Urgente',
  2: 'Alta',
  3: 'Media',
  4: 'Bassa',
  5: 'Nessuna',
};

interface BuildOptions {
  tasks: ProjectTask[];
  /** Fasi del progetto in ordine: gruppo predefinito "Fase" (più "Senza fase"). */
  phases?: ProjectPhase[];
  projectStart?: string | null;
  projectEnd?: string | null;
  onCreate: (title: string, ctx: { status?: string }) => void;
  onReorder: (payload: Array<{ id: string; sort_order: number; status?: string }>) => void;
  onItemClick: (task: ProjectTask) => void;
  onUpdate?: (taskId: string, patch: Partial<ProjectTask>) => void;
  onDelete?: (task: ProjectTask) => void;
}

export function buildTasksConfig(opts: BuildOptions): EntityViewConfig<ProjectTask> {
  const { tasks, phases = [], projectStart, projectEnd, onCreate, onReorder, onItemClick, onUpdate, onDelete } = opts;

  // Azioni shared usate dal context menu (right-click) di tutte le view: Kanban, List, Gantt, Calendar.
  // Submenu non sono ancora supportati nell'helper RowContextMenu, quindi i cambi status sono flat.
  const buildTaskActions = (task: ProjectTask): RowAction[] => {
    const items: RowAction[] = [
      { label: 'Apri', icon: ExternalLink, onClick: () => onItemClick(task) },
    ];
    if (onUpdate) {
      const otherStatuses = STATUS_ORDER.filter((s) => s !== task.status);
      if (otherStatuses.length > 0) {
        items.push({ divider: true });
        for (const s of otherStatuses) {
          items.push({
            label: `Sposta in “${TASK_STATUS_CONFIG[s]?.label ?? s}”`,
            icon: ArrowRight,
            onClick: () => onUpdate(task.id, { status: s }),
          });
        }
      }
    }
    if (onUpdate && phases.length > 0) {
      items.push({ divider: true });
      for (const phase of phases) {
        if (phase.id === task.phase_id) continue;
        items.push({
          label: `Nella fase “${phase.name}”`,
          icon: Layers,
          onClick: () => onUpdate(task.id, { phase_id: phase.id }),
        });
      }
      if (task.phase_id) {
        items.push({ label: 'Togli dalla fase', icon: Layers, onClick: () => onUpdate(task.id, { phase_id: null }) });
      }
    }
    if (onDelete) {
      items.push({ divider: true });
      items.push({
        label: 'Elimina',
        icon: Trash2,
        destructive: true,
        onClick: () => onDelete(task),
      });
    }
    return items;
  };

  const phaseNames = new Map<string, string>();
  phases.forEach((p, i) => phaseNames.set(p.id, `${i + 1}. ${p.name}`));

  const statusGroup: GroupByOption<ProjectTask> = {
    key: 'status',
    label: 'Stato',
    getValue: (t) => t.status,
    formatLabel: (v) => TASK_STATUS_CONFIG[v as TaskStatus]?.label ?? v,
    sortOrder: STATUS_ORDER,
  };

  // Fasi nell'ordine del progetto, anche vuote; "Senza fase" in fondo.
  const phaseGroup: GroupByOption<ProjectTask> = {
    key: 'phase',
    label: 'Fase',
    getValue: (t) => (t.phase_id && phaseNames.has(t.phase_id) ? t.phase_id : null),
    formatLabel: (v) => phaseNames.get(v) ?? 'Senza fase',
    sortOrder: [...phases.map((p) => p.id), '__ungrouped__'],
  };

  const priorityGroup: GroupByOption<ProjectTask> = {
    key: 'priority',
    label: 'Priorità',
    getValue: (t) => (t.priority > 0 ? String(t.priority) : null),
    formatLabel: (v) => PRIORITY_LABELS[Number(v)] ?? `Priorità ${v}`,
    sortOrder: ['1', '2', '3', '4', '5'],
  };

  const assigneeGroup: GroupByOption<ProjectTask> = {
    key: 'assignee',
    label: 'Assegnatario',
    getValue: (t) => t.assignee_email ?? null,
    formatLabel: (v) => (v ? v.split('@')[0] : 'Non assegnato'),
  };

  return {
    entityType: 'task',
    items: tasks,
    getId: (t) => t.id,
    getTitle: (t) => t.title,
    getStatus: (t) => t.status,
    isClosed: (t) => t.status === 'done',
    getAssignee: (t) => t.assignee_email ?? null,
    getAssigneeLabel: (t) => (t.assignee_email ? t.assignee_email.split('@')[0] : null),
    searchKeys: ['title', 'description' as keyof ProjectTask, (t) => t.phase_name ?? ''],
    groupByOptions: [phaseGroup, statusGroup, priorityGroup, assigneeGroup],
    defaultGroup: 'phase',
    sortOptions: [
      { key: 'title', label: 'Titolo', compare: (a, b) => a.title.localeCompare(b.title) },
      {
        key: 'due_date',
        label: 'Scadenza',
        compare: (a, b) => {
          const av = a.due_date ? new Date(a.due_date).getTime() : Number.POSITIVE_INFINITY;
          const bv = b.due_date ? new Date(b.due_date).getTime() : Number.POSITIVE_INFINITY;
          return av - bv;
        },
      },
      { key: 'priority', label: 'Priorità', compare: (a, b) => (a.priority || 99) - (b.priority || 99) },
      {
        key: 'created',
        label: 'Creazione',
        compare: (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
      },
    ],
    views: [
      {
        key: 'list',
        label: 'Lista',
        icon: LayoutList,
        render: (ctx) => {
          const groupConfig = ctx.state.group
            ? ctx.config.groupByOptions?.find((g) => g.key === ctx.state.group)
            : undefined;
          return (
            <TaskListView
              tasks={ctx.items}
              groupedTasks={ctx.groupedItems}
              groupConfig={groupConfig}
              onItemClick={onItemClick}
              onUpdate={onUpdate}
              getTaskActions={buildTaskActions}
            />
          );
        },
      },
      {
        key: 'board',
        label: 'Bacheca',
        icon: KanbanIcon,
        render: (ctx) => (
          <KanbanBoard
            tasks={ctx.items}
            onTaskReorder={onReorder}
            onTaskClick={onItemClick}
            onQuickAdd={(title, status) => onCreate(title, { status })}
            getTaskActions={buildTaskActions}
          />
        ),
      },
      {
        key: 'calendar',
        label: 'Calendario',
        icon: CalendarIcon,
        render: (ctx) => (
          <TaskCalendarView tasks={ctx.items} onItemClick={onItemClick} />
        ),
      },
      {
        key: 'gantt',
        label: 'Gantt',
        icon: BarChart3,
        render: (ctx) => (
          <TaskGanttView
            tasks={ctx.items}
            projectStart={projectStart}
            projectEnd={projectEnd}
            onItemClick={onItemClick}
            getTaskActions={buildTaskActions}
          />
        ),
      },
    ],
    availableViews: ['list', 'board', 'calendar', 'gantt'],
    // Lista raggruppata per fase: il lavoro si legge fase per fase. La
    // bacheca (colonne per stato del task) resta a un clic.
    defaultView: 'list',
    onCreate,
    onItemClick,
    createPlaceholder: 'Nuovo task…',
  };
}
