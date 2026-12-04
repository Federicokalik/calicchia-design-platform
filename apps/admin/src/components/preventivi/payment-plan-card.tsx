import { AlertTriangle, CheckCircle2, CreditCard, Star } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { formatCents } from '@/lib/money';
import { describeDue, formatPercent, type PlanOption } from '@/lib/payment-plan';

interface Props {
  options: PlanOption[];
  /** Modalità scelta dal cliente alla firma. */
  chosenOptionId: string | null;
  signed: boolean;
  /** Il piano si può ancora cambiare (preventivo non firmato né annullato). */
  editable: boolean;
  onEdit?: () => void;
}

/**
 * Piano dei pagamenti nella scheda del preventivo: le modalità proposte, le
 * loro rate con importo e scadenza. Firmato: in evidenza quella scelta dal
 * cliente (le sue rate sono diventate rate del progetto).
 */
export function PaymentPlanCard({ options, chosenOptionId, signed, editable, onEdit }: Props) {
  const invalid = options.filter((o) => !o.valid);

  return (
    <div className="rounded-lg border bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <CreditCard className="h-4 w-4 text-muted-foreground" />
        <h2 className="text-sm font-semibold">Piano dei pagamenti</h2>
        <span className="text-xs text-muted-foreground">
          {options.length === 0
            ? 'nessuna modalità'
            : options.length === 1
              ? '1 modalità'
              : signed ? `${options.length} modalità proposte` : `${options.length} modalità, il cliente ne sceglie una alla firma`}
        </span>
        {editable && onEdit && (
          <button type="button" onClick={onEdit} className="ml-auto text-xs font-medium text-primary hover:underline">
            Modifica nell'editor
          </button>
        )}
      </div>

      {options.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">
          Nessuna modalità di pagamento nel documento: alla firma non verranno create rate né crediti.
        </p>
      ) : (
        <div className="divide-y">
          {invalid.length > 0 && !signed && (
            <div className="flex items-start gap-2 bg-amber-50 px-4 py-2.5 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
              <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
              <span>
                {invalid.length === 1 ? `"${invalid[0].label}" non ha` : `${invalid.length} modalità non hanno`} rate che sommano al 100%:
                il preventivo non si può inviare finché non le correggi.
              </span>
            </div>
          )}
          {options.map((o) => {
            const chosen = signed && o.id === chosenOptionId;
            const dimmed = signed && !!chosenOptionId && !chosen;
            return (
              <div
                key={o.id}
                className={cn(
                  'px-4 py-3 space-y-2',
                  chosen && 'bg-emerald-50/70 dark:bg-emerald-950/30',
                  dimmed && 'opacity-55',
                )}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{o.label}</span>
                  {chosen && (
                    <Badge variant="success"><CheckCircle2 className="h-3 w-3" /> Scelta dal cliente</Badge>
                  )}
                  {o.is_recommended && (
                    <Badge variant="outline"><Star className="h-3 w-3" /> Consigliata</Badge>
                  )}
                  {o.discount_percent > 0 && <Badge variant="info">Sconto {formatPercent(o.discount_percent)}%</Badge>}
                  {o.amount_cents != null && <Badge variant="neutral">Importo fisso</Badge>}
                  {!o.valid && (
                    <Badge variant="warning"><AlertTriangle className="h-3 w-3" /> Rate da sistemare</Badge>
                  )}
                  <span className="ml-auto text-sm font-semibold tabular-nums">{formatCents(o.total_cents)}</span>
                </div>
                {(o.method || o.note) && (
                  <p className="text-xs text-muted-foreground">
                    {[o.method ? `Via ${o.method}` : '', o.note ?? ''].filter(Boolean).join(' · ')}
                  </p>
                )}
                {o.installments.length > 0 ? (
                  <ul className="space-y-1">
                    {o.installments.map((r, i) => (
                      <li key={r.id ?? i} className="grid grid-cols-[1fr_auto] gap-x-3 text-xs sm:grid-cols-[minmax(0,1fr)_4rem_minmax(0,12rem)_6.5rem]">
                        <span className="truncate">{r.label}</span>
                        <span className="text-right tabular-nums sm:order-last">{formatCents(r.amount_cents)}</span>
                        <span className="text-muted-foreground tabular-nums sm:text-right">{formatPercent(r.percent)}%</span>
                        <span className="text-muted-foreground truncate">{describeDue(r)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-amber-700 dark:text-amber-300">
                    Nessuna rata valida: le percentuali nel documento non fanno 100%.
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
