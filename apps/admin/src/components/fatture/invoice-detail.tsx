import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  CheckCircle2, CircleDot, FileCode2, FileDown, FileMinus, Loader2, Mail, Pencil, RefreshCw, Send, Trash2, Wrench, XCircle,
  type LucideIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { LoadingState } from '@/components/shared/loading-state';
import { MethodBadge } from '@/components/money/money-ui';
import { useConfirm } from '@/hooks/use-confirm';
import { cn } from '@/lib/utils';
import { formatCents, formatDay } from '@/lib/money';
import {
  DOCUMENT_TYPE_LABELS,
  INVOICE_TIMING_OPTIONS,
  SDI_STATE_LABELS,
  STATUS_INFO,
  daysSince,
  downloadWithToast,
  einvoiceApi,
  einvoiceKeys,
  formatDateTime,
  formatQuantity,
  paymentMethodLabel,
  providerErrorsFromError,
  sdiStateTone,
  serviceLines,
  type EInvoice,
  type EInvoiceDetail,
  type ProviderInfo,
  type SdiHistoryEntry,
} from '@/lib/einvoices';
import { invoiceActions, type InvoiceAction } from './actions';
import { LinkInvoiceCustomer } from './link-customers';
import { DocTypeBadge, InfoField, InvoiceStatusBadge, Notice, SdiErrorList } from './fatture-ui';
import { InvoiceEditorDialog } from './invoice-editor';
import { CourtesyDialog, CreditNoteDialog, IssueDialog, ManualStateDialog } from './invoice-dialogs';

const ACTION_ICONS: Record<InvoiceAction, LucideIcon> = {
  issue: CheckCircle2,
  edit: Pencil,
  delete: Trash2,
  send: Send,
  sync: RefreshCw,
  manual: CircleDot,
  correct: Wrench,
  'credit-note': FileMinus,
  courtesy: Mail,
};

type DialogKind = 'edit' | 'correct' | 'issue' | 'manual' | 'credit-note' | 'courtesy';

function invoiceTitle(inv: EInvoice): string {
  const doc = DOCUMENT_TYPE_LABELS[inv.document_type];
  if (inv.status === 'draft') return inv.document_type === 'TD04' ? 'Bozza di nota di credito' : 'Bozza di fattura';
  return `${doc} ${inv.number ?? ''}`.trim();
}

/**
 * Dettaglio di una fattura (drawer aperto da `?id=`): righe e totali,
 * cliente, incassi collegati, storico SDI, errori di scarto e le azioni
 * dello stato in cui si trova.
 */
