import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Globe, FolderKanban } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { daysUntil } from '@/lib/projects';
import { cn } from '@/lib/utils';
import { useI18n } from '@/hooks/use-i18n';
import { WORKING_PROJECT_STATUSES } from '@/types/projects';

interface DeadlineItem {
  id: string;
  label: string;
  daysLeft: number;
  type: 'domain' | 'project';
  path: string;
}

const HORIZON_DAYS = 60;

function urgencyColor(days: number) {
  if (days <= 7) return 'text-red-600 dark:text-red-400';
  if (days <= 14) return 'text-amber-600 dark:text-amber-400';
  return 'text-muted-foreground';
}

/**
 * Scadenze: domini in scadenza e consegne previste dei progetti in
 * lavorazione (in corso o in revisione), anche quelle già passate.
 */
export function WidgetDeadlines() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { data: domainsData } = useQuery({
    queryKey: ['widget-deadlines-domains'],
    queryFn: () => apiFetch('/api/domains'),
  });
  // Stessa richiesta (e cache) del widget KPI.
  const { data: projectsData } = useQuery({
    queryKey: ['kpi-projects'],
    queryFn: () => apiFetch('/api/client-projects?limit=100'),
  });

  const domains: DeadlineItem[] = (domainsData?.domains || [])
    .filter((d: any) => d.expiration_date)
    .map((d: any) => ({
      id: `domain-${d.id}`,
      label: d.full_domain || d.domain_name,
      daysLeft: daysUntil(String(d.expiration_date)) ?? Number.POSITIVE_INFINITY,
      type: 'domain' as const,
      path: '/domini',
    }))
    .filter((d: DeadlineItem) => d.daysLeft >= 0 && d.daysLeft <= HORIZON_DAYS);

  const projects: DeadlineItem[] = (projectsData?.projects || [])
    .filter((p: any) => p.target_end_date && WORKING_PROJECT_STATUSES.includes(p.status))
    .map((p: any) => ({
      id: `project-${p.id}`,
      label: p.name,
      daysLeft: daysUntil(String(p.target_end_date)) ?? Number.POSITIVE_INFINITY,
      type: 'project' as const,
      path: `/progetti/${p.id}`,
    }))
    .filter((p: DeadlineItem) => p.daysLeft <= HORIZON_DAYS);

  const items = [...projects, ...domains].sort((a, b) => a.daysLeft - b.daysLeft).slice(0, 8);
  const typeIcons = { domain: Globe, project: FolderKanban };
  const daysSuffix = t('dashboard.widgets.kpi.next30Days').replace('30', '');

  return (
    <div className="flex flex-col h-full p-4">
      <div className="flex items-center gap-2 mb-3">
        <AlertTriangle className="h-4 w-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold">{t('dashboard.widgets.deadlines.title')}</h3>
      </div>
      <div className="space-y-2 flex-1 overflow-y-auto scrollbar-thin">
        {items.length === 0 ? (
          <p className="text-xs text-muted-foreground text-center py-4">{t('dashboard.widgets.deadlines.empty')}</p>
        ) : (
          items.map((item) => {
            const Icon = typeIcons[item.type];
            const overdue = item.daysLeft < 0;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate(item.path)}
                className="flex w-full items-center gap-2.5 rounded-sm text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Icon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                <span className="text-xs truncate flex-1">{item.label}</span>
                <span className={cn('text-xs font-medium shrink-0', overdue ? 'text-red-600 dark:text-red-400' : urgencyColor(item.daysLeft))}>
                  {overdue
                    ? t('dashboard.widgets.deadlines.overdue', { days: Math.abs(item.daysLeft) })
                    : `${item.daysLeft}${daysSuffix}`}
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
