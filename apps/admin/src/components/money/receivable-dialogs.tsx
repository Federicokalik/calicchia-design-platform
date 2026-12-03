import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Ban, Loader2, Pencil } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { LoadingState } from '@/components/shared/loading-state';
import {
  METHOD_LABELS,
  centsToInput,
  fetchReceivable,
  formatCents,
  formatDay,
  isReceivableReadOnly,
  moneyApi,
  parseEuroToCents,
  type Receivable,
  type ReceivableKind,
} from '@/lib/money';
import { ReceivableOrigin, ReceivableStatusBadge } from './money-ui';
import { CustomerPicker, ProjectSelect, type PickedCustomer } from './pickers';

export type ReceivableDialogState =
  | { kind: 'create'; customer?: PickedCustomer | null; projectId?: string | null }
  | { kind: 'detail' | 'edit' | 'cancel'; receivable: Receivable };

/** Tipi che si creano a mano: rate e proforma nascono dalle loro schede. */
const MANUAL_KINDS: Array<{ value: ReceivableKind; label: string }> = [
  { value: 'one_off', label: 'Una tantum' },
  { value: 'renewal', label: 'Rinnovo' },
  { value: 'subscription', label: 'Abbonamento' },
  { value: 'other', label: 'Altro' },
];

export function ReceivableDialogs({
  state,
  onChange,
}: {
  state: ReceivableDialogState | null;
  onChange: (state: ReceivableDialogState | null) => void;
}) {
  if (!state) return null;
  const close = () => onChange(null);
  if (state.kind === 'create') {
    return <ReceivableFormDialog customer={state.customer ?? null} projectId={state.projectId ?? null} onClose={close} />;
  }
  if (state.kind === 'edit') return <ReceivableFormDialog key={state.receivable.id} receivable={state.receivable} onClose={close} />;
  if (state.kind === 'cancel') return <CancelReceivableDialog key={state.receivable.id} receivable={state.receivable} onClose={close} />;
  return (
    <ReceivableDetailDialog
      key={state.receivable.id}
      receivable={state.receivable}
      onClose={close}
      onAction={(kind) => onChange({ kind, receivable: state.receivable })}
    />
  );
}

// ─── Nuovo / modifica ───────────────────────────────

