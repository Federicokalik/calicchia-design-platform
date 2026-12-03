import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts';
import { AlertTriangle, ArrowRight, Calculator, CalendarClock, Info, Plus } from 'lucide-react';
import { Link } from 'react-router-dom';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { LoadingState } from '@/components/shared/loading-state';
import { KpiTile, SectionCard } from '@/components/money/money-ui';
import {
  TaxPaymentDialog,
  TaxPaymentsSection,
  type TaxPaymentDialogState,
} from '@/components/tasse/tax-payments-section';
import { useTopbar } from '@/hooks/use-topbar';
import {
  DEADLINE_STATUS,
  currentYear,
  fetchTaxForecast,
  formatCents,
  formatDay,
  formatMonth,
  formatRate,
  romeToday,
  type TaxDeadline,
  type YearTax,
} from '@/lib/money';
import { cn } from '@/lib/utils';

function Row({ label, value, strong = false, muted = false }: { label: React.ReactNode; value: React.ReactNode; strong?: boolean; muted?: boolean }) {
  return (
    <div className={cn('flex items-baseline justify-between gap-3 border-b py-2 last:border-b-0', strong && 'pt-3')}>
      <span className={cn('text-sm', muted ? 'text-muted-foreground' : 'text-foreground', strong && 'font-medium')}>{label}</span>
      <span className={cn('shrink-0 tabular-nums', strong ? 'text-lg font-semibold' : 'text-sm font-medium')}>{value}</span>
    </div>
  );
}

const BASIS_NOTE: Record<YearTax['basis'], string> = {
  ledger: 'dal registro degli incassi',
  history: 'dalla dichiarazione (Impostazioni → Studio freelance)',
  none: 'nessun incasso registrato',
};

