import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Ban, Clock, Loader2, Mail, MessageSquare, RotateCcw, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { apiFetch } from '@/lib/api';
import { addDaysRome, todayRome } from '@/lib/quote-status';
import { formatPlanDate } from '@/lib/payment-plan';
import { formatDateTime } from '@/lib/format';

/** Il preventivo su cui agisce un dialogo: quanto basta per testi e canali. */
export interface QuoteDialogTarget {
  id: string;
  title: string;
  hasEmail: boolean;
  hasPhone: boolean;
}

/** Dopo ogni azione: elenco, dettaglio ed editor ripartono dai dati del server. */
function useInvalidateQuote() {
  const queryClient = useQueryClient();
  return (id: string) => {
    queryClient.invalidateQueries({ queryKey: ['quotes-v2'] });
    queryClient.invalidateQueries({ queryKey: ['quote-v2', id] });
    queryClient.invalidateQueries({ queryKey: ['quote-v2-edit', id] });
  };
}

function sentToast(res: { sent_via?: string[]; failed?: Record<string, string> }, prefix = 'Preventivo inviato') {
  const via = (res.sent_via ?? []).map((c) => (c === 'whatsapp' ? 'WhatsApp' : 'email')).join(' + ');
  const failures = res.failed ? Object.values(res.failed).join(' · ') : '';
  if (failures) toast.warning(`${prefix} via ${via}, ma: ${failures}`, { duration: 8000 });
  else toast.success(`${prefix} via ${via}`);
}

// ─── Invio ───────────────────────────────

