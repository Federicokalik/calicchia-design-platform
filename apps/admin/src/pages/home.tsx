import { Suspense, useEffect, useMemo, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, ChevronRight, Clock, Flag, Sun, UserRoundCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { WidgetAgenda } from '@/components/dashboard/widget-agenda';
import { WidgetCapacity } from '@/components/dashboard/widget-capacity';
import { WidgetDeadlines } from '@/components/dashboard/widget-deadlines';
import { WidgetKpi } from '@/components/dashboard/widget-kpi';
import { WidgetPipeline } from '@/components/dashboard/widget-pipeline';
import { WidgetProjects } from '@/components/dashboard/widget-projects';
import { WidgetTasse } from '@/components/dashboard/widget-tasse';
import { useI18n } from '@/hooks/use-i18n';
import { useTopbar } from '@/hooks/use-topbar';
import { cn } from '@/lib/utils';
import { lazyWithReload } from '@/lib/chunk-reload';
import { HOME_QUERY_KEY, markHomeSeen, useHome, type HomeLead, type HomeTask } from '@/lib/home';
import { attentionSections, type HomeItem, type HomeSection, type SectionTone } from '@/lib/home-sections';
import { formatCents, formatDay, plural } from '@/lib/money';
import { NOTIFICATIONS_QUERY_KEY } from '@/lib/notifications';
import { TASK_STATUS_CONFIG } from '@/types/projects';

/**
 * Home (fase 8): sostituisce Dashboard (/) e Oggi (/oggi). In alto cosa fare
 * oggi e cosa chiede attenzione (§9.3), poi la cassa e le scadenze, infine i
 * lavori in corso. Un solo endpoint (/api/home, giorno di Roma) per i numeri,
 * condiviso con il menu "Da fare" della topbar.
 */

// Il grafico (recharts) arriva in un chunk a parte: il resto della Home non lo aspetta.
const WidgetRevenue = lazyWithReload(() =>
  import('@/components/dashboard/widget-revenue').then((m) => ({ default: m.WidgetRevenue })),
);

/** Chiave della griglia trascinabile di prima: la Home ha un ordine fisso. */
const LEGACY_LAYOUT_KEY = 'admin-dashboard-layout';

const PRIORITY_COLORS: Record<number, string> = {
  1: 'text-status-danger',
  2: 'text-status-warning',
  3: 'text-status-info',
};

const TONE_ICON: Record<SectionTone, string> = {
  danger: 'text-status-danger',
  warning: 'text-status-warning',
  info: 'text-status-info',
};

function romeHour(): number {
  return Number(new Intl.DateTimeFormat('it-IT', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Europe/Rome' }).format(new Date()));
}

function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-3 flex items-baseline justify-between gap-3">
      <h2 className="font-display text-base font-medium tracking-tight">{children}</h2>
      {action}
    </div>
  );
}

// ─── Oggi ───────────────────────────────

function TaskRow({ task, extra }: { task: HomeTask; extra?: string }) {
  const navigate = useNavigate();
  const status = TASK_STATUS_CONFIG[task.status];
  return (
    <button
      type="button"
      onClick={() => navigate(task.project_id ? `/progetti/${task.project_id}?task=${task.id}` : '/progetti')}
      className="flex w-full items-center gap-2 border-b border-border/40 px-3 py-2 text-left transition-colors last:border-b-0 hover:bg-muted/50"
    >
      {status && (
        <Badge variant="outline" className={cn('h-5 shrink-0 border-transparent text-[10px] font-medium', status.bgColor, status.color)}>
          {status.label}
        </Badge>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{task.title}</span>
        <span className="block truncate text-[11px] text-muted-foreground">
          {task.project_name ?? 'Senza progetto'}
          {extra && <> · <span className="text-foreground/80">{extra}</span></>}
        </span>
      </span>
      {!!task.priority && task.priority <= 3 && (
        <Flag className={cn('h-3.5 w-3.5 shrink-0', PRIORITY_COLORS[task.priority])} aria-label={`Priorità ${task.priority}`} />
      )}
    </button>
  );
}

function LeadRow({ lead }: { lead: HomeLead }) {
  const { formatStatus } = useI18n();
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => navigate(`/pipeline?lead=${lead.id}`)}
      className="flex w-full items-center gap-2 border-b border-border/40 px-3 py-2 text-left transition-colors last:border-b-0 hover:bg-muted/50"
    >
      <Badge variant="outline" className="h-5 shrink-0 text-[10px] font-medium">
        {formatStatus('lead', lead.status)}
      </Badge>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{lead.name}</span>
        <span className="block truncate text-[11px] text-muted-foreground">
          {lead.company || lead.email || '—'} · <span className="text-foreground/80">{plural(lead.days_since_contact, 'giorno dal contatto', 'giorni dal contatto')}</span>
        </span>
      </span>
      {lead.estimated_value ? (
        <span className="shrink-0 text-xs font-medium tabular-nums text-muted-foreground">
          {formatCents(Math.round(lead.estimated_value * 100))}
        </span>
      ) : null}
    </button>
  );
}

function Bucket({
  title,
  icon: Icon,
  count,
  shown,
  tone,
  emptyText,
  children,
}: {
  title: string;
  icon: typeof Sun;
  count: number;
  shown: number;
  tone: SectionTone | 'neutral';
  emptyText: string;
  children: ReactNode;
}) {
  return (
    <Card className="flex flex-col overflow-hidden">
      <div className="flex items-center gap-2 border-b px-3 py-2.5">
        <Icon className={cn('h-4 w-4', tone === 'neutral' ? 'text-muted-foreground' : TONE_ICON[tone])} />
        <h3 className="flex-1 text-sm font-semibold">{title}</h3>
        <span className="text-xs font-medium tabular-nums">{count}</span>
      </div>
      <div className="max-h-[420px] min-h-[120px] flex-1 overflow-auto">
        {count === 0 ? <p className="p-6 text-center text-xs text-muted-foreground">{emptyText}</p> : children}
        {count > shown && (
          <p className="border-t border-border/40 px-3 py-1.5 text-center text-[11px] text-muted-foreground">
            … e altri {count - shown}
          </p>
        )}
      </div>
    </Card>
  );
}

// ─── Da guardare ───────────────────────────────

function AttentionCard({ section, onOpen }: { section: HomeSection; onOpen: (item: HomeItem) => void }) {
  const Icon = section.icon;
  const items = section.items.slice(0, 5);
  const hidden = section.count - items.length;
  return (
    <Card className="flex flex-col overflow-hidden">
      <div className="flex items-center gap-2 border-b px-3 py-2.5">
        <Icon className={cn('h-4 w-4 shrink-0', TONE_ICON[section.tone])} />
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{section.label}</h3>
        {section.summary && <span className="text-xs font-medium tabular-nums">{section.summary}</span>}
        <Badge variant={section.tone} className="tabular-nums">{section.count}</Badge>
      </div>
      <div className="flex-1">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onOpen(item)}
            className="flex w-full items-center gap-2 border-b border-border/40 px-3 py-2 text-left transition-colors last:border-b-0 hover:bg-muted/50"
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{item.primary}</span>
              {item.secondary && <span className="block truncate text-[11px] text-muted-foreground">{item.secondary}</span>}
            </span>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
          </button>
        ))}
      </div>
      {hidden > 0 && section.href && (
        <Link to={section.href} className="border-t px-3 py-1.5 text-center text-[11px] text-muted-foreground hover:text-foreground">
          Vedi tutti ({section.count})
        </Link>
      )}
      {hidden > 0 && !section.href && (
        <p className="border-t px-3 py-1.5 text-center text-[11px] text-muted-foreground">… e altri {hidden}</p>
      )}
    </Card>
  );
}

