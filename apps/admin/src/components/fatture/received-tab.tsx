import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Ban, CheckCircle2, FileCode2, Inbox, Loader2, MoreHorizontal, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ResponsiveTable, type ResponsiveTableColumn } from '@/components/ui/responsive-table';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { useConfirm } from '@/hooks/use-confirm';
import { cn } from '@/lib/utils';
import { formatCents, formatDay } from '@/lib/money';
import {
  EXPENSE_CATEGORIES,
  RECEIVED_STATUS,
  einvoiceApi,
  einvoiceKeys,
  formatQuantity,
  type ReceivedInvoice,
  type ReceivedStatus,
} from '@/lib/einvoices';
import { InfoField, Notice } from './fatture-ui';

const ALL = 'all';
const isCreditNote = (r: ReceivedInvoice) => r.document_type === 'TD04';

/** Descrizione proposta per la spesa: causale o prime righe della fattura. */
function suggestedDescription(r: ReceivedInvoice): string {
  const doc = r.summary?.documents?.[0];
  return doc?.causale || doc?.lines?.slice(0, 3).map((l) => l.description).join('; ') || '';
}

/**
 * Fatture passive arrivate dallo SDI (o dall'import dello storico): si
 * confermano come spesa scegliendo la categoria, o si ignorano.
 */
export function ReceivedTab({
  highlightId,
  onHighlightConsumed,
}: {
  highlightId?: string | null;
  onHighlightConsumed?: () => void;
}) {
  const confirm = useConfirm();
  const [status, setStatus] = useState<ReceivedStatus | typeof ALL>('to_review');
  const [confirming, setConfirming] = useState<ReceivedInvoice | null>(null);
  const [viewing, setViewing] = useState<ReceivedInvoice | null>(null);
  const { data, isLoading } = useQuery({
    queryKey: einvoiceKeys.received(status),
    queryFn: () => einvoiceApi.received(status === ALL ? null : status),
  });
  const rows = data?.received ?? [];

  // Link dalla notifica (?tab=ricevute&id=…): cerca fra tutte e apre il dettaglio.
  const { data: all } = useQuery({
    queryKey: einvoiceKeys.received(ALL),
    queryFn: () => einvoiceApi.received(null),
    enabled: !!highlightId,
  });
  useEffect(() => {
    if (!highlightId || !all) return;
    const found = all.received.find((r) => r.id === highlightId);
    if (found) setViewing(found);
    onHighlightConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightId, all]);

  const ignore = useMutation({
    mutationFn: (id: string) => einvoiceApi.ignoreReceived(id),
    onSuccess: () => toast.success('Fattura passiva ignorata'),
    onError: (err: Error) => toast.error(err.message || 'Operazione non riuscita'),
  });

  const askIgnore = async (r: ReceivedInvoice) => {
    if (await confirm({
      title: `Ignorare la fattura ${r.number ?? ''} di ${r.supplier_name ?? 'questo fornitore'}?`.replace(/\s+/g, ' '),
      description: 'Resta in elenco fra le ignorate, senza diventare una spesa. Utile per doppioni o documenti già registrati a mano.',
      confirmText: 'Ignora',
    })) ignore.mutate(r.id);
  };

  const columns: ResponsiveTableColumn<ReceivedInvoice>[] = [
    {
      key: 'date',
      header: 'Data',
      cell: (r) => <span className="whitespace-nowrap tabular-nums">{formatDay(r.issue_date ?? r.received_at?.slice(0, 10))}</span>,
    },
    {
      key: 'supplier',
      header: 'Fornitore',
      primary: true,
      cell: (r) => (
        <div className="min-w-0 lg:max-w-[32ch]">
          <p className="truncate">{r.supplier_name || 'Fornitore non letto'}</p>
          {r.supplier_vat && <p className="truncate text-xs text-muted-foreground tabular-nums">{r.supplier_vat}</p>}
        </div>
      ),
    },
    {
      key: 'number',
      header: 'Numero',
      cell: (r) => (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <span className="tabular-nums">{r.number ?? '—'}</span>
          {isCreditNote(r) && <Badge variant="outline">Nota di credito</Badge>}
        </span>
      ),
    },
    {
      key: 'total',
      header: 'Totale',
      align: 'right',
      cell: (r) => <span className="font-medium tabular-nums">{r.total_cents === null ? '—' : formatCents(r.total_cents)}</span>,
    },
    {
      key: 'status',
      header: 'Stato',
      cell: (r) => {
        const s = RECEIVED_STATUS[r.status];
        return (
          <div className="min-w-0">
            <Badge variant={s.variant}>{s.label}</Badge>
            {r.summary?.parse_error && <p className="mt-0.5 text-[11px] text-status-warning-foreground">XML non letto</p>}
          </div>
        );
      },
    },
    {
      key: 'actions',
      header: <span className="sr-only">Azioni</span>,
      align: 'right',
      hideOnMobile: true,
      className: 'py-1',
      cell: (r) => <RowActions r={r} onConfirm={setConfirming} onIgnore={askIgnore} onView={setViewing} />,
    },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="w-full space-y-1 sm:w-52">
          <Label htmlFor="rec-status" className="text-xs text-muted-foreground">Mostra</Label>
          <Select value={status} onValueChange={(v) => setStatus(v as ReceivedStatus | typeof ALL)}>
            <SelectTrigger id="rec-status" className="h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="to_review">Da controllare</SelectItem>
              <SelectItem value="confirmed">Registrate come spesa</SelectItem>
              <SelectItem value="ignored">Ignorate</SelectItem>
              <SelectItem value={ALL}>Tutte</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">
          Confermata, una fattura passiva diventa una spesa in{' '}
          <Link to="/spese" className="underline underline-offset-2">Spese</Link>.
        </p>
      </div>

      {isLoading ? (
        <LoadingState />
      ) : (
        <ResponsiveTable
          columns={columns}
          rows={rows}
          rowKey={(r) => r.id}
          onRowClick={setViewing}
          mobileTrailing={(r) => <RowActions r={r} onConfirm={setConfirming} onIgnore={askIgnore} onView={setViewing} />}
          emptyState={
            <EmptyState
              icon={Inbox}
              title={status === 'to_review' ? 'Niente da controllare' : 'Nessuna fattura passiva'}
              description="Le fatture dei fornitori arrivano dallo SDI tramite il provider, o dall'import dello storico."
            />
          }
        />
      )}

      {viewing && (
        <ReceivedDetailDialog
          r={viewing}
          onClose={() => setViewing(null)}
          onConfirm={() => { setConfirming(viewing); setViewing(null); }}
          onIgnore={() => { const r = viewing; setViewing(null); void askIgnore(r); }}
        />
      )}
      {confirming && <ConfirmExpenseDialog r={confirming} onClose={() => setConfirming(null)} />}
    </div>
  );
}

