import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Link2, Loader2, Pencil, RotateCcw, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { LoadingState } from '@/components/shared/loading-state';
import { useConfirm } from '@/hooks/use-confirm';
import { apiFetch } from '@/lib/api';
import { refreshAllQueries } from '@/lib/query-refresh';
import {
  EDITABLE_SOURCES,
  METHOD_LABELS,
  ONLINE_SOURCES,
  PAYMENT_METHODS,
  PAYMENT_SOURCE_LABELS,
  centsToInput,
  customerDisplayName,
  draftToAllocations,
  fetchPayment,
  fetchReceivables,
  fetchSuggestions,
  formatCents,
  formatDay,
  moneyApi,
  parseEuroToCents,
  romeToday,
  type AllocationDraft,
  type LedgerPayment,
  type PaymentMethod,
  type Receivable,
} from '@/lib/money';
import { AllocationPicker } from './allocation-picker';
import { AllocationBadge, MethodBadge } from './money-ui';
import { CustomerPicker, ProjectSelect, type PickedCustomer } from './pickers';
import { plural } from '@/lib/format';

export type PaymentDialogKind = 'detail' | 'edit' | 'void' | 'refund' | 'match';
export interface PaymentDialogState {
  kind: PaymentDialogKind;
  payment: LedgerPayment;
}

/** Apre il dialogo giusto per un incasso (dettaglio, modifica, annulla, rimborso, abbina). */
export function PaymentDialogs({
  state,
  onChange,
}: {
  state: PaymentDialogState | null;
  onChange: (state: PaymentDialogState | null) => void;
}) {
  if (!state) return null;
  const close = () => onChange(null);
  const go = (kind: PaymentDialogKind, payment = state.payment) => onChange({ kind, payment });
  switch (state.kind) {
    case 'detail':
      return <PaymentDetailDialog key={state.payment.id} payment={state.payment} onClose={close} onAction={go} />;
    case 'edit':
      return <EditPaymentDialog key={state.payment.id} payment={state.payment} onClose={close} />;
    case 'void':
      return <VoidPaymentDialog key={state.payment.id} payment={state.payment} onClose={close} />;
    case 'refund':
      return <RefundPaymentDialog key={state.payment.id} payment={state.payment} onClose={close} />;
    case 'match':
      return <MatchPaymentDialog key={state.payment.id} payment={state.payment} onClose={close} />;
    default:
      return null;
  }
}

/** Dati freschi dell'incasso (importi abbinati, abbinamenti): la riga dell'elenco può essere vecchia. */
function usePaymentDetail(id: string) {
  return useQuery({ queryKey: ['money', 'payment', id], queryFn: () => fetchPayment(id) });
}

/** Nomi di cliente e progetto: dalla riga dell'elenco se coincidono, altrimenti dall'API. */
function usePaymentNames(payment: LedgerPayment, listRow: LedgerPayment) {
  const customerId = payment.customer_id;
  const projectId = payment.project_id;
  const needCustomer = !!customerId && (listRow.customer_id !== customerId || !listRow.customer_name);
  const needProject = !!customerId && !!projectId && (listRow.project_id !== projectId || !listRow.project_name);
  const customer = useQuery<{ customer: { company_name: string | null; contact_name: string | null } }>({
    queryKey: ['customer', customerId],
    queryFn: () => apiFetch(`/api/customers/${customerId}`),
    enabled: needCustomer,
  });
  const projects = useQuery<{ projects: Array<{ id: string; name: string | null }> }>({
    queryKey: ['customer-projects', customerId],
    queryFn: () => apiFetch(`/api/client-projects?customer_id=${customerId}`),
    enabled: needProject,
  });
  return {
    customerName: needCustomer ? customerDisplayName(customer.data?.customer) || null : listRow.customer_name ?? null,
    projectName: needProject ? projects.data?.projects.find((p) => p.id === projectId)?.name ?? null : listRow.project_name ?? null,
  };
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-sm">{children}</dd>
    </div>
  );
}

