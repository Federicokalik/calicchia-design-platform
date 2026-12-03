import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { FileClock, History, Inbox, Loader2, Plus, ReceiptText, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { KpiTile } from '@/components/money/money-ui';
import { isInvoiceAction, type InvoiceAction } from '@/components/fatture/actions';
import { ProviderNotice } from '@/components/fatture/fatture-ui';
import { InvoiceDetailSheet } from '@/components/fatture/invoice-detail';
import { InvoiceEditorDialog } from '@/components/fatture/invoice-editor';
import { InvoicesTab } from '@/components/fatture/invoices-tab';
import { UninvoicedTab } from '@/components/fatture/uninvoiced-tab';
import { ReceivedTab } from '@/components/fatture/received-tab';
import { ImportTab } from '@/components/fatture/import-tab';
import { useTopbar } from '@/hooks/use-topbar';
import { useEInvoiceSettings, useEInvoiceSummary } from '@/hooks/use-einvoices';
import { currentYear, formatCents, plural } from '@/lib/money';
import { einvoiceApi, formatInvoiceNumber } from '@/lib/einvoices';

const TABS = ['fatture', 'da-fatturare', 'ricevute', 'importa'] as const;
type Tab = (typeof TABS)[number];

/**
 * Fatture (fase 4): fatture elettroniche FatturaPA in regime forfettario.
 * Bozze dagli incassi e dalle proforma pagate, emissione con numero
 * definitivo, invio allo SDI tramite il provider (o XML da caricare a mano),
 * esiti, note di credito, fatture passive e import dello storico.
 * Il dettaglio di una fattura si apre con `?id=` (link dalle notifiche).
 */
export default function FatturePage() {
  const [params, setParams] = useSearchParams();
  const raw = params.get('tab');
  const tab: Tab = (TABS as readonly string[]).includes(raw ?? '') ? (raw as Tab) : 'fatture';
  const id = params.get('id');
  const actionParam = params.get('azione');
  const pendingAction: InvoiceAction | null = isInvoiceAction(actionParam) ? actionParam : null;
  const [creating, setCreating] = useState(false);

  const year = currentYear();
  const { data: summary } = useEInvoiceSummary(year);
  const settings = useEInvoiceSettings();
  const provider = summary?.provider;

  const update = (fn: (next: URLSearchParams) => void) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      fn(next);
      return next;
    }, { replace: true });

  const setTab = (value: string, filters?: Record<string, string>) =>
    update((next) => {
      next.set('tab', value);
      next.delete('id');
      next.delete('azione');
      if (filters) {
        for (const k of ['stato', 'anno', 'tipo']) next.delete(k);
        for (const [k, v] of Object.entries(filters)) next.set(k, v);
      }
    });

  const openInvoice = (invoiceId: string, action?: InvoiceAction) =>
    update((next) => {
      if (next.get('tab') !== 'fatture') next.delete('tab');
      next.set('id', invoiceId);
      if (action) next.set('azione', action);
      else next.delete('azione');
    });

  const closeInvoice = () =>
    update((next) => {
      next.delete('id');
      next.delete('azione');
    });

  useTopbar({
    title: 'Fatture',
    subtitle: 'Fatture elettroniche, note di credito, fatture passive e storico',
    actions: (
      <Button size="sm" onClick={() => setCreating(true)} aria-label="Nuova fattura">
        <Plus /> <span className="hidden sm:inline">Nuova fattura</span><span className="sm:hidden">Fattura</span>
      </Button>
    ),
  });

  const syncAll = useMutation({
    mutationFn: einvoiceApi.syncAll,
    onSuccess: (res) => {
      const parts = [
        res.sent.changed ? plural(res.sent.changed, 'esito nuovo', 'esiti nuovi') : 'nessun esito nuovo',
        res.received.imported ? plural(res.received.imported, 'fattura passiva arrivata', 'fatture passive arrivate') : null,
      ].filter(Boolean);
      toast.success(`Aggiornato dallo SDI: ${parts.join(', ')}`);
      if (res.received.failed) toast.warning(`${plural(res.received.failed, 'fattura passiva non scaricata', 'fatture passive non scaricate')}: riprova più tardi`);
    },
    onError: (err: Error) => toast.error(err.message || 'Sincronizzazione non riuscita'),
  });

  const c = summary?.counts;
  const dash = '—';
  const net = summary ? summary.invoiced_cents - summary.credited_cents : 0;
  const allYears = { anno: 'tutti' };

  return (
    <div className="space-y-5">
      <ProviderNotice provider={provider} />

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 xl:grid-cols-6">
        <KpiTile
          label="Bozze"
          value={c ? String(c.drafts) : dash}
          hint="da controllare ed emettere"
          onClick={() => setTab('fatture', { stato: 'draft', ...allYears })}
        />
        <KpiTile
          label="Da inviare"
          value={c ? String(c.to_send) : dash}
          tone={c && c.to_send > 0 ? 'warning' : 'default'}
          hint={provider && !provider.transmits ? 'XML da caricare sul portale' : 'emesse, non ancora inviate'}
          onClick={() => setTab('fatture', { stato: 'issued', ...allYears })}
        />
        <KpiTile
          label="In viaggio"
          value={c ? String(c.in_transit) : dash}
          hint="in attesa dell'esito SDI"
          onClick={() => setTab('fatture', { stato: 'sent', ...allYears })}
        />
        <KpiTile
          label="Scartate"
          value={c ? String(c.rejected) : dash}
          tone={c && c.rejected > 0 ? 'danger' : 'default'}
          hint="da correggere e rinviare"
          onClick={() => setTab('fatture', { stato: 'rejected', ...allYears })}
        />
        <KpiTile
          label="Incassi da fatturare"
          value={summary ? String(summary.uninvoiced_payments) : dash}
          tone={summary && summary.uninvoiced_payments > 0 ? 'warning' : 'default'}
          hint={summary ? `${formatCents(summary.uninvoiced_cents)} incassati nel ${year}` : undefined}
          onClick={() => setTab('da-fatturare')}
        />
        <KpiTile
          label="Passive da controllare"
          value={summary ? String(summary.received_to_review) : dash}
          hint="fatture dei fornitori"
          onClick={() => setTab('ricevute')}
        />
      </div>

      {summary && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
          <p className="flex flex-wrap gap-x-3 gap-y-1">
            <span>
              Fatturato {year}: <span className="font-medium tabular-nums text-foreground">{formatCents(net)}</span>
              {' '}({plural(summary.invoices, 'fattura', 'fatture')}
              {summary.credit_notes > 0 ? `, ${plural(summary.credit_notes, 'nota di credito', 'note di credito')} per ${formatCents(summary.credited_cents)}` : ''})
            </span>
            <span>
              Prossimo numero:{' '}
              <span className="font-medium tabular-nums text-foreground">{formatInvoiceNumber(settings.number_template, summary.next_seq, year)}</span>
            </span>
            {c && c.courtesy_missing > 0 && (
              <button
                type="button"
                className="text-status-warning-foreground underline underline-offset-2"
                onClick={() => setTab('fatture', { stato: 'not_delivered', ...allYears })}
              >
                {plural(c.courtesy_missing, 'copia di cortesia da mandare', 'copie di cortesia da mandare')}
              </button>
            )}
          </p>
          {provider?.transmits && (
            <Button size="sm" variant="ghost" onClick={() => syncAll.mutate()} disabled={syncAll.isPending}>
              {syncAll.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />} Aggiorna dallo SDI
            </Button>
          )}
        </div>
      )}

      <Tabs value={tab} onValueChange={(v) => setTab(v)}>
        <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <TabsList>
            <TabsTrigger value="fatture" className="gap-1.5">
              <ReceiptText className="h-3.5 w-3.5" /> Fatture
            </TabsTrigger>
            <TabsTrigger value="da-fatturare" className="gap-1.5">
              <FileClock className="h-3.5 w-3.5" /> Da fatturare
              {summary && summary.uninvoiced_payments > 0 && <Badge variant="warning" className="ml-0.5">{summary.uninvoiced_payments}</Badge>}
            </TabsTrigger>
            <TabsTrigger value="ricevute" className="gap-1.5">
              <Inbox className="h-3.5 w-3.5" /> Ricevute
              {summary && summary.received_to_review > 0 && <Badge variant="warning" className="ml-0.5">{summary.received_to_review}</Badge>}
            </TabsTrigger>
            <TabsTrigger value="importa" className="gap-1.5">
              <History className="h-3.5 w-3.5" /> Importa storico
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="fatture" className="mt-4">
          <InvoicesTab provider={provider} onOpen={openInvoice} onCreate={() => setCreating(true)} />
        </TabsContent>
        <TabsContent value="da-fatturare" className="mt-4">
          <UninvoicedTab onOpenInvoice={(invoiceId) => update((next) => { next.set('tab', 'fatture'); next.set('id', invoiceId); })} />
        </TabsContent>
        <TabsContent value="ricevute" className="mt-4">
          <ReceivedTab highlightId={tab === 'ricevute' ? id : null} onHighlightConsumed={closeInvoice} />
        </TabsContent>
        <TabsContent value="importa" className="mt-4">
          <ImportTab />
        </TabsContent>
      </Tabs>

      {id && tab !== 'ricevute' && (
        <InvoiceDetailSheet
          key={id}
          id={id}
          provider={provider}
          initialAction={pendingAction}
          onActionConsumed={() => update((next) => next.delete('azione'))}
          onOpenInvoice={(invoiceId) => openInvoice(invoiceId)}
          onClose={closeInvoice}
        />
      )}

      {creating && (
        <InvoiceEditorDialog
          mode="create"
          onClose={() => setCreating(false)}
          onSaved={(inv) => openInvoice(inv.id)}
        />
      )}
    </div>
  );
}
