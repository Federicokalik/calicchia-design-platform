import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, Bell, CheckCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { useTopbar } from '@/hooks/use-topbar';
import { useLocalizedNavigate } from '@/hooks/use-localized-navigation';
import { cn } from '@/lib/utils';
import {
  NOTIFICATIONS_QUERY_KEY,
  NOTIFICATION_GROUPS,
  SEVERITY_DOT,
  archiveNotification,
  fetchNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type AdminNotification,
  type NotificationGroup,
} from '@/lib/notifications';

const PAGE_SIZE = 30;

export default function NotifichePage() {
  const [group, setGroup] = useState<NotificationGroup | 'all'>('all');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [archived, setArchived] = useState(false);
  const [pages, setPages] = useState(1);
  const navigate = useLocalizedNavigate();
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: [NOTIFICATIONS_QUERY_KEY, 'page', group, unreadOnly, archived, pages],
    queryFn: () => fetchNotifications({ group, unreadOnly, archived, limit: PAGE_SIZE * pages }),
  });
  const items = data?.notifications ?? [];

  const invalidate = () => queryClient.invalidateQueries({ queryKey: [NOTIFICATIONS_QUERY_KEY] });
  const readMutation = useMutation({ mutationFn: markNotificationRead, onSuccess: invalidate });
  const archiveMutation = useMutation({ mutationFn: archiveNotification, onSuccess: invalidate });
  const readAllMutation = useMutation({ mutationFn: markAllNotificationsRead, onSuccess: invalidate });

  useTopbar({
    title: 'Notifiche',
    subtitle: 'Eventi dei clienti, del portale, dei pagamenti e del sistema',
    actions: (
      <Button size="sm" variant="outline" onClick={() => readAllMutation.mutate()} disabled={readAllMutation.isPending}>
        <CheckCheck className="mr-1.5 h-3.5 w-3.5" />
        Segna tutte come lette
      </Button>
    ),
  });

  const openItem = (n: AdminNotification) => {
    if (!n.read_at) readMutation.mutate(n.id);
    if (n.action_url) navigate(n.action_url);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={group} onValueChange={(v) => { setGroup(v as NotificationGroup | 'all'); setPages(1); }}>
          <TabsList>
            {NOTIFICATION_GROUPS.map((g) => (
              <TabsTrigger key={g.value} value={g.value}>{g.label}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <Switch id="notif-unread" checked={unreadOnly} onCheckedChange={(v) => { setUnreadOnly(v); setPages(1); }} />
            <Label htmlFor="notif-unread" className="text-xs text-muted-foreground">Solo da leggere</Label>
          </div>
          <div className="flex items-center gap-2">
            <Switch id="notif-archived" checked={archived} onCheckedChange={(v) => { setArchived(v); setPages(1); }} />
            <Label htmlFor="notif-archived" className="text-xs text-muted-foreground">Archiviate</Label>
          </div>
        </div>
      </div>

      {isLoading ? (
        <LoadingState />
      ) : items.length === 0 ? (
        <EmptyState
          icon={Bell}
          title="Nessuna notifica"
          description="Qui arrivano upload e messaggi dei clienti, firme, pagamenti, nuovi lead e problemi del sistema."
        />
      ) : (
        <div className="divide-y rounded-md border bg-card">
          {items.map((n) => (
            <div key={n.id} className={cn('flex items-start gap-3 px-4 py-3', !n.read_at && 'bg-primary/5')}>
              <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', SEVERITY_DOT[n.severity] ?? 'bg-muted-foreground')} aria-hidden />
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => openItem(n)}>
                <span className={cn('block text-sm', n.read_at ? 'text-foreground' : 'font-semibold text-foreground')}>{n.title}</span>
                {n.message && <span className="mt-0.5 block whitespace-pre-line text-xs text-muted-foreground">{n.message}</span>}
                <span className="mt-1 block text-[11px] text-muted-foreground">
                  {n.event_label ? `${n.event_label} · ` : ''}{n.time_ago}
                </span>
              </button>
              {!archived && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 shrink-0"
                  title="Archivia"
                  aria-label="Archivia"
                  disabled={archiveMutation.isPending}
                  onClick={() => archiveMutation.mutate(n.id)}
                >
                  <Archive className="h-4 w-4" />
                </Button>
              )}
            </div>
          ))}
        </div>
      )}

      {data?.has_more && (
        <div className="text-center">
          <Button variant="outline" size="sm" onClick={() => setPages((p) => p + 1)}>Carica altre</Button>
        </div>
      )}
    </div>
  );
}
