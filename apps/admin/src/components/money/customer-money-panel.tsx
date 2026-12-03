import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileClock, Plus, Receipt } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/shared/loading-state';
import { fetchCustomerSummary, fetchPayments, fetchReceivables, formatCents, plural } from '@/lib/money';
import { KpiTile, SectionCard } from './money-ui';
import { PaymentsTable, ReceivablesTable } from './money-tables';
import { PaymentDialogs, type PaymentDialogState } from './payment-dialogs';
import { ReceivableDialogs, type ReceivableDialogState } from './receivable-dialogs';
import { RecordPaymentDialog } from './record-payment-dialog';
import type { PickedCustomer } from './pickers';

/**
 * Tab "Pagamenti" della scheda cliente: incassato (sempre e nell'anno),
 * crediti con lo stato calcolato e incassi del registro unico. Prima leggeva
 * il tracker filtrato per cliente e mostrava "Nessun pagamento" anche con
 * tre rate pagate.
 */
export function CustomerMoneyPanel({ customer }: { customer: PickedCustomer }) {
  const [recordOpen, setRecordOpen] = useState(false);
  const [paymentDialog, setPaymentDialog] = useState<PaymentDialogState | null>(null);
  const [receivableDialog, setReceivableDialog] = useState<ReceivableDialogState | null>(null);

  const summary = useQuery({
    queryKey: ['money', 'customer-summary', customer.id],
    queryFn: () => fetchCustomerSummary(customer.id),
  });
  const payments = useQuery({
    queryKey: ['money', 'payments', { customer_id: customer.id }],
    queryFn: () => fetchPayments({ customer_id: customer.id, limit: 200 }),
  });
  const receivables = useQuery({
    queryKey: ['money', 'receivables', { status: 'all', customer_id: customer.id }],
    queryFn: () => fetchReceivables({ status: 'all', customer_id: customer.id }),
  });

  if (summary.isLoading && payments.isLoading) return <LoadingState />;

  const s = summary.data;
  const paymentRows = payments.data?.payments ?? [];
  const receivableRows = receivables.data?.receivables ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
          <KpiTile label="Incassato in tutto" value={s ? formatCents(s.revenue_cents) : '—'} />
          <KpiTile label={`Incassato ${s?.year ?? ''}`.trim()} value={s ? formatCents(s.year_revenue_cents) : '—'} />
          <KpiTile
            label="Da incassare"
            value={s ? formatCents(s.receivables.open_cents) : '—'}
            hint={s ? `${formatCents(s.receivables.due_next_30_days_cents)} nei prossimi 30 giorni` : undefined}
          />
          <KpiTile
            label="Scaduto"
            value={s ? formatCents(s.receivables.overdue_cents) : '—'}
            tone={s && s.receivables.overdue_cents > 0 ? 'danger' : 'default'}
            hint={s ? plural(s.receivables.overdue_count, 'credito', 'crediti') : undefined}
          />
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto sm:flex-col">
          <Button size="sm" onClick={() => setRecordOpen(true)}>
            <Plus /> Registra incasso
          </Button>
          <Button size="sm" variant="outline" onClick={() => setReceivableDialog({ kind: 'create', customer })}>
            <Plus /> Nuovo credito
          </Button>
        </div>
      </div>

      <SectionCard icon={FileClock} title="Crediti">
        {receivables.isLoading ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">Carico…</p>
        ) : receivableRows.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">
            Nessun credito. Rate dei progetti e proforma emesse compaiono qui da sole.
          </p>
        ) : (
          <div className="p-2 lg:p-0">
            <ReceivablesTable rows={receivableRows} showCustomer={false} onOpen={(kind, receivable) => setReceivableDialog({ kind, receivable })} />
          </div>
        )}
      </SectionCard>

      <SectionCard icon={Receipt} title="Incassi">
        {payments.isLoading ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">Carico…</p>
        ) : paymentRows.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">Nessun incasso registrato per questo cliente.</p>
        ) : (
          <div className="p-2 lg:p-0">
            <PaymentsTable rows={paymentRows} showCustomer={false} onOpen={(kind, payment) => setPaymentDialog({ kind, payment })} />
          </div>
        )}
      </SectionCard>

      <RecordPaymentDialog open={recordOpen} onOpenChange={setRecordOpen} defaultCustomer={customer} />
      <PaymentDialogs state={paymentDialog} onChange={setPaymentDialog} />
      <ReceivableDialogs state={receivableDialog} onChange={setReceivableDialog} />
    </div>
  );
}
