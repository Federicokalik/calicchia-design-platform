import { useNavigate } from 'react-router-dom';
import { AlertTriangle, FolderKanban, Globe, PackageCheck } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useI18n } from '@/hooks/use-i18n';
import { useHome, type HomeDeadline } from '@/lib/home';
import { formatDay } from '@/lib/money';

const TYPE_ICONS: Record<HomeDeadline['kind'], typeof Globe> = {
  domain: Globe,
  deliverable: PackageCheck,
  project: FolderKanban,
};

function urgencyColor(days: number) {
  if (days < 0 || days <= 7) return 'text-status-danger-foreground';
  if (days <= 14) return 'text-status-warning-foreground';
  return 'text-muted-foreground';
}

function daysLabel(days: number): string {
  if (days < 0) return days === -1 ? 'scaduto ieri' : `scaduto da ${-days} gg`;
  if (days === 0) return 'oggi';
  if (days === 1) return 'domani';
  return `tra ${days} gg`;
}

/**
 * Scadenze dei prossimi 60 giorni (da /api/home, giorno di Roma): domini
 * (anche scaduti da poco), consegne da inviare e fine dei progetti in corso.
 * Prima scaricava /api/domains e /api/client-projects interi.
 */
export function WidgetDeadlines() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { data } = useHome();
  const items = data?.deadlines.items ?? [];

  return (
    <div className="flex flex-col h-full p-4">
      <div className="flex items-center gap-2 mb-3">
        <AlertTriangle className="h-4 w-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold">{t('dashboard.widgets.deadlines.title')}</h3>
      </div>
      <div className="space-y-1 flex-1 overflow-y-auto scrollbar-thin">
        {items.length === 0 ? (
          <p className="text-xs text-muted-foreground text-center py-4">{t('dashboard.widgets.deadlines.empty')}</p>
        ) : (
          items.map((item) => {
            const Icon = TYPE_ICONS[item.kind];
            return (
              <button
                key={`${item.kind}-${item.id}`}
                type="button"
                onClick={() => navigate(item.href)}
                className="flex w-full items-center gap-2.5 rounded-sm px-1 py-1 text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                title={`${item.label}${item.detail ? ` · ${item.detail}` : ''} · ${formatDay(item.date)}`}
              >
                <Icon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs truncate">{item.label}</span>
                  {item.detail && <span className="block text-[10px] text-muted-foreground truncate">{item.detail}</span>}
                </span>
                <span className={cn('text-xs font-medium shrink-0 tabular-nums', urgencyColor(item.days_left))}>
                  {daysLabel(item.days_left)}
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