/** Invio immediato (email, WhatsApp o entrambi) oppure programmato. */
export function SendQuoteDialog({ target, onClose }: { target: QuoteDialogTarget | null; onClose: () => void }) {
  const invalidate = useInvalidateQuote();
  const [scheduleDate, setScheduleDate] = useState('');
  const [scheduleChannels, setScheduleChannels] = useState('email');

  const sendMutation = useMutation({
    mutationFn: ({ id, channels }: { id: string; channels: string[] }) =>
      apiFetch(`/api/quotes-v2/${id}/send`, { method: 'POST', body: JSON.stringify({ channels }) }),
    onSuccess: (res: any, { id }) => {
      invalidate(id);
      onClose();
      sentToast(res);
    },
    onError: (err: Error) => toast.error(err?.message || 'Invio fallito su tutti i canali', { duration: 8000 }),
  });

  const scheduleMutation = useMutation({
    mutationFn: ({ id }: { id: string }) =>
      apiFetch(`/api/quotes-v2/${id}/schedule-send`, {
        method: 'POST',
        body: JSON.stringify({
          send_at: new Date(scheduleDate).toISOString(),
          channels: scheduleChannels === 'both' ? ['email', 'whatsapp'] : [scheduleChannels],
        }),
      }),
    onSuccess: (res: any, { id }) => {
      invalidate(id);
      onClose();
      setScheduleDate('');
      toast.success(`Invio programmato per il ${formatDateTime(res.scheduled_send_at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`);
    },
    onError: (err: Error) => toast.error(err?.message || 'Programmazione fallita'),
  });

  if (!target) return null;
  const busy = sendMutation.isPending || scheduleMutation.isPending;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Invia preventivo</DialogTitle>
          <DialogDescription>Invia "{target.title}" al cliente. Scegli il canale:</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Button
            variant="outline"
            disabled={!target.hasEmail || busy}
            onClick={() => sendMutation.mutate({ id: target.id, channels: ['email'] })}
          >
            <Mail className="h-4 w-4 mr-2" /> Invia via email
          </Button>
          <Button
            variant="outline"
            disabled={!target.hasPhone || busy}
            onClick={() => sendMutation.mutate({ id: target.id, channels: ['whatsapp'] })}
          >
            <MessageSquare className="h-4 w-4 mr-2" /> Invia via WhatsApp
          </Button>
          <Button
            disabled={!target.hasEmail || !target.hasPhone || busy}
            onClick={() => sendMutation.mutate({ id: target.id, channels: ['email', 'whatsapp'] })}
          >
            {sendMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Send className="h-4 w-4 mr-2" />}
            Invia entrambi
          </Button>
          {!target.hasEmail && !target.hasPhone && (
            <p className="text-xs text-muted-foreground">Il cliente non ha email né telefono in anagrafica.</p>
          )}
        </div>

        <div className="mt-2 border-t pt-4 space-y-2">
          <p className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
            <Clock className="h-3.5 w-3.5" /> …oppure programma l'invio
          </p>
          <div className="flex gap-2">
            <input
              type="datetime-local"
              aria-label="Data e ora dell'invio"
              className="flex-1 h-9 min-w-0 rounded-md border bg-background px-2 text-sm"
              value={scheduleDate}
              min={new Date(Date.now() + 5 * 60 * 1000).toISOString().slice(0, 16)}
              onChange={(e) => setScheduleDate(e.target.value)}
            />
            <Select value={scheduleChannels} onValueChange={setScheduleChannels}>
              <SelectTrigger className="w-[130px] h-9 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="email" disabled={!target.hasEmail}>Email</SelectItem>
                <SelectItem value="whatsapp" disabled={!target.hasPhone}>WhatsApp</SelectItem>
                <SelectItem value="both" disabled={!target.hasEmail || !target.hasPhone}>Entrambi</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button
            variant="outline"
            className="w-full"
            disabled={!scheduleDate || new Date(scheduleDate).getTime() <= Date.now() || busy}
            onClick={() => scheduleMutation.mutate({ id: target.id })}
          >
            <Clock className="h-4 w-4 mr-2" />
            {scheduleMutation.isPending ? 'Programmazione…' : 'Programma invio'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── Riattivazione ───────────────────────────────

/**
 * Preventivo scaduto di nuovo firmabile: nuova validità (default +30 giorni)
 * e, se si vuole, reinvio immediato dello stesso link di firma.
 */
export function ReactivateQuoteDialog({ target, onClose }: { target: QuoteDialogTarget | null; onClose: () => void }) {
  if (!target) return null;
  return <ReactivateQuoteForm key={target.id} target={target} onClose={onClose} />;
}

function ReactivateQuoteForm({ target, onClose }: { target: QuoteDialogTarget; onClose: () => void }) {
  const invalidate = useInvalidateQuote();
  const minDate = addDaysRome(1);
  const [validUntil, setValidUntil] = useState(() => addDaysRome(30));
  const [sendEmail, setSendEmail] = useState(target.hasEmail);
  const [sendWhatsapp, setSendWhatsapp] = useState(false);

  const channels = [...(sendEmail && target.hasEmail ? ['email'] : []), ...(sendWhatsapp && target.hasPhone ? ['whatsapp'] : [])];
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(validUntil) && validUntil > todayRome();

  const mutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/quotes-v2/${target.id}/reactivate`, {
        method: 'POST',
        body: JSON.stringify({ valid_until: validUntil, ...(channels.length ? { channels } : {}) }),
      }),
    onSuccess: (res: any) => {
      invalidate(target.id);
      onClose();
      const until = formatPlanDate(validUntil);
      if (!res?.send) {
        toast.success(`Preventivo riattivato, valido fino al ${until}`);
      } else if (res.send.ok) {
        sentToast(res.send, `Riattivato fino al ${until} e reinviato`);
      } else {
        toast.warning(`Riattivato fino al ${until}, ma l'invio non è partito: ${res.send.error || 'errore'}`, { duration: 8000 });
      }
    },
    onError: (err: Error) => toast.error(err?.message || 'Riattivazione non riuscita'),
  });

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !mutation.isPending) onClose(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Riattiva preventivo</DialogTitle>
          <DialogDescription>
            "{target.title}" torna firmabile con lo stesso link fino alla nuova data.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="reactivate-valid-until">Valido fino al</Label>
            <Input
              id="reactivate-valid-until"
              type="date"
              min={minDate}
              value={validUntil}
              onChange={(e) => setValidUntil(e.target.value)}
            />
            {!dateOk && <p className="text-xs text-destructive">Scegli una data futura.</p>}
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium">Reinvia subito al cliente</p>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={sendEmail && target.hasEmail} disabled={!target.hasEmail} onCheckedChange={(v) => setSendEmail(v === true)} />
              <Mail className="h-3.5 w-3.5 text-muted-foreground" /> Email
              {!target.hasEmail && <span className="text-xs text-muted-foreground">(manca in anagrafica)</span>}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={sendWhatsapp && target.hasPhone} disabled={!target.hasPhone} onCheckedChange={(v) => setSendWhatsapp(v === true)} />
              <MessageSquare className="h-3.5 w-3.5 text-muted-foreground" /> WhatsApp
              {!target.hasPhone && <span className="text-xs text-muted-foreground">(manca in anagrafica)</span>}
            </label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={mutation.isPending}>Annulla</Button>
          <Button onClick={() => mutation.mutate()} disabled={!dateOk || mutation.isPending}>
            {mutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <RotateCcw className="h-4 w-4 mr-2" />}
            {channels.length ? 'Riattiva e invia' : 'Riattiva'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Annullamento ───────────────────────────────

/** Ritira un preventivo non firmato: il link di firma smette di funzionare. */
export function CancelQuoteDialog({ target, onClose }: { target: Pick<QuoteDialogTarget, 'id' | 'title'> | null; onClose: () => void }) {
  if (!target) return null;
  return <CancelQuoteForm key={target.id} target={target} onClose={onClose} />;
}

function CancelQuoteForm({ target, onClose }: { target: Pick<QuoteDialogTarget, 'id' | 'title'>; onClose: () => void }) {
  const invalidate = useInvalidateQuote();
  const [reason, setReason] = useState('');

  const mutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/quotes-v2/${target.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: reason.trim() || undefined }),
      }),
    onSuccess: () => {
      invalidate(target.id);
      onClose();
      toast.success('Preventivo annullato');
    },
    onError: (err: Error) => toast.error(err?.message || 'Annullamento non riuscito'),
  });

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !mutation.isPending) onClose(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Annullare il preventivo?</DialogTitle>
          <DialogDescription>
            "{target.title}" non si potrà più firmare né inviare: il link del cliente smette di funzionare.
            Il preventivo resta in elenco come annullato.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="cancel-reason">Motivo (facoltativo, solo per te)</Label>
          <Textarea
            id="cancel-reason"
            rows={2}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Es. il cliente ha scelto un altro fornitore"
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={mutation.isPending}>Indietro</Button>
          <Button variant="destructive" onClick={() => mutation.mutate()} disabled={mutation.isPending}>
            {mutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Ban className="h-4 w-4 mr-2" />}
            Annulla preventivo
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
