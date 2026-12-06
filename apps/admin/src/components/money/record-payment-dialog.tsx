import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { apiFetch } from '@/lib/api';
import {
  METHOD_LABELS,
  PAYMENT_METHODS,
  draftToAllocations,
  fetchReceivables,
  fetchSuggestions,
  formatCents,
  moneyApi,
  parseEuroToCents,
  romeToday,
  type AllocationDraft,
  type PaymentMethod,
} from '@/lib/money';
import { AllocationPicker } from './allocation-picker';
import { CustomerPicker, ProjectSelect, type PickedCustomer } from './pickers';
import { plural } from '@/lib/format';

/**
 * "Registra incasso": un bonifico, contanti o un pagamento arrivato fuori
 * dai link, con l'abbinamento ai crediti aperti suggeriti (stesso cliente,
 * poi stesso importo, poi scadenza più vicina).
 */
export function RecordPaymentDialog({
  open,
  onOpenChange,
  defaultCustomer = null,
  defaultProjectId = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultCustomer?: PickedCustomer | null;
  defaultProjectId?: string | null;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Registra incasso</DialogTitle>
          <DialogDescription>
            Bonifico, contanti o altro arrivato fuori dai link di pagamento. Abbinalo ai crediti del cliente:
            senza cliente finisce in “Da abbinare”.
          </DialogDescription>
        </DialogHeader>
        {open && (
          <RecordPaymentForm
            defaultCustomer={defaultCustomer}
            defaultProjectId={defaultProjectId}
            onDone={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RecordPaymentForm({
  defaultCustomer,
  defaultProjectId,
  onDone,
}: {
  defaultCustomer: PickedCustomer | null;
  defaultProjectId: string | null;
  onDone: () => void;
}) {
  const [amountText, setAmountText] = useState('');
  const [receivedOn, setReceivedOn] = useState(romeToday());
  const [method, setMethod] = useState<PaymentMethod>('bank_transfer');
  const [customer, setCustomer] = useState<PickedCustomer | null>(defaultCustomer);
  const [projectId, setProjectId] = useState<string | null>(defaultProjectId);
  const [description, setDescription] = useState('');
  const [payerName, setPayerName] = useState('');
  const [notes, setNotes] = useState('');
  const [draft, setDraft] = useState<AllocationDraft>({});

  const amountCents = parseEuroToCents(amountText);
  const debouncedAmount = useDebouncedValue(amountCents, 350);

  // Con il cliente: i suoi crediti (suggeriti dall'API). Senza: i crediti
  // aperti di tutti con lo stesso importo, per riconoscere chi ha pagato.
  const suggestions = useQuery({
    queryKey: ['money', 'suggest', customer?.id ?? null, projectId, debouncedAmount],
    queryFn: () => fetchSuggestions({ customer_id: customer?.id, project_id: projectId, amount_cents: debouncedAmount }),
    enabled: !!customer,
  });
  const outstanding = useQuery({
    queryKey: ['money', 'receivables', { status: 'outstanding' }],
    queryFn: () => fetchReceivables({ status: 'outstanding' }),
    enabled: !customer && !!debouncedAmount,
  });
  // /suggest non restituisce i nomi dei progetti: li prendo dai progetti del cliente.
  const customerProjects = useQuery<{ projects: Array<{ id: string; name: string | null }> }>({
    queryKey: ['customer-projects', customer?.id ?? null],
    queryFn: () => apiFetch(`/api/client-projects?customer_id=${customer?.id}`),
    enabled: !!customer,
  });

  const receivables = useMemo(() => {
    if (customer) {
      const names = new Map((customerProjects.data?.projects ?? []).map((p) => [p.id, p.name]));
      return (suggestions.data?.receivables ?? []).map((r) => ({
        ...r,
        project_name: r.project_name ?? (r.project_id ? names.get(r.project_id) ?? null : null),
      }));
    }
    if (!debouncedAmount) return [];
    return (outstanding.data?.receivables ?? []).filter((r) => r.outstanding_cents === debouncedAmount);
  }, [customer, suggestions.data, customerProjects.data, outstanding.data, debouncedAmount]);

  const { allocations, totalCents, error: allocationError } = draftToAllocations(draft, receivables, amountCents ?? 0);

  const mutation = useMutation({
    mutationFn: () =>
      moneyApi.createPayment({
        amount_cents: amountCents!,
        received_on: receivedOn,
        method,
        customer_id: customer?.id ?? null,
        project_id: projectId,
        description: description.trim() || undefined,
        notes: notes.trim() || null,
        payer_name: payerName.trim() || null,
        allocations: allocations.length ? allocations : undefined,
      }),
    onSuccess: (res) => {
      const n = res.allocated?.length ?? 0;
      toast.success(
        n > 0
          ? `Incasso di ${formatCents(res.payment.net_cents)} registrato e abbinato a ${plural(n, 'credito', 'crediti')}`
          : `Incasso di ${formatCents(res.payment.net_cents)} registrato${res.payment.customer_id ? '' : ': è in “Da abbinare”'}`,
      );
      onDone();
    },
    onError: (err: Error) => toast.error(err.message || 'Incasso non registrato'),
  });

  const amountError = amountText && (amountCents === null || amountCents <= 0) ? 'Importo non valido' : null;
  const canSubmit = !!amountCents && amountCents > 0 && !!receivedOn && !allocationError && !mutation.isPending;

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSubmit) mutation.mutate();
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="rp-amount">Importo (€)</Label>
          <Input
            id="rp-amount"
            autoFocus
            inputMode="decimal"
            placeholder="0,00"
            value={amountText}
            onChange={(e) => setAmountText(e.target.value)}
            aria-invalid={!!amountError}
            className="tabular-nums"
          />
          {amountError && <p className="text-xs text-status-danger-foreground">{amountError}</p>}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="rp-date">Data dell'incasso</Label>
          <Input id="rp-date" type="date" value={receivedOn} max={romeToday()} onChange={(e) => setReceivedOn(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="rp-method">Metodo</Label>
          <Select value={method} onValueChange={(v) => setMethod(v as PaymentMethod)}>
            <SelectTrigger id="rp-method"><SelectValue /></SelectTrigger>
            <SelectContent>
              {PAYMENT_METHODS.map((m) => <SelectItem key={m} value={m}>{METHOD_LABELS[m]}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="rp-customer">Cliente</Label>
          <CustomerPicker
            id="rp-customer"
            value={customer}
            allowClear
            placeholder="Chi ha pagato?"
            onChange={(c) => {
              setCustomer(c);
              setProjectId(null);
              setDraft({});
            }}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="rp-project">Progetto</Label>
          <ProjectSelect
            id="rp-project"
            customerId={customer?.id ?? null}
            value={projectId}
            onChange={(p) => {
              setProjectId(p);
              setDraft({});
            }}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="rp-description">Descrizione</Label>
          <Input id="rp-description" value={description} maxLength={300} placeholder="Es. Acconto sito web" onChange={(e) => setDescription(e.target.value)} />
        </div>
        {!customer && (
          <div className="space-y-1.5">
            <Label htmlFor="rp-payer">Pagatore</Label>
            <Input id="rp-payer" value={payerName} maxLength={200} placeholder="Nome sul bonifico" onChange={(e) => setPayerName(e.target.value)} />
          </div>
        )}
      </div>

      <AllocationPicker
        receivables={receivables}
        availableCents={amountCents ?? 0}
        draft={draft}
        onDraftChange={setDraft}
        loading={customer ? suggestions.isLoading : outstanding.isLoading && !!debouncedAmount}
        highlightCents={debouncedAmount}
        showCustomer={!customer}
        title={customer ? `Crediti aperti di ${customer.name}` : 'Crediti aperti con lo stesso importo'}
        emptyText={
          customer
            ? 'Nessun credito aperto per questo cliente: l\'incasso resta senza abbinamento.'
            : debouncedAmount
              ? 'Nessun credito aperto con questo importo. Scegli il cliente per vedere i suoi.'
              : 'Scrivi l\'importo o scegli il cliente per vedere i crediti da pagare.'
        }
      />
      {allocationError && <p className="text-xs text-status-danger-foreground">{allocationError}</p>}

      <div className="space-y-1.5">
        <Label htmlFor="rp-notes">Note</Label>
        <Textarea id="rp-notes" rows={2} value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
      </div>

      <DialogFooter className="gap-2">
        <Button type="button" variant="outline" onClick={onDone}>Annulla</Button>
        <Button type="submit" disabled={!canSubmit}>
          {mutation.isPending && <Loader2 className="animate-spin" />}
          Registra {amountCents ? formatCents(amountCents) : ''}
          {totalCents > 0 && <span className="font-normal opacity-80">· abbinati {formatCents(totalCents)}</span>}
        </Button>
      </DialogFooter>
    </form>
  );
}
