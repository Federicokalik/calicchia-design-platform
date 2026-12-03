import { lazy, Suspense } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowRight, Banknote, ExternalLink, CreditCard, Link2, Repeat, FileCode2, FileText,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTopbar } from '@/hooks/use-topbar';

const SchedulesTab = lazy(() => import('@/components/fatturazione/schedules-tab'));
const LinksTab = lazy(() => import('@/components/fatturazione/links-tab'));
const SubscriptionsTab = lazy(() => import('@/components/fatturazione/subscriptions-tab'));
const SdiTab = lazy(() => import('@/components/fatturazione/sdi-tab'));
const ProformaTab = lazy(() => import('@/components/fatturazione/proforma-tab'));

function TabFallback() {
  return (
    <div className="flex items-center justify-center py-12">
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
    </div>
  );
}

export default function FatturazionePage() {
  // ?tab=proforma (link dalla pagina Domini) apre direttamente un tab.
  const [params] = useSearchParams();
  // Il tracker manuale è sostituito dal registro unico (fase 3): i vecchi link
  // ?tab=tracker aprono le rate con un avviso che porta a Incassi.
  const legacyTracker = params.get('tab') === 'tracker';
  useTopbar({
    title: 'Fatturazione',
    subtitle: 'Rate, link di pagamento, abbonamenti e proforma',
  });

  return (
    <div className="space-y-4">
      {legacyTracker && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-sm border bg-card px-4 py-3">
          <div className="flex items-start gap-2">
            <Banknote className="mt-0.5 h-4 w-4 shrink-0" />
            <p className="text-sm">
              Il tracker non c'è più: incassi, crediti da incassare e incassi da abbinare stanno in <strong className="font-medium">Incassi</strong>.
              Le righe del tracker si portano nel registro da Incassi → Importa storico.
            </p>
          </div>
          <Button size="sm" variant="outline" asChild>
            <Link to="/incassi">Apri Incassi <ArrowRight /></Link>
          </Button>
        </div>
      )}
      <Tabs defaultValue={legacyTracker ? 'pagamenti' : params.get('tab') || 'pagamenti'}>
        <TabsList>
          <TabsTrigger value="desksite" className="gap-1.5">
            <ExternalLink className="h-3.5 w-3.5" />
            Desksite
          </TabsTrigger>
          <TabsTrigger value="pagamenti" className="gap-1.5">
            <CreditCard className="h-3.5 w-3.5" />
            Pagamenti
          </TabsTrigger>
          <TabsTrigger value="links" className="gap-1.5">
            <Link2 className="h-3.5 w-3.5" />
            Link
          </TabsTrigger>
          <TabsTrigger value="subscriptions" className="gap-1.5">
            <Repeat className="h-3.5 w-3.5" />
            Abbonamenti
          </TabsTrigger>
          <TabsTrigger value="proforma" className="gap-1.5">
            <FileText className="h-3.5 w-3.5" />
            Proforma
          </TabsTrigger>
          <TabsTrigger value="sdi" className="gap-1.5">
            <FileCode2 className="h-3.5 w-3.5" />
            XML SDI
          </TabsTrigger>
        </TabsList>

        {/* Desksite iframe */}
        <TabsContent value="desksite" className="mt-4">
          <div className="rounded-lg border bg-card overflow-hidden" style={{ height: 'calc(100vh - 260px)' }}>
            <iframe
              src="https://app.desksite.it"
              className="w-full h-full border-0"
              title="Desksite Fatturazione"
              allow="clipboard-write"
            />
          </div>
        </TabsContent>

        {/* Proforma */}
        <TabsContent value="proforma" className="mt-4">
          <Suspense fallback={<TabFallback />}>
            <ProformaTab />
          </Suspense>
        </TabsContent>

        {/* Payment schedules */}
        <TabsContent value="pagamenti" className="mt-4">
          <Suspense fallback={<TabFallback />}>
            <SchedulesTab />
          </Suspense>
        </TabsContent>

        {/* Payment links */}
        <TabsContent value="links" className="mt-4">
          <Suspense fallback={<TabFallback />}>
            <LinksTab />
          </Suspense>
        </TabsContent>

        {/* Subscriptions */}
        <TabsContent value="subscriptions" className="mt-4">
          <Suspense fallback={<TabFallback />}>
            <SubscriptionsTab />
          </Suspense>
        </TabsContent>

        {/* SDI / FatturaPA XML */}
        <TabsContent value="sdi" className="mt-4">
          <Suspense fallback={<TabFallback />}>
            <SdiTab />
          </Suspense>
        </TabsContent>
      </Tabs>
    </div>
  );
}
