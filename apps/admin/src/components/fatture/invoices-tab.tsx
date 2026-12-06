import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Eye, FileCode2, FileDown, MoreHorizontal, Plus, ReceiptText, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ResponsiveTable, type ResponsiveTableColumn } from '@/components/ui/responsive-table';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { cn } from '@/lib/utils';
import { currentYear, formatCents, formatDay } from '@/lib/money';
import {
  STATUS_FILTERS,
  downloadWithToast,
  einvoiceApi,
  einvoiceKeys,
  serviceLines,
  signedTotal,
  type DocumentType,
  type EInvoice,
  type EInvoiceStatus,
  type ProviderInfo,
} from '@/lib/einvoices';
import { invoiceActions, type InvoiceAction } from './actions';
import { DocTypeBadge, InvoiceStatusBadge } from './fatture-ui';
import { UnlinkedCustomersNotice } from './link-customers';
import { plural } from '@/lib/format';

const PAGE_SIZE = 100;
const ALL = 'tutti';

/** Riga di stato sotto il badge: il perché dello scarto, l'attesa, la copia da mandare. */
function StatusNote({ inv }: { inv: EInvoice }) {
  let text: string | null = null;
  let tone: 'danger' | 'warning' | 'muted' = 'muted';
  if (inv.status === 'rejected') {
    text = inv.sdi_errors?.[0]?.description || inv.sdi_message || 'Correggi e rinvia';
    tone = 'danger';
  } else if (inv.status === 'issued' && inv.sdi_errors?.length) {
    text = 'Invio rifiutato dal provider';
    tone = 'danger';
  } else if (inv.status === 'sent' && inv.sent_at) {
    text = `inviata il ${formatDay(inv.sent_at.slice(0, 10), { day: 'numeric', month: 'short' })}`;
  } else if (inv.status === 'not_delivered' && !inv.courtesy_sent_at) {
    text = 'Copia di cortesia da mandare';
    tone = 'warning';
  } else if (inv.status === 'imported' && inv.format === 'paper') {
    text = 'cartacea';
  } else if (inv.status === 'imported' && inv.sdi_state_label) {
    text = inv.sdi_state_label;
  }
  if (!text) return null;
  return (
    <p
      className={cn(
        'mt-0.5 truncate text-[11px] lg:max-w-[28ch]',
        tone === 'danger' && 'text-status-danger-foreground',
        tone === 'warning' && 'text-status-warning-foreground',
        tone === 'muted' && 'text-muted-foreground',
      )}
      title={text}
    >
      {text}
    </p>
  );
}