function DeadlineCard({ deadline, onRegister }: { deadline: TaxDeadline; onRegister: (item: TaxDeadline['items'][number]) => void }) {
  const status = DEADLINE_STATUS[deadline.status];
  const residual = Math.max(deadline.due_cents - deadline.paid_cents, 0);
  return (
    <div className="rounded-sm border">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-3 py-2">
        <div className="min-w-0">
          <p className="text-sm font-medium">{formatDay(deadline.date, { day: 'numeric', month: 'long', year: 'numeric' })}</p>
          <p className="text-xs text-muted-foreground">{deadline.label}</p>
        </div>
        <div className="flex items-center gap-2">
          {deadline.status !== 'nothing_due' && (
            <span className="text-sm tabular-nums">
              {residual > 0 ? <>da versare <span className="font-medium">{formatCents(residual)}</span></> : formatCents(deadline.due_cents)}
            </span>
          )}
          <Badge variant={status.variant}>{status.label}</Badge>
        </div>
      </div>
      {deadline.items.length === 0 ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">Nessun importo dovuto con i dati dell'anno precedente.</p>
      ) : (
        <ul className="divide-y">
          {deadline.items.map((item) => {
            const left = Math.max(item.due_cents - item.paid_cents, 0);
            return (
              <li key={`${item.kind}-${item.installment}-${item.reference_year}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <span className="min-w-0 flex-1 text-sm">{item.label}</span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  dovuto {formatCents(item.due_cents)} · versato {formatCents(item.paid_cents)}
                </span>
                {left > 0 ? (
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => onRegister(item)}>
                    <Plus className="h-3.5 w-3.5" /> Versato
                  </Button>
                ) : (
                  <Badge variant="success">Versato</Badge>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * Tasse del forfettario per cassa: base = incassi del registro per data di
 * incasso, INPS versato dedotto, scadenze F24 sull'anno precedente con quanto
 * già versato, e il registro dei versamenti.
 */
export default function TassePage() {
  const thisYear = currentYear();
  const [year, setYear] = useState(thisYear);
  const [dialog, setDialog] = useState<TaxPaymentDialogState | null>(null);

  useTopbar({
    title: 'Tasse',
    subtitle: 'Forfettario per cassa: incassi del registro, INPS versato dedotto',
  });

  const { data, isLoading, isError } = useQuery({
    queryKey: ['tax-forecast', year],
    queryFn: () => fetchTaxForecast(year),
    placeholderData: keepPreviousData,
  });

  const yearSelect = (
    <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
      <SelectTrigger className="h-9 w-32" aria-label="Anno"><SelectValue /></SelectTrigger>
      <SelectContent>
        {[thisYear, thisYear - 1, thisYear - 2].map((y) => <SelectItem key={y} value={String(y)}>{y}</SelectItem>)}
      </SelectContent>
    </Select>
  );

  if (isLoading) return <LoadingState />;
  if (isError || !data) return <p className="text-sm text-muted-foreground">Dati non disponibili.</p>;

  const { taxes, current: cur, previous: prev, deadlines, monthly_revenue } = data;

  if (data.regime !== 'forfettario') {
    return (
      <div className="space-y-4 max-w-2xl">
        <div className="rounded-sm border border-status-warning/40 bg-status-warning-soft p-4 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-status-warning-foreground shrink-0 mt-0.5" />
          <div className="flex-1">
            <p className="text-sm font-medium">Regime fiscale impostato su “{data.regime}”</p>
            <p className="text-xs text-muted-foreground mt-1">
              Il calcolo automatico delle tasse c'è solo per il forfettario. Il regime si cambia in Impostazioni → Studio freelance.
            </p>
            <Button variant="outline" size="sm" className="mt-3" asChild>
              <Link to="/impostazioni">Apri Impostazioni <ArrowRight className="h-3.5 w-3.5" /></Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const plafondPercent = Math.min(taxes.plafond_percent, 100);
  const barColor =
    taxes.plafond_warning === 'ok' ? 'bg-status-success' : taxes.plafond_warning === 'approaching' ? 'bg-status-warning' : 'bg-status-danger';
  const next = deadlines.find((d) => d.status === 'overdue' || d.status === 'upcoming');
  const chartData = Array.from({ length: year === thisYear ? Number(romeToday().slice(5, 7)) : 12 }, (_, i) => {
    const key = `${year}-${String(i + 1).padStart(2, '0')}`;
    const found = monthly_revenue.find((m) => m.month.startsWith(key));
    return { month: formatMonth(key), label: formatMonth(key, true), revenue: found?.total ?? 0 };
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {yearSelect}
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground max-w-[70ch]">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Stime per cassa: coefficiente, aliquote e percentuali degli acconti sono quelle più citate per il {year} e vanno
          confermate con il commercialista. Si cambiano in Impostazioni → Studio freelance.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
        <KpiTile label={`Incassato ${year}`} value={formatCents(cur.collected_cents)} hint="per data di incasso" />
        <KpiTile
          label="Da mettere da parte"
          value={formatCents(data.set_aside_cents)}
          hint={`imposta + contributi del ${year}, si versano dal ${year + 1}`}
        />
        <KpiTile
          label="Prossimo F24"
          value={next ? formatCents(Math.max(next.due_cents - next.paid_cents, 0)) : '—'}
          tone={next?.status === 'overdue' ? 'danger' : 'default'}
          hint={next ? `${formatDay(next.date, { day: 'numeric', month: 'long' })} · ${DEADLINE_STATUS[next.status].label.toLowerCase()}` : `niente in sospeso nel ${year}`}
        />
        <KpiTile
          label="Plafond"
          value={`${Math.round(taxes.plafond_percent)}%`}
          tone={taxes.plafond_warning === 'exceeded' ? 'danger' : taxes.plafond_warning === 'approaching' ? 'warning' : 'default'}
          hint={`su ${formatCents(Math.round(taxes.plafond_eur * 100))}`}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SectionCard icon={Calculator} title={`Come si calcola il ${year}`}>
          <div className="px-4 py-2">
            <Row label={`Incassato nel ${year}`} value={formatCents(cur.collected_cents)} />
            <Row label={`× coefficiente di redditività ${formatRate(cur.coefficient)} = reddito forfettario`} value={formatCents(cur.income_cents)} />
            <Row label={`− contributi INPS versati nel ${year}`} value={`− ${formatCents(cur.inps_paid_in_year_cents)}`} muted />
            <Row label="= imponibile" value={formatCents(cur.taxable_cents)} />
            <Row label={`Imposta sostitutiva (${formatRate(cur.substitute_rate)} dell'imponibile)`} value={formatCents(cur.substitute_tax_cents)} />
            <Row label={`Contributi INPS Gestione Separata (${formatRate(cur.inps_rate)} del reddito)`} value={formatCents(cur.inps_due_cents)} />
            <Row label="Da mettere da parte" value={formatCents(data.set_aside_cents)} strong />
          </div>
          <p className="border-t px-4 py-2 text-[11px] text-muted-foreground">
            Base {BASIS_NOTE[cur.basis]}. L. 190/2014 art. 1 commi 54-89. I contributi INPS si deducono nell'anno in cui li versi:
            registra gli F24 qui sotto.
          </p>
        </SectionCard>

        <SectionCard icon={CalendarClock} title={`Scadenze F24 ${year}`}>
          <div className="space-y-3 p-4">
            {deadlines.map((d) => (
              <DeadlineCard
                key={d.date}
                deadline={d}
                onRegister={(item) =>
                  setDialog({
                    mode: 'create',
                    draft: {
                      kind: item.kind,
                      installment: item.installment,
                      reference_year: item.reference_year,
                      amount_cents: Math.max(item.due_cents - item.paid_cents, 0),
                      description: item.label,
                    },
                  })
                }
              />
            ))}
            <p className="text-[11px] text-muted-foreground">
              Saldo {year - 1} e acconti {year} calcolati sul {year - 1}: imposta {formatCents(prev.substitute_tax_cents)}, contributi{' '}
              {formatCents(prev.inps_due_cents)} ({BASIS_NOTE[prev.basis]}). Acconti: imposta 40% + 60% (sotto 257,52 € tutto a
              novembre, sotto 51,65 € niente), INPS 40% + 40%.
            </p>
          </div>
        </SectionCard>
      </div>

      <TaxPaymentsSection year={year} onOpen={setDialog} />

      <div className="rounded-sm border bg-card p-4 space-y-2">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm font-medium">Soglia del forfettario</p>
          <span className="text-xs text-muted-foreground tabular-nums">
            {formatCents(cur.collected_cents)} / {formatCents(Math.round(taxes.plafond_eur * 100))}
          </span>
        </div>
        <div className="h-2.5 w-full rounded-full bg-muted overflow-hidden">
          <div className={cn('h-full transition-all', barColor)} style={{ width: `${Math.max(2, plafondPercent)}%` }} />
        </div>
        {taxes.plafond_warning === 'approaching' && (
          <p className="text-xs text-status-warning-foreground">Ti stai avvicinando alla soglia: sopra esci dal forfettario.</p>
        )}
        {taxes.plafond_warning === 'exceeded' && (
          <p className="text-xs font-medium text-status-danger-foreground">Soglia superata: dall'anno prossimo passi al regime ordinario.</p>
        )}
      </div>

      <div className="rounded-sm border bg-card p-4 space-y-2">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm font-medium">Incassato per mese, {year}</p>
          <Link to="/incassi" className="text-xs underline decoration-border-strong underline-offset-2 hover:decoration-primary">Apri Incassi</Link>
        </div>
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 8, right: 8, left: -10, bottom: 0 }}>
              <defs>
                <linearGradient id="tasseRevenueGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
              <XAxis dataKey="month" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false} />
              <YAxis
                tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }}
                axisLine={false}
                tickLine={false}
                tickFormatter={(v: number) => (Math.abs(v) < 1000 ? `${Math.round(v)} €` : `${(v / 1000).toLocaleString('it-IT', { maximumFractionDigits: 1 })}k €`)}
              />
              <Tooltip
                contentStyle={{ backgroundColor: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: '4px', fontSize: '12px' }}
                labelFormatter={(_, payload) => (payload?.[0]?.payload as { label?: string } | undefined)?.label ?? ''}
                formatter={(value: number) => [formatCents(Math.round(value * 100)), 'Incassato']}
              />
              <Area type="monotone" dataKey="revenue" stroke="hsl(var(--primary))" strokeWidth={2} fill="url(#tasseRevenueGradient)" />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      {dialog && <TaxPaymentDialog state={dialog} year={year} onClose={() => setDialog(null)} />}
    </div>
  );
}
