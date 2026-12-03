import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import {
  METHOD_LABELS,
  RECEIVABLE_SOURCE_LABELS,
  RECEIVABLE_STATUS,
  allocationState,
  formatCents,
  type LedgerPayment,
  type PaymentMethod,
  type Receivable,
  type ReceivableStatus,
} from '@/lib/money';

export function MethodBadge({ method }: { method: PaymentMethod | null | undefined }) {
  if (!method) return <span className="text-xs text-muted-foreground">—</span>;
  return <Badge variant="outline">{METHOD_LABELS[method] ?? method}</Badge>;
}

export function ReceivableStatusBadge({ status }: { status: ReceivableStatus }) {
  const cfg = RECEIVABLE_STATUS[status] ?? { label: status, variant: 'neutral' as const };
  return <Badge variant={cfg.variant}>{cfg.label}</Badge>;
}

export function AllocationBadge({ payment }: { payment: LedgerPayment }) {
  const cfg = allocationState(payment);
  return <Badge variant={cfg.variant}>{cfg.label}</Badge>;
}

/** Importo netto di un incasso, con il rimborso sotto se c'è. */
export function PaymentAmount({ payment }: { payment: LedgerPayment }) {
  return (
    <span className="inline-flex flex-col items-end">
      <span className={cn('font-medium tabular-nums', payment.voided_at && 'text-muted-foreground line-through')}>
        {formatCents(payment.net_cents)}
      </span>
      {payment.refunded_cents > 0 && !payment.voided_at && (
        <span className="text-[11px] text-muted-foreground tabular-nums">
          rimborsati {formatCents(payment.refunded_cents)}
        </span>
      )}
    </span>
  );
}

/**
 * Origine di un credito con il link a dove si modifica: la rata al
 * progetto, la proforma alla sua tab. Manuali e importati si gestiscono qui.
 */
export function ReceivableOrigin({ receivable }: { receivable: Receivable }) {
  const label = RECEIVABLE_SOURCE_LABELS[receivable.source] ?? receivable.source;
  if (receivable.proforma_id) {
    return (
      <Link to="/fatturazione?tab=proforma" className="text-xs underline decoration-border-strong underline-offset-2 hover:decoration-primary">
        Proforma {receivable.proforma_number ?? ''}
      </Link>
    );
  }
  if (receivable.schedule_id && receivable.project_id) {
    return (
      <Link
        to={`/progetti/${receivable.project_id}?tab=incassi`}
        className="text-xs underline decoration-border-strong underline-offset-2 hover:decoration-primary"
      >
        {label}
      </Link>
    );
  }
  return <span className="text-xs text-muted-foreground">{label}</span>;
}

/** Riquadro di un indicatore: etichetta, valore, riga di nota. */
export function KpiTile({
  label,
  value,
  hint,
  tone = 'default',
  onClick,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: 'default' | 'danger' | 'warning';
  onClick?: () => void;
}) {
  const body = (
    <>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p
        className={cn(
          'mt-1 font-display text-xl font-medium tabular-nums tracking-tight sm:text-2xl',
          tone === 'danger' && 'text-status-danger-foreground',
          tone === 'warning' && 'text-status-warning-foreground',
        )}
      >
        {value}
      </p>
      {hint && <p className="mt-0.5 text-[11px] text-muted-foreground">{hint}</p>}
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="flex flex-col justify-start rounded-sm border bg-card p-3 text-left transition-colors hover:border-border-strong hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-4"
      >
        {body}
      </button>
    );
  }
  return <div className="flex flex-col justify-start rounded-sm border bg-card p-3 sm:p-4">{body}</div>;
}

/** Intestazione di una sezione a riquadro (stesso schema di Impostazioni → Sicurezza). */
export function SectionCard({
  title,
  icon: Icon,
  actions,
  children,
  className,
}: {
  title: ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('rounded-md border bg-card', className)}>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
        <div className="flex items-center gap-2">
          {Icon && <Icon className="h-4 w-4" />}
          <h3 className="text-sm font-medium">{title}</h3>
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}