function RowActions({
  inv,
  provider,
  onOpen,
}: {
  inv: EInvoice;
  provider: ProviderInfo | undefined;
  onOpen: (id: string, action?: InvoiceAction) => void;
}) {
  const actions = invoiceActions(inv, provider);
  return (
    <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} className="inline-flex">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Azioni sulla fattura ${inv.number ?? 'in bozza'}`}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => onOpen(inv.id)}><Eye /> Apri</DropdownMenuItem>
          {actions.map((a) => (
            <DropdownMenuItem
              key={a.key}
              className={cn(a.tone === 'danger' && 'text-status-danger-foreground')}
              onSelect={() => onOpen(inv.id, a.key)}
            >
              {a.label}
            </DropdownMenuItem>
          ))}
          {inv.status !== 'draft' && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void downloadWithToast(inv.id, 'xml')}><FileCode2 /> Scarica XML</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void downloadWithToast(inv.id, 'pdf')}><FileDown /> Scarica PDF</DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Elenco di fatture e note di credito con filtri per anno, stato, tipo e testo. */
export function InvoicesTab({
  provider,
  onOpen,
  onCreate,
}: {
  provider: ProviderInfo | undefined;
  onOpen: (id: string, action?: InvoiceAction) => void;
  onCreate: () => void;
}) {
  const [params, setParams] = useSearchParams();
  const thisYear = currentYear();
  const yearParam = params.get('anno');
  const year = yearParam === ALL ? null : /^\d{4}$/.test(yearParam ?? '') ? Number(yearParam) : thisYear;
  const statusParam = params.get('stato');
  const status = STATUS_FILTERS.some((s) => s.value === statusParam) ? (statusParam as EInvoiceStatus) : null;
  const typeParam = params.get('tipo');
  const docType: DocumentType | null = typeParam === 'TD01' || typeParam === 'TD04' ? typeParam : null;
  const [search, setSearch] = useState('');
  const [pages, setPages] = useState(1);
  const q = useDebouncedValue(search.trim(), 300);
  const limit = Math.min(PAGE_SIZE * pages, 500);

  const setParam = (key: string, value: string | null) => {
    setPages(1);
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value === null) next.delete(key);
      else next.set(key, value);
      return next;
    }, { replace: true });
  };

  const query = { status, year, document_type: docType, q: q || null, limit };
  const { data, isLoading, isFetching } = useQuery({
    queryKey: einvoiceKeys.list(query),
    queryFn: () => einvoiceApi.list(query),
    placeholderData: keepPreviousData,
  });
  const rows = data?.invoices ?? [];
  const filtered = !!status || !!docType || !!q || year !== thisYear;
  const years = Array.from({ length: 7 }, (_, i) => thisYear - i);

  const columns: ResponsiveTableColumn<EInvoice>[] = [
    {
      key: 'number',
      header: 'Numero',
      cell: (inv) => (
        <div className="whitespace-nowrap">
          {inv.number ? <span className="font-medium tabular-nums">{inv.number}</span> : <span className="italic text-muted-foreground">Bozza</span>}
          {inv.document_type === 'TD04' && <span className="ml-1.5 inline-flex align-middle lg:hidden"><DocTypeBadge type="TD04" /></span>}
        </div>
      ),
    },
    {
      key: 'date',
      header: 'Data',
      cell: (inv) =>
        inv.issue_date ? (
          <span className="whitespace-nowrap tabular-nums">{formatDay(inv.issue_date)}</span>
        ) : (
          <span className="whitespace-nowrap text-xs text-muted-foreground">creata {formatDay(inv.created_at.slice(0, 10), { day: 'numeric', month: 'short' })}</span>
        ),
    },
    {
      key: 'customer',
      header: 'Cliente',
      primary: true,
      cell: (inv) => {
        const first = serviceLines(inv.line_items)[0]?.description;
        return (
          <div className="min-w-0 lg:max-w-[34ch]">
            <p className="truncate">{inv.customer_name || inv.customer_snapshot?.name || 'Senza cliente'}</p>
            {(inv.causale || first) && <p className="truncate text-xs text-muted-foreground">{inv.causale || first}</p>}
          </div>
        );
      },
    },
    {
      key: 'type',
      header: 'Tipo',
      hideOnMobile: true,
      cell: (inv) => (inv.document_type === 'TD04' ? <DocTypeBadge type="TD04" /> : <span className="text-xs text-muted-foreground">Fattura</span>),
    },
    {
      key: 'status',
      header: 'Stato',
      cell: (inv) => (
        <div className="min-w-0">
          <InvoiceStatusBadge invoice={inv} />
          <StatusNote inv={inv} />
        </div>
      ),
    },
    {
      key: 'total',
      header: 'Totale',
      align: 'right',
      cell: (inv) => (
        <span className={cn('font-medium tabular-nums', inv.document_type === 'TD04' && 'text-muted-foreground')}>
          {formatCents(signedTotal(inv))}
        </span>
      ),
    },
    {
      key: 'actions',
      header: <span className="sr-only">Azioni</span>,
      align: 'right',
      hideOnMobile: true,
      className: 'w-10 py-1',
      cell: (inv) => <RowActions inv={inv} provider={provider} onOpen={onOpen} />,
    },
  ];

  return (
    <div className="space-y-3">
      <UnlinkedCustomersNotice />
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-[calc(50%-0.25rem)] space-y-1 sm:w-32">
          <Label htmlFor="inv-year" className="text-xs text-muted-foreground">Anno</Label>
          <Select value={year === null ? ALL : String(year)} onValueChange={(v) => setParam('anno', v === String(thisYear) ? null : v)}>
            <SelectTrigger id="inv-year" className="h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              {years.map((y) => <SelectItem key={y} value={String(y)}>{y}</SelectItem>)}
              <SelectItem value={ALL}>Tutti gli anni</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="w-[calc(50%-0.25rem)] space-y-1 sm:w-44">
          <Label htmlFor="inv-status" className="text-xs text-muted-foreground">Stato</Label>
          <Select value={status ?? ALL} onValueChange={(v) => setParam('stato', v === ALL ? null : v)}>
            <SelectTrigger id="inv-status" className="h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Tutti gli stati</SelectItem>
              {STATUS_FILTERS.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="w-full space-y-1 sm:w-44">
          <Label htmlFor="inv-type" className="text-xs text-muted-foreground">Tipo</Label>
          <Select value={docType ?? ALL} onValueChange={(v) => setParam('tipo', v === ALL ? null : v)}>
            <SelectTrigger id="inv-type" className="h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Tutti i tipi</SelectItem>
              <SelectItem value="TD01">Solo fatture</SelectItem>
              <SelectItem value="TD04">Solo note di credito</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="w-full flex-1 space-y-1 sm:min-w-[220px]">
          <Label htmlFor="inv-search" className="text-xs text-muted-foreground">Cerca</Label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="inv-search"
              className="h-9 pl-8"
              placeholder="Numero o cliente"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPages(1); }}
            />
          </div>
        </div>
      </div>

      {data && rows.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {plural(data.total, 'documento', 'documenti')}
          {data.total > rows.length && ` · mostrati i primi ${rows.length}`}
          {year !== null && ' · le bozze contano nell\'anno in cui sono nate'}
          {isFetching && ' · aggiorno…'}
        </p>
      )}

      {isLoading ? (
        <LoadingState />
      ) : (
        <ResponsiveTable
          columns={columns}
          rows={rows}
          rowKey={(inv) => inv.id}
          onRowClick={(inv) => onOpen(inv.id)}
          mobileTrailing={(inv) => <RowActions inv={inv} provider={provider} onOpen={onOpen} />}
          emptyState={
            <EmptyState
              icon={ReceiptText}
              title={filtered ? 'Nessuna fattura con questi filtri' : `Ancora nessuna fattura nel ${thisYear}`}
              description={
                filtered
                  ? 'Prova un altro anno o togli qualche filtro.'
                  : 'Le bozze nascono dagli incassi e dalle proforma pagate. Puoi anche crearne una a mano o importare lo storico.'
              }
            >
              {!filtered && <Button size="sm" onClick={onCreate}><Plus /> Nuova fattura</Button>}
            </EmptyState>
          }
        />
      )}

      {data && data.total > rows.length && limit < 500 && (
        <div className="text-center">
          <Button variant="outline" size="sm" onClick={() => setPages((p) => p + 1)} disabled={isFetching}>
            Carica altre
          </Button>
        </div>
      )}
    </div>
  );
}