// ─── Dettaglio ───────────────────────────────

function PaymentDetailDialog({
  payment: listRow,
  onClose,
  onAction,
}: {
  payment: LedgerPayment;
  onClose: () => void;
  onAction: (kind: PaymentDialogKind, payment?: LedgerPayment) => void;
}) {
  const confirm = useConfirm();
  const { data, isLoading } = usePaymentDetail(listRow.id);
  const p = data?.payment ?? listRow;
  const { customerName, projectName } = usePaymentNames(p, listRow);
  const merged: LedgerPayment = { ...p, customer_name: customerName, project_name: projectName };

  const removeMutation = useMutation({
    mutationFn: (receivableId: string) => moneyApi.removeAllocation(p.id, receivableId),
    onSuccess: () => toast.success('Abbinamento tolto: il credito torna da incassare'),
  });

  const refunds = Array.isArray(p.metadata?.refunds) ? p.metadata.refunds : [];
  const voided = !!p.voided_at;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Incasso del {formatDay(p.received_on, { day: 'numeric', month: 'long', year: 'numeric' })}</DialogTitle>
          <DialogDescription>{p.description || PAYMENT_SOURCE_LABELS[p.source]}</DialogDescription>
        </DialogHeader>

        {isLoading && !data ? (
          <LoadingState />
        ) : (
          <div className="space-y-4">
            {voided && (
              <div className="rounded-sm border border-status-danger/30 bg-status-danger-soft px-3 py-2 text-sm text-status-danger-foreground">
                Annullato il {formatDay(p.voided_at!.slice(0, 10))}{p.void_reason ? `: ${p.void_reason}` : ''}. Non conta nei totali.
              </div>
            )}

            <dl className="grid grid-cols-2 gap-3 rounded-sm border bg-muted/30 p-3 sm:grid-cols-4">
              <Field label="Importo"><span className="tabular-nums">{formatCents(p.amount_cents)}</span></Field>
              <Field label="Rimborsato"><span className="tabular-nums">{formatCents(p.refunded_cents)}</span></Field>
              <Field label="Abbinato"><span className="tabular-nums">{formatCents(p.allocated_cents)}</span></Field>
              <Field label="Da abbinare">
                <span className="font-medium tabular-nums">{formatCents(p.unallocated_cents)}</span>
              </Field>
            </dl>

            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Cliente">
                {p.customer_id ? (
                  <Link to={`/clienti/${p.customer_id}?tab=payments`} className="underline decoration-border-strong underline-offset-2 hover:decoration-primary">
                    {customerName || 'Cliente'}
                  </Link>
                ) : (
                  <AllocationBadge payment={merged} />
                )}
              </Field>
              <Field label="Progetto">
                {p.project_id ? (
                  <Link to={`/progetti/${p.project_id}?tab=soldi`} className="underline decoration-border-strong underline-offset-2 hover:decoration-primary">
                    {projectName || 'Progetto'}
                  </Link>
                ) : '—'}
              </Field>
              <Field label="Metodo"><MethodBadge method={p.method} /></Field>
              <Field label="Origine">{PAYMENT_SOURCE_LABELS[p.source] ?? p.source}</Field>
              {(p.payer_name || p.payer_email) && (
                <Field label="Pagatore">{[p.payer_name, p.payer_email].filter(Boolean).join(' · ')}</Field>
              )}
              {p.provider_ref && p.source !== 'import' && (
                <Field label="Riferimento"><span className="font-mono text-xs">{p.provider_ref}</span></Field>
              )}
              {p.notes && <Field label="Note"><span className="whitespace-pre-line">{p.notes}</span></Field>}
            </dl>

            <div className="space-y-2">
              <p className="text-sm font-medium">Crediti pagati</p>
              {(data?.allocations ?? []).length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {voided ? 'Nessuno: un incasso annullato non paga crediti.' : 'Nessun abbinamento.'}
                </p>
              ) : (
                <ul className="divide-y rounded-sm border">
                  {data!.allocations.map((a) => (
                    <li key={a.receivable_id} className="flex items-center gap-3 px-3 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm">{a.description}</p>
                        <p className="text-xs text-muted-foreground">
                          credito di {formatCents(a.receivable_amount_cents)}{a.due_on ? ` · scade ${formatDay(a.due_on)}` : ''}
                        </p>
                      </div>
                      <span className="text-sm font-medium tabular-nums">{formatCents(a.amount_cents)}</span>
                      {!voided && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          aria-label="Togli l'abbinamento"
                          title="Togli l'abbinamento"
                          disabled={removeMutation.isPending}
                          onClick={async () => {
                            if (await confirm({
                              title: 'Togliere questo abbinamento?',
                              description: `Il credito "${a.description}" torna da incassare per ${formatCents(a.amount_cents)}.`,
                              confirmText: 'Togli',
                            })) removeMutation.mutate(a.receivable_id);
                          }}
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {refunds.length > 0 && (
              <div className="space-y-1">
                <p className="text-sm font-medium">Rimborsi</p>
                <ul className="space-y-1 text-xs text-muted-foreground">
                  {refunds.map((r, i) => (
                    <li key={`${r.ref ?? 'r'}-${i}`}>
                      {formatCents(r.amount_cents)}{r.at ? ` il ${formatDay(r.at.slice(0, 10))}` : ''}{r.reason ? ` · ${r.reason}` : ''}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {!voided && (
          <DialogFooter className="flex-wrap gap-2 sm:justify-between">
            <Button variant="outline" className="text-status-danger-foreground" onClick={() => onAction('void', merged)}>
              <Ban /> Annulla incasso
            </Button>
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              {p.net_cents > 0 && (
                <Button variant="outline" onClick={() => onAction('refund', merged)}>
                  <RotateCcw /> Rimborso
                </Button>
              )}
              <Button variant="outline" onClick={() => onAction('edit', merged)}>
                <Pencil /> Modifica
              </Button>
              {p.unallocated_cents > 0 && (
                <Button onClick={() => onAction('match', merged)}>
                  <Link2 /> Abbina a credito
                </Button>
              )}
            </div>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ─── Modifica ───────────────────────────────

function EditPaymentDialog({ payment: listRow, onClose }: { payment: LedgerPayment; onClose: () => void }) {
  const { data } = usePaymentDetail(listRow.id);
  const p = data?.payment ?? listRow;
  const editableAmounts = EDITABLE_SOURCES.includes(listRow.source);
  const lockedCustomer = p.allocated_cents > 0;

  const [customer, setCustomer] = useState<PickedCustomer | null>(
    listRow.customer_id ? { id: listRow.customer_id, name: listRow.customer_name || 'Cliente' } : null,
  );
  const [projectId, setProjectId] = useState<string | null>(listRow.project_id);
  const [description, setDescription] = useState(listRow.description ?? '');
  const [notes, setNotes] = useState(listRow.notes ?? '');
  const [amountText, setAmountText] = useState(centsToInput(listRow.amount_cents));
  const [receivedOn, setReceivedOn] = useState(listRow.received_on);
  const [method, setMethod] = useState<PaymentMethod>(listRow.method);

  const amountCents = parseEuroToCents(amountText);

  const mutation = useMutation({
    mutationFn: () => {
      const patch: Parameters<typeof moneyApi.updatePayment>[1] = {};
      if ((customer?.id ?? null) !== listRow.customer_id) patch.customer_id = customer?.id ?? null;
      if (projectId !== listRow.project_id) patch.project_id = projectId;
      if (description !== (listRow.description ?? '')) patch.description = description.trim();
      if (notes !== (listRow.notes ?? '')) patch.notes = notes.trim() || null;
      if (editableAmounts) {
        if (amountCents !== null && amountCents !== listRow.amount_cents) patch.amount_cents = amountCents;
        if (receivedOn !== listRow.received_on) patch.received_on = receivedOn;
        if (method !== listRow.method) patch.method = method;
      }
      if (!Object.keys(patch).length) return Promise.resolve(null);
      return moneyApi.updatePayment(listRow.id, patch);
    },
    onSuccess: (res) => {
      if (res) toast.success('Incasso aggiornato');
      onClose();
    },
    onError: (err: Error) => toast.error(err.message || 'Modifica non salvata'),
  });

  const amountInvalid = editableAmounts && (amountCents === null || amountCents <= 0);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Modifica incasso</DialogTitle>
          <DialogDescription>
            {editableAmounts
              ? 'Cliente, progetto e descrizione; importo, data e metodo se l\'hai registrato tu.'
              : 'Incasso arrivato da un pagamento online: importo, data e metodo restano quelli del provider.'}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!amountInvalid && !mutation.isPending) mutation.mutate();
          }}
        >
          {editableAmounts && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="ep-amount">Importo (€)</Label>
                <Input id="ep-amount" inputMode="decimal" value={amountText} onChange={(e) => setAmountText(e.target.value)} className="tabular-nums" aria-invalid={amountInvalid} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ep-date">Data</Label>
                <Input id="ep-date" type="date" value={receivedOn} max={romeToday()} onChange={(e) => setReceivedOn(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ep-method">Metodo</Label>
                <Select value={method} onValueChange={(v) => setMethod(v as PaymentMethod)}>
                  <SelectTrigger id="ep-method"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {PAYMENT_METHODS.map((m) => <SelectItem key={m} value={m}>{METHOD_LABELS[m]}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="ep-customer">Cliente</Label>
            <CustomerPicker
              id="ep-customer"
              value={customer}
              allowClear
              disabled={lockedCustomer}
              onChange={(c) => {
                setCustomer(c);
                setProjectId(null);
              }}
            />
            {lockedCustomer && (
              <p className="text-xs text-muted-foreground">Paga già crediti di questo cliente: per cambiarlo togli prima gli abbinamenti.</p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ep-project">Progetto</Label>
            <ProjectSelect id="ep-project" customerId={customer?.id ?? null} value={projectId} onChange={setProjectId} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ep-description">Descrizione</Label>
            <Input id="ep-description" value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ep-notes">Note</Label>
            <Textarea id="ep-notes" rows={2} value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>Annulla</Button>
            <Button type="submit" disabled={amountInvalid || mutation.isPending}>
              {mutation.isPending && <Loader2 className="animate-spin" />} Salva
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ─── Annulla ───────────────────────────────

function VoidPaymentDialog({ payment, onClose }: { payment: LedgerPayment; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const mutation = useMutation({
    mutationFn: () => moneyApi.voidPayment(payment.id, reason.trim()),
    onSuccess: () => {
      toast.success('Incasso annullato');
      onClose();
    },
    onError: (err: Error) => toast.error(err.message || 'Annullamento non riuscito'),
  });
  const valid = reason.trim().length >= 3;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Annullare l'incasso di {formatCents(payment.net_cents)}?</DialogTitle>
          <DialogDescription>
            Per un incasso registrato per errore. Resta nel registro come annullato, esce dai totali e i crediti
            che pagava tornano da incassare. Un rimborso al cliente si registra con “Rimborso”.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && !mutation.isPending) mutation.mutate();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="vp-reason">Motivo</Label>
            <Input id="vp-reason" autoFocus value={reason} maxLength={300} placeholder="Es. registrato due volte" onChange={(e) => setReason(e.target.value)} />
          </div>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>Indietro</Button>
            <Button type="submit" variant="destructive" disabled={!valid || mutation.isPending}>
              {mutation.isPending && <Loader2 className="animate-spin" />} Annulla incasso
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ─── Rimborso ───────────────────────────────

function RefundPaymentDialog({ payment, onClose }: { payment: LedgerPayment; onClose: () => void }) {
  const online = ONLINE_SOURCES.includes(payment.source);
  const [amountText, setAmountText] = useState(centsToInput(payment.net_cents));
  const [reason, setReason] = useState('');
  const cents = parseEuroToCents(amountText);
  const invalid = cents === null || cents <= 0 || cents > payment.net_cents;

  const mutation = useMutation({
    mutationFn: () => moneyApi.refundPayment(payment.id, cents!, reason.trim() || undefined),
    onSuccess: () => {
      toast.success(`Rimborso di ${formatCents(cents)} registrato`);
      onClose();
    },
    onError: (err: Error) => toast.error(err.message || 'Rimborso non registrato'),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Rimborso</DialogTitle>
          <DialogDescription>
            {online
              ? 'È un pagamento online: il rimborso si fa dal link di pagamento, che lo esegue anche sul provider e lo registra qui.'
              : 'Registra un rimborso già fatto (bonifico di restituzione, contanti). Gli abbinamenti si riducono e il credito torna da incassare.'}
          </DialogDescription>
        </DialogHeader>
        {online ? (
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={onClose}>Chiudi</Button>
            <Button asChild>
              <Link to="/fatturazione?tab=links" onClick={onClose}>Apri i link di pagamento</Link>
            </Button>
          </DialogFooter>
        ) : (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!invalid && !mutation.isPending) mutation.mutate();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="rf-amount">Importo rimborsato (€)</Label>
              <Input id="rf-amount" autoFocus inputMode="decimal" value={amountText} onChange={(e) => setAmountText(e.target.value)} className="tabular-nums" aria-invalid={invalid} />
              <p className="text-xs text-muted-foreground">Al massimo {formatCents(payment.net_cents)}.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rf-reason">Motivo</Label>
              <Input id="rf-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
            </div>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={onClose}>Annulla</Button>
              <Button type="submit" disabled={invalid || mutation.isPending}>
                {mutation.isPending && <Loader2 className="animate-spin" />} Registra rimborso
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ─── Abbina ───────────────────────────────

/**
 * Abbina un incasso: sceglie (o cambia) il cliente e lo collega ai crediti
 * aperti suggeriti. Usato da "Da abbinare" e da "Abbina a credito".
 */
export function MatchPaymentDialog({ payment: listRow, onClose }: { payment: LedgerPayment; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { data, isLoading } = usePaymentDetail(listRow.id);
  const p = data?.payment ?? listRow;
  const lockedCustomer = p.allocated_cents > 0;
  const available = p.unallocated_cents;

  const [customer, setCustomer] = useState<PickedCustomer | null>(
    listRow.customer_id ? { id: listRow.customer_id, name: listRow.customer_name || 'Cliente' } : null,
  );
  const [projectId, setProjectId] = useState<string | null>(listRow.project_id);
  const [draft, setDraft] = useState<AllocationDraft>({});

  const suggestions = useQuery({
    queryKey: ['money', 'suggest', customer?.id ?? null, projectId, available],
    queryFn: () => fetchSuggestions({ customer_id: customer?.id, project_id: projectId, amount_cents: available }),
    enabled: !!customer,
  });
  // Senza cliente: tutti i crediti aperti, prima quelli con lo stesso importo.
  const outstanding = useQuery({
    queryKey: ['money', 'receivables', { status: 'outstanding' }],
    queryFn: () => fetchReceivables({ status: 'outstanding' }),
  });

  const receivables = useMemo<Receivable[]>(() => {
    const already = new Set((data?.allocations ?? []).map((a) => a.receivable_id));
    const names = new Map((outstanding.data?.receivables ?? []).map((r) => [r.id, r]));
    if (customer) {
      return (suggestions.data?.receivables ?? [])
        .filter((r) => !already.has(r.id))
        .map((r) => ({ ...r, project_name: names.get(r.id)?.project_name ?? null, customer_name: names.get(r.id)?.customer_name ?? null }));
    }
    return [...(outstanding.data?.receivables ?? [])]
      .filter((r) => !already.has(r.id))
      .sort((a, b) => Number(b.outstanding_cents === available) - Number(a.outstanding_cents === available))
      .slice(0, 30);
  }, [customer, suggestions.data, outstanding.data, data?.allocations, available]);

  const { allocations, error } = draftToAllocations(draft, receivables, available);
  const customerChanged = (customer?.id ?? null) !== p.customer_id;
  const projectChanged = projectId !== p.project_id;
  const somethingToDo = customerChanged || projectChanged || allocations.length > 0;

  const mutation = useMutation({
    mutationFn: async () => {
      if (customerChanged || projectChanged) {
        await moneyApi.updatePayment(p.id, {
          ...(customerChanged ? { customer_id: customer?.id ?? null } : {}),
          ...(projectChanged ? { project_id: projectId } : {}),
        });
      }
      for (const a of allocations) await moneyApi.allocate(p.id, a.receivable_id, a.amount_cents);
      return allocations.length;
    },
    onSuccess: (n) => {
      toast.success(n > 0 ? `Incasso abbinato a ${plural(n, 'credito', 'crediti')}` : 'Incasso aggiornato');
      onClose();
    },
    onError: (err: Error) => {
      toast.error(err.message || 'Abbinamento non riuscito');
      // Una parte può essere andata a buon fine (cliente salvato, primo abbinamento).
      void refreshAllQueries(queryClient);
    },
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Abbina incasso di {formatCents(p.net_cents)}</DialogTitle>
          <DialogDescription>
            {formatDay(p.received_on)} · {METHOD_LABELS[p.method]}
            {p.payer_name ? ` · ${p.payer_name}` : ''}
            {p.description ? ` · ${p.description}` : ''}
          </DialogDescription>
        </DialogHeader>
        {isLoading && !data ? (
          <LoadingState />
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (somethingToDo && !error && !mutation.isPending) mutation.mutate();
            }}
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="mp-customer">Cliente</Label>
                <CustomerPicker
                  id="mp-customer"
                  value={customer}
                  allowClear
                  disabled={lockedCustomer}
                  placeholder="Chi ha pagato?"
                  onChange={(c) => {
                    setCustomer(c);
                    setProjectId(null);
                    setDraft({});
                  }}
                />
                {lockedCustomer && <p className="text-xs text-muted-foreground">Paga già crediti di questo cliente.</p>}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mp-project">Progetto</Label>
                <ProjectSelect id="mp-project" customerId={customer?.id ?? null} value={projectId} onChange={(v) => { setProjectId(v); setDraft({}); }} />
              </div>
            </div>
            {available > 0 ? (
              <AllocationPicker
                receivables={receivables}
                availableCents={available}
                draft={draft}
                onDraftChange={setDraft}
                loading={customer ? suggestions.isLoading : outstanding.isLoading}
                highlightCents={available}
                showCustomer={!customer}
                title={customer ? `Crediti aperti di ${customer.name}` : 'Crediti aperti (prima quelli con lo stesso importo)'}
                emptyText={customer ? 'Nessun credito aperto per questo cliente. Puoi crearne uno in “Crediti”.' : 'Nessun credito aperto.'}
              />
            ) : (
              <p className="text-sm text-muted-foreground">L'incasso è già tutto abbinato.</p>
            )}
            {error && <p className="text-xs text-status-danger-foreground">{error}</p>}
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={onClose}>Annulla</Button>
              <Button type="submit" disabled={!somethingToDo || !!error || mutation.isPending}>
                {mutation.isPending && <Loader2 className="animate-spin" />}
                {allocations.length > 0 ? 'Abbina' : 'Salva'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
