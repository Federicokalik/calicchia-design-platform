import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, History, Loader2, RefreshCw, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { ResponsiveTable, type ResponsiveTableColumn } from '@/components/ui/responsive-table';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { MethodBadge, SectionCard } from '@/components/money/money-ui';
import { useConfirm } from '@/hooks/use-confirm';
import { cn } from '@/lib/utils';
import { formatCents, formatDay, moneyApi, type ImportCandidate, type ImportResult } from '@/lib/money';
import { plural } from '@/lib/format';

const net = (c: ImportCandidate) => c.amount_cents - c.refunded_cents;
const yearOf = (c: ImportCandidate) => (c.received_on ?? c.due_on ?? '').slice(0, 4) || '—';

function ReceivablePlan({ c }: { c: ImportCandidate }) {
  if (!c.receivable) return <span className="text-xs text-muted-foreground">Nessun credito</span>;
  if (c.type === 'receivable') {
    return <span className="text-xs">Crea credito da incassare</span>;
  }
  if (c.receivable.mode === 'existing') {
    return (
      <span className="text-xs">
        Paga un credito esistente
        {c.allocate_cents > 0 && <span className="block text-muted-foreground">abbina {formatCents(c.allocate_cents)}</span>}
      </span>
    );
  }
  return (
    <span className="text-xs">
      Crea credito di {formatCents(c.receivable.amount_cents)}
      {c.allocate_cents > 0 && <span className="block text-muted-foreground">e lo paga con {formatCents(c.allocate_cents)}</span>}
    </span>
  );
}

/**
 * Import dello storico nel registro: proposte da tracker, rate, proforma,
 * fatture, link e Stripe con avvisi. Niente entra senza conferma.
 */
