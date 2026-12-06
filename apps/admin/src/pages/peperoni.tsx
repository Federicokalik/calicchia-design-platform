import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Bell, MoreHorizontal, Pencil, Plus, Search, Trash2, CheckCircle2, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { CustomerPicker, ProjectSelect, type PickedCustomer } from '@/components/money/pickers';
import { ChiliPepper } from '@/components/icons/chili-pepper';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { useTopbar } from '@/hooks/use-topbar';
import { useConfirm } from '@/hooks/use-confirm';
import { apiFetch } from '@/lib/api';
import { formatCents, formatDate, plural } from '@/lib/format';
import { cn } from '@/lib/utils';

type Kind = 'free' | 'barter' | 'third_party' | 'deferred' | 'pepperoni';
type Status = 'open' | 'closed';

interface Agreement {
  id: string;
  title: string;
  kind: Kind;
  status: Status;
  customer_id: string | null;
  customer_name: string | null;
  project_id: string | null;
  project_name: string | null;
  work_date: string | null;
  value_cents: number | null;
  counterpart: string | null;
  reminder_on: string | null;
  notes: string | null;
}

interface ListResponse {
  agreements: Agreement[];
  totals: { open: number; due: number; open_value_cents: number };
}

/** I tipi di accordo: etichetta, cosa scrivere in "in cambio" e un promemoria su cosa resta da fare. */
const KINDS: Record<Kind, { label: string; counterpart: string; hint: string }> = {
  free: { label: 'Gratuito / favore', counterpart: 'Per chi e perché (facoltativo)', hint: 'Lavoro regalato: nessun incasso.' },
  barter: { label: 'Permuta', counterpart: 'Cosa ricevi in cambio e quanto vale', hint: 'Anche la permuta si fattura al valore normale: quando la chiudi, emetti la fattura.' },
  third_party: { label: 'Fatturato da terzi', counterpart: 'Chi fattura al cliente e qual è il tuo compenso', hint: 'Il tuo compenso lo fatturi a chi ti paga (agenzia o partner).' },
  deferred: { label: 'Percentuale / futuro', counterpart: 'Condizioni: percentuale, risultati, quando', hint: 'Quando arriva il compenso, registralo negli incassi e fattura.' },
  pepperoni: { label: 'Pepperoni', counterpart: "Condizioni dell'accordo", hint: 'Accordo libero: scrivi le condizioni.' },
};
const KIND_ORDER: Kind[] = ['free', 'barter', 'third_party', 'deferred', 'pepperoni'];

const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });

interface FormState {
  title: string;
  kind: Kind;
  customer: PickedCustomer | null;
  project_id: string | null;
  work_date: string;
  value: string;
  counterpart: string;
  reminder_on: string;
  notes: string;
}

const EMPTY: FormState = {
  title: '', kind: 'free', customer: null, project_id: null, work_date: '', value: '', counterpart: '', reminder_on: '', notes: '',
};

function euroToCents(v: string): number | null {
  const t = v.trim().replace(/\s|€/g, '');
  if (!t) return null;
  const n = Number(/,\d{1,2}$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, ''));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : NaN;
}

const centsToEuro = (c: number | null) => (c == null ? '' : (c / 100).toLocaleString('it-IT', { minimumFractionDigits: 2 }));

/**
 * Peperoni: i lavori che non fatturi tu, ognuno con il suo accordo. Un
 * promemoria degli accordi; gli incassi restano negli Incassi.
 */
