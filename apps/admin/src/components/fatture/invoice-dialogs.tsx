import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Loader2, Lock, Send } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useEInvoiceSettings } from '@/hooks/use-einvoices';
import { cn } from '@/lib/utils';
import { formatCents, formatDay, romeToday } from '@/lib/money';
import {
  MANUAL_STATES,
  einvoiceApi,
  einvoiceKeys,
  formatInvoiceNumber,
  missingFromError,
  providerErrorsFromError,
  serviceLines,
  type EInvoice,
  type MissingData,
  type ProviderInfo,
} from '@/lib/einvoices';
import { MissingDataNotice, Notice } from './fatture-ui';
import { LinesEditor, TotalsPreview } from './lines-editor';
import { draftsFromLines, parseLineDrafts, useLineDrafts } from './lines';

const customerOf = (inv: EInvoice) => inv.customer_name || inv.customer_snapshot?.name || 'cliente';
const docLabel = (inv: EInvoice) => (inv.document_type === 'TD04' ? 'nota di credito' : 'fattura');
const docTitle = (inv: EInvoice) => (inv.document_type === 'TD04' ? 'Nota di credito' : 'Fattura');

// ─── Emissione ───────────────────────────────

/**
 * Conferma esplicita dell'emissione: data (oggi di default, mai futura),
 * numero che verrà assegnato, e la scelta fra solo emettere o emettere e
 * inviare subito allo SDI.
 */
