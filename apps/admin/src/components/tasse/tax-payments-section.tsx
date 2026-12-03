import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Landmark, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ResponsiveTable, type ResponsiveTableColumn } from '@/components/ui/responsive-table';
import { SectionCard } from '@/components/money/money-ui';
import { useConfirm } from '@/hooks/use-confirm';
import {
  TAX_INSTALLMENT_LABELS,
  TAX_KIND_LABELS,
  centsToInput,
  fetchTaxPayments,
  formatCents,
  formatDay,
  moneyApi,
  parseEuroToCents,
  romeToday,
  type TaxInstallment,
  type TaxKind,
  type TaxPayment,
} from '@/lib/money';

/** Valori iniziali di un nuovo versamento (es. da una scadenza: tipo, rata, anno, importo). */
export interface TaxPaymentDraft {
  kind?: TaxKind;
  installment?: TaxInstallment | null;
  reference_year?: number;
  amount_cents?: number;
  description?: string;
}

export type TaxPaymentDialogState = { mode: 'create'; draft?: TaxPaymentDraft } | { mode: 'edit'; payment: TaxPayment };

const NO_INSTALLMENT = '__none__';

export function TaxPaymentDialog({
  state,
  year,
  onClose,
}: {
  state: TaxPaymentDialogState;
  year: number;
  onClose: () => void;
}) {
  const editing = state.mode === 'edit' ? state.payment : null;
  const draft = state.mode === 'create' ? state.draft ?? {} : {};
  const [kind, setKind] = useState<TaxKind>(editing?.kind ?? draft.kind ?? 'imposta_sostitutiva');
  const [installment, setInstallment] = useState<TaxInstallment | null>(editing ? editing.installment : draft.installment ?? 'saldo');
  const [referenceYear, setReferenceYear] = useState(String(editing?.reference_year ?? draft.reference_year ?? year - 1));
  const [paidOn, setPaidOn] = useState(editing?.paid_on ?? romeToday());
  const [amountText, setAmountText] = useState(centsToInput(editing?.amount_cents ?? draft.amount_cents ?? null));
  const [description, setDescription] = useState(editing?.description ?? draft.description ?? '');
  const [notes, setNotes] = useState(editing?.notes ?? '');

  const cents = parseEuroToCents(amountText);
  const refYear = Number(referenceYear);
  const valid = cents !== null && cents > 0 && Number.isInteger(refYear) && refYear >= 2000 && refYear <= 2100 && !!paidOn;

  const mutation = useMutation({
    mutationFn: () => {
      const body = {
        kind,
        installment,
        reference_year: refYear,
        paid_on: paidOn,
        amount_cents: cents!,
        description: description.trim() || null,
        notes: notes.trim() || null,
      };
      return editing ? moneyApi.updateTaxPayment(editing.id, body) : moneyApi.createTaxPayment(body);
    },
    onSuccess: () => {
      toast.success(editing ? 'Versamento aggiornato' : 'Versamento registrato');
      onClose();
    },
    onError: (err: Error) => toast.error(err.message || 'Versamento non salvato'),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? 'Modifica versamento F24' : 'Registra versamento F24'}</DialogTitle>
          <DialogDescription>
            L'anno di riferimento è l'anno d'imposta: un 1° acconto di giugno {year} è del {year}, il saldo è del {year - 1}.
            I contributi INPS versati si deducono nell'anno in cui li paghi.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && !mutation.isPending) mutation.mutate();
          }}
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="tp-kind">Tributo</Label>
              <Select value={kind} onValueChange={(v) => setKind(v as TaxKind)}>
                <SelectTrigger id="tp-kind"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(TAX_KIND_LABELS) as TaxKind[]).map((k) => <SelectItem key={k} value={k}>{TAX_KIND_LABELS[k]}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tp-installment">Rata</Label>
              <Select value={installment ?? NO_INSTALLMENT} onValueChange={(v) => setInstallment(v === NO_INSTALLMENT ? null : (v as TaxInstallment))}>
                <SelectTrigger id="tp-installment"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_INSTALLMENT}>Non indicata</SelectItem>
                  {(Object.keys(TAX_INSTALLMENT_LABELS) as TaxInstallment[]).map((k) => <SelectItem key={k} value={k}>{TAX_INSTALLMENT_LABELS[k]}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="tp-year">Anno di riferimento</Label>
              <Input id="tp-year" inputMode="numeric" value={referenceYear} onChange={(e) => setReferenceYear(e.target.value.replace(/\D/g, '').slice(0, 4))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tp-date">Data del versamento</Label>
              <Input id="tp-date" type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tp-amount">Importo (€)</Label>
              <Input id="tp-amount" inputMode="decimal" placeholder="0,00" value={amountText} onChange={(e) => setAmountText(e.target.value)} className="tabular-nums" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tp-description">Descrizione</Label>
            <Input id="tp-description" value={description} maxLength={300} placeholder="Es. codice tributo 1792" onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tp-notes">Note</Label>
            <Input id="tp-notes" value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>Annulla</Button>
            <Button type="submit" disabled={!valid || mutation.isPending}>
              {mutation.isPending && <Loader2 className="animate-spin" />} {editing ? 'Salva' : 'Registra'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Versamenti F24 dell'anno (pagati nell'anno o riferiti all'anno). */
export function TaxPaymentsSection({ year, onOpen }: { year: number; onOpen: (state: TaxPaymentDialogState) => void }) {
  const confirm = useConfirm();
  const { data, isLoading } = useQuery({
    queryKey: ['tax-payments', year],
    queryFn: () => fetchTaxPayments(year),
  });
  const rows = data?.payments ?? [];
  const total = rows.filter((p) => p.paid_on.startsWith(String(year))).reduce((s, p) => s + p.amount_cents, 0);

  const deleteMutation = useMutation({
    mutationFn: (id: string) => moneyApi.deleteTaxPayment(id),
    onSuccess: () => toast.success('Versamento eliminato'),
  });

  const columns: ResponsiveTableColumn<TaxPayment>[] = [
    { key: 'date', header: 'Versato il', cell: (p) => <span className="whitespace-nowrap tabular-nums">{formatDay(p.paid_on)}</span> },
    {
      key: 'kind',
      header: 'Tributo',
      primary: true,
      cell: (p) => (
        <div className="min-w-0">
          <p className="truncate">
            {TAX_KIND_LABELS[p.kind]}
            {p.installment ? ` · ${TAX_INSTALLMENT_LABELS[p.installment]}` : ''}
          </p>
          {p.description && <p className="truncate text-xs text-muted-foreground">{p.description}</p>}
        </div>
      ),
    },
    { key: 'ref', header: 'Anno', cell: (p) => <span className="tabular-nums">{p.reference_year}</span> },
    { key: 'amount', header: 'Importo', align: 'right', cell: (p) => <span className="font-medium tabular-nums">{formatCents(p.amount_cents)}</span> },
    {
      key: 'actions',
      header: <span className="sr-only">Azioni</span>,
      align: 'right',
      className: 'py-1',
      cell: (p) => (
        <span className="inline-flex gap-1" onClick={(e) => e.stopPropagation()}>
          <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Modifica versamento" onClick={() => onOpen({ mode: 'edit', payment: p })}>
            <Pencil />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-status-danger-foreground"
            aria-label="Elimina versamento"
            disabled={deleteMutation.isPending}
            onClick={async () => {
              if (await confirm({
                title: 'Eliminare il versamento?',
                description: `${TAX_KIND_LABELS[p.kind]} di ${formatCents(p.amount_cents)} del ${formatDay(p.paid_on)}. Scadenze e INPS dedotto si ricalcolano.`,
                confirmText: 'Elimina',
              })) deleteMutation.mutate(p.id);
            }}
          >
            <Trash2 />
          </Button>
        </span>
      ),
    },
  ];

  return (
    <SectionCard
      icon={Landmark}
      title={`Versamenti F24 ${year}`}
      actions={
        <Button size="sm" variant="outline" onClick={() => onOpen({ mode: 'create' })}>
          <Plus /> Registra versamento
        </Button>
      }
    >
      {isLoading ? (
        <p className="px-4 py-4 text-sm text-muted-foreground">Carico i versamenti…</p>
      ) : rows.length === 0 ? (
        <p className="px-4 py-4 text-sm text-muted-foreground">
          Nessun versamento registrato per il {year}. Registra gli F24 pagati: le scadenze diventano “versate” e i
          contributi INPS pagati si deducono dall'imponibile.
        </p>
      ) : (
        <>
          <div className="p-2 lg:p-0">
            <ResponsiveTable columns={columns} rows={rows} rowKey={(p) => p.id} onRowClick={(p) => onOpen({ mode: 'edit', payment: p })} />
          </div>
          <p className="border-t px-4 py-2 text-xs text-muted-foreground">
            Versati nel {year}: <span className="font-medium text-foreground tabular-nums">{formatCents(total)}</span>
          </p>
        </>
      )}
    </SectionCard>
  );
}
