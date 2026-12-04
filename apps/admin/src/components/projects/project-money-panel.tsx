import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Activity, CreditCard, FileClock, FileSignature, Loader2, Plus, Receipt, ReceiptText, TrendingUp,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ResponsiveTable, type ResponsiveTableColumn } from '@/components/ui/responsive-table';
import { LoadingState } from '@/components/shared/loading-state';
import { KpiTile, MethodBadge, ReceivableStatusBadge, SectionCard } from '@/components/money/money-ui';
import { PaymentDialogs, type PaymentDialogState } from '@/components/money/payment-dialogs';
import { ReceivableDialogs, type ReceivableDialogState } from '@/components/money/receivable-dialogs';
import { RecordPaymentDialog } from '@/components/money/record-payment-dialog';
import { ProjectExpensesPanel } from '@/components/projects/project-expenses-panel';
import { DOCUMENT_TYPE_LABELS, STATUS_INFO, type EInvoiceStatus } from '@/lib/einvoices';
import {
  PAYMENT_SOURCE_LABELS,
  fetchPayment,
  fetchReceivable,
  formatCents,
  formatDay,
  type PaymentMethod,
  type PaymentSource,
} from '@/lib/money';
import { fetchProfitability, fetchProjectMoney, projectKeys } from '@/lib/projects';
import { QUOTE_STATUS_META, type QuoteStatus } from '@/lib/quote-status';
import { cn } from '@/lib/utils';
import type {
  ProjectMoneyInvoice,
  ProjectMoneyPayment,
  ProjectMoneyQuote,
  ProjectMoneyReceivable,
  ProjectProfitability,
} from '@/types/projects';

/** Euro (redditività, totali dei preventivi) con lo stesso formato dei centesimi del registro. */
const eur = (value: number) => formatCents(Math.round(value * 100));

const RATE_SOURCE_LABELS: Record<ProjectProfitability['hourly_rate_source'], string> = {
  project: 'Tariffa del progetto',
  freelancer_default: 'Tariffa predefinita dello studio',
  hardcoded_fallback: 'Tariffa di riserva (50 €/h): impostala in Studio freelance',
};

function Profitability({ projectId, estimatedHours }: { projectId: string; estimatedHours: number | null }) {
  const { data: p, isLoading } = useQuery({
    queryKey: projectKeys.profitability(projectId),
    queryFn: () => fetchProfitability(projectId),
  });

  return (
    <SectionCard
      icon={TrendingUp}
      title="Redditività"
      actions={
        p && p.running_timers > 0 ? (
          <Badge variant="info" className="gap-1">
            <Activity className="h-3 w-3" /> {p.running_timers === 1 ? '1 timer in corso' : `${p.running_timers} timer in corso`}
          </Badge>
        ) : undefined
      }
    >
      {isLoading || !p ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">{isLoading ? 'Carico…' : 'Redditività non disponibile'}</p>
      ) : (
        <div className="space-y-3 p-4">
          <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
            <KpiTile label="Preventivato" value={eur(p.quoted_eur)} hint="budget del progetto" />
            <KpiTile
              label="Ore lavorate"
              value={`${p.hours_total.toLocaleString('it-IT')} h`}
              hint={`${p.hours_billable.toLocaleString('it-IT')} h fatturabili${estimatedHours ? ` · stimate ${estimatedHours} h` : ''}`}
            />
            <KpiTile label="Costo del tempo" value={eur(p.time_cost_eur)} hint={`${eur(p.hourly_rate_eur)}/h sulle ore fatturabili`} />
            <KpiTile
              label="Margine"
              value={eur(p.net_eur)}
              tone={p.net_eur < 0 ? 'danger' : 'default'}
              hint={`spese del progetto: ${eur(p.expenses_eur)}`}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            Margine = preventivato − costo delle ore fatturabili − spese del progetto. {RATE_SOURCE_LABELS[p.hourly_rate_source]}.
          </p>
        </div>
      )}
    </SectionCard>
  );
}

/**
 * Tab Soldi: riepilogo, crediti, incassi, fatture e preventivi da
 * GET /api/client-projects/:id/money; spese (con registrazione e modifica) e
 * redditività per ore. Le righe di crediti e incassi aprono i dialoghi del
 * registro (dati freschi dall'API dei soldi).
 */
