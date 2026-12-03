import { useQuery } from '@tanstack/react-query';
import { Calculator, AlertTriangle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { DEADLINE_STATUS, fetchTaxForecast, formatCents, formatDay, formatRate } from '@/lib/money';

/**
 * WidgetTasse — quanto mettere da parte per l'anno in corso (forfettario per
 * cassa: incassi del registro × coefficiente, INPS versato dedotto) e la
 * prossima scadenza F24 con quanto resta da versare.
 */
export function WidgetTasse() {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['tax-forecast', 'current'],
    queryFn: () => fetchTaxForecast(),
  });

  const t = data?.taxes;
  const cur = data?.current;
  const plafondPercent = t ? Math.min(t.plafond_percent, 100) : 0;
  const next = data?.deadlines.find((d) => d.status === 'overdue' || d.status === 'upcoming');
  const barColor =
    !t || t.plafond_warning === 'ok'
      ? 'bg-status-success'
      : t.plafond_warning === 'approaching'
        ? 'bg-status-warning'
        : 'bg-status-danger';

  return (
    <Link
      to="/tasse"
      className="flex flex-col h-full p-4 hover:bg-muted/30 transition-colors rounded-lg"
    >
      <div className="flex items-center gap-2 mb-3">
        <Calculator className="h-4 w-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold">
          Tasse {data?.year ?? new Date().getFullYear()}
        </h3>
        {t?.plafond_warning === 'exceeded' && (
          <AlertTriangle className="h-3.5 w-3.5 text-status-danger ml-auto" />
        )}
      </div>

      {isLoading || !t || !cur ? (
        <div className="flex-1 flex items-center justify-center">
          {/* senza isError una query fallita restava su "Caricamento..." per sempre */}
          <p className="text-xs text-muted-foreground">{isError ? 'Dati non disponibili' : 'Caricamento...'}</p>
        </div>
      ) : data.regime !== 'forfettario' ? (
        <div className="flex-1 flex flex-col items-start justify-center gap-1">
          <p className="text-xs text-muted-foreground">
            Regime “{data.regime}”: calcolo automatico non disponibile.
          </p>
          <p className="text-[10px] text-muted-foreground">
            Il regime si imposta in Impostazioni → Studio freelance.
          </p>
        </div>
      ) : (
        <>
          <div className="flex-1">
            <p className="text-3xl font-bold tabular-nums">{formatCents(data.set_aside_cents)}</p>
            <p className="text-xs text-muted-foreground">
              da mettere da parte su {formatCents(cur.collected_cents)} incassati
            </p>

            <div className="grid grid-cols-2 gap-2 mt-3 text-xs">
              <div>
                <p className="text-muted-foreground">Imposta ({formatRate(cur.substitute_rate)})</p>
                <p className="font-semibold tabular-nums">{formatCents(cur.substitute_tax_cents)}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Contributi INPS</p>
                <p className="font-semibold tabular-nums">{formatCents(cur.inps_due_cents)}</p>
              </div>
            </div>

            {next && (
              <div className="mt-3 flex items-center justify-between gap-2 border-t pt-2 text-xs">
                <span className="min-w-0 truncate">
                  <span className="text-muted-foreground">F24 {formatDay(next.date, { day: 'numeric', month: 'short' })}: </span>
                  <span className="font-medium tabular-nums">{formatCents(next.due_cents - next.paid_cents)}</span>
                </span>
                <Badge variant={DEADLINE_STATUS[next.status].variant}>{DEADLINE_STATUS[next.status].label}</Badge>
              </div>
            )}
          </div>

          <div className="mt-3 space-y-1">
            <div className="flex items-baseline justify-between text-[10px] uppercase tracking-wider text-muted-foreground">
              <span>Plafond {Math.round(t.plafond_percent)}%</span>
              <span className="tabular-nums">
                {formatCents(cur.collected_cents)} / {formatCents(Math.round(t.plafond_eur * 100))}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
              <div
                className={cn('h-full transition-all', barColor)}
                style={{ width: `${Math.max(2, plafondPercent)}%` }}
              />
            </div>
          </div>
        </>
      )}
    </Link>
  );
}
