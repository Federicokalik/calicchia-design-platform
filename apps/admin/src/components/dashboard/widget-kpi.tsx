import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { KpiTile } from '@/components/money/money-ui';
import { useHome } from '@/lib/home';
import { fetchKpi, formatCents, plural, romeToday } from '@/lib/money';

/**
 * KPI della Home. I soldi vengono dal registro (/api/money/kpi, stessa cache
 * di Incassi e del grafico); progetti, trattative e domini da /api/home.
 * Prima: /api/leads, /api/client-projects e /api/domains interi, scaricati
 * solo per contarli (e /api/leads tre volte nella stessa pagina).
 */
export function WidgetKpi() {
  const navigate = useNavigate();
  const { data: money } = useQuery({ queryKey: ['money', 'kpi'], queryFn: () => fetchKpi() });
  const { data: home } = useHome();
  const dash = '—';
  const monthLabel = new Date(`${romeToday()}T12:00:00`).toLocaleDateString('it-IT', { month: 'long' });
  const overdue = home?.attention.receivables_overdue;

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 xl:grid-cols-6">
      <KpiTile
        label={`Incassato a ${monthLabel}`}
        value={money ? formatCents(money.this_month_cents) : dash}
        hint={money ? `${formatCents(money.collected.total_cents)} nell'anno` : undefined}
        onClick={() => navigate('/incassi')}
      />
      <KpiTile
        label="Scaduto"
        value={overdue ? formatCents(overdue.total_cents) : dash}
        tone={overdue && overdue.count > 0 ? 'danger' : 'default'}
        hint={overdue ? plural(overdue.count, 'credito', 'crediti') : undefined}
        onClick={() => navigate('/incassi?tab=crediti&stato=scaduti')}
      />
      <KpiTile
        label="Da incassare"
        value={money ? formatCents(money.receivables.open_cents) : dash}
        hint={money ? `${formatCents(money.receivables.due_next_30_days_cents)} nei prossimi 30 giorni` : undefined}
        onClick={() => navigate('/incassi?tab=crediti')}
      />
      <KpiTile
        label="Progetti attivi"
        value={home ? String(home.projects.active_count) : dash}
        hint="in corso o in revisione"
        onClick={() => navigate('/progetti')}
      />
      <KpiTile
        label="Trattative aperte"
        value={home ? String(home.pipeline.open_count) : dash}
        hint={home && home.pipeline.open_value > 0 ? `${formatCents(Math.round(home.pipeline.open_value * 100))} stimati` : undefined}
        onClick={() => navigate('/pipeline')}
      />
      <KpiTile
        label="Domini in scadenza"
        value={home ? String(home.deadlines.domains_expiring_30) : dash}
        tone={home && home.deadlines.domains_expiring_30 > 0 ? 'warning' : 'default'}
        hint="nei prossimi 30 giorni"
        onClick={() => navigate('/domini')}
      />
    </div>
  );
}