function ReceivableFormDialog({
  receivable,
  customer: defaultCustomer = null,
  projectId: defaultProjectId = null,
  onClose,
}: {
  receivable?: Receivable;
  customer?: PickedCustomer | null;
  projectId?: string | null;
  onClose: () => void;
}) {
  const editing = !!receivable;
  const [customer, setCustomer] = useState<PickedCustomer | null>(
    receivable?.customer_id ? { id: receivable.customer_id, name: receivable.customer_name || 'Cliente' } : defaultCustomer,
  );
  const [projectId, setProjectId] = useState<string | null>(receivable?.project_id ?? defaultProjectId);
  const [description, setDescription] = useState(receivable?.description ?? '');
  const [amountText, setAmountText] = useState(receivable ? centsToInput(receivable.amount_cents) : '');
  const [dueOn, setDueOn] = useState(receivable?.due_on ?? '');
  const [kind, setKind] = useState<ReceivableKind>(receivable?.kind ?? 'one_off');

  const cents = parseEuroToCents(amountText);
  const minCents = receivable?.allocated_cents ?? 0;
  const amountError = amountText && (cents === null || cents <= 0)
    ? 'Importo non valido'
    : cents !== null && cents < minCents
      ? `Già incassati ${formatCents(minCents)}: l'importo non può essere più basso`
      : null;
  const valid = !!customer && description.trim().length > 0 && cents !== null && cents > 0 && !amountError;

  const mutation = useMutation({
    mutationFn: () =>
      editing
        ? moneyApi.updateReceivable(receivable!.id, {
            description: description.trim(),
            amount_cents: cents!,
            due_on: dueOn || null,
            project_id: projectId,
          })
        : moneyApi.createReceivable({
            customer_id: customer!.id,
            project_id: projectId,
            description: description.trim(),
            amount_cents: cents!,
            due_on: dueOn || null,
            kind,
          }),
    onSuccess: () => {
      toast.success(editing ? 'Credito aggiornato' : 'Credito creato');
      onClose();
    },
    onError: (err: Error) => toast.error(err.message || 'Credito non salvato'),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? 'Modifica credito' : 'Nuovo credito'}</DialogTitle>
          <DialogDescription>
            Qualcosa che un cliente ti deve, fuori da rate e proforma (es. un lavoro extra concordato a voce).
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
            <Label htmlFor="rc-customer">Cliente</Label>
            <CustomerPicker
              id="rc-customer"
              value={customer}
              disabled={editing}
              onChange={(c) => {
                setCustomer(c);
                setProjectId(null);
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rc-project">Progetto</Label>
            <ProjectSelect id="rc-project" customerId={customer?.id ?? null} value={projectId} onChange={setProjectId} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rc-description">Descrizione</Label>
            <Input id="rc-description" value={description} maxLength={300} placeholder="Es. Saldo modifiche extra" onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="rc-amount">Importo (€)</Label>
              <Input id="rc-amount" inputMode="decimal" placeholder="0,00" value={amountText} onChange={(e) => setAmountText(e.target.value)} className="tabular-nums" aria-invalid={!!amountError} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rc-due">Scadenza</Label>
              <Input id="rc-due" type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rc-kind">Tipo</Label>
              <Select value={kind} onValueChange={(v) => setKind(v as ReceivableKind)} disabled={editing}>
                <SelectTrigger id="rc-kind"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {MANUAL_KINDS.map((k) => <SelectItem key={k.value} value={k.value}>{k.label}</SelectItem>)}
                  {editing && !MANUAL_KINDS.some((k) => k.value === kind) && <SelectItem value={kind}>{kind}</SelectItem>}
                </SelectContent>
              </Select>
            </div>
          </div>
          {amountError && <p className="text-xs text-status-danger-foreground">{amountError}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>Annulla</Button>
            <Button type="submit" disabled={!valid || mutation.isPending}>
              {mutation.isPending && <Loader2 className="animate-spin" />} {editing ? 'Salva' : 'Crea credito'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ─── Annulla ───────────────────────────────

function CancelReceivableDialog({ receivable, onClose }: { receivable: Receivable; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const mutation = useMutation({
    mutationFn: () => moneyApi.cancelReceivable(receivable.id, reason.trim()),
    onSuccess: () => {
      toast.success('Credito annullato');
      onClose();
    },
    onError: (err: Error) => toast.error(err.message || 'Annullamento non riuscito'),
  });
  const valid = reason.trim().length >= 3;
  const blocked = receivable.allocated_cents > 0;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Annullare il credito?</DialogTitle>
          <DialogDescription>
            “{receivable.description}” di {formatCents(receivable.amount_cents)} non sarà più da incassare. Resta visibile fra gli annullati.
          </DialogDescription>
        </DialogHeader>
        {blocked ? (
          <>
            <p className="text-sm text-status-warning-foreground">
              Ha già {formatCents(receivable.allocated_cents)} di incassi abbinati: toglili prima dal dettaglio dell'incasso,
              oppure riduci l'importo del credito.
            </p>
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>Chiudi</Button>
            </DialogFooter>
          </>
        ) : (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (valid && !mutation.isPending) mutation.mutate();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="cr-reason">Motivo</Label>
              <Input id="cr-reason" autoFocus value={reason} maxLength={300} placeholder="Es. lavoro non più richiesto" onChange={(e) => setReason(e.target.value)} />
            </div>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={onClose}>Indietro</Button>
              <Button type="submit" variant="destructive" disabled={!valid || mutation.isPending}>
                {mutation.isPending && <Loader2 className="animate-spin" />} Annulla credito
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ─── Dettaglio ───────────────────────────────

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-sm">{children}</dd>
    </div>
  );
}

function ReceivableDetailDialog({
  receivable: listRow,
  onClose,
  onAction,
}: {
  receivable: Receivable;
  onClose: () => void;
  onAction: (kind: 'edit' | 'cancel') => void;
}) {
  const { data, isLoading } = useQuery({
    queryKey: ['money', 'receivable', listRow.id],
    queryFn: () => fetchReceivable(listRow.id),
  });
  // Il dettaglio non ha i nomi: restano quelli della riga dell'elenco.
  const r: Receivable = {
    ...listRow,
    ...(data?.receivable ?? {}),
    customer_name: listRow.customer_name,
    project_name: listRow.project_name,
    proforma_number: listRow.proforma_number,
  };
  const readOnly = isReceivableReadOnly(r);
  const cancelled = r.status === 'cancelled';

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{r.description}</DialogTitle>
          <DialogDescription asChild>
            <div className="flex flex-wrap items-center gap-2">
              <ReceivableStatusBadge status={r.status} />
              <span>{r.due_on ? `Scadenza ${formatDay(r.due_on, { day: 'numeric', month: 'long', year: 'numeric' })}` : 'Senza scadenza'}</span>
            </div>
          </DialogDescription>
        </DialogHeader>
        {isLoading && !data ? (
          <LoadingState />
        ) : (
          <div className="space-y-4">
            {cancelled && r.cancel_reason && (
              <p className="rounded-sm border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">Annullato: {r.cancel_reason}</p>
            )}
            <dl className="grid grid-cols-3 gap-3 rounded-sm border bg-muted/30 p-3">
              <Field label="Importo"><span className="tabular-nums">{formatCents(r.amount_cents)}</span></Field>
              <Field label="Incassato"><span className="tabular-nums">{formatCents(r.allocated_cents)}</span></Field>
              <Field label="Residuo"><span className="font-medium tabular-nums">{formatCents(r.outstanding_cents)}</span></Field>
            </dl>
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Field label="Cliente">
                {r.customer_id ? (
                  <Link to={`/clienti/${r.customer_id}?tab=payments`} className="underline decoration-border-strong underline-offset-2 hover:decoration-primary">
                    {r.customer_name || 'Cliente'}
                  </Link>
                ) : '—'}
              </Field>
              <Field label="Progetto">
                {r.project_id ? (
                  <Link to={`/progetti/${r.project_id}?tab=incassi`} className="underline decoration-border-strong underline-offset-2 hover:decoration-primary">
                    {r.project_name || 'Progetto'}
                  </Link>
                ) : '—'}
              </Field>
              <Field label="Origine"><ReceivableOrigin receivable={r} /></Field>
            </dl>
            <div className="space-y-2">
              <p className="text-sm font-medium">Incassi abbinati</p>
              {(data?.allocations ?? []).length === 0 ? (
                <p className="text-xs text-muted-foreground">Ancora nessun incasso.</p>
              ) : (
                <ul className="divide-y rounded-sm border">
                  {data!.allocations.map((a) => (
                    <li key={a.payment_id} className="flex items-center gap-3 px-3 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm">{a.description || METHOD_LABELS[a.method]}</p>
                        <p className="text-xs text-muted-foreground">{formatDay(a.received_on)} · {METHOD_LABELS[a.method]}</p>
                      </div>
                      <span className="text-sm font-medium tabular-nums">{formatCents(a.amount_cents)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {readOnly && (
              <p className="text-xs text-muted-foreground">
                Credito generato da {r.proforma_id ? 'una proforma' : 'una rata'}: importo e scadenza si cambiano dalla sua scheda.
              </p>
            )}
          </div>
        )}
        {!readOnly && !cancelled && (
          <DialogFooter className="gap-2 sm:justify-between">
            <Button variant="outline" className="text-status-danger-foreground" onClick={() => onAction('cancel')}>
              <Ban /> Annulla credito
            </Button>
            <Button variant="outline" onClick={() => onAction('edit')}>
              <Pencil /> Modifica
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
