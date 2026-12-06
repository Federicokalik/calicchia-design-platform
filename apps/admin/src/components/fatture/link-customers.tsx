import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link2, Loader2, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { CustomerPicker, type PickedCustomer } from '@/components/money/pickers';
import { formatCents, formatDay, plural } from '@/lib/money';
import { einvoiceApi, einvoiceKeys, type UnlinkedGroup } from '@/lib/einvoices';
import { cn } from '@/lib/utils';

type Choice = { mode: 'create' } | { mode: 'link'; customer: PickedCustomer } | { mode: 'skip' };

const initialChoice = (g: UnlinkedGroup): Choice => (g.match ? { mode: 'link', customer: g.match } : { mode: 'create' });

/**
 * Fatture già emesse o importate senza cliente in anagrafica: un avviso con
 * il conteggio e il dialogo per collegarle (cliente esistente o creato dai
 * dati della fattura). I dati stampati sulla fattura non cambiano.
 */
export function UnlinkedCustomersNotice() {
  const [open, setOpen] = useState(false);
  const { data } = useQuery({ queryKey: einvoiceKeys.unlinked, queryFn: einvoiceApi.unlinkedCustomers, staleTime: 60_000 });
  const groups = data?.groups ?? [];
  const invoices = groups.reduce((s, g) => s + g.invoices, 0);
  if (!groups.length) return null;
  return (
    <>
      <div className="flex flex-col gap-2 rounded-sm border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm">
          <strong className="font-medium">{plural(invoices, 'fattura', 'fatture')}</strong> senza cliente in anagrafica
          <span className="text-muted-foreground"> ({plural(groups.length, 'intestatario', 'intestatari')})</span>
        </p>
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}><Link2 /> Collega i clienti</Button>
      </div>
      {open && <LinkCustomersDialog groups={groups} onClose={() => setOpen(false)} />}
    </>
  );
}

function LinkCustomersDialog({ groups, onClose }: { groups: UnlinkedGroup[]; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  useEffect(() => setChoices(Object.fromEntries(groups.map((g) => [g.key, initialChoice(g)]))), [groups]);

  const items = groups.flatMap((g) => {
    const c = choices[g.key];
    if (!c || c.mode === 'skip') return [];
    return [c.mode === 'create' ? { key: g.key, create: true } : { key: g.key, customer_id: c.customer.id }];
  });
  const toCreate = items.filter((i) => 'create' in i).length;

  const save = useMutation({
    mutationFn: () => einvoiceApi.linkCustomers(items),
    onSuccess: (res) => {
      toast.success(`${plural(res.linked, 'fattura collegata', 'fatture collegate')}${res.created ? `, ${plural(res.created, 'cliente creato', 'clienti creati')}` : ''}`);
      queryClient.invalidateQueries({ queryKey: einvoiceKeys.all });
      onClose();
    },
    onError: (err: Error) => toast.error(err.message || 'Collegamento non riuscito'),
  });

  const set = (key: string, c: Choice) => setChoices((cur) => ({ ...cur, [key]: c }));

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Collega i clienti alle fatture</DialogTitle>
          <DialogDescription>
            Raggruppate per P.IVA, codice fiscale o nome. Il cliente nuovo prende nome, P.IVA/CF, indirizzo, codice destinatario e PEC dalla fattura;
            i dati stampati sulle fatture non cambiano. Una volta collegato, il cliente di una fattura non si cambia più.
          </DialogDescription>
        </DialogHeader>
        <ul className="max-h-[60vh] space-y-2 overflow-y-auto pr-1">
          {groups.map((g) => {
            const c = choices[g.key] ?? initialChoice(g);
            return (
              <li key={g.key} className={cn('space-y-2 rounded-sm border p-3', c.mode === 'skip' && 'opacity-60')}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{g.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {[g.vat_number ? `P.IVA ${g.vat_number}` : null, g.fiscal_code && g.fiscal_code !== g.vat_number ? `CF ${g.fiscal_code}` : null,
                        plural(g.invoices, 'fattura', 'fatture'), g.first_date ? (g.first_date === g.last_date ? formatDay(g.first_date) : `${formatDay(g.first_date)} – ${formatDay(g.last_date!)}`) : null]
                        .filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  <span className="text-sm tabular-nums">{formatCents(g.total_cents)}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-sm" role="radiogroup" aria-label={`Cliente per ${g.name}`}>
                  {g.match && (
                    <ChoiceButton active={c.mode === 'link' && c.customer.id === g.match.id} onClick={() => set(g.key, { mode: 'link', customer: g.match! })}>
                      <Link2 className="h-3.5 w-3.5" /> {g.match.name}
                    </ChoiceButton>
                  )}
                  <ChoiceButton active={c.mode === 'create'} onClick={() => set(g.key, { mode: 'create' })}>
                    <UserPlus className="h-3.5 w-3.5" /> Crea cliente
                  </ChoiceButton>
                  <div className="min-w-[14rem] flex-1">
                    <CustomerPicker
                      value={c.mode === 'link' && c.customer.id !== g.match?.id ? c.customer : null}
                      onChange={(picked) => set(g.key, picked ? { mode: 'link', customer: picked } : initialChoice(g))}
                      placeholder="…o un altro cliente"
                    />
                  </div>
                  <ChoiceButton active={c.mode === 'skip'} onClick={() => set(g.key, { mode: 'skip' })}>Salta</ChoiceButton>
                </div>
              </li>
            );
          })}
        </ul>
        <DialogFooter className="items-center gap-2 sm:justify-between">
          <p className="text-xs text-muted-foreground">
            {plural(items.length, 'intestatario', 'intestatari')} da collegare{toCreate ? `, ${plural(toCreate, 'cliente nuovo', 'clienti nuovi')}` : ''}
          </p>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>Annulla</Button>
            <Button onClick={() => save.mutate()} disabled={!items.length || save.isPending}>
              {save.isPending && <Loader2 className="animate-spin" />} Collega
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ChoiceButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1.5 text-xs',
        active ? 'border-primary bg-primary/10 text-foreground' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}

/** Dal dettaglio di una fattura senza cliente: collegala a un cliente esistente. */
export function LinkInvoiceCustomer({ invoiceId }: { invoiceId: string }) {
  const queryClient = useQueryClient();
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const save = useMutation({
    mutationFn: () => einvoiceApi.linkCustomer(invoiceId, customer!.id),
    onSuccess: () => {
      toast.success('Cliente collegato');
      queryClient.invalidateQueries({ queryKey: einvoiceKeys.all });
    },
    onError: (err: Error) => toast.error(err.message),
  });
  return (
    <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
      <div className="min-w-[14rem] flex-1">
        <CustomerPicker value={customer} onChange={setCustomer} placeholder="Collega a un cliente" />
      </div>
      <Button size="sm" variant="outline" disabled={!customer || save.isPending} onClick={() => save.mutate()}>
        {save.isPending ? <Loader2 className="animate-spin" /> : <Link2 />} Collega
      </Button>
    </div>
  );
}