export default function PeperoniPage() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [kind, setKind] = useState<Kind | 'all'>('all');
  const [status, setStatus] = useState<Status | 'all'>('open');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Agreement | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY);

  const params = new URLSearchParams();
  if (kind !== 'all') params.set('kind', kind);
  if (status !== 'all') params.set('status', status);
  if (search.trim()) params.set('q', search.trim());
  const { data, isLoading } = useQuery<ListResponse>({
    queryKey: ['special-agreements', kind, status, search.trim()],
    queryFn: () => apiFetch(`/api/special-agreements?${params}`),
  });
  const rows = data?.agreements ?? [];
  const totals = data?.totals;

  const openNew = () => { setEditing(null); setForm(EMPTY); setOpen(true); };
  const openEdit = (a: Agreement) => {
    setEditing(a);
    setForm({
      title: a.title, kind: a.kind, customer: a.customer_id ? { id: a.customer_id, name: a.customer_name ?? '' } : null,
      project_id: a.project_id, work_date: a.work_date ?? '', value: centsToEuro(a.value_cents),
      counterpart: a.counterpart ?? '', reminder_on: a.reminder_on ?? '', notes: a.notes ?? '',
    });
    setOpen(true);
  };

  const topbarActions = useMemo(() => (
    <Button size="sm" onClick={() => { setEditing(null); setForm(EMPTY); setOpen(true); }}>
      <Plus className="mr-1.5 h-4 w-4" /> Nuovo accordo
    </Button>
  ), []);
  useTopbar({
    title: 'Peperoni',
    subtitle: totals ? `${plural(totals.open, 'accordo aperto', 'accordi aperti')}${totals.open_value_cents ? ` · valore ${formatCents(totals.open_value_cents)}` : ''}` : 'Lavori che non fatturi tu',
    actions: topbarActions,
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['special-agreements'] });

  const save = useMutation({
    mutationFn: async () => {
      const value = euroToCents(form.value);
      if (Number.isNaN(value)) throw new Error('Valore non valido');
      const body = {
        title: form.title.trim(),
        kind: form.kind,
        customer_id: form.customer?.id ?? null,
        project_id: form.customer ? form.project_id : null,
        work_date: form.work_date || null,
        value_cents: value,
        counterpart: form.counterpart.trim() || null,
        reminder_on: form.reminder_on || null,
        notes: form.notes.trim() || null,
      };
      return editing
        ? apiFetch(`/api/special-agreements/${editing.id}`, { method: 'PATCH', body: JSON.stringify(body) })
        : apiFetch('/api/special-agreements', { method: 'POST', body: JSON.stringify(body) });
    },
    onSuccess: () => { toast.success(editing ? 'Accordo aggiornato' : 'Accordo aggiunto'); setOpen(false); invalidate(); },
    onError: (err: Error) => toast.error(err.message || 'Salvataggio non riuscito'),
  });

  const setStatusMutation = useMutation({
    mutationFn: ({ id, status: s }: { id: string; status: Status }) =>
      apiFetch(`/api/special-agreements/${id}`, { method: 'PATCH', body: JSON.stringify({ status: s }) }),
    onSuccess: invalidate,
    onError: (err: Error) => toast.error(err.message),
  });

  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/special-agreements/${id}`, { method: 'DELETE' }),
    onSuccess: () => { toast.success('Accordo eliminato'); invalidate(); },
    onError: (err: Error) => toast.error(err.message),
  });

  const close = async (a: Agreement) => {
    if (a.kind !== 'free' && a.kind !== 'pepperoni') {
      const ok = await confirm({ title: `Chiudere "${a.title}"?`, description: KINDS[a.kind].hint, confirmText: 'Chiudi', variant: 'default' });
      if (!ok) return;
    }
    setStatusMutation.mutate({ id: a.id, status: 'closed' });
  };

  const now = today();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-xs">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input placeholder="Cerca…" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
        </div>
        <Select value={kind} onValueChange={(v) => setKind(v as Kind | 'all')}>
          <SelectTrigger className="w-48" aria-label="Tipo di accordo"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Tutti i tipi</SelectItem>
            {KIND_ORDER.map((k) => <SelectItem key={k} value={k}>{KINDS[k].label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={status} onValueChange={(v) => setStatus(v as Status | 'all')}>
          <SelectTrigger className="w-36" aria-label="Stato"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="open">Aperti</SelectItem>
            <SelectItem value="closed">Chiusi</SelectItem>
            <SelectItem value="all">Tutti</SelectItem>
          </SelectContent>
        </Select>
        {totals && totals.due > 0 && (
          <Badge variant="warning" className="gap-1"><Bell className="h-3 w-3" /> {plural(totals.due, 'promemoria scaduto', 'promemoria scaduti')}</Badge>
        )}
      </div>

      {isLoading ? (
        <LoadingState />
      ) : rows.length === 0 ? (
        <EmptyState title="Nessun accordo" description="Lavori gratuiti, permute, lavori fatturati da altri, compensi a percentuale o rinviati." icon={ChiliPepper}>
          <Button size="sm" onClick={openNew}>Aggiungi un accordo</Button>
        </EmptyState>
      ) : (
        <ul className="divide-y rounded-lg border bg-card">
          {rows.map((a) => {
            const due = a.status === 'open' && a.reminder_on && a.reminder_on <= now;
            return (
              <li key={a.id} className={cn('flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4', a.status === 'closed' && 'opacity-60')}>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium">{a.title}</span>
                    <Badge variant={a.kind === 'pepperoni' ? 'danger' : 'outline'} className="text-[10px]">{KINDS[a.kind].label}</Badge>
                    {a.status === 'closed' && <Badge variant="neutral" className="text-[10px]">Chiuso</Badge>}
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {[a.customer_name, a.project_name, a.work_date ? formatDate(a.work_date) : null, a.counterpart].filter(Boolean).join(' · ') || '—'}
                  </p>
                </div>
                <div className="flex items-center gap-3 text-sm">
                  {a.reminder_on && a.status === 'open' && (
                    <span className={cn('flex items-center gap-1 text-xs tabular-nums', due ? 'text-status-warning-foreground' : 'text-muted-foreground')}>
                      <Bell className="h-3 w-3" /> {formatDate(a.reminder_on)}
                    </span>
                  )}
                  <span className="w-24 text-right tabular-nums">{a.value_cents != null ? formatCents(a.value_cents) : '—'}</span>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Azioni per ${a.title}`}><MoreHorizontal className="h-4 w-4" /></Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={() => openEdit(a)}><Pencil className="mr-2 h-3.5 w-3.5" /> Modifica</DropdownMenuItem>
                      {a.status === 'open' ? (
                        <DropdownMenuItem onClick={() => close(a)}><CheckCircle2 className="mr-2 h-3.5 w-3.5" /> Chiudi</DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem onClick={() => setStatusMutation.mutate({ id: a.id, status: 'open' })}><RotateCcw className="mr-2 h-3.5 w-3.5" /> Riapri</DropdownMenuItem>
                      )}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="text-destructive"
                        onClick={async () => { if (await confirm({ title: `Eliminare "${a.title}"?`, variant: 'destructive' })) remove.mutate(a.id); }}
                      >
                        <Trash2 className="mr-2 h-3.5 w-3.5" /> Elimina
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><ChiliPepper className="h-4 w-4" /> {editing ? 'Modifica accordo' : 'Nuovo accordo'}</DialogTitle>
          </DialogHeader>
          <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="pep-title" className="text-xs">Lavoro *</Label>
              <Input id="pep-title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required maxLength={200} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Tipo di accordo</Label>
              <Select value={form.kind} onValueChange={(v) => setForm({ ...form, kind: v as Kind })}>
                <SelectTrigger aria-label="Tipo di accordo"><SelectValue /></SelectTrigger>
                <SelectContent>{KIND_ORDER.map((k) => <SelectItem key={k} value={k}>{KINDS[k].label}</SelectItem>)}</SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">{KINDS[form.kind].hint}</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label className="text-xs">Cliente</Label>
                <CustomerPicker value={form.customer} onChange={(c) => setForm({ ...form, customer: c, project_id: null })} allowClear placeholder="Nessuno" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Progetto</Label>
                <ProjectSelect customerId={form.customer?.id ?? null} value={form.project_id} onChange={(p) => setForm({ ...form, project_id: p })} disabled={!form.customer} />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="pep-counterpart" className="text-xs">{KINDS[form.kind].counterpart}</Label>
              <Textarea id="pep-counterpart" rows={2} value={form.counterpart} onChange={(e) => setForm({ ...form, counterpart: e.target.value })} maxLength={2000} />
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label htmlFor="pep-date" className="text-xs">Data del lavoro</Label>
                <Input id="pep-date" type="date" value={form.work_date} onChange={(e) => setForm({ ...form, work_date: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="pep-value" className="text-xs">Valore stimato €</Label>
                <Input id="pep-value" inputMode="decimal" placeholder="0,00" value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="pep-reminder" className="text-xs">Promemoria</Label>
                <Input id="pep-reminder" type="date" value={form.reminder_on} onChange={(e) => setForm({ ...form, reminder_on: e.target.value })} />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="pep-notes" className="text-xs">Note</Label>
              <Textarea id="pep-notes" rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Annulla</Button>
              <Button type="submit" disabled={save.isPending || !form.title.trim()}>{editing ? 'Salva' : 'Aggiungi'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
