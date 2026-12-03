import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { FileClock, History, Link2, Plus, Receipt } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { KpiTile } from '@/components/money/money-ui';
import { RecordPaymentDialog } from '@/components/money/record-payment-dialog';
import { RegistroTab } from '@/components/incassi/registro-tab';
import { CreditiTab } from '@/components/incassi/crediti-tab';
import { DaAbbinareTab } from '@/components/incassi/da-abbinare-tab';
import { ImportTab } from '@/components/incassi/import-tab';
import { useTopbar } from '@/hooks/use-topbar';
import { useToMatchPayments } from '@/hooks/use-to-match-payments';
import { currentYear, fetchKpi, formatCents, formatDay, plural, romeToday } from '@/lib/money';

const TABS = ['registro', 'crediti', 'da-abbinare', 'importa'] as const;
type Tab = (typeof TABS)[number];

/**
 * Incassi (fase 3): un solo registro per ogni euro entrato, i crediti da
 * incassare, la coda "Da abbinare" e l'import dello storico. I numeri in
 * testa sono gli stessi della dashboard e delle tasse (per data di incasso).
 */
export default function IncassiPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const raw = searchParams.get('tab');
  const tab: Tab = (TABS as readonly string[]).includes(raw ?? '') ? (raw as Tab) : 'registro';
  const [recordOpen, setRecordOpen] = useState(false);

  const setTab = (value: string, extra?: Record<string, string>) =>
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('tab', value);
      if (value !== 'crediti') next.delete('stato');
      for (const [k, v] of Object.entries(extra ?? {})) next.set(k, v);
      return next;
    }, { replace: true });

  useTopbar({
    title: 'Incassi',
    subtitle: 'Ogni euro entrato, cosa resta da incassare, cosa va abbinato',
    actions: (
      <Button size="sm" onClick={() => setRecordOpen(true)} aria-label="Registra incasso">
        <Plus /> <span className="hidden sm:inline">Registra incasso</span><span className="sm:hidden">Incasso</span>
      </Button>
    ),
  });

  const { data: kpi } = useQuery({ queryKey: ['money', 'kpi'], queryFn: () => fetchKpi() });
  const toMatch = useToMatchPayments();
  const year = currentYear();
  const monthLabel = new Date().toLocaleDateString('it-IT', { month: 'long', timeZone: 'Europe/Rome' });
  const dash = '—';

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 xl:grid-cols-6">
        <KpiTile
          label={`Incassato ${year}`}
          value={kpi ? formatCents(kpi.collected.total_cents) : dash}
          hint={kpi ? plural(kpi.collected.count, 'incasso', 'incassi') : undefined}
        />
        <KpiTile
          label={`Incassato a ${monthLabel}`}
          value={kpi ? formatCents(kpi.this_month_cents) : dash}
          hint={`fino al ${formatDay(romeToday(), { day: 'numeric', month: 'short' })}`}
        />
        <KpiTile
          label="Da incassare"
          value={kpi ? formatCents(kpi.receivables.open_cents) : dash}
          hint={kpi ? `${formatCents(kpi.receivables.due_next_30_days_cents)} nei prossimi 30 giorni` : undefined}
          onClick={() => setTab('crediti')}
        />
        <KpiTile
          label="Scaduto"
          value={kpi ? formatCents(kpi.receivables.overdue_cents) : dash}
          tone={kpi && kpi.receivables.overdue_cents > 0 ? 'danger' : 'default'}
          hint={kpi ? plural(kpi.receivables.overdue_count, 'credito', 'crediti') : undefined}
          onClick={() => setTab('crediti', { stato: 'scaduti' })}
        />
        <KpiTile
          label="MRR"
          value={kpi ? formatCents(kpi.mrr_cents) : dash}
          hint={kpi ? `${plural(kpi.active_subscriptions, 'abbonamento attivo', 'abbonamenti attivi')}, al mese` : undefined}
        />
        <KpiTile
          label="Da abbinare"
          value={toMatch.isLoading ? dash : String(toMatch.count)}
          tone={toMatch.count > 0 ? 'warning' : 'default'}
          hint={toMatch.isLoading ? undefined : `${toMatch.withoutCustomer.length} senza cliente`}
          onClick={() => setTab('da-abbinare')}
        />
      </div>

      <Tabs value={tab} onValueChange={(v) => setTab(v)}>
        <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <TabsList>
            <TabsTrigger value="registro" className="gap-1.5">
              <Receipt className="h-3.5 w-3.5" /> Registro
            </TabsTrigger>
            <TabsTrigger value="crediti" className="gap-1.5">
              <FileClock className="h-3.5 w-3.5" /> Crediti
            </TabsTrigger>
            <TabsTrigger value="da-abbinare" className="gap-1.5">
              <Link2 className="h-3.5 w-3.5" /> Da abbinare
              {toMatch.count > 0 && <Badge variant="warning" className="ml-0.5">{toMatch.count}</Badge>}
            </TabsTrigger>
            <TabsTrigger value="importa" className="gap-1.5">
              <History className="h-3.5 w-3.5" /> Importa storico
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="registro" className="mt-4">
          <RegistroTab onRecord={() => setRecordOpen(true)} />
        </TabsContent>
        <TabsContent value="crediti" className="mt-4">
          <CreditiTab />
        </TabsContent>
        <TabsContent value="da-abbinare" className="mt-4">
          <DaAbbinareTab />
        </TabsContent>
        <TabsContent value="importa" className="mt-4">
          <ImportTab />
        </TabsContent>
      </Tabs>

      <RecordPaymentDialog open={recordOpen} onOpenChange={setRecordOpen} />
    </div>
  );
}