// ─── Pagina ───────────────────────────────

export default function HomePage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data, isLoading, isError } = useHome();

  const todayLabel = data ? formatDay(data.today, { weekday: 'long', day: 'numeric', month: 'long' }) : undefined;
  useTopbar({ title: t('nav.home'), subtitle: todayLabel });

  useEffect(() => {
    try {
      window.localStorage.removeItem(LEGACY_LAYOUT_KEY);
    } catch {
      /* storage non disponibile */
    }
  }, []);

  const greeting = useMemo(() => {
    const h = romeHour();
    if (h < 12) return t('today.greeting.morning');
    if (h < 18) return t('today.greeting.afternoon');
    return t('today.greeting.evening');
  }, [t]);

  const sections = useMemo(() => (data ? attentionSections(data) : []), [data]);

  const openAttention = (item: HomeItem) => {
    if (item.seenIds?.length) {
      void markHomeSeen(item.seenIds)
        .then(() => {
          void queryClient.invalidateQueries({ queryKey: HOME_QUERY_KEY });
          void queryClient.invalidateQueries({ queryKey: [NOTIFICATIONS_QUERY_KEY] });
        })
        .catch(() => undefined);
    }
    navigate(item.href);
  };

  const summary = (() => {
    if (isLoading) return t('today.loading');
    if (isError || !data) return 'Non riesco a caricare la Home: riprovo tra un minuto.';
    const parts = [
      data.counts.tasks_today > 0 && `${data.counts.tasks_today} task per oggi`,
      data.counts.tasks_overdue > 0 && `${data.counts.tasks_overdue} in ritardo`,
      data.counts.attention > 0 && plural(data.counts.attention, 'cosa da guardare', 'cose da guardare'),
    ].filter(Boolean) as string[];
    if (!parts.length) return t('today.allClear');
    return `${parts.join(', ')}.`;
  })();

  return (
    <div className="space-y-8 pb-6">
      <header className="pt-2">
        <h1 className="font-display text-2xl font-medium tracking-tight">
          {data?.greeting_name ? `${greeting}, ${data.greeting_name}` : greeting}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{summary}</p>
      </header>

      <section aria-labelledby="home-oggi">
        <SectionTitle><span id="home-oggi">Oggi</span></SectionTitle>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          <Bucket
            title="Task di oggi"
            icon={Sun}
            tone="warning"
            count={data?.counts.tasks_today ?? 0}
            shown={data?.tasks.today.length ?? 0}
            emptyText={t('today.emptyToday')}
          >
            {data?.tasks.today.map((task) => <TaskRow key={task.id} task={task} />)}
          </Bucket>
          <Bucket
            title={t('today.overdue')}
            icon={AlertTriangle}
            tone="danger"
            count={data?.counts.tasks_overdue ?? 0}
            shown={data?.tasks.overdue.length ?? 0}
            emptyText={t('today.emptyOverdue')}
          >
            {data?.tasks.overdue.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                extra={`${plural(task.days_overdue ?? 0, 'giorno', 'giorni')} · ${formatDay(task.due_date, { day: 'numeric', month: 'short' })}`}
              />
            ))}
          </Bucket>
          <Bucket
            title={t('today.thisWeek')}
            icon={Clock}
            tone="info"
            count={data?.counts.tasks_week ?? 0}
            shown={data?.tasks.week.length ?? 0}
            emptyText={t('today.emptyWeek')}
          >
            {data?.tasks.week.map((task) => (
              <TaskRow key={task.id} task={task} extra={formatDay(task.due_date, { weekday: 'short', day: 'numeric', month: 'short' })} />
            ))}
          </Bucket>
          <Bucket
            title={t('today.recontact')}
            icon={UserRoundCheck}
            tone="neutral"
            count={data?.counts.leads_recontact ?? 0}
            shown={data?.leads_recontact.length ?? 0}
            emptyText={t('today.emptyRecontact')}
          >
            {data?.leads_recontact.map((lead) => <LeadRow key={lead.id} lead={lead} />)}
          </Bucket>
        </div>
      </section>

      <section aria-labelledby="home-attenzione">
        <SectionTitle><span id="home-attenzione">Da guardare</span></SectionTitle>
        {data && sections.length === 0 ? (
          <Card className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 text-status-success" />
            Niente in sospeso: crediti, messaggi, file, richieste, consegne e preventivi sono in ordine.
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {sections.map((section) => (
              <AttentionCard key={section.key} section={section} onOpen={openAttention} />
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="home-cassa">
        <SectionTitle action={<Link to="/incassi" className="text-xs text-muted-foreground hover:text-foreground hover:underline">Incassi</Link>}>
          <span id="home-cassa">Cassa</span>
        </SectionTitle>
        <div className="space-y-3">
          <WidgetKpi />
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            <Card className="h-[300px] lg:col-span-2">
              <Suspense fallback={<p className="p-4 text-xs text-muted-foreground">Caricamento del grafico…</p>}>
                <WidgetRevenue />
              </Suspense>
            </Card>
            <Card className="min-h-[300px]"><WidgetTasse /></Card>
          </div>
        </div>
      </section>

      <section aria-labelledby="home-scadenze">
        <SectionTitle><span id="home-scadenze">Agenda e scadenze</span></SectionTitle>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <Card className="h-[380px] overflow-hidden"><WidgetAgenda /></Card>
          <Card className="h-[380px] overflow-hidden"><WidgetDeadlines /></Card>
          <Card className="min-h-[240px]"><WidgetCapacity /></Card>
        </div>
      </section>

      <section aria-labelledby="home-lavori">
        <SectionTitle><span id="home-lavori">Lavori in corso</span></SectionTitle>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <Card className="h-[340px] overflow-hidden lg:col-span-2"><WidgetProjects /></Card>
          <Card className="min-h-[200px]"><WidgetPipeline /></Card>
        </div>
      </section>
    </div>
  );
}