export function ImportTab() {
  const confirm = useConfirm();
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [showImported, setShowImported] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);

  const { data, isLoading, isFetching, refetch, isError, error } = useQuery({
    queryKey: ['money', 'import-preview'],
    queryFn: moneyApi.importPreview,
    // Anteprima costosa: si ricalcola a mano, non a ogni salvataggio dell'admin.
    meta: { skipGlobalRefetch: true },
    staleTime: Infinity,
  });
  const candidates = useMemo(() => data?.candidates ?? [], [data]);
  const byKey = useMemo(() => new Map(candidates.map((c) => [c.key, c])), [candidates]);

  const defaults = useMemo(
    () => new Set(candidates.filter((c) => c.default_selected && !c.already_imported).map((c) => c.key)),
    [candidates],
  );
  const current = selected ?? defaults;
  const visible = showImported ? candidates : candidates.filter((c) => !c.already_imported);
  const importedCount = candidates.filter((c) => c.already_imported).length;
  const selectable = candidates.filter((c) => !c.already_imported);

  const toggle = (key: string) => {
    const c = byKey.get(key);
    if (!c || c.already_imported) return;
    const next = new Set(current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSelected(next);
  };

  // Totali delle righe scelte: incassi per anno di incasso, crediti a parte.
  const totals = useMemo(() => {
    const years = new Map<string, { cents: number; count: number }>();
    let payments = 0;
    let receivables = 0;
    let receivablesCents = 0;
    for (const key of current) {
      const c = byKey.get(key);
      if (!c) continue;
      if (c.type === 'payment') {
        const y = yearOf(c);
        const cur = years.get(y) ?? { cents: 0, count: 0 };
        cur.cents += net(c);
        cur.count += 1;
        years.set(y, cur);
        payments += net(c);
      } else {
        receivables += 1;
        receivablesCents += c.amount_cents;
      }
    }
    return {
      byYear: [...years].sort(([a], [b]) => b.localeCompare(a)),
      payments,
      receivables,
      receivablesCents,
    };
  }, [current, byKey]);

  const applyMutation = useMutation({
    mutationFn: async (keys: string[]) => {
      const out: ImportResult = { imported: [], skipped: [], errors: [] };
      // L'API accetta al massimo 500 chiavi per chiamata.
      for (let i = 0; i < keys.length; i += 500) {
        const res = await moneyApi.importApply(keys.slice(i, i + 500));
        out.imported.push(...res.imported);
        out.skipped.push(...res.skipped);
        out.errors.push(...res.errors);
      }
      return out;
    },
    onSuccess: async (res) => {
      setResult(res);
      setSelected(null);
      await refetch();
      if (res.errors.length) toast.error(`${res.errors.length} righe non importate: vedi il resoconto`);
      else toast.success(`${res.imported.length} righe importate nel registro`);
    },
    onError: (err: Error) => toast.error(err.message || 'Import non riuscito'),
  });

  const runImport = async () => {
    const keys = [...current].filter((k) => !byKey.get(k)?.already_imported);
    if (!keys.length) return;
    const ok = await confirm({
      title: `Importare ${plural(keys.length, 'riga', 'righe')} nel registro?`,
      description:
        `Incassi per ${formatCents(totals.payments)}` +
        (totals.receivables ? ` e ${plural(totals.receivables, 'credito', 'crediti')} da incassare per ${formatCents(totals.receivablesCents)}` : '') +
        '. Le righe già nel registro vengono saltate; un incasso importato per errore si annulla dal Registro.',
      confirmText: 'Importa',
      variant: 'default',
    });
    if (ok) applyMutation.mutate(keys);
  };

  const columns: ResponsiveTableColumn<ImportCandidate>[] = [
    {
      key: 'select',
      header: <span className="sr-only">Scegli</span>,
      hideOnMobile: true,
      className: 'w-8',
      cell: (c) => (
        <span onClick={(e) => e.stopPropagation()} className="inline-flex">
          <Checkbox
            checked={current.has(c.key)}
            disabled={c.already_imported}
            onCheckedChange={() => toggle(c.key)}
            aria-label={`Importa ${c.description}`}
          />
        </span>
      ),
    },
    {
      key: 'what',
      header: 'Riga',
      primary: true,
      cell: (c) => (
        <div className="flex min-w-0 items-start gap-2">
          <span onClick={(e) => e.stopPropagation()} className="mt-0.5 inline-flex lg:hidden">
            <Checkbox checked={current.has(c.key)} disabled={c.already_imported} onCheckedChange={() => toggle(c.key)} aria-label={`Importa ${c.description}`} />
          </span>
          <div className="min-w-0 lg:max-w-[34ch]">
            <p className="truncate">{c.description}</p>
            <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
              {c.origin_label}
              {c.type === 'receivable' && <Badge variant="info">Credito</Badge>}
              {c.already_imported && <Badge variant="neutral">Già nel registro</Badge>}
            </p>
          </div>
        </div>
      ),
    },
    {
      key: 'date',
      header: 'Data',
      cell: (c) => (
        <span className="whitespace-nowrap tabular-nums">
          {c.received_on ? formatDay(c.received_on) : c.due_on ? `scade ${formatDay(c.due_on)}` : '—'}
        </span>
      ),
    },
    {
      key: 'customer',
      header: 'Cliente',
      cell: (c) => (
        <div className="min-w-0 lg:max-w-[24ch]">
          <p className={cn('truncate', !c.customer_id && 'text-status-warning-foreground')}>{c.customer_name || 'Senza cliente'}</p>
          {c.project_name && <p className="truncate text-xs text-muted-foreground">{c.project_name}</p>}
        </div>
      ),
    },
    { key: 'method', header: 'Metodo', hideOnMobile: true, cell: (c) => <MethodBadge method={c.method} /> },
    {
      key: 'amount',
      header: 'Importo',
      align: 'right',
      cell: (c) => (
        <span className="inline-flex flex-col items-end">
          <span className="font-medium tabular-nums">{formatCents(c.type === 'payment' ? net(c) : c.amount_cents)}</span>
          {c.refunded_cents > 0 && <span className="text-[11px] text-muted-foreground">rimborsati {formatCents(c.refunded_cents)}</span>}
        </span>
      ),
    },
    { key: 'plan', header: 'Abbinamento', cell: (c) => <ReceivablePlan c={c} /> },
    {
      key: 'warnings',
      header: 'Avvisi',
      cell: (c) =>
        c.warnings.length === 0 ? (
          <span className="text-xs text-muted-foreground">—</span>
        ) : (
          <ul className="space-y-0.5 lg:max-w-[36ch]">
            {c.warnings.map((w, i) => (
              <li key={i} className="flex items-start gap-1 text-xs text-status-warning-foreground">
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> <span>{w}</span>
              </li>
            ))}
          </ul>
        ),
    },
  ];

  if (isLoading) return <LoadingState />;
  if (isError) {
    return (
      <EmptyState icon={XCircle} title="Anteprima non disponibile" description={(error as Error)?.message}>
        <Button size="sm" variant="outline" onClick={() => refetch()}>Riprova</Button>
      </EmptyState>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-sm border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
        Le proposte arrivano da tracker, rate pagate, proforma, fatture segnate pagate, link di pagamento e Stripe.
        I possibili doppioni non sono selezionati. Controlla gli avvisi, poi importa: niente entra nel registro senza conferma.
      </div>

      {result && (
        <SectionCard
          icon={CheckCircle2}
          title="Resoconto dell'ultimo import"
          actions={<Button size="sm" variant="ghost" onClick={() => setResult(null)}>Chiudi</Button>}
        >
          <div className="space-y-2 px-4 py-3 text-sm">
            <p>
              <strong className="font-medium">{result.imported.length}</strong> importate ·{' '}
              <strong className="font-medium">{result.skipped.length}</strong> saltate ·{' '}
              <strong className={cn('font-medium', result.errors.length > 0 && 'text-status-danger-foreground')}>{result.errors.length}</strong> con errore
            </p>
            {result.skipped.length > 0 && (
              <ul className="space-y-0.5 text-xs text-muted-foreground">
                {result.skipped.map((s) => (
                  <li key={s.key}>Saltata: {byKey.get(s.key)?.description ?? s.key} — {s.reason}</li>
                ))}
              </ul>
            )}
            {result.errors.length > 0 && (
              <ul className="space-y-0.5 text-xs text-status-danger-foreground">
                {result.errors.map((e) => (
                  <li key={e.key}>Errore: {byKey.get(e.key)?.description ?? e.key} — {e.error}</li>
                ))}
              </ul>
            )}
          </div>
        </SectionCard>
      )}

      {candidates.length === 0 ? (
        <EmptyState icon={History} title="Niente da importare" description="Non ci sono righe storiche fuori dal registro." />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => setSelected(new Set(defaults))}>Scelte consigliate</Button>
              <Button size="sm" variant="outline" onClick={() => setSelected(new Set(selectable.map((c) => c.key)))}>Tutte</Button>
              <Button size="sm" variant="outline" onClick={() => setSelected(new Set())}>Nessuna</Button>
              <Button size="sm" variant="ghost" onClick={() => refetch()} disabled={isFetching} aria-label="Ricalcola l'anteprima">
                <RefreshCw className={cn(isFetching && 'animate-spin')} /> Ricalcola
              </Button>
            </div>
            {importedCount > 0 && (
              <div className="flex items-center gap-2">
                <Switch id="imp-show" checked={showImported} onCheckedChange={setShowImported} />
                <Label htmlFor="imp-show" className="text-xs text-muted-foreground">Mostra già importate ({importedCount})</Label>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-3 rounded-sm border bg-card p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1 text-sm">
              <p>
                <span className="font-medium">{current.size}</span> scelte · incassi{' '}
                <span className="font-medium tabular-nums">{formatCents(totals.payments)}</span>
                {totals.receivables > 0 && (
                  <> · {totals.receivables} crediti da creare ({formatCents(totals.receivablesCents)})</>
                )}
              </p>
              {totals.byYear.length > 0 && (
                <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  {totals.byYear.map(([year, v]) => (
                    <span key={year} className="tabular-nums">
                      {year}: <span className="font-medium text-foreground">{formatCents(v.cents)}</span> ({v.count})
                    </span>
                  ))}
                </p>
              )}
            </div>
            <Button onClick={runImport} disabled={current.size === 0 || applyMutation.isPending}>
              {applyMutation.isPending && <Loader2 className="animate-spin" />}
              Importa selezionate ({current.size})
            </Button>
          </div>

          <ResponsiveTable
            columns={columns}
            rows={visible}
            rowKey={(c) => c.key}
            onRowClick={(c) => toggle(c.key)}
            emptyState={<EmptyState icon={CheckCircle2} title="Tutto già importato" description="Attiva “Mostra già importate” per rivederle." />}
          />
        </>
      )}
    </div>
  );
}
