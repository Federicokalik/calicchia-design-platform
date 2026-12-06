import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Receipt, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { PaymentsTable } from '@/components/money/money-tables';
import { PaymentDialogs, type PaymentDialogState } from '@/components/money/payment-dialogs';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import {
  METHOD_LABELS,
  PAYMENT_METHODS,
  PERIOD_LABELS,
  fetchPayments,
  formatCents,
  periodRange,
  type PaymentMethod,
  type PeriodPreset,
} from '@/lib/money';
import { plural } from '@/lib/format';

const PAGE_SIZE = 100;

/** Registro degli incassi con filtri per periodo, metodo e testo. */
export function RegistroTab({ onRecord }: { onRecord: () => void }) {
  const [period, setPeriod] = useState<PeriodPreset>('year');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [method, setMethod] = useState<PaymentMethod | 'all'>('all');
  const [search, setSearch] = useState('');
  const [pages, setPages] = useState(1);
  const [dialog, setDialog] = useState<PaymentDialogState | null>(null);
  const q = useDebouncedValue(search.trim(), 300);
  const range = periodRange(period, custom);
  const limit = Math.min(PAGE_SIZE * pages, 500);

  const { data, isLoading, isFetching } = useQuery({
    queryKey: ['money', 'payments', 'registro', range.from, range.to, method, q, limit],
    queryFn: () => fetchPayments({ from: range.from, to: range.to, method: method === 'all' ? null : method, q, limit }),
    placeholderData: keepPreviousData,
  });
  const rows = data?.payments ?? [];
  const active = rows.filter((p) => !p.voided_at);
  const netTotal = active.reduce((s, p) => s + p.net_cents, 0);
  const filtered = period !== 'all' || method !== 'all' || !!q;

  const resetPages = () => setPages(1);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-full space-y-1 sm:w-44">
          <Label htmlFor="reg-period" className="text-xs text-muted-foreground">Periodo</Label>
          <Select value={period} onValueChange={(v) => { setPeriod(v as PeriodPreset); resetPages(); }}>
            <SelectTrigger id="reg-period" className="h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              {(Object.keys(PERIOD_LABELS) as PeriodPreset[]).map((p) => (
                <SelectItem key={p} value={p}>{PERIOD_LABELS[p]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {period === 'custom' && (
          <>
            <div className="w-[calc(50%-0.25rem)] space-y-1 sm:w-40">
              <Label htmlFor="reg-from" className="text-xs text-muted-foreground">Dal</Label>
              <Input id="reg-from" type="date" className="h-9" value={custom.from} onChange={(e) => { setCustom((c) => ({ ...c, from: e.target.value })); resetPages(); }} />
            </div>
            <div className="w-[calc(50%-0.25rem)] space-y-1 sm:w-40">
              <Label htmlFor="reg-to" className="text-xs text-muted-foreground">Al</Label>
              <Input id="reg-to" type="date" className="h-9" value={custom.to} onChange={(e) => { setCustom((c) => ({ ...c, to: e.target.value })); resetPages(); }} />
            </div>
          </>
        )}
        <div className="w-full space-y-1 sm:w-44">
          <Label htmlFor="reg-method" className="text-xs text-muted-foreground">Metodo</Label>
          <Select value={method} onValueChange={(v) => { setMethod(v as PaymentMethod | 'all'); resetPages(); }}>
            <SelectTrigger id="reg-method" className="h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Tutti i metodi</SelectItem>
              {PAYMENT_METHODS.map((m) => <SelectItem key={m} value={m}>{METHOD_LABELS[m]}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="w-full flex-1 space-y-1 sm:min-w-[220px]">
          <Label htmlFor="reg-search" className="text-xs text-muted-foreground">Cerca</Label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="reg-search"
              className="h-9 pl-8"
              placeholder="Cliente, pagatore o descrizione"
              value={search}
              onChange={(e) => { setSearch(e.target.value); resetPages(); }}
            />
          </div>
        </div>
      </div>

      {data && rows.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {plural(data.count, 'incasso', 'incassi')}
          {data.has_more
            ? ` · mostrati i primi ${rows.length}`
            : ` · netto ${formatCents(netTotal)}${active.length < rows.length ? ` (${rows.length - active.length} annullati esclusi)` : ''}`}
          {isFetching && ' · aggiorno…'}
        </p>
      )}

      {isLoading ? (
        <LoadingState />
      ) : (
        <PaymentsTable
          rows={rows}
          onOpen={(kind, payment) => setDialog({ kind, payment })}
          emptyState={
            <EmptyState
              icon={Receipt}
              title={filtered ? 'Nessun incasso con questi filtri' : 'Ancora nessun incasso nel registro'}
              description={
                filtered
                  ? 'Prova un periodo più ampio o togli la ricerca.'
                  : 'Registra un bonifico o importa lo storico: link di pagamento, Stripe e proforma pagate arrivano da soli.'
              }
            >
              {!filtered && <Button size="sm" onClick={onRecord}>Registra incasso</Button>}
            </EmptyState>
          }
        />
      )}

      {data?.has_more && limit < 500 && (
        <div className="text-center">
          <Button variant="outline" size="sm" onClick={() => setPages((p) => p + 1)} disabled={isFetching}>
            Carica altri
          </Button>
        </div>
      )}

      <PaymentDialogs state={dialog} onChange={setDialog} />
    </div>
  );
}