export function ProjectMoneyPanel({
  projectId,
  customerId,
  customerName,
  estimatedHours,
}: {
  projectId: string;
  customerId: string;
  customerName: string | null;
  estimatedHours: number | null;
}) {
  const navigate = useNavigate();
  const [recordOpen, setRecordOpen] = useState(false);
  const [paymentDialog, setPaymentDialog] = useState<PaymentDialogState | null>(null);
  const [receivableDialog, setReceivableDialog] = useState<ReceivableDialogState | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const customer = { id: customerId, name: customerName || 'Cliente' };

  const { data, isLoading, error } = useQuery({
    queryKey: projectKeys.money(projectId),
    queryFn: () => fetchProjectMoney(projectId),
  });

  const openPayment = async (row: ProjectMoneyPayment) => {
    setOpening(row.id);
    try {
      const detail = await fetchPayment(row.id);
      setPaymentDialog({ kind: 'detail', payment: detail.payment });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Incasso non disponibile');
    } finally {
      setOpening(null);
    }
  };

  const openReceivable = async (row: ProjectMoneyReceivable) => {
    setOpening(row.id);
    try {
      const detail = await fetchReceivable(row.id);
      setReceivableDialog({ kind: 'detail', receivable: detail.receivable });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Credito non disponibile');
    } finally {
      setOpening(null);
    }
  };

  if (isLoading) return <LoadingState />;
  if (error || !data) {
    return <p className="text-sm text-status-danger-foreground">{error instanceof Error ? error.message : 'Dati economici non disponibili'}</p>;
  }

  const { summary } = data;
  const budget = summary.budget_cents;
  const collectedShare = budget && budget > 0 ? Math.round((summary.collected_cents / budget) * 100) : null;
  const busy = (id: string) => opening === id && <Loader2 className="ml-1 inline h-3 w-3 animate-spin" />;

  const receivableColumns: ResponsiveTableColumn<ProjectMoneyReceivable>[] = [
    {
      key: 'due',
      header: 'Scadenza',
      cell: (r) => (
        <span className={cn('whitespace-nowrap tabular-nums', r.status === 'overdue' && 'font-medium text-status-danger-foreground')}>
          {r.due_on ? formatDay(r.due_on) : '—'}
        </span>
      ),
    },
    {
      key: 'description',
      header: 'Descrizione',
      primary: true,
      cell: (r) => (
        <span className={cn('block truncate lg:max-w-[34ch]', r.status === 'cancelled' && 'text-muted-foreground line-through')}>
          {r.description}
          {busy(r.id)}
        </span>
      ),
    },
    { key: 'amount', header: 'Importo', align: 'right', hideOnMobile: true, cell: (r) => <span className="tabular-nums">{formatCents(r.amount_cents)}</span> },
    { key: 'paid', header: 'Incassato', align: 'right', hideOnMobile: true, cell: (r) => <span className="tabular-nums text-muted-foreground">{formatCents(r.allocated_cents)}</span> },
    {
      key: 'outstanding',
      header: 'Residuo',
      align: 'right',
      cell: (r) => <span className="font-medium tabular-nums">{r.status === 'cancelled' ? '—' : formatCents(r.outstanding_cents)}</span>,
    },
    { key: 'status', header: 'Stato', cell: (r) => <ReceivableStatusBadge status={r.status} /> },
  ];

  const paymentColumns: ResponsiveTableColumn<ProjectMoneyPayment>[] = [
    { key: 'date', header: 'Data', cell: (p) => <span className="whitespace-nowrap tabular-nums">{formatDay(p.received_on)}</span> },
    {
      key: 'description',
      header: 'Descrizione',
      primary: true,
      cell: (p) => (
        <span className="block truncate lg:max-w-[34ch]">
          {p.description || PAYMENT_SOURCE_LABELS[p.source as PaymentSource] || p.source}
          {busy(p.id)}
        </span>
      ),
    },
    { key: 'method', header: 'Metodo', cell: (p) => <MethodBadge method={p.method as PaymentMethod} /> },
    {
      key: 'net',
      header: 'Netto',
      align: 'right',
      cell: (p) => (
        <span className="inline-flex flex-col items-end">
          <span className="font-medium tabular-nums">{formatCents(p.net_cents)}</span>
          {(p.refunded_cents ?? 0) > 0 && (
            <span className="text-[11px] tabular-nums text-muted-foreground">rimborsati {formatCents(p.refunded_cents)}</span>
          )}
        </span>
      ),
    },
  ];

  const invoiceColumns: ResponsiveTableColumn<ProjectMoneyInvoice>[] = [
    {
      key: 'number',
      header: 'Numero',
      primary: true,
      cell: (i) => (
        <span className="font-medium">
          {DOCUMENT_TYPE_LABELS[i.document_type] ?? i.document_type} {i.number ?? '(bozza)'}
        </span>
      ),
    },
    { key: 'date', header: 'Data', cell: (i) => <span className="tabular-nums">{i.issue_date ? formatDay(i.issue_date) : '—'}</span> },
    {
      key: 'status',
      header: 'Stato',
      cell: (i) => {
        const info = STATUS_INFO[i.status as EInvoiceStatus];
        return <Badge variant={info?.variant ?? 'neutral'} title={info?.hint}>{info?.label ?? i.status}</Badge>;
      },
    },
    {
      key: 'total',
      header: 'Totale',
      align: 'right',
      cell: (i) => (
        <span className="tabular-nums">{i.document_type === 'TD04' ? `−${formatCents(i.total_cents)}` : formatCents(i.total_cents)}</span>
      ),
    },
  ];

  const quoteColumns: ResponsiveTableColumn<ProjectMoneyQuote>[] = [
    { key: 'title', header: 'Preventivo', primary: true, cell: (q) => <span className="block truncate lg:max-w-[40ch]">{q.title}</span> },
    {
      key: 'status',
      header: 'Stato',
      cell: (q) => {
        const meta = QUOTE_STATUS_META[q.status as QuoteStatus];
        return <Badge variant={meta?.variant ?? 'neutral'}>{meta?.label ?? q.status}</Badge>;
      },
    },
    {
      key: 'signed',
      header: 'Firmato il',
      hideOnMobile: true,
      cell: (q) => <span className="tabular-nums text-muted-foreground">{q.signed_at ? formatDay(q.signed_at.slice(0, 10)) : '—'}</span>,
    },
    {
      key: 'total',
      header: 'Totale',
      align: 'right',
      cell: (q) => <span className="tabular-nums">{q.total != null ? eur(Number(q.total)) : '—'}</span>,
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 xl:grid-cols-6">
          <KpiTile label="Budget" value={budget != null ? formatCents(budget) : '—'} hint={budget == null ? 'non indicato' : summary.currency} />
          <KpiTile
            label="Incassato"
            value={formatCents(summary.collected_cents)}
            hint={collectedShare != null ? `${collectedShare}% del budget` : 'netto dei rimborsi'}
          />
          <KpiTile label="Da incassare" value={formatCents(summary.outstanding_cents)} hint="crediti aperti" />
          <KpiTile
            label="Scaduto"
            value={formatCents(summary.overdue_cents)}
            tone={summary.overdue_cents > 0 ? 'danger' : 'default'}
            hint="crediti oltre la scadenza"
          />
          <KpiTile label="Fatturato" value={formatCents(summary.invoiced_cents)} hint="fatture emesse, senza note di credito" />
          <KpiTile label="Spese" value={formatCents(summary.expenses_cents)} hint="spese del progetto" />
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto sm:flex-col">
          <Button size="sm" onClick={() => setRecordOpen(true)}>
            <Plus /> Registra incasso
          </Button>
          <Button size="sm" variant="outline" onClick={() => setReceivableDialog({ kind: 'create', customer, projectId })}>
            <Plus /> Nuovo credito
          </Button>
        </div>
      </div>

      <SectionCard icon={FileClock} title={`Crediti (${data.receivables.length})`}>
        <div className="p-2 lg:p-0">
          <ResponsiveTable
            columns={receivableColumns}
            rows={data.receivables}
            rowKey={(r) => r.id}
            onRowClick={(r) => void openReceivable(r)}
            emptyState={
              <p className="px-2 py-1 text-sm text-muted-foreground lg:px-4 lg:py-3">
                Nessun credito: le rate del piano pagamenti e le proforma del progetto compaiono qui.
              </p>
            }
          />
        </div>
      </SectionCard>

      <SectionCard icon={Receipt} title={`Incassi (${data.payments.length})`}>
        <div className="p-2 lg:p-0">
          <ResponsiveTable
            columns={paymentColumns}
            rows={data.payments}
            rowKey={(p) => p.id}
            onRowClick={(p) => void openPayment(p)}
            emptyState={
              <p className="px-2 py-1 text-sm text-muted-foreground lg:px-4 lg:py-3">
                Nessun incasso. Bonifici e contanti si registrano con “Registra incasso”; link, Stripe e proforma arrivano da soli.
              </p>
            }
          />
        </div>
      </SectionCard>

      <div className="grid gap-4 xl:grid-cols-2">
        <SectionCard icon={ReceiptText} title={`Fatture (${data.invoices.length})`}>
          <div className="p-2 lg:p-0">
            <ResponsiveTable
              columns={invoiceColumns}
              rows={data.invoices}
              rowKey={(i) => i.id}
              onRowClick={(i) => navigate(`/fatture?id=${i.id}`)}
              emptyState={
                <p className="px-2 py-1 text-sm text-muted-foreground lg:px-4 lg:py-3">
                  Nessuna fattura elettronica collegata: le fatture nascono dagli incassi (Fatture).
                </p>
              }
            />
          </div>
        </SectionCard>

        <SectionCard icon={FileSignature} title={`Preventivi (${data.quotes.length})`}>
          <div className="p-2 lg:p-0">
            <ResponsiveTable
              columns={quoteColumns}
              rows={data.quotes}
              rowKey={(q) => q.id}
              onRowClick={(q) => navigate(`/preventivi/${q.id}`)}
              emptyState={
                <p className="px-2 py-1 text-sm text-muted-foreground lg:px-4 lg:py-3">
                  Nessun preventivo collegato: è un lavoro esterno.
                </p>
              }
            />
          </div>
        </SectionCard>
      </div>

      <section className="space-y-2">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <CreditCard className="h-4 w-4" /> Spese ({data.expenses.length})
        </h3>
        <ProjectExpensesPanel projectId={projectId} />
      </section>

      <Profitability projectId={projectId} estimatedHours={estimatedHours} />

      <RecordPaymentDialog open={recordOpen} onOpenChange={setRecordOpen} defaultCustomer={customer} defaultProjectId={projectId} />
      <PaymentDialogs state={paymentDialog} onChange={setPaymentDialog} />
      <ReceivableDialogs state={receivableDialog} onChange={setReceivableDialog} />
    </div>
  );
}
