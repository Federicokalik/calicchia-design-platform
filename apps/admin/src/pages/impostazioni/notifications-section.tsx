import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { LoadingState } from '@/components/shared/loading-state';
import { apiFetch } from '@/lib/api';
import { NOTIFICATION_GROUPS, type NotificationGroup } from '@/lib/notifications';

interface EventPreference {
  key: string;
  label: string;
  group: NotificationGroup;
  default: { telegram: boolean; email: boolean };
  telegram: boolean;
  email: boolean;
}

interface PreferencesResponse {
  events: EventPreference[];
  email_enabled: boolean;
}

const QUERY_KEY = ['notification-preferences'];

/**
 * Canali per evento: la campanella riceve sempre tutto; qui si sceglie cosa
 * arriva anche su Telegram e via email. Salvataggio immediato a ogni
 * interruttore (PUT /api/notifications/preferences).
 */
export function NotificationsSection() {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery<PreferencesResponse>({
    queryKey: QUERY_KEY,
    queryFn: () => apiFetch('/api/notifications/preferences'),
  });

  const save = useMutation({
    mutationFn: (body: { events?: Record<string, { telegram: boolean; email: boolean }>; email_enabled?: boolean }) =>
      apiFetch('/api/notifications/preferences', { method: 'PUT', body: JSON.stringify(body) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
    onError: (err: Error) => toast.error(err.message || 'Preferenze non salvate'),
  });

  const grouped = useMemo(() => {
    const events = data?.events ?? [];
    return NOTIFICATION_GROUPS.filter((g) => g.value !== 'all')
      .map((g) => ({ ...g, events: events.filter((e) => e.group === g.value) }))
      .filter((g) => g.events.length > 0);
  }, [data]);

  if (isLoading || !data) return <LoadingState />;

  const setChannel = (e: EventPreference, channel: 'telegram' | 'email', value: boolean) =>
    save.mutate({ events: { [e.key]: { telegram: channel === 'telegram' ? value : e.telegram, email: channel === 'email' ? value : e.email } } });

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-lg font-medium">Notifiche</h2>
        <p className="text-sm text-muted-foreground">
          Ogni evento arriva sempre nella campanella. Qui scegli quali ricevere anche su Telegram e via email.
          Se Telegram è previsto ma non funziona, l’avviso arriva comunque via email.
        </p>
      </div>

      <div className="flex items-center gap-3 rounded-md border bg-card px-4 py-3">
        <Switch
          id="notif-email-enabled"
          checked={data.email_enabled}
          onCheckedChange={(v) => save.mutate({ email_enabled: v })}
        />
        <Label htmlFor="notif-email-enabled" className="text-sm">
          Email di notifica attive
          <span className="block text-xs font-normal text-muted-foreground">Spegnendo, nessuna notifica parte via email (nemmeno come ripiego).</span>
        </Label>
      </div>

      {grouped.map((g) => (
        <div key={g.value} className="rounded-md border bg-card">
          <div className="grid grid-cols-[1fr_90px_90px] items-center border-b px-4 py-2 text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
            <span>{g.label}</span>
            <span className="text-center">Telegram</span>
            <span className="text-center">Email</span>
          </div>
          {g.events.map((e) => (
            <div key={e.key} className="grid grid-cols-[1fr_90px_90px] items-center border-b px-4 py-2.5 last:border-b-0">
              <span className="text-sm">{e.label}</span>
              <span className="flex justify-center">
                <Switch
                  checked={e.telegram}
                  aria-label={`${e.label}: Telegram`}
                  disabled={save.isPending}
                  onCheckedChange={(v) => setChannel(e, 'telegram', v)}
                />
              </span>
              <span className="flex justify-center">
                <Switch
                  checked={e.email}
                  aria-label={`${e.label}: email`}
                  disabled={save.isPending || !data.email_enabled}
                  onCheckedChange={(v) => setChannel(e, 'email', v)}
                />
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
