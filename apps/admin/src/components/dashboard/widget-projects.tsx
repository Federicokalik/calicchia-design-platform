import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { FolderKanban, ExternalLink, SquareArrowOutUpRight, Link as LinkIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Progress } from '@/components/ui/progress';
import { Badge } from '@/components/ui/badge';
import { RowContextMenu, type RowAction } from '@/components/ui/row-context-menu';
import { apiFetch } from '@/lib/api';
import { useI18n } from '@/hooks/use-i18n';
import { PROJECT_STATUS_CONFIG, WORKING_PROJECT_STATUSES, type ProjectStatus } from '@/types/projects';

export function WidgetProjects() {
  const { t, formatStatus } = useI18n();
  const navigate = useNavigate();
  const { data } = useQuery({
    queryKey: ['widget-projects'],
    queryFn: () => apiFetch('/api/client-projects?limit=50'),
  });

  // Filtra prima di tagliare: con limit=5 lato API, se i 5 più recenti erano
  // conclusi il widget restava vuoto pur con progetti attivi.
  // Attivi = in corso o in revisione (come stats.active dell'API).
  const projects = (data?.projects || []).filter((p: any) => WORKING_PROJECT_STATUSES.includes(p.status)).slice(0, 5);

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-2 px-4 pt-4 pb-2">
        <FolderKanban className="h-4 w-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold">{t('dashboard.widgets.projects.title')}</h3>
        <span className="text-xs text-muted-foreground ml-auto">{projects.length}</span>
      </div>
      <div className="flex-1 overflow-y-auto scrollbar-thin px-4 pb-4">
        <div className="space-y-3">
          {projects.map((p: any) => {
            const path = `/progetti/${p.id}`;
            const actions: RowAction[] = [
              { label: 'Apri', icon: ExternalLink, onClick: () => navigate(path) },
              {
                label: 'Apri in nuova scheda',
                icon: SquareArrowOutUpRight,
                onClick: () => window.open(path, '_blank', 'noopener,noreferrer'),
              },
              {
                label: 'Copia link',
                icon: LinkIcon,
                onClick: () => {
                  const url = window.location.origin + path;
                  navigator.clipboard?.writeText(url).then(
                    () => toast.success('Link copiato'),
                    () => toast.error('Copia fallita'),
                  );
                },
              },
            ];
            return (
            <RowContextMenu key={p.id} actions={actions}>
            <div className="rounded-lg p-3 hover:bg-muted/50 transition-colors cursor-pointer" onClick={() => navigate(path)}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">{p.name}</p>
                  <p className="text-xs text-muted-foreground">{p.customer_name || '—'}</p>
                </div>
                <Badge variant={PROJECT_STATUS_CONFIG[p.status as ProjectStatus]?.variant ?? 'outline'} className="shrink-0 text-[10px] px-1.5 py-0">
                  {formatStatus('project', p.status)}
                </Badge>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <Progress value={p.progress_percentage || 0} className="h-1.5 flex-1" />
                <span className="text-xs text-muted-foreground w-8 text-right">{p.progress_percentage || 0}%</span>
              </div>
            </div>
            </RowContextMenu>
            );
          })}
          {projects.length === 0 && (
            <p className="text-xs text-muted-foreground text-center py-8">{t('dashboard.widgets.projects.empty')}</p>
          )}
        </div>
      </div>
    </div>
  );
}