export function IssueDialog({
  invoice,
  provider,
  onClose,
}: {
  invoice: EInvoice;
  provider: ProviderInfo | undefined;
  onClose: () => void;
}) {
  const settings = useEInvoiceSettings();
  const today = romeToday();
  const [date, setDate] = useState(today);
  const [missing, setMissing] = useState<MissingData | null>(null);
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= today;
  const year = validDate ? Number(date.slice(0, 4)) : Number(today.slice(0, 4));
  const { data: summary } = useQuery({
    queryKey: einvoiceKeys.summary(year),
    queryFn: () => einvoiceApi.summary(year),
  });
  const nextNumber = summary ? formatInvoiceNumber(settings.number_template, summary.next_seq, year) : null;
  const transmits = !!provider?.transmits;

  const mutation = useMutation({
    mutationFn: (send: boolean) => einvoiceApi.issue(invoice.id, { issue_date: date, send }),
    onSuccess: (res, send) => {
      const n = res.invoice.number;
      if (res.send_errors?.length) {
        toast.warning(`${docTitle(invoice)} ${n} emessa, ma il provider ha rifiutato l'invio: vedi gli errori nel dettaglio`);
      } else if (send && transmits) {
        toast.success(`${docTitle(invoice)} ${n} emessa e inviata allo SDI`);
      } else if (transmits) {
        toast.success(`${docTitle(invoice)} ${n} emessa: inviala allo SDI quando vuoi`);
      } else {
        toast.success(`${docTitle(invoice)} ${n} emessa: scarica l'XML e caricalo sul portale Fatture e Corrispettivi`);
      }
      onClose();
    },
    onError: (err: Error) => {
      const m = missingFromError(err);
      setMissing(m);
      const errors = providerErrorsFromError(err);
      if (!m) toast.error(err.message || 'Emissione non riuscita', errors.length ? { description: errors.map((e) => e.description).join('; ') } : undefined);
    },
  });

  return (
    <Dialog open onOpenChange={(o) => !o && !mutation.isPending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Emettere la {docLabel(invoice)}?</DialogTitle>
          <DialogDescription>
            {customerOf(invoice)} · {formatCents(invoice.total_cents)}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <Notice tone="warning" icon={Lock} title="Il numero diventa definitivo">
            <p>
              Dopo l'emissione la {docLabel(invoice)} non si modifica né si elimina più. Un errore si corregge con una nota di credito
              (o, se lo SDI la scarta, correggendola e rinviandola con lo stesso numero).
            </p>
          </Notice>

          {missing && <MissingDataNotice missing={missing} customerId={invoice.customer_id} />}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="issue-date" className="text-xs">Data della fattura</Label>
              <Input id="issue-date" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
              {!validDate && <p className="text-xs text-status-danger-foreground">Serve una data non futura.</p>}
              {validDate && date < today && (
                <p className="text-[11px] text-muted-foreground">Non prima dell'ultima fattura emessa del {year}.</p>
              )}
            </div>
            <div className="space-y-1">
              <p className="text-xs font-medium">Numero</p>
              <p className="flex h-10 items-center font-display text-lg font-medium tabular-nums">{nextNumber ?? '…'}</p>
              <p className="text-[11px] text-muted-foreground">Il prossimo libero del {year}.</p>
            </div>
          </div>

          {!transmits && (
            <p className="text-xs text-muted-foreground">
              Nessun provider collegato: dopo l'emissione scarica l'XML, caricalo sul portale Fatture e Corrispettivi e segna l'esito qui.
            </p>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={mutation.isPending}>Annulla</Button>
          {transmits ? (
            <>
              <Button variant="outline" onClick={() => mutation.mutate(false)} disabled={!validDate || mutation.isPending}>
                {mutation.isPending && mutation.variables === false && <Loader2 className="animate-spin" />}
                Emetti senza inviare
              </Button>
              <Button onClick={() => mutation.mutate(true)} disabled={!validDate || mutation.isPending}>
                {mutation.isPending && mutation.variables === true ? <Loader2 className="animate-spin" /> : <Send />}
                Emetti e invia allo SDI
              </Button>
            </>
          ) : (
            <Button onClick={() => mutation.mutate(false)} disabled={!validDate || mutation.isPending}>
              {mutation.isPending && <Loader2 className="animate-spin" />}
              Emetti la {docLabel(invoice)}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Esito a mano ───────────────────────────────

/** Esito SDI segnato a mano: XML caricato sul portale (o inviato fuori dal gestionale). */
export function ManualStateDialog({ invoice, onClose }: { invoice: EInvoice; onClose: () => void }) {
  const [state, setState] = useState('Consegnato');
  const [identifier, setIdentifier] = useState(invoice.sdi_identifier ?? '');
  const [message, setMessage] = useState('');

  const mutation = useMutation({
    mutationFn: () =>
      einvoiceApi.manualState(invoice.id, {
        state,
        sdi_identifier: identifier.trim() || null,
        message: message.trim() || null,
      }),
    onSuccess: () => {
      toast.success('Esito registrato');
      onClose();
    },
    onError: (err: Error) => toast.error(err.message || 'Esito non registrato'),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Esito dello SDI per la {docLabel(invoice)} {invoice.number}</DialogTitle>
          <DialogDescription>Lo trovi sul portale Fatture e Corrispettivi, nella ricevuta della fattura caricata.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div role="radiogroup" aria-label="Esito" className="grid gap-2">
            {MANUAL_STATES.map((s) => (
              <button
                key={s.value}
                type="button"
                role="radio"
                aria-checked={state === s.value}
                onClick={() => setState(s.value)}
                className={cn(
                  'rounded-sm border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  state === s.value ? 'border-primary bg-primary/10' : 'hover:border-border-strong hover:bg-accent/40',
                )}
              >
                <span className="block text-sm font-medium">{s.label}</span>
                <span className="block text-xs text-muted-foreground">{s.hint}</span>
              </button>
            ))}
          </div>
          <div className="space-y-1">
            <Label htmlFor="manual-sdi" className="text-xs">Identificativo SDI (facoltativo)</Label>
            <Input id="manual-sdi" value={identifier} maxLength={50} onChange={(e) => setIdentifier(e.target.value)} placeholder="Es. 12345678901" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="manual-msg" className="text-xs">{state === 'Scartato' ? 'Motivo dello scarto' : 'Nota (facoltativa)'}</Label>
            <Textarea id="manual-msg" rows={2} value={message} maxLength={1000} onChange={(e) => setMessage(e.target.value)} />
          </div>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>Annulla</Button>
          <Button onClick={() => mutation.mutate()} disabled={mutation.isPending}>
            {mutation.isPending && <Loader2 className="animate-spin" />}
            Registra l'esito
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Nota di credito ───────────────────────────────

/** Nota di credito (TD04) che storna in tutto o in parte una fattura emessa: nasce in bozza. */
export function CreditNoteDialog({
  invoice,
  onClose,
  onCreated,
}: {
  invoice: EInvoice;
  onClose: () => void;
  onCreated: (creditNote: EInvoice) => void;
}) {
  const [partial, setPartial] = useState(false);
  const [reason, setReason] = useState(`Storno della fattura ${invoice.number ?? ''}`.trim());
  const lineState = useLineDrafts(() => draftsFromLines(invoice.line_items));
  const parsed = parseLineDrafts(lineState.lines);
  const fullServices = serviceLines(invoice.line_items).reduce((s, l) => s + l.amount_cents, 0);
  const tooMuch = partial && !parsed.error && parsed.servicesCents > fullServices;

  const mutation = useMutation({
    mutationFn: () =>
      einvoiceApi.creditNote(invoice.id, {
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        ...(partial ? { lines: parsed.lines } : {}),
      }),
    onSuccess: (res) => {
      toast.success('Bozza di nota di credito creata: controllala ed emettila');
      onCreated(res.invoice);
    },
    onError: (err: Error) => toast.error(err.message || 'Nota di credito non creata'),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={cn(partial ? 'sm:max-w-3xl' : 'sm:max-w-lg')}>
        <DialogHeader>
          <DialogTitle>Nota di credito per la fattura {invoice.number}</DialogTitle>
          <DialogDescription>
            Storna la fattura del {formatDay(invoice.issue_date)} ({formatCents(invoice.total_cents)}). Nasce in bozza: la controlli e la emetti
            come una fattura.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div role="radiogroup" aria-label="Quanto stornare" className="grid gap-2 sm:grid-cols-2">
            {[
              { value: false, label: 'Tutta la fattura', hint: 'Stesse righe, stesso totale.' },
              { value: true, label: 'Solo una parte', hint: 'Scegli righe e importi da stornare.' },
            ].map((o) => (
              <button
                key={String(o.value)}
                type="button"
                role="radio"
                aria-checked={partial === o.value}
                onClick={() => setPartial(o.value)}
                className={cn(
                  'rounded-sm border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  partial === o.value ? 'border-primary bg-primary/10' : 'hover:border-border-strong hover:bg-accent/40',
                )}
              >
                <span className="block text-sm font-medium">{o.label}</span>
                <span className="block text-xs text-muted-foreground">{o.hint}</span>
              </button>
            ))}
          </div>

          {partial && (
            <div className="space-y-3">
              <LinesEditor state={lineState} />
              <TotalsPreview servicesCents={parsed.servicesCents} note="Stima: il bollo segue la stessa regola della fattura." />
              {tooMuch && (
                <p className="text-sm text-status-danger-foreground">
                  Lo storno supera i servizi della fattura ({formatCents(fullServices)}).
                </p>
              )}
              {parsed.error && <p className="text-sm text-status-danger-foreground">{parsed.error}</p>}
            </div>
          )}

          <div className="space-y-1">
            <Label htmlFor="cn-reason" className="text-xs">Causale</Label>
            <Input id="cn-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
          </div>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>Annulla</Button>
          <Button onClick={() => mutation.mutate()} disabled={mutation.isPending || (partial && (!!parsed.error || tooMuch))}>
            {mutation.isPending && <Loader2 className="animate-spin" />}
            Crea la bozza
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Copia di cortesia ───────────────────────────────

/** PDF e XML al cliente per email: di default alle sue email amministrative. */
export function CourtesyDialog({ invoice, onClose }: { invoice: EInvoice; onClose: () => void }) {
  const snap = invoice.customer_snapshot;
  const defaults = snap?.billing_emails?.length ? snap.billing_emails : snap?.email ? [snap.email] : [];
  const [to, setTo] = useState('');
  const list = to.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);

  const mutation = useMutation({
    mutationFn: () => einvoiceApi.courtesy(invoice.id, list),
    onSuccess: (res) => {
      toast.success(`Copia di cortesia inviata a ${res.to.join(', ')}`);
      onClose();
    },
    onError: (err: Error) => toast.error(err.message || 'Copia di cortesia non inviata'),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Copia di cortesia della {docLabel(invoice)} {invoice.number}</DialogTitle>
          <DialogDescription>
            PDF e XML in allegato, con un messaggio che spiega dove trovare l'originale
            {invoice.status === 'not_delivered' ? ' (il cassetto fiscale del cliente).' : '.'}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          {invoice.courtesy_sent_at && (
            <p className="text-xs text-muted-foreground">
              Già inviata il {formatDay(invoice.courtesy_sent_at.slice(0, 10))}
              {invoice.courtesy_sent_to?.length ? ` a ${invoice.courtesy_sent_to.join(', ')}` : ''}.
            </p>
          )}
          <Label htmlFor="courtesy-to" className="text-xs">Destinatari</Label>
          <Input
            id="courtesy-to"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            placeholder={defaults.length ? `Vuoto = ${defaults.join(', ')}` : 'email@esempio.it'}
          />
          <p className="text-[11px] text-muted-foreground">
            Separati da virgola. Vuoto: le email amministrative del cliente (o la sua email principale).
          </p>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>Annulla</Button>
          <Button onClick={() => mutation.mutate()} disabled={mutation.isPending || (!list.length && !defaults.length && !invoice.customer_id)}>
            {mutation.isPending ? <Loader2 className="animate-spin" /> : <Send />}
            Invia
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
