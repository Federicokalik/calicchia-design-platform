import type { ReactNode } from 'react';
import { Ban, Eye, Link2, MoreHorizontal, Pencil, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ResponsiveTable, type ResponsiveTableColumn } from '@/components/ui/responsive-table';
import { cn } from '@/lib/utils';
import {
  PAYMENT_SOURCE_LABELS,
  formatCents,
  formatDay,
  isReceivableReadOnly,
  type LedgerPayment,
  type Receivable,
} from '@/lib/money';
import { AllocationBadge, MethodBadge, PaymentAmount, ReceivableOrigin, ReceivableStatusBadge } from './money-ui';
import type { PaymentDialogKind } from './payment-dialogs';

/** Le azioni di riga non devono aprire anche il dettaglio (i portali fanno risalire i click). */
function StopRowClick({ children }: { children: ReactNode }) {
  return (
    <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} className="inline-flex">
      {children}
    </div>
  );
}

function PaymentRowActions({ payment, onOpen }: { payment: LedgerPayment; onOpen: (kind: PaymentDialogKind, p: LedgerPayment) => void }) {
  const voided = !!payment.voided_at;
  return (
    <StopRowClick>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Azioni sull'incasso">
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => onOpen('detail', payment)}><Eye /> Dettaglio e abbinamenti</DropdownMenuItem>
          {!voided && (
            <>
              <DropdownMenuItem onSelect={() => onOpen('edit', payment)}><Pencil /> Modifica</DropdownMenuItem>
              {payment.unallocated_cents > 0 && (
                <DropdownMenuItem onSelect={() => onOpen('match', payment)}><Link2 /> Abbina a credito</DropdownMenuItem>
              )}
              {payment.net_cents > 0 && (
                <DropdownMenuItem onSelect={() => onOpen('refund', payment)}><RotateCcw /> Rimborso</DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-status-danger-foreground" onSelect={() => onOpen('void', payment)}>
                <Ban /> Annulla incasso
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </StopRowClick>
  );
}

/** Registro degli incassi: data, cliente, descrizione, metodo, abbinamento, netto. */
export function PaymentsTable({
  rows,
  onOpen,
  showCustomer = true,
  showProject = true,
  emptyState,
}: {
  rows: LedgerPayment[];
  onOpen: (kind: PaymentDialogKind, p: LedgerPayment) => void;
  showCustomer?: boolean;
  showProject?: boolean;
  emptyState?: ReactNode;
}) {
  const columns: ResponsiveTableColumn<LedgerPayment>[] = [
    {
      key: 'date',
      header: 'Data',
      cell: (p) => <span className="whitespace-nowrap tabular-nums">{formatDay(p.received_on)}</span>,
    },
    ...(showCustomer
      ? [{
          key: 'customer',
          header: 'Cliente',
          primary: true,
          cell: (p: LedgerPayment) => (
            <div className="min-w-0">
              <p className={cn('truncate', !p.customer_id && 'text-status-warning-foreground')}>
                {p.customer_name || (p.customer_id ? 'Cliente' : 'Senza cliente')}
              </p>
              {!p.customer_id && p.payer_name && <p className="truncate text-xs text-muted-foreground">{p.payer_name}</p>}
            </div>
          ),
        } satisfies ResponsiveTableColumn<LedgerPayment>]
      : []),
    {
      key: 'description',
      header: 'Descrizione',
      primary: !showCustomer,
      cell: (p) => (
        <div className="min-w-0 lg:max-w-[32ch]">
          <p className={cn('truncate', p.voided_at && 'text-muted-foreground line-through')}>
            {p.description || PAYMENT_SOURCE_LABELS[p.source]}
          </p>
          {showProject && p.project_name && <p className="truncate text-xs text-muted-foreground">{p.project_name}</p>}
        </div>
      ),
    },
    { key: 'method', header: 'Metodo', cell: (p) => <MethodBadge method={p.method} /> },
    { key: 'allocation', header: 'Abbinamento', cell: (p) => <AllocationBadge payment={p} /> },
    { key: 'amount', header: 'Netto', align: 'right', cell: (p) => <PaymentAmount payment={p} /> },
    {
      key: 'actions',
      header: <span className="sr-only">Azioni</span>,
      align: 'right',
      hideOnMobile: true,
      className: 'w-10 py-1',
      cell: (p) => <PaymentRowActions payment={p} onOpen={onOpen} />,
    },
  ];
  return (
    <ResponsiveTable
      columns={columns}
      rows={rows}
      rowKey={(p) => p.id}
      onRowClick={(p) => onOpen('detail', p)}
      mobileTrailing={(p) => <PaymentRowActions payment={p} onOpen={onOpen} />}
      emptyState={emptyState}
    />
  );
}

export type ReceivableAction = 'detail' | 'edit' | 'cancel';

function ReceivableRowActions({ receivable, onOpen }: { receivable: Receivable; onOpen: (kind: ReceivableAction, r: Receivable) => void }) {
  const manual = !isReceivableReadOnly(receivable) && receivable.status !== 'cancelled';
  return (
    <StopRowClick>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Azioni sul credito">
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => onOpen('detail', receivable)}><Eye /> Dettaglio</DropdownMenuItem>
          {manual && (
            <>
              <DropdownMenuItem onSelect={() => onOpen('edit', receivable)}><Pencil /> Modifica</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-status-danger-foreground" onSelect={() => onOpen('cancel', receivable)}>
                <Ban /> Annulla credito
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </StopRowClick>
  );
}

/** Crediti: scadenza, cliente, descrizione, origine, importi e stato calcolato. */
export function ReceivablesTable({
  rows,
  onOpen,
  showCustomer = true,
  showProject = true,
  emptyState,
}: {
  rows: Receivable[];
  onOpen: (kind: ReceivableAction, r: Receivable) => void;
  showCustomer?: boolean;
  showProject?: boolean;
  emptyState?: ReactNode;
}) {
  const columns: ResponsiveTableColumn<Receivable>[] = [
    {
      key: 'due',
      header: 'Scadenza',
      cell: (r) => (
        <span className={cn('whitespace-nowrap tabular-nums', r.status === 'overdue' && 'font-medium text-status-danger-foreground')}>
          {r.due_on ? formatDay(r.due_on) : '—'}
        </span>
      ),
    },
    ...(showCustomer
      ? [{
          key: 'customer',
          header: 'Cliente',
          primary: true,
          cell: (r: Receivable) => <span className="block truncate lg:max-w-[22ch]">{r.customer_name || '—'}</span>,
        } satisfies ResponsiveTableColumn<Receivable>]
      : []),
    {
      key: 'description',
      header: 'Descrizione',
      primary: !showCustomer,
      cell: (r) => (
        <div className="min-w-0 lg:max-w-[30ch]">
          <p className={cn('truncate', r.status === 'cancelled' && 'text-muted-foreground line-through')}>{r.description}</p>
          {showProject && r.project_name && <p className="truncate text-xs text-muted-foreground">{r.project_name}</p>}
        </div>
      ),
    },
    { key: 'origin', header: 'Origine', cell: (r) => <ReceivableOrigin receivable={r} /> },
    { key: 'amount', header: 'Importo', align: 'right', hideOnMobile: true, cell: (r) => <span className="tabular-nums">{formatCents(r.amount_cents)}</span> },
    { key: 'paid', header: 'Incassato', align: 'right', hideOnMobile: true, cell: (r) => <span className="tabular-nums text-muted-foreground">{formatCents(r.allocated_cents)}</span> },
    {
      key: 'outstanding',
      header: 'Residuo',
      align: 'right',
      cell: (r) => <span className="font-medium tabular-nums">{r.status === 'cancelled' ? '—' : formatCents(r.outstanding_cents)}</span>,
    },
    { key: 'status', header: 'Stato', cell: (r) => <ReceivableStatusBadge status={r.status} /> },
    {
      key: 'actions',
      header: <span className="sr-only">Azioni</span>,
      align: 'right',
      hideOnMobile: true,
      className: 'w-10 py-1',
      cell: (r) => <ReceivableRowActions receivable={r} onOpen={onOpen} />,
    },
  ];
  return (
    <ResponsiveTable
      columns={columns}
      rows={rows}
      rowKey={(r) => r.id}
      onRowClick={(r) => onOpen('detail', r)}
      mobileTrailing={(r) => <ReceivableRowActions receivable={r} onOpen={onOpen} />}
      emptyState={emptyState}
    />
  );
}
