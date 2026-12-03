import { Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  centsToInput,
  formatCents,
  formatDay,
  parseEuroToCents,
  type AllocationDraft,
  type Receivable,
} from '@/lib/money';
import { ReceivableStatusBadge } from './money-ui';

/**
 * Elenco dei crediti aperti da pagare con un incasso: casella per sceglierli
 * e importo da abbinare a ciascuno (di default il massimo possibile).
 */
export function AllocationPicker({
  receivables,
  availableCents,
  draft,
  onDraftChange,
  loading = false,
  emptyText,
  highlightCents,
  showCustomer = false,
  title = 'Crediti aperti',
}: {
  receivables: Receivable[];
  availableCents: number;
  draft: AllocationDraft;
  onDraftChange: (draft: AllocationDraft) => void;
  loading?: boolean;
  emptyText: string;
  highlightCents?: number | null;
  showCustomer?: boolean;
  title?: string;
}) {
  const selectedTotal = Object.values(draft).reduce((s, t) => s + (parseEuroToCents(t) ?? 0), 0);
  const remaining = availableCents - selectedTotal;

  const toggle = (r: Receivable, checked: boolean) => {
    const next = { ...draft };
    if (checked) {
      const room = Math.max(remaining, 0);
      const cents = room > 0 ? Math.min(r.outstanding_cents, room) : r.outstanding_cents;
      next[r.id] = centsToInput(cents);
    } else {
      delete next[r.id];
    }
    onDraftChange(next);
  };

  return (
    <div className="rounded-sm border">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2 text-xs">
        <span className="font-medium">{title}</span>
        <span className={cn('tabular-nums text-muted-foreground', remaining < 0 && 'font-medium text-status-danger-foreground')}>
          Resta da abbinare: {formatCents(remaining)}
        </span>
      </div>
      {loading ? (
        <p className="flex items-center gap-2 px-3 py-3 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Cerco i crediti aperti…
        </p>
      ) : receivables.length === 0 ? (
        <p className="px-3 py-3 text-xs text-muted-foreground">{emptyText}</p>
      ) : (
        <ul className="max-h-72 divide-y overflow-y-auto">
          {receivables.map((r) => {
            const checked = r.id in draft;
            const inputId = `alloc-${r.id}`;
            const meta = [
              showCustomer ? r.customer_name : null,
              r.project_name,
              r.due_on ? `scade ${formatDay(r.due_on)}` : 'senza scadenza',
            ].filter(Boolean).join(' · ');
            return (
              <li key={r.id} className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2', checked && 'bg-primary/5')}>
                <Checkbox
                  id={`chk-${r.id}`}
                  checked={checked}
                  onCheckedChange={(v) => toggle(r, v === true)}
                  aria-label={`Abbina a ${r.description}`}
                />
                <label htmlFor={`chk-${r.id}`} className="min-w-0 flex-1 cursor-pointer">
                  <span className="block truncate text-sm">{r.description}</span>
                  <span className="block truncate text-xs text-muted-foreground">{meta}</span>
                </label>
                <div className="flex items-center gap-2">
                  {highlightCents != null && highlightCents > 0 && highlightCents === r.outstanding_cents && (
                    <Badge variant="info">Stesso importo</Badge>
                  )}
                  <ReceivableStatusBadge status={r.status} />
                  <span className="w-24 text-right text-sm tabular-nums">{formatCents(r.outstanding_cents)}</span>
                </div>
                {checked && (
                  <div className="flex w-full items-center justify-end gap-2">
                    <label htmlFor={inputId} className="text-xs text-muted-foreground">Importo da abbinare (€)</label>
                    <Input
                      id={inputId}
                      value={draft[r.id]}
                      onChange={(e) => onDraftChange({ ...draft, [r.id]: e.target.value })}
                      inputMode="decimal"
                      className="h-8 w-28 text-right tabular-nums"
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