function RowActions({
  r,
  onConfirm,
  onIgnore,
  onView,
}: {
  r: ReceivedInvoice;
  onConfirm: (r: ReceivedInvoice) => void;
  onIgnore: (r: ReceivedInvoice) => void;
  onView: (r: ReceivedInvoice) => void;
}) {
  return (
    <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} className="inline-flex items-center gap-1">
      {r.status === 'to_review' && (
        <Button size="sm" variant="outline" className="hidden h-8 lg:inline-flex" onClick={() => onConfirm(r)}>
          <Wallet /> {isCreditNote(r) ? 'Segna vista' : 'Registra spesa'}
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Azioni sulla fattura passiva">
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => onView(r)}>Dettaglio</DropdownMenuItem>
          {r.status === 'to_review' && (
            <DropdownMenuItem onSelect={() => onConfirm(r)}>
              <Wallet /> {isCreditNote(r) ? 'Segna come vista' : 'Registra come spesa'}
            </DropdownMenuItem>
          )}
          {r.xml_url && (
            <DropdownMenuItem asChild>
              <a href={r.xml_url} download={r.xml_filename ?? undefined}><FileCode2 /> Scarica XML</a>
            </DropdownMenuItem>
          )}
          {r.status !== 'confirmed' && r.status !== 'ignored' && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-status-danger-foreground" onSelect={() => onIgnore(r)}>
                <Ban /> Ignora
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function ReceivedDetailDialog({
  r,
  onClose,
  onConfirm,
  onIgnore,
}: {
  r: ReceivedInvoice;
  onClose: () => void;
  onConfirm: () => void;
  onIgnore: () => void;
}) {
  const docs = r.summary?.documents ?? [];
  const status = RECEIVED_STATUS[r.status];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {isCreditNote(r) ? 'Nota di credito' : 'Fattura'} {r.number ?? ''} · {r.supplier_name ?? 'Fornitore'}
          </DialogTitle>
          <DialogDescription>
            {formatDay(r.issue_date)} · {r.total_cents === null ? 'importo non letto' : formatCents(r.total_cents)}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <dl className="grid grid-cols-2 gap-3 rounded-sm border bg-muted/30 p-3 sm:grid-cols-4">
            <InfoField label="Stato"><Badge variant={status.variant}>{status.label}</Badge></InfoField>
            <InfoField label="P.IVA fornitore"><span className="tabular-nums">{r.supplier_vat ?? '—'}</span></InfoField>
            <InfoField label="Identificativo SDI"><span className="font-mono text-xs">{r.sdi_identifier ?? '—'}</span></InfoField>
            <InfoField label="Ricevuta il">{formatDay(r.received_at?.slice(0, 10))}</InfoField>
          </dl>

          {r.summary?.parse_error && (
            <Notice tone="warning" title="XML non letto">
              <p>{r.summary.parse_error}. Scarica il file e registra la spesa a mano in Spese.</p>
            </Notice>
          )}

          {docs.map((d, i) => (
            <div key={i} className="space-y-2">
              {d.causale && <p className="text-sm"><span className="text-muted-foreground">Causale:</span> {d.causale}</p>}
              <ul className="divide-y rounded-sm border">
                {(d.lines ?? []).map((l, j) => (
                  <li key={j} className="flex items-start gap-3 px-3 py-2 text-sm">
                    <span className="min-w-0 flex-1">
                      {l.description}
                      {l.quantity !== 1 && (
                        <span className="block text-xs text-muted-foreground">{formatQuantity(l.quantity)} × {formatCents(l.unit_price_cents)}</span>
                      )}
                    </span>
                    <span className="tabular-nums">{formatCents(l.amount_cents)}</span>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap justify-end gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <span>Imponibile <span className="tabular-nums text-foreground">{formatCents(d.taxable_cents)}</span></span>
                <span>IVA <span className="tabular-nums text-foreground">{formatCents(d.tax_cents)}</span></span>
                <span>Totale <span className="font-medium tabular-nums text-foreground">{formatCents(d.total_cents)}</span></span>
              </div>
            </div>
          ))}
        </div>
        <DialogFooter className="flex-wrap gap-2">
          {r.xml_url && (
            <Button variant="outline" asChild>
              <a href={r.xml_url} download={r.xml_filename ?? undefined}><FileCode2 /> XML</a>
            </Button>
          )}
          {r.status === 'to_review' && (
            <>
              <Button variant="outline" className="text-status-danger-foreground" onClick={onIgnore}><Ban /> Ignora</Button>
              <Button onClick={onConfirm}><Wallet /> {isCreditNote(r) ? 'Segna come vista' : 'Registra come spesa'}</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ConfirmExpenseDialog({ r, onClose }: { r: ReceivedInvoice; onClose: () => void }) {
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState(suggestedDescription(r));
  const [deductible, setDeductible] = useState('100');
  const creditNote = isCreditNote(r);
  const pct = Number(deductible);
  const pctValid = Number.isInteger(pct) && pct >= 0 && pct <= 100;

  const mutation = useMutation({
    mutationFn: () =>
      einvoiceApi.confirmReceived(r.id, {
        category: category || 'other',
        ...(description.trim() ? { description: description.trim() } : {}),
        deductible_percent: pct,
      }),
    onSuccess: () => {
      toast.success(creditNote ? 'Nota di credito segnata come vista' : 'Spesa registrata');
      onClose();
    },
    onError: (err: Error) => toast.error(err.message || 'Spesa non registrata'),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{creditNote ? 'Nota di credito del fornitore' : 'Registra come spesa'}</DialogTitle>
          <DialogDescription>
            {r.supplier_name ?? 'Fornitore'} · {r.number ?? 's.n.'} del {formatDay(r.issue_date)} ·{' '}
            {r.total_cents === null ? 'importo non letto' : formatCents(r.total_cents)}
          </DialogDescription>
        </DialogHeader>

        {creditNote ? (
          <p className="text-sm text-muted-foreground">
            Una nota di credito del fornitore non diventa una spesa: viene solo segnata come vista. Se riduce una spesa già registrata,
            correggila in <Link to="/spese" className="underline underline-offset-2">Spese</Link>.
          </p>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="exp-category" className="text-xs">Categoria</Label>
              <Select value={category} onValueChange={setCategory}>
                <SelectTrigger id="exp-category" className="h-9"><SelectValue placeholder="Scegli la categoria" /></SelectTrigger>
                <SelectContent>
                  {EXPENSE_CATEGORIES.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="exp-desc" className="text-xs">Descrizione</Label>
              <Input id="exp-desc" value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} placeholder="Cosa hai comprato" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="exp-deductible" className="text-xs">Deducibile (%)</Label>
              <Input id="exp-deductible" inputMode="numeric" className={cn('w-28', !pctValid && 'border-status-danger')} value={deductible} onChange={(e) => setDeductible(e.target.value)} />
              <p className="text-[11px] text-muted-foreground">In forfettario le spese non riducono le tasse: la percentuale serve solo ai tuoi conti.</p>
            </div>
          </div>
        )}

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>Annulla</Button>
          <Button onClick={() => mutation.mutate()} disabled={mutation.isPending || (!creditNote && (!category || !pctValid))}>
            {mutation.isPending ? <Loader2 className="animate-spin" /> : <CheckCircle2 />}
            {creditNote ? 'Segna come vista' : 'Registra la spesa'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
