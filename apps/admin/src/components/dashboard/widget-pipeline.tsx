import { Link } from 'react-router-dom';
import { Kanban } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useI18n } from '@/hooks/use-i18n';
import { useHome, type OpenLeadStatus } from '@/lib/home';
import { formatCents, plural } from '@/lib/money';

const STAGES: Array<{ status: OpenLeadStatus; color: string }> = [
  { status: 'new', color: 'bg-status-info' },
  { status: 'contacted', color: 'bg-status-neutral' },
  { status: 'proposal', color: 'bg-status-warning' },
  { status: 'negotiation', color: 'bg-status-success' },
];

/** Trattative aperte per stato (da /api/home: niente più /api/leads intero). */
export function WidgetPipeline() {
  const { t, formatStatus } = useI18n();
  const { data } = useHome();
  const byStatus = data?.pipeline.by_status;
  const total = data?.pipeline.open_count ?? 0;

  return (
    <div className="flex flex-col h-full p-4">
      <div className="flex items-center gap-2 mb-3">
        <Kanban className="h-4 w-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold">{t('dashboard.widgets.pipeline.title')}</h3>
        <Link to="/pipeline" className="text-xs text-muted-foreground ml-auto hover:text-foreground hover:underline">
          {plural(total, 'trattativa aperta', 'trattative aperte')}
        </Link>
      </div>
      {total > 0 && (
        <div className="flex h-2 rounded-full overflow-hidden mb-3">
          {STAGES.map((s) => {
            const count = byStatus?.[s.status].count ?? 0;
            return count > 0 && (
              <div key={s.status} className={cn('transition-all', s.color)} style={{ width: `${(count / total) * 100}%` }} />
            );
          })}
        </div>
      )}
      <div className="grid grid-cols-2 gap-2 flex-1 content-start">
        {STAGES.map((s) => {
          const stage = byStatus?.[s.status];
          return (
            <div key={s.status} className="flex items-center gap-2 min-w-0">
              <div className={cn('h-2.5 w-2.5 rounded-full shrink-0', s.color)} />
              <span className="text-xs text-muted-foreground truncate">{formatStatus('lead', s.status)}</span>
              <span className="text-xs font-semibold ml-auto tabular-nums">{stage?.count ?? 0}</span>
            </div>
          );
        })}
      </div>
      {data && data.pipeline.open_value > 0 && (
        <p className="mt-3 border-t pt-2 text-[11px] text-muted-foreground">
          Valore stimato: <span className="font-medium text-foreground tabular-nums">{formatCents(Math.round(data.pipeline.open_value * 100))}</span>
        </p>
      )}
    </div>
  );
}
