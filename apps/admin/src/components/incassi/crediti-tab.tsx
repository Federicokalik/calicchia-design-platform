import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { FileClock, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { ReceivablesTable } from '@/components/money/money-tables';
import { ReceivableDialogs, type ReceivableDialogState } from '@/components/money/receivable-dialogs';
import { fetchReceivables, formatCents, type ReceivablesQuery } from '@/lib/money';
import { plural } from '@/lib/format';

type StatusFilter = NonNullable<ReceivablesQuery['status']>;

const STATUS_OPTIONS: Array<{ value: StatusFilter; label: string; url: string }> = [
  { value: 'outstanding', label: 'Da incassare', url: 'da-incassare' },
  { value: 'overdue', label: 'Scaduti', url: 'scaduti' },
  { value: 'paid', label: 'Pagati', url: 'pagati' },
  { value: 'cancelled', label: 'Annullati', url: 'annullati' },
  { value: 'all', label: 'Tutti', url: 'tutti' },
];

/** Crediti: cosa mi devono e quando, con lo stato calcolato dagli abbinamenti. */
export function CreditiTab() {
  const [searchParams, setSearchParams] = useSearchParams();
  const status = STATUS_OPTIONS.find((o) => o.url === searchParams.get('stato'))?.value ?? 'outstanding';
  const setStatus = (value: StatusFilter) =>
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      const url = STATUS_OPTIONS.find((o) => o.value === value)?.url;
      if (!url || value === 'outstanding') next.delete('stato');
      else next.set('stato', url);
      return next;
    }, { replace: true });

  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState<ReceivableDialogState | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['money', 'receivables', { status }],
    queryFn: () => fetchReceivables({ status }),
  });

  const rows = useMemo(() => {
    const all = data?.receivables ?? [];
    const term = search.trim().toLowerCase();
    if (!term) return all;
    return all.filter((r) =>
      [r.description, r.customer_name, r.project_name, r.proforma_number].some((v) => v?.toLowerCase().includes(term)),
    );
  }, [data, search]);
  const outstanding = rows.filter((r) => r.status !== 'cancelled').reduce((s, r) => s + r.outstanding_cents, 0);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-full space-y-1 sm:w-44">
          <Label htmlFor="cr-status" className="text-xs text-muted-foreground">Stato</Label>
          <Select value={status} onValueChange={(v) => setStatus(v as StatusFilter)}>
            <SelectTrigger id="cr-status" className="h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              {STATUS_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="w-full flex-1 space-y-1 sm:min-w-[220px]">
          <Label htmlFor="cr-search" className="text-xs text-muted-foreground">Cerca</Label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input id="cr-search" className="h-9 pl-8" placeholder="Cliente, progetto o descrizione" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        </div>
        <Button size="sm" variant="outline" className="h-9" onClick={() => setDialog({ kind: 'create' })}>
          <Plus /> Nuovo credito
        </Button>
      </div>

      {rows.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {plural(rows.length, 'credito', 'crediti')}
          {status !== 'paid' && status !== 'cancelled' && ` · residuo ${formatCents(outstanding)}`}
        </p>
      )}

      {isLoading ? (
        <LoadingState />
      ) : (
        <ReceivablesTable
          rows={rows}
          onOpen={(kind, receivable) => setDialog({ kind, receivable })}
          emptyState={
            <EmptyState
              icon={FileClock}
              title={search ? 'Nessun credito trovato' : status === 'outstanding' ? 'Niente da incassare' : 'Nessun credito'}
              description={
                status === 'outstanding' && !search
                  ? 'Rate dei progetti e proforma emesse compaiono qui da sole. Per il resto crea un credito a mano.'
                  : undefined
              }
            />
          }
        />
      )}

      <ReceivableDialogs state={dialog} onChange={setDialog} />
    </div>
  );
}
