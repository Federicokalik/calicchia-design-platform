import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { ListTodo } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { HOME_QUERY_KEY, markHomeSeen, useHome } from '@/lib/home';
import { todoSections, type HomeItem } from '@/lib/home-sections';
import { NOTIFICATIONS_QUERY_KEY } from '@/lib/notifications';
import { plural } from '@/lib/format';

const TONE_TEXT = {
  danger: 'text-status-danger-foreground',
  warning: 'text-status-warning-foreground',
  info: 'text-muted-foreground',
} as const;

/**
 * Menu "Da fare" della topbar: stessa fonte e stessi conteggi della Home
 * (/api/home, stessa chiave di cache). Prima leggeva /api/inbox, con le
 * fatture scadute dalla tabella legacy e un link a /fatturazione.
 */
export function InboxDropdown() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const { data } = useHome();

  const total = data?.counts.todo ?? 0;
  const sections = useMemo(() => (data ? todoSections(data) : []), [data]);

  const openItem = (item: HomeItem) => {
    setOpen(false);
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

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 relative"
          aria-label={total ? `Da fare, ${plural(total, 'elemento', 'elementi')}` : 'Da fare'}
          title="Da fare: task, trattative, crediti, messaggi e consegne in attesa"
        >
          <ListTodo className="h-4 w-4" />
          {total > 0 && (
            <span className={cn(
              // Neutro: l'accento della topbar è riservato alle notifiche non lette.
              'absolute -top-0.5 -right-0.5 min-w-[16px] h-4 rounded-sm px-1 flex items-center justify-center text-[10px] font-semibold tabular-nums',
              'bg-muted text-foreground border border-border'
            )}>
              {total > 99 ? '99+' : total}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-0 max-h-[70vh] overflow-hidden flex flex-col">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <h3 className="font-display text-sm font-medium">Da fare</h3>
          <span className="text-xs text-muted-foreground">{plural(total, 'elemento', 'elementi')}</span>
        </div>
        <div className="flex-1 overflow-auto">
          {sections.length === 0 ? (
            <div className="p-8 text-center text-sm text-muted-foreground">
              Tutto sotto controllo. Nessuna azione richiesta.
            </div>
          ) : (
            sections.map((s) => {
              const Icon = s.icon;
              const hidden = s.count - Math.min(s.items.length, 6);
              return (
                <div key={s.key} className="border-b last:border-b-0">
                  <div className="flex items-center gap-2 px-3 py-1.5 bg-muted/30 text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
                    <Icon className={cn('h-3 w-3', TONE_TEXT[s.tone])} />
                    {s.label}
                    <span className="ml-auto font-normal normal-case tabular-nums">{s.summary ? `${s.summary} · ` : ''}{s.count}</span>
                  </div>
                  {s.items.slice(0, 6).map((it) => (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => openItem(it)}
                      className="w-full text-left px-3 py-2 hover:bg-muted/40 border-b border-border/40 last:border-b-0 transition-colors"
                    >
                      <div className="text-xs font-medium text-foreground truncate">{it.primary}</div>
                      {it.secondary && (
                        <div className="text-[10px] text-muted-foreground truncate mt-0.5">{it.secondary}</div>
                      )}
                    </button>
                  ))}
                  {hidden > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        navigate(s.href ?? '/');
                      }}
                      className="w-full px-3 py-1.5 text-[10px] text-muted-foreground text-center bg-muted/20 hover:text-foreground"
                    >
                      … altri {hidden}
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
