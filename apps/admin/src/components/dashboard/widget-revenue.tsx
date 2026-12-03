import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { TrendingUp } from 'lucide-react';
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts';
import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/hooks/use-i18n';
import { METHOD_LABELS, fetchKpi, formatCents, formatMonth, romeToday } from '@/lib/money';

/**
 * Etichette dell'asse Y: "0 €", "360 €", "1,2k €". Prima una regex toglieva
 * il primo "0" della stringa e "0,36 €k" diventava ",36 €k".
 */
function formatAxisEuro(value: number): string {
  if (Math.abs(value) < 1000) return `${Math.round(value)} €`;
  return `${(value / 1000).toLocaleString('it-IT', { maximumFractionDigits: 1 })}k €`;
}

/**
 * Incassato per mese dell'anno in corso, dal registro unico (per data di
 * incasso) con la ripartizione per metodo. Prima leggeva solo il tracker
 * manuale: novembre mostrava ~360 € invece di 2.859,75 €.
 */
export function WidgetRevenue() {
  const { t } = useI18n();
  const { data } = useQuery({ queryKey: ['money', 'kpi'], queryFn: () => fetchKpi() });

  const chartData = useMemo(() => {
    const today = romeToday();
    const year = today.slice(0, 4);
    const lastMonth = Number(today.slice(5, 7));
    const byMonth = new Map((data?.collected.by_month ?? []).map((m) => [m.month, m.total_cents]));
    return Array.from({ length: lastMonth }, (_, i) => {
      const key = `${year}-${String(i + 1).padStart(2, '0')}`;
      return { month: formatMonth(key), label: formatMonth(key, true), revenue: (byMonth.get(key) ?? 0) / 100 };
    });
  }, [data]);

  const byMethod = data?.collected.by_method ?? [];

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-2 px-4 pt-4 pb-2">
        <TrendingUp className="h-4 w-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold">{t('dashboard.widgets.revenue.title')}</h3>
        {data && (
          <Link to="/incassi" className="text-sm font-medium tabular-nums hover:underline">
            {formatCents(data.collected.total_cents)}
          </Link>
        )}
        <span className="text-xs text-muted-foreground ml-auto">{t('dashboard.widgets.revenue.range')}</span>
      </div>
      <div className="flex-1 px-2 pb-2 min-h-0">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={chartData} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
            <defs>
              <linearGradient id="revenueGradient" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.3} />
                <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
            <XAxis dataKey="month" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false} />
            <YAxis tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false} tickFormatter={formatAxisEuro} />
            <Tooltip
              contentStyle={{ backgroundColor: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: '4px', fontSize: '12px' }}
              labelFormatter={(_, payload) => (payload?.[0]?.payload as { label?: string } | undefined)?.label ?? ''}
              formatter={(value: number) => [formatCents(Math.round(value * 100)), t('dashboard.widgets.revenue.title')]}
            />
            <Area type="monotone" dataKey="revenue" stroke="hsl(var(--primary))" strokeWidth={2} fill="url(#revenueGradient)" />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      {byMethod.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 px-4 pb-3 pt-2 border-t">
          {byMethod.slice(0, 6).map((m) => (
            <Badge key={m.method} variant="outline" className="gap-1.5">
              <span>{METHOD_LABELS[m.method] ?? m.method}</span>
              <span className="font-semibold tabular-nums">{formatCents(m.total_cents)}</span>
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}
