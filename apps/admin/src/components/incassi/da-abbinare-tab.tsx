import { useState } from 'react';
import { CheckCircle2, Link2, UserX, Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResponsiveTable, type ResponsiveTableColumn } from '@/components/ui/responsive-table';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { MethodBadge, SectionCard } from '@/components/money/money-ui';
import { PaymentDialogs, type PaymentDialogState } from '@/components/money/payment-dialogs';
import { useToMatchPayments } from '@/hooks/use-to-match-payments';
import { PAYMENT_SOURCE_LABELS, formatCents, formatDay, type LedgerPayment } from '@/lib/money';

function MatchButton({ payment, onOpen }: { payment: LedgerPayment; onOpen: (s: PaymentDialogState) => void }) {
  return (
    <span onClick={(e) => e.stopPropagation()} className="inline-flex">
      <Button size="sm" variant="outline" className="h-8" onClick={() => onOpen({ kind: 'match', payment })}>
        <Link2 /> Abbina
      </Button>
    </span>
  );
}

export function DaAbbinareTab() {
  const { isLoading, withoutCustomer, partial } = useToMatchPayments();
  const [dialog, setDialog] = useState<PaymentDialogState | null>(null);

  const base: ResponsiveTableColumn<LedgerPayment>[] = [
    { key: 'date', header: 'Data', cell: (p) => <span className="whitespace-nowrap tabular-nums">{formatDay(p.received_on)}</span> },
    { key: 'method', header: 'Metodo', cell: (p) => <MethodBadge method={p.method} /> },
  ];
  const withoutCustomerColumns: ResponsiveTableColumn<LedgerPayment>[] = [
    base[0],
    {
      key: 'who',
      header: 'Pagatore e descrizione',
      primary: true,
      cell: (p) => (
        <div className="min-w-0 lg:max-w-[40ch]">
          <p className="truncate">{p.payer_name || p.payer_email || 'Pagatore sconosciuto'}</p>
          <p className="truncate text-xs text-muted-foreground">{p.description || PAYMENT_SOURCE_LABELS[p.source]}</p>
        </div>
      ),
    },
    base[1],
    { key: 'amount', header: 'Importo', align: 'right', cell: (p) => <span className="font-medium tabular-nums">{formatCents(p.net_cents)}</span> },
    { key: 'action', header: <span className="sr-only">Azioni</span>, align: 'right', hideOnMobile: true, className: 'py-1', cell: (p) => <MatchButton payment={p} onOpen={setDialog} /> },
  ];
  const partialColumns: ResponsiveTableColumn<LedgerPayment>[] = [
    base[0],
    {
      key: 'customer',
      header: 'Cliente',
      primary: true,
      cell: (p) => (
        <div className="min-w-0 lg:max-w-[40ch]">
          <p className="truncate">{p.customer_name || 'Cliente'}</p>
          <p className="truncate text-xs text-muted-foreground">
            {[p.description || PAYMENT_SOURCE_LABELS[p.source], p.project_name].filter(Boolean).join(' · ')}
          </p>
        </div>
      ),
    },
    base[1],
    { key: 'net', header: 'Netto', align: 'right', hideOnMobile: true, cell: (p) => <span className="tabular-nums text-muted-foreground">{formatCents(p.net_cents)}</span> },
    { key: 'free', header: 'Da abbinare', align: 'right', cell: (p) => <span className="font-medium tabular-nums">{formatCents(p.unallocated_cents)}</span> },
    { key: 'action', header: <span className="sr-only">Azioni</span>, align: 'right', hideOnMobile: true, className: 'py-1', cell: (p) => <MatchButton payment={p} onOpen={setDialog} /> },
  ];

  if (isLoading) return <LoadingState />;

  if (withoutCustomer.length === 0 && partial.length === 0) {
    return (
      <EmptyState
        icon={CheckCircle2}
        title="Tutto abbinato"
        description="Ogni incasso ha il suo cliente e paga i suoi crediti. Gli incassi arrivati senza cliente (es. un bonifico da un nome diverso) finiscono qui."
      />
    );
  }

  const sum = (rows: LedgerPayment[], key: 'net_cents' | 'unallocated_cents') => rows.reduce((s, p) => s + p[key], 0);

  return (
    <div className="space-y-4">
      <SectionCard
        icon={UserX}
        title={`Senza cliente · ${withoutCustomer.length}`}
        actions={withoutCustomer.length > 0 ? <span className="text-xs tabular-nums text-muted-foreground">{formatCents(sum(withoutCustomer, 'net_cents'))}</span> : undefined}
      >
        <p className="border-b px-4 py-2 text-xs text-muted-foreground">
          Soldi entrati senza un cliente riconosciuto: scegli chi ha pagato e quale credito chiude.
        </p>
        {withoutCustomer.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">Nessuno.</p>
        ) : (
          <div className="p-2 lg:p-0">
            <ResponsiveTable
              columns={withoutCustomerColumns}
              rows={withoutCustomer}
              rowKey={(p) => p.id}
              onRowClick={(p) => setDialog({ kind: 'detail', payment: p })}
              mobileTrailing={(p) => <MatchButton payment={p} onOpen={setDialog} />}
            />
          </div>
        )}
      </SectionCard>

      <SectionCard
        icon={Wallet}
        title={`Con una parte da abbinare · ${partial.length}`}
        actions={partial.length > 0 ? <span className="text-xs tabular-nums text-muted-foreground">{formatCents(sum(partial, 'unallocated_cents'))}</span> : undefined}
      >
        <p className="border-b px-4 py-2 text-xs text-muted-foreground">
          Il cliente c'è, ma l'incasso non paga ancora un credito (o solo in parte). Abbinalo, oppure crea il credito in “Crediti”.
        </p>
        {partial.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">Nessuno.</p>
        ) : (
          <div className="p-2 lg:p-0">
            <ResponsiveTable
              columns={partialColumns}
              rows={partial}
              rowKey={(p) => p.id}
              onRowClick={(p) => setDialog({ kind: 'detail', payment: p })}
              mobileTrailing={(p) => <MatchButton payment={p} onOpen={setDialog} />}
            />
          </div>
        )}
      </SectionCard>

      <PaymentDialogs state={dialog} onChange={setDialog} />
    </div>
  );
}
