import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckCircle2, FilePlus2, Layers, Loader2, UserX } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { MethodBadge, SectionCard } from '@/components/money/money-ui';
import { useConfirm } from '@/hooks/use-confirm';
import { cn } from '@/lib/utils';
import { formatCents, formatDay, plural } from '@/lib/money';
import { einvoiceApi, einvoiceKeys, type UninvoicedPayment } from '@/lib/einvoices';

interface CustomerGroup {
  key: string;
  customerId: string | null;
  name: string;
  final: boolean;
  payments: UninvoicedPayment[];
  cents: number;
}

/**
 * Incassi non ancora documentati da una fattura, raggruppati per cliente:
 * uno → "Crea bozza"; più incassi dello stesso cliente → "Fattura unica"
 * (i clienti con fattura a fine lavoro arrivano qui).
 */
export function UninvoicedTab({ onOpenInvoice }: { onOpenInvoice: (id: string) => void }) {
  const confirm = useConfirm();
  const [selected, setSelected] = useState<{ customerId: string; ids: Set<string> } | null>(null);
  const { data, isLoading } = useQuery({ queryKey: einvoiceKeys.uninvoiced, queryFn: () => einvoiceApi.uninvoiced() });

  const groups = useMemo<CustomerGroup[]>(() => {
    const map = new Map<string, CustomerGroup>();
    for (const p of data?.payments ?? []) {
      const key = p.customer_id ?? '__none__';
      const g = map.get(key) ?? {
        key,
        customerId: p.customer_id,
        name: p.customer_name || (p.customer_id ? 'Cliente' : 'Senza cliente'),
        final: p.invoice_timing === 'final',
        payments: [],
        cents: 0,
      };
      g.payments.push(p);
      g.cents += p.uninvoiced_cents;
      map.set(key, g);
    }
    // Senza cliente in fondo; poi i clienti con più da fatturare.
    return [...map.values()].sort((a, b) => (a.customerId ? 0 : 1) - (b.customerId ? 0 : 1) || b.cents - a.cents);
  }, [data]);

  const single = useMutation({
    mutationFn: (paymentId: string) => einvoiceApi.fromPayment(paymentId),
    onSuccess: (res) => {
      toast.success('Bozza creata');
      onOpenInvoice(res.invoice.id);
    },
    onError: (err: Error) => toast.error(err.message || 'Bozza non creata'),
  });
  const merged = useMutation({
    mutationFn: (ids: string[]) => einvoiceApi.fromPayments(ids),
    onSuccess: (res) => {
      setSelected(null);
      toast.success('Fattura unica creata in bozza: controlla le righe ed emettila');
      onOpenInvoice(res.invoice.id);
    },
    onError: (err: Error) => toast.error(err.message || 'Fattura unica non creata'),
  });

  const toggle = (g: CustomerGroup, id: string) => {
    if (!g.customerId) return;
    setSelected((cur) => {
      const ids = new Set(cur && cur.customerId === g.customerId ? cur.ids : []);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      return ids.size ? { customerId: g.customerId!, ids } : null;
    });
  };

  const createMerged = async (g: CustomerGroup, ids: string[]) => {
    const total = g.payments.filter((p) => ids.includes(p.id)).reduce((s, p) => s + p.uninvoiced_cents, 0);
    const ok = await confirm({
      title: `Una fattura per ${plural(ids.length, 'incasso', 'incassi')} di ${g.name}?`,
      description: `Nasce una bozza da ${formatCents(total)} con una riga per incasso: puoi riscrivere le righe prima di emetterla.`,
      confirmText: 'Crea la bozza',
      variant: 'default',
    });
    if (ok) merged.mutate(ids);
  };

  if (isLoading) return <LoadingState />;
  if (groups.length === 0) {
    return (
      <EmptyState
        icon={CheckCircle2}
        title="Tutto fatturato"
        description="Ogni incasso ha la sua fattura (o una bozza). Gli incassi dei clienti con fattura unica a fine lavoro si accumulano qui."
      />
    );
  }

  const busy = single.isPending || merged.isPending;

  return (
    <div className="space-y-4">
      <div className="rounded-sm border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
        Incassi del registro che nessuna fattura documenta ancora. Per i clienti con “una fattura per ogni incasso” la bozza nasce da sola:
        qui restano quelli con fattura unica, gli incassi senza cliente e le bozze non create.
      </div>

      {groups.map((g) => {
        const sel = selected?.customerId === g.customerId ? selected.ids : new Set<string>();
        const allSelected = g.customerId !== null && sel.size === g.payments.length;
        return (
          <SectionCard
            key={g.key}
            icon={g.customerId ? undefined : UserX}
            title={
              <span className="flex flex-wrap items-center gap-2">
                {g.customerId ? (
                  <Link to={`/clienti/${g.customerId}`} className="underline decoration-border-strong underline-offset-2 hover:decoration-primary">
                    {g.name}
                  </Link>
                ) : g.name}
                {g.final && <Badge variant="info">Fattura unica a fine lavoro</Badge>}
                <span className="text-xs font-normal tabular-nums text-muted-foreground">{formatCents(g.cents)}</span>
              </span>
            }
            actions={
              g.customerId ? (
                <div className="flex flex-wrap items-center gap-2">
                  {g.payments.length > 1 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setSelected(allSelected ? null : { customerId: g.customerId!, ids: new Set(g.payments.map((p) => p.id)) })}
                    >
                      {allSelected ? 'Nessuno' : 'Seleziona tutti'}
                    </Button>
                  )}
                  <Button size="sm" disabled={sel.size < 2 || busy} onClick={() => createMerged(g, [...sel])}>
                    {merged.isPending && selected?.customerId === g.customerId ? <Loader2 className="animate-spin" /> : <Layers />}
                    Fattura unica{sel.size >= 2 ? ` (${sel.size})` : ''}
                  </Button>
                </div>
              ) : (
                <Button size="sm" variant="outline" asChild>
                  <Link to="/incassi?tab=da-abbinare">Abbina in Incassi</Link>
                </Button>
              )
            }
          >
            {!g.customerId && (
              <p className="border-b px-4 py-2 text-xs text-muted-foreground">
                Senza cliente non si fattura: scegli chi ha pagato in Incassi → Da abbinare.
              </p>
            )}
            <ul className="divide-y">
              {g.payments.map((p) => (
                <li
                  key={p.id}
                  className={cn('flex items-center gap-3 px-4 py-2.5', sel.has(p.id) && 'bg-accent/40')}
                >
                  {g.customerId && (
                    <Checkbox
                      checked={sel.has(p.id)}
                      onCheckedChange={() => toggle(g, p.id)}
                      aria-label={`Includi l'incasso del ${formatDay(p.received_on)}`}
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm">{p.description || `Incasso del ${formatDay(p.received_on)}`}</p>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="tabular-nums">{formatDay(p.received_on)}</span>
                      <MethodBadge method={p.method} />
                      {p.has_draft && <Badge variant="warning">In parte già in bozza</Badge>}
                      {p.uninvoiced_cents !== p.amount_cents - p.refunded_cents && (
                        <span>su {formatCents(p.amount_cents - p.refunded_cents)}</span>
                      )}
                    </div>
                  </div>
                  <span className="text-sm font-medium tabular-nums">{formatCents(p.uninvoiced_cents)}</span>
                  {g.customerId && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 shrink-0"
                      disabled={busy}
                      onClick={() => single.mutate(p.id)}
                      aria-label={`Crea una bozza per l'incasso del ${formatDay(p.received_on)}`}
                    >
                      {single.isPending && single.variables === p.id ? <Loader2 className="animate-spin" /> : <FilePlus2 />}
                      <span className="hidden sm:inline">Crea bozza</span>
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </SectionCard>
        );
      })}
    </div>
  );
}
