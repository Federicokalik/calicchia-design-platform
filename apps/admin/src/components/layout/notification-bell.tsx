import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CheckCheck } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { useLocalizedNavigate } from '@/hooks/use-localized-navigation';
import { apiFetch } from '@/lib/api';
import { cn } from '@/lib/utils';
import {
  NOTIFICATIONS_QUERY_KEY,
  NOTIFICATIONS_UNREAD_KEY,
  SEVERITY_DOT,
  fetchNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type AdminNotification,
} from '@/lib/notifications';

/**
 * Campanella delle notifiche: eventi accaduti (upload e messaggi dei clienti,
 * firme, pagamenti, lead…) scritti da notify() lato API. Il conteggio dei non
 * letti si aggiorna ogni minuto e al ritorno sulla scheda; l'elenco si carica
 * all'apertura. Un clic segna come letta e apre l'elemento.
 * (Le cose ancora da fare — task scaduti, preventivi in attesa — restano nel
 * pulsante "Da fare" accanto.)
 */
export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const navigate = useLocalizedNavigate();
  const queryClient = useQueryClient();

  const { data: unread } = useQuery<{ count: number }>({
    queryKey: NOTIFICATIONS_UNREAD_KEY,
    queryFn: () => apiFetch('/api/notifications/unread-count'),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
  const unreadCount = unread?.count ?? 0;

  const { data, isLoading } = useQuery({
    queryKey: [NOTIFICATIONS_QUERY_KEY, 'bell'],
    queryFn: () => fetchNotifications({ limit: 15 }),
    enabled: open,
  });
  const items = data?.notifications ?? [];

  const invalidate = () => queryClient.invalidateQueries({ queryKey: [NOTIFICATIONS_QUERY_KEY] });
  const readMutation = useMutation({ mutationFn: markNotificationRead, onSuccess: invalidate });
  const readAllMutation = useMutation({ mutationFn: markAllNotificationsRead, onSuccess: invalidate });

  const openItem = (n: AdminNotification) => {
    if (!n.read_at) readMutation.mutate(n.id);
    setOpen(false);
    if (n.action_url) navigate(n.action_url);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 relative"
          aria-label={unreadCount ? `Notifiche, ${unreadCount} da leggere` : 'Notifiche'}
        >
          <Bell className="h-4 w-4" />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 rounded-sm px-1 flex items-center justify-center text-[10px] font-semibold tabular-nums bg-primary text-primary-foreground">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-0 max-h-[70vh] overflow-hidden flex flex-col">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <h3 className="font-display text-sm font-medium">Notifiche</h3>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs"
            disabled={unreadCount === 0 || readAllMutation.isPending}
            onClick={() => readAllMutation.mutate()}
          >
            <CheckCheck className="mr-1 h-3.5 w-3.5" />
            Segna tutte come lette
          </Button>
        </div>
        <div className="flex-1 overflow-auto">
          {isLoading ? (
            <div className="p-6 text-center text-sm text-muted-foreground">Caricamento…</div>
          ) : items.length === 0 ? (
            <div className="p-8 text-center text-sm text-muted-foreground">
              Nessuna notifica. Qui arrivano upload e messaggi dei clienti, firme, pagamenti e nuovi lead.
            </div>
          ) : (
            items.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => openItem(n)}
                className={cn(
                  'flex w-full gap-2.5 border-b border-border/60 px-3 py-2.5 text-left transition-colors last:border-b-0 hover:bg-muted/50',
                  !n.read_at && 'bg-primary/5',
                )}
              >
                <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', SEVERITY_DOT[n.severity] ?? 'bg-muted-foreground')} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className={cn('block truncate text-xs', n.read_at ? 'text-foreground' : 'font-semibold text-foreground')}>
                    {n.title}
                  </span>
                  {n.message && <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{n.message}</span>}
                  <span className="mt-0.5 block text-[10px] text-muted-foreground">
                    {n.event_label ? `${n.event_label} · ` : ''}{n.time_ago}
                  </span>
                </span>
              </button>
            ))
          )}
        </div>
        <div className="border-t px-3 py-2 text-center">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs"
            onClick={() => {
              setOpen(false);
              navigate('/notifiche');
            }}
          >
            Vedi tutte
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
