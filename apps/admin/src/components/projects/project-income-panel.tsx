import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileClock, Plus, Receipt } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/shared/loading-state';
import { KpiTile, SectionCard } from '@/components/money/money-ui';
import { PaymentsTable, ReceivablesTable } from '@/components/money/money-tables';
import { PaymentDialogs, type PaymentDialogState } from '@/components/money/payment-dialogs';
import { ReceivableDialogs, type ReceivableDialogState } from '@/components/money/receivable-dialogs';
import { RecordPaymentDialog } from '@/components/money/record-payment-dialog';
import { METHOD_LABELS, fetchKpi, fetchPayments, fetchReceivables, formatCents, plural } from '@/lib/money';

const ALL_TIME = { from: '2000-01-01', to: '2100-12-31' };

/**
 * Soldi del progetto dal registro unico: incassi (anche quelli arrivati da
 * link, Stripe e proforma), crediti con lo stato calcolato e "Registra
 * incasso" già legato al progetto. Prima leggeva solo il tracker manuale.
 */
export function ProjectIncomePanel({
  projectId,
  customerId = null,
  customerName = null,
}: {
  projectId: string;
  customerId?: string | null;
  customerName?: string | null;
}) {
  const [recordOpen, setRecordOpen] = useState(false);
  const [paymentDialog, setPaymentDialog] = useState<PaymentDialogState | null>(null);
  const [receivableDialog, setReceivableDialog] = useState<ReceivableDialogState | null>(null);
  const customer = customerId ? { id: customerId, name: customerName || 'Cliente' } : null;

  const kpi = useQuery({
    queryKey: ['money', 'kpi', { project_id: projectId, ...ALL_TIME }],
    queryFn: () => fetchKpi({ project_id: projectId, ...ALL_TIME }),
  });
  const payments = useQuery({
    queryKey: ['money', 'payments', { project_id: projectId }],
    queryFn: () => fetchPayments({ project_id: projectId, limit: 200 }),
  });
  const receivables = useQuery({
    queryKey: ['money', 'receivables', { status: 'all', project_id: projectId }],
    queryFn: () => fetchReceivables({ status: 'all', project_id: projectId }),
  });

  if (kpi.isLoading && payments.isLoading) return <LoadingState />;

  const k = kpi.data;
  const paymentRows = payments.data?.payments ?? [];
  const receivableRows = receivables.data?.receivables ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3">
          <KpiTile label="Incassato" value={k ? formatCents(k.collected.total_cents) : '—'} hint="netto dei rimborsi" />
          <KpiTile label="Da incassare" value={k ? formatCents(k.receivables.open_cents) : '—'} hint={k ? plural(k.receivables.open_count, 'credito aperto', 'crediti aperti') : undefined} />
          <KpiTile
            label="Scaduto"
            value={k ? formatCents(k.receivables.overdue_cents) : '—'}
            tone={k && k.receivables.overdue_cents > 0 ? 'danger' : 'default'}
            hint={k ? plural(k.receivables.overdue_count, 'credito', 'crediti') : undefined}
          />
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto sm:flex-col">
          <Button size="sm" onClick={() => setRecordOpen(true)}>
            <Plus /> Registra incasso
          </Button>
          {customer && (
            <Button size="sm" variant="outline" onClick={() => setReceivableDialog({ kind: 'create', customer, projectId })}>
              <Plus /> Nuovo credito
            </Button>
          )}
        </div>
      </div>

      {k && k.collected.by_method.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {k.collected.by_method.map((m) => (
            <Badge key={m.method} variant="outline" className="gap-1.5">
              {METHOD_LABELS[m.method] ?? m.method}
              <span className="font-semibold tabular-nums">{formatCents(m.total_cents)}</span>
            </Badge>
          ))}
        </div>
      )}

      <SectionCard icon={FileClock} title="Crediti">
        {receivables.isLoading ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">Carico…</p>
        ) : receivableRows.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">
            Nessun credito: le rate del piano pagamenti e le proforma del progetto compaiono qui.
          </p>
        ) : (
          <div className="p-2 lg:p-0">
            <ReceivablesTable
              rows={receivableRows}
              showCustomer={false}
              showProject={false}
              onOpen={(kind, receivable) => setReceivableDialog({ kind, receivable })}
            />
          </div>
        )}
      </SectionCard>

      <SectionCard icon={Receipt} title="Incassi">
        {payments.isLoading ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">Carico…</p>
        ) : paymentRows.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">
            Nessun incasso per questo progetto. Bonifici e contanti si registrano con “Registra incasso”; link, Stripe e proforma arrivano da soli.
          </p>
        ) : (
          <div className="p-2 lg:p-0">
            <PaymentsTable
              rows={paymentRows}
              showCustomer={false}
              showProject={false}
              onOpen={(kind, payment) => setPaymentDialog({ kind, payment })}
            />
          </div>
        )}
      </SectionCard>

      <RecordPaymentDialog open={recordOpen} onOpenChange={setRecordOpen} defaultCustomer={customer} defaultProjectId={projectId} />
      <PaymentDialogs state={paymentDialog} onChange={setPaymentDialog} />
      <ReceivableDialogs state={receivableDialog} onChange={setReceivableDialog} />
    </div>
  );
}