export function InvoiceDetailSheet({
  id,
  provider,
  initialAction,
  onActionConsumed,
  onOpenInvoice,
  onClose,
}: {
  id: string;
  provider: ProviderInfo | undefined;
  initialAction?: InvoiceAction | null;
  onActionConsumed?: () => void;
  onOpenInvoice: (id: string) => void;
  onClose: () => void;
}) {
  const confirm = useConfirm();
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const { data, isLoading, isError, error } = useQuery<EInvoiceDetail>({
    queryKey: einvoiceKeys.detail(id),
    queryFn: () => einvoiceApi.get(id),
  });
  const inv = data?.invoice;

  const sendMutation = useMutation({
    mutationFn: () => einvoiceApi.send(id),
    onSuccess: (res) => {
      if (res.send_errors?.length) toast.warning('Il provider ha rifiutato l\'invio: vedi gli errori');
      else toast.success(`${DOCUMENT_TYPE_LABELS[res.invoice.document_type]} ${res.invoice.number} inviata allo SDI`);
    },
    onError: (err: Error) => {
      const errors = providerErrorsFromError(err);
      toast.error(err.message || 'Invio non riuscito', errors.length ? { description: errors.map((e) => e.description).join('; ') } : undefined);
    },
  });
  const syncMutation = useMutation({
    mutationFn: () => einvoiceApi.sync(id),
    onSuccess: (res) => {
      const i = res.invoice;
      toast.success(i.status === 'sent' ? 'Ancora nessun esito dallo SDI' : `Esito: ${i.sdi_state_label ?? STATUS_INFO[i.status].label}`);
    },
    onError: (err: Error) => toast.error(err.message || 'Esito non aggiornato'),
  });
  const deleteMutation = useMutation({
    mutationFn: () => einvoiceApi.remove(id),
    onSuccess: () => {
      toast.success('Bozza eliminata');
      onClose();
    },
    onError: (err: Error) => toast.error(err.message || 'Bozza non eliminata'),
  });
  const pdfMutation = useMutation({
    mutationFn: () => einvoiceApi.regeneratePdf(id),
    onSuccess: () => toast.success('PDF rigenerato'),
    onError: (err: Error) => toast.error(err.message || 'PDF non generato'),
  });

  const run = async (action: InvoiceAction, target: EInvoice) => {
    switch (action) {
      case 'send': {
        const resend = target.status === 'rejected';
        const ok = await confirm({
          title: resend ? `Rinviare la fattura ${target.number} allo SDI?` : `Inviare la ${target.document_type === 'TD04' ? 'nota di credito' : 'fattura'} ${target.number} allo SDI?`,
          description: resend
            ? 'Parte un file nuovo con lo stesso numero e la stessa data, con le correzioni salvate.'
            : 'Lo SDI la consegna al cliente: l\'esito arriva qui da solo.',
          confirmText: resend ? 'Rinvia' : 'Invia',
          variant: 'default',
        });
        if (ok) sendMutation.mutate();
        return;
      }
      case 'sync':
        syncMutation.mutate();
        return;
      case 'delete':
        if (await confirm({ title: 'Eliminare la bozza?', description: 'Gli incassi collegati tornano "da fatturare".', confirmText: 'Elimina' })) {
          deleteMutation.mutate();
        }
        return;
      default:
        setDialog(action);
    }
  };

  // Azione chiesta dall'elenco (?azione=…): parte una volta sola, quando la
  // fattura è caricata (il ref evita il doppio giro degli effetti in StrictMode).
  const consumed = useRef<InvoiceAction | null>(null);
  useEffect(() => {
    // Serve anche il provider: decide se "invia" o "segna esito".
    if (!initialAction || !inv || !provider || consumed.current === initialAction) return;
    consumed.current = initialAction;
    const allowed = invoiceActions(inv, provider).some((a) => a.key === initialAction);
    onActionConsumed?.();
    if (allowed) void run(initialAction, inv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialAction, inv, provider]);

  const actions = inv ? invoiceActions(inv, provider) : [];
  const busy = sendMutation.isPending || syncMutation.isPending || deleteMutation.isPending;

  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent className="flex w-full flex-col gap-5 overflow-y-auto sm:max-w-2xl">
        {isLoading || !inv ? (
          <>
            <SheetHeader>
              <SheetTitle>Fattura</SheetTitle>
              <SheetDescription>{isError ? (error as Error)?.message || 'Fattura non trovata' : 'Carico…'}</SheetDescription>
            </SheetHeader>
            {!isError && <LoadingState />}
          </>
        ) : (
          <>
            <SheetHeader className="pr-8">
              <div className="flex flex-wrap items-center gap-2">
                <InvoiceStatusBadge invoice={inv} />
                <DocTypeBadge type={inv.document_type} />
              </div>
              <SheetTitle>{invoiceTitle(inv)}</SheetTitle>
              <SheetDescription>
                {inv.customer_name || inv.customer_snapshot?.name || 'Senza cliente'}
                {inv.issue_date ? ` · ${formatDay(inv.issue_date, { day: 'numeric', month: 'long', year: 'numeric' })}` : ''}
                {' · '}
                <span className="font-medium text-foreground">{formatCents(inv.total_cents)}</span>
              </SheetDescription>
            </SheetHeader>

            <StatusNotices inv={inv} provider={provider} onAction={(a) => run(a, inv)} />

            {/* Azioni */}
            <div className="flex flex-wrap gap-2">
              {actions.map((a) => {
                const Icon = ACTION_ICONS[a.key];
                const pending = (a.key === 'send' && sendMutation.isPending) || (a.key === 'sync' && syncMutation.isPending) || (a.key === 'delete' && deleteMutation.isPending);
                return (
                  <Button
                    key={a.key}
                    size="sm"
                    variant={a.tone === 'primary' ? 'default' : 'outline'}
                    className={cn(a.tone === 'danger' && 'text-status-danger-foreground')}
                    disabled={busy}
                    onClick={() => run(a.key, inv)}
                  >
                    {pending ? <Loader2 className="animate-spin" /> : <Icon />}
                    {a.label}
                  </Button>
                );
              })}
              {inv.status !== 'draft' && (
                <>
                  {inv.format !== 'paper' && (
                    <Button size="sm" variant="outline" onClick={() => downloadWithToast(inv.id, 'xml')}>
                      <FileCode2 /> XML
                    </Button>
                  )}
                  <Button size="sm" variant="outline" onClick={() => downloadWithToast(inv.id, 'pdf')}>
                    <FileDown /> PDF
                  </Button>
                </>
              )}
            </div>

            <Lines inv={inv} />
            <CustomerBlock inv={inv} detail={data!} />
            <PaymentBlock inv={inv} />
            <LinkedPayments detail={data!} />
            <LinkedDocuments detail={data!} onOpen={onOpenInvoice} />
            <SdiHistory inv={inv} />

            {inv.status !== 'draft' && (
              <section className="space-y-2">
                <h3 className="text-sm font-medium">File</h3>
                <dl className="grid grid-cols-1 gap-3 rounded-sm border p-3 sm:grid-cols-2">
                  {inv.format === 'paper' ? (
                    <InfoField label="Formato" className="sm:col-span-2">Fattura cartacea: PDF originale importato, nessun invio allo SDI</InfoField>
                  ) : (
                    <>
                      <InfoField label="File XML"><span className="font-mono text-xs">{inv.xml_filename ?? '—'}</span></InfoField>
                      <InfoField label="Identificativo SDI"><span className="font-mono text-xs">{inv.sdi_identifier ?? '—'}</span></InfoField>
                    </>
                  )}
                  <InfoField label="Emessa il">{formatDateTime(inv.issued_at)}</InfoField>
                  <InfoField label="Inviata il">{formatDateTime(inv.sent_at)}</InfoField>
                  {inv.courtesy_sent_at && (
                    <InfoField label="Copia di cortesia" className="sm:col-span-2">
                      {formatDateTime(inv.courtesy_sent_at)}
                      {inv.courtesy_sent_to?.length ? ` a ${inv.courtesy_sent_to.join(', ')}` : ''}
                    </InfoField>
                  )}
                </dl>
                {inv.format !== 'paper' && (
                  <Button size="sm" variant="ghost" onClick={() => pdfMutation.mutate()} disabled={pdfMutation.isPending}>
                    {pdfMutation.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />} Rigenera il PDF di cortesia
                  </Button>
                )}
              </section>
            )}

            <p className="text-[11px] text-muted-foreground">
              Creata il {formatDateTime(inv.created_at)}
              {inv.imported_from ? ` · importata da ${inv.imported_from}` : ''}
            </p>
          </>
        )}

        {inv && dialog === 'edit' && (
          <InvoiceEditorDialog
            mode="edit"
            invoice={inv}
            linkedPaymentsCents={data?.payments.reduce((s, p) => s + p.amount_cents, 0) || null}
            onClose={() => setDialog(null)}
          />
        )}
        {inv && dialog === 'correct' && <InvoiceEditorDialog mode="correct" invoice={inv} onClose={() => setDialog(null)} />}
        {inv && dialog === 'issue' && <IssueDialog invoice={inv} provider={provider} onClose={() => setDialog(null)} />}
        {inv && dialog === 'manual' && <ManualStateDialog invoice={inv} onClose={() => setDialog(null)} />}
        {inv && dialog === 'courtesy' && <CourtesyDialog invoice={inv} onClose={() => setDialog(null)} />}
        {inv && dialog === 'credit-note' && (
          <CreditNoteDialog
            invoice={inv}
            onClose={() => setDialog(null)}
            onCreated={(cn) => {
              setDialog(null);
              onOpenInvoice(cn.id);
            }}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

// ─── Blocchi del dettaglio ───────────────────────────────

function StatusNotices({ inv, provider, onAction }: { inv: EInvoice; provider: ProviderInfo | undefined; onAction: (a: InvoiceAction) => void }) {
  const info = STATUS_INFO[inv.status];
  if (inv.status === 'rejected') {
    const days = daysSince(inv.sdi_state_at);
    return (
      <Notice tone="danger" icon={XCircle} title={`Scartata dallo SDI${inv.sdi_state_at ? ` il ${formatDateTime(inv.sdi_state_at)}` : ''}`}>
        {inv.sdi_errors.length > 0 ? (
          <SdiErrorList errors={inv.sdi_errors} className="pt-1" />
        ) : (
          inv.sdi_message && <p>{inv.sdi_message}</p>
        )}
        <p className="pt-1">
          Correggi quello che serve e rinviala: stesso numero e stessa data, con un file nuovo. Va rinviata entro 5 giorni dallo scarto
          {days === null || days > 5 ? '.' : days === 0 ? ' (lo scarto è di oggi).' : days === 1 ? ' (ne è passato 1).' : ` (ne sono passati ${days}).`}
          {days !== null && days > 5 && ' Sono passati più di 5 giorni: senti il commercialista su come procedere.'}
        </p>
      </Notice>
    );
  }
  if (inv.status === 'issued' && inv.sdi_errors?.length > 0) {
    return (
      <Notice tone="danger" title="Il provider ha rifiutato l'invio">
        {inv.sdi_message && <p>{inv.sdi_message}</p>}
        <SdiErrorList errors={inv.sdi_errors} className="pt-1" />
        <p className="pt-1">La fattura è emessa ma non è partita. Sistema i dati indicati (profilo o cliente) e riprova l'invio.</p>
      </Notice>
    );
  }
  if (inv.status === 'not_delivered' && !inv.courtesy_sent_at) {
    return (
      <Notice
        tone="warning"
        title="Nel cassetto fiscale del cliente"
        actions={<Button size="sm" variant="outline" onClick={() => onAction('courtesy')}><Mail /> Manda la copia di cortesia</Button>}
      >
        <p>Lo SDI non è riuscito a recapitarla, ma la fattura è emessa e valida. Il cliente la trova nella sua area dell'Agenzia delle Entrate.</p>
      </Notice>
    );
  }
  if (inv.status === 'issued' && !provider?.transmits) {
    return (
      <Notice tone="info" title="Da caricare sul portale">
        <p>Scarica l'XML, caricalo su Fatture e Corrispettivi e poi segna qui l'esito che ti dà il portale.</p>
      </Notice>
    );
  }
  return (
    <p className="text-sm text-muted-foreground">
      {inv.sdi_state && inv.status !== 'imported' ? inv.sdi_state_label ?? info.hint : info.hint}
      {inv.status === 'sent' && inv.sent_at ? ` Inviata il ${formatDateTime(inv.sent_at)}.` : ''}
    </p>
  );
}

function Lines({ inv }: { inv: EInvoice }) {
  const services = serviceLines(inv.line_items);
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-medium">Righe</h3>
      <div className="overflow-hidden rounded-sm border">
        <table className="w-full text-sm">
          <thead className="bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 text-left font-normal">Descrizione</th>
              <th className="hidden px-3 py-2 text-right font-normal sm:table-cell">Q.tà</th>
              <th className="hidden px-3 py-2 text-right font-normal sm:table-cell">Prezzo</th>
              <th className="px-3 py-2 text-right font-normal">Importo</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {services.map((l, i) => (
              <tr key={i}>
                <td className="px-3 py-2 align-top">
                  <span className="whitespace-pre-line">{l.description}</span>
                  <span className="block text-xs text-muted-foreground sm:hidden">
                    {formatQuantity(l.quantity)} × {formatCents(l.unit_price_cents)}
                  </span>
                </td>
                <td className="hidden px-3 py-2 text-right align-top tabular-nums sm:table-cell">{formatQuantity(l.quantity)}</td>
                <td className="hidden px-3 py-2 text-right align-top tabular-nums sm:table-cell">{formatCents(l.unit_price_cents)}</td>
                <td className="px-3 py-2 text-right align-top tabular-nums">{formatCents(l.amount_cents)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t bg-muted/20">
            <tr>
              <td colSpan={3} className="px-3 py-1.5 text-right text-muted-foreground">Servizi</td>
              <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(inv.subtotal_cents)}</td>
            </tr>
            <tr>
              <td colSpan={3} className="px-3 py-1.5 text-right text-muted-foreground">Rivalsa imposta di bollo</td>
              <td className="px-3 py-1.5 text-right tabular-nums">{inv.stamp_duty_cents ? formatCents(inv.stamp_duty_cents) : '—'}</td>
            </tr>
            <tr className="font-medium">
              <td colSpan={3} className="px-3 py-2 text-right">Totale</td>
              <td className="px-3 py-2 text-right tabular-nums">{formatCents(inv.total_cents)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      {inv.stamp_duty_cents > 0 && (
        <p className="text-[11px] text-muted-foreground">Il bollo da 2 € è assolto in modo virtuale e addebitato al cliente (servizi sopra 77,47 €).</p>
      )}
    </section>
  );
}

function CustomerBlock({ inv, detail }: { inv: EInvoice; detail: EInvoiceDetail }) {
  const snap = inv.customer_snapshot;
  const name = detail.customer?.name || inv.customer_name || snap?.name || 'Senza cliente';
  const timing = INVOICE_TIMING_OPTIONS.find((o) => o.value === detail.customer?.invoice_timing);
  const addr = snap?.address;
  const address = addr ? [addr.street, [addr.postal_code, addr.city, addr.province ? `(${addr.province})` : null].filter(Boolean).join(' ')].filter(Boolean).join(', ') : null;
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-medium">Cliente</h3>
      <dl className="grid grid-cols-1 gap-3 rounded-sm border p-3 sm:grid-cols-2">
        <InfoField label="Nome">
          {inv.customer_id ? (
            <Link to={`/clienti/${inv.customer_id}`} className="underline decoration-border-strong underline-offset-2 hover:decoration-primary">
              {name}
            </Link>
          ) : name}
        </InfoField>
        {!inv.customer_id && inv.status !== 'draft' && <LinkInvoiceCustomer invoiceId={inv.id} />}
        {timing && <InfoField label="Fatturazione">{timing.label}</InfoField>}
        {snap ? (
          <>
            {snap.vat_number && <InfoField label="Partita IVA"><span className="tabular-nums">{snap.vat_number}</span></InfoField>}
            {snap.fiscal_code && <InfoField label="Codice fiscale"><span className="tabular-nums">{snap.fiscal_code}</span></InfoField>}
            <InfoField label="Recapito SDI">
              {snap.sdi_code && snap.sdi_code !== '0000000' ? `Codice ${snap.sdi_code}` : snap.pec_email ? `PEC ${snap.pec_email}` : 'Cassetto fiscale (codice 0000000)'}
            </InfoField>
            {address && <InfoField label="Indirizzo" className="sm:col-span-2">{address}</InfoField>}
          </>
        ) : (
          <p className="text-xs text-muted-foreground sm:col-span-2">
            I dati fiscali del cliente si fissano sulla fattura al momento dell'emissione.
          </p>
        )}
      </dl>
    </section>
  );
}

function PaymentBlock({ inv }: { inv: EInvoice }) {
  if (inv.document_type === 'TD04' && !inv.causale && !inv.notes) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-medium">{inv.document_type === 'TD04' ? 'Causale' : 'Pagamento e causale'}</h3>
      <dl className="grid grid-cols-1 gap-3 rounded-sm border p-3 sm:grid-cols-2">
        {inv.document_type === 'TD01' && (
          <>
            <InfoField label="Modalità">{paymentMethodLabel(inv.payment_method)}{inv.payment_method ? <span className="text-muted-foreground"> ({inv.payment_method})</span> : null}</InfoField>
            <InfoField label="Scadenza">{inv.payment_details?.due_date ? formatDay(inv.payment_details.due_date) : '—'}</InfoField>
          </>
        )}
        <InfoField label="Causale" className="sm:col-span-2">{inv.causale || '—'}</InfoField>
        {inv.notes && <InfoField label="Note (solo sul PDF)" className="sm:col-span-2"><span className="whitespace-pre-line">{inv.notes}</span></InfoField>}
      </dl>
    </section>
  );
}

function LinkedPayments({ detail }: { detail: EInvoiceDetail }) {
  if (detail.invoice.document_type === 'TD04') return null;
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-medium">Incassi documentati</h3>
      {detail.payments.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nessun incasso collegato.</p>
      ) : (
        <ul className="divide-y rounded-sm border">
          {detail.payments.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{p.description || 'Incasso'}</p>
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  {formatDay(p.received_on)} <MethodBadge method={p.method} />
                  {p.amount_cents !== p.payment_cents && <span>su {formatCents(p.payment_cents)}</span>}
                </div>
              </div>
              <span className="text-sm font-medium tabular-nums">{formatCents(p.amount_cents)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function LinkedDocuments({ detail, onOpen }: { detail: EInvoiceDetail; onOpen: (id: string) => void }) {
  const { related_invoice: related, credit_notes: notes } = detail;
  if (!related && notes.length === 0) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-medium">{related ? 'Fattura stornata' : 'Note di credito'}</h3>
      <ul className="divide-y rounded-sm border">
        {related && (
          <li>
            <button type="button" onClick={() => onOpen(related.id)} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-accent/40">
              <span className="flex-1 text-sm">Fattura {related.number} del {formatDay(related.issue_date)}</span>
              <span className="text-sm tabular-nums">{formatCents(related.total_cents)}</span>
            </button>
          </li>
        )}
        {notes.map((n) => (
          <li key={n.id}>
            <button type="button" onClick={() => onOpen(n.id)} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-accent/40">
              <span className="flex-1 text-sm">
                {n.number ? `Nota di credito ${n.number} del ${formatDay(n.issue_date)}` : 'Nota di credito in bozza'}
              </span>
              <InvoiceStatusBadge invoice={{ status: n.status, courtesy_sent_at: null }} />
              <span className="text-sm tabular-nums">{formatCents(n.total_cents)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const TONE_DOT: Record<ReturnType<typeof sdiStateTone>, string> = {
  success: 'bg-status-success',
  danger: 'bg-status-danger',
  warning: 'bg-status-warning',
  neutral: 'bg-border-strong',
};

function SdiHistory({ inv }: { inv: EInvoice }) {
  const history = [...(inv.sdi_history ?? [])].sort((a, b) => b.at.localeCompare(a.at));
  if (inv.status === 'draft') return null;
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-medium">Storico SDI</h3>
      {history.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {inv.status === 'issued' ? 'Ancora nessun invio.' : 'Nessun passaggio registrato.'}
        </p>
      ) : (
        <ol className="relative space-y-3 border-l pl-4">
          {history.map((h: SdiHistoryEntry) => {
            const label = SDI_STATE_LABELS[h.state] ?? h.state;
            const tone = sdiStateTone(h.state);
            return (
              <li key={h.id} className="relative">
                <span className={cn('absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full ring-2 ring-background', TONE_DOT[tone])} />
                <p className="text-sm font-medium">{label}</p>
                <p className="text-xs text-muted-foreground">{formatDateTime(h.at)}</p>
                {h.description && h.description !== label && <p className="mt-0.5 text-xs">{h.description}</p>}
                {h.errors && h.errors.length > 0 && <SdiErrorList errors={h.errors} className="mt-1.5" />}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
