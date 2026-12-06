import { useState, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Users, Search, Upload, Plus, Mail, Phone, Building2, Trash2, Tag, FileWarning,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useTopbar } from '@/hooks/use-topbar';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { apiFetch } from '@/lib/api';
import { ImportDialog } from '@/components/email-marketing/import-dialog';
import { formatDate } from '@/lib/format';

type ConsentBasis = 'double_optin' | 'customer_soft_optin' | 'none';

interface MktContact {
  id: string;
  email: string | null;
  phone: string | null;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  audience_type: 'warm' | 'cold';
  email_consent: string;
  consent_basis: ConsentBasis;
  /** null = riceve email marketing (stessa regola delle campagne). */
  email_block_reason: string | null;
  consent_source: string | null;
  optin_confirmed_at: string | null;
  consent_revoked_at: string | null;
  consent_revoked_via: string | null;
  wa_consent: string;
  tags: string[];
  created_at: string;
}

interface AudiencePayload {
  contacts: MktContact[];
  total: number;
  stats: {
    total: number; warm: number; cold: number; confirmed: number; unsubscribed: number; wa_opted_in: number;
    double_optin: number; customer_soft_optin: number; sendable: number;
  };
}

interface ListOption { id: string; name: string; system_key: string | null }

interface ConsentReport {
  by_kind: { kind: string; n: number }[];
  rows: { id: number; kind: string; email: string | null; detail: Record<string, unknown>; created_at: string }[];
}

/** Base giuridica dell'email marketing (migrazione 186: calcolata, mai scelta a mano). */
const BASIS_BADGE: Record<ConsentBasis, { label: string; variant: 'default' | 'secondary' | 'outline' }> = {
  double_optin: { label: 'Double opt-in', variant: 'default' },
  customer_soft_optin: { label: 'Cliente (soft opt-in)', variant: 'secondary' },
  none: { label: 'Nessuna base', variant: 'outline' },
};

/** Perché il contatto non riceve email marketing (mkt_email_block_reason). */
const BLOCK_REASON: Record<string, string> = {
  no_email: 'senza email',
  archived: 'archiviato',
  bounced: 'email rimbalzata',
  complained: 'segnalata come spam',
  revoked: 'disiscritto',
  suppressed: 'in soppressione (eliminato o disiscritto)',
  opposed: 'email marketing disattivato nelle preferenze',
  confirmed_without_proof: 'confermato senza prova (importato): serve il double opt-in',
  awaiting_confirmation: 'in attesa della conferma dal link',
  no_consent: 'nessun consenso: lead o contatto importato, finché non conferma',
};

const REVOKE_VIA: Record<string, string> = {
  link: 'link nelle email',
  newsletter: 'link della newsletter',
  sequenza: 'email di una sequenza',
  palette: 'email della palette',
  preferenze: 'preferenze',
  portale: 'area clienti',
  admin: 'admin',
};

const REPORT_KIND: Record<string, string> = {
  iscritto_confermato_contatto_disiscritto: 'Iscritto confermato, contatto già disiscritto (resta disiscritto)',
  iscritto_disiscritto_contatto_confermato: 'Iscritto disiscritto, contatto confermato (revoca applicata)',
  confermato_senza_prova: 'Confermato senza prova (importato): non inviabile',
  soppresso_manualmente: 'Eliminato a mano dall’Audience: non copiato',
  non_piu_inviabile: 'Inviabile prima, non con la regola stretta',
};

const fmtDate = (iso: string | null) => (iso ? formatDate(iso) : '');

function blockText(ct: MktContact): string {
  const reason = ct.email_block_reason ? (BLOCK_REASON[ct.email_block_reason] ?? ct.email_block_reason) : '';
  if (ct.email_block_reason === 'revoked' && ct.consent_revoked_at) {
    const via = ct.consent_revoked_via ? ` da ${REVOKE_VIA[ct.consent_revoked_via] ?? ct.consent_revoked_via}` : '';
    return `${reason} il ${fmtDate(ct.consent_revoked_at)}${via}`;
  }
  return reason;
}

export default function AudiencePage() {
  const queryClient = useQueryClient();
  const [q, setQ] = useState('');
  const [listFilter, setListFilter] = useState('all');
  const [sendableFilter, setSendableFilter] = useState('all');
  const [basisFilter, setBasisFilter] = useState('all');
  const [audienceFilter, setAudienceFilter] = useState('all');
  const [importOpen, setImportOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [deleteFor, setDeleteFor] = useState<MktContact | null>(null);

  const params = new URLSearchParams({ limit: '500' });
  if (q.trim()) params.set('q', q.trim());
  if (listFilter !== 'all') params.set('list_id', listFilter);
  if (sendableFilter !== 'all') params.set('sendable', sendableFilter);
  if (basisFilter !== 'all') params.set('consent_basis', basisFilter);
  if (audienceFilter !== 'all') params.set('audience_type', audienceFilter);

  const { data, isLoading } = useQuery<AudiencePayload>({
    queryKey: ['mkt-contacts', q, listFilter, sendableFilter, basisFilter, audienceFilter],
    queryFn: () => apiFetch(`/api/email-marketing/contacts?${params.toString()}`),
  });
  const { data: listsData } = useQuery<{ lists: ListOption[] }>({
    queryKey: ['mkt-lists'],
    queryFn: () => apiFetch('/api/email-marketing/lists'),
  });
  // La Newsletter in cima: è il filtro più usato.
  const lists = useMemo(
    () => [...(listsData?.lists ?? [])].sort((a, b) => Number(!!b.system_key) - Number(!!a.system_key)),
    [listsData],
  );
  const contacts = data?.contacts ?? [];
  const stats = data?.stats;

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/email-marketing/contacts/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['mkt-contacts'] });
      toast.success('Contatto eliminato');
      setDeleteFor(null);
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Eliminazione fallita'),
  });

  const topbarActions = useMemo(() => (
    <div className="flex gap-2">
      <Button size="sm" variant="ghost" onClick={() => setReportOpen(true)} className="gap-1.5">
        <FileWarning className="h-4 w-4" /> Report consenso
      </Button>
      <Button size="sm" variant="outline" onClick={() => setImportOpen(true)} className="gap-1.5">
        <Upload className="h-4 w-4" /> Importa CSV
      </Button>
      <Button size="sm" onClick={() => setCreateOpen(true)} className="gap-1.5">
        <Plus className="h-4 w-4" /> Nuovo contatto
      </Button>
    </div>
  ), []);

  useTopbar({
    title: 'Contatti',
    subtitle: stats
      ? `${stats.total} totali · ${stats.sendable} ricevono email · ${stats.double_optin} double opt-in · ${stats.customer_soft_optin} clienti · ${stats.wa_opted_in} opt-in WhatsApp`
      : 'Audience marketing',
    actions: topbarActions,
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca email, nome, azienda…" className="pl-8" />
        </div>
        <Select value={listFilter} onValueChange={setListFilter}>
          <SelectTrigger className="w-[190px]" aria-label="Lista"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Tutte le liste</SelectItem>
            {lists.map((l) => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={sendableFilter} onValueChange={setSendableFilter}>
          <SelectTrigger className="w-[190px]" aria-label="Invio"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Inviabili e non</SelectItem>
            <SelectItem value="true">Ricevono email</SelectItem>
            <SelectItem value="false">Non ricevono email</SelectItem>
          </SelectContent>
        </Select>
        <Select value={basisFilter} onValueChange={setBasisFilter}>
          <SelectTrigger className="w-[190px]" aria-label="Base del consenso"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Ogni base</SelectItem>
            <SelectItem value="double_optin">Double opt-in</SelectItem>
            <SelectItem value="customer_soft_optin">Cliente (soft opt-in)</SelectItem>
            <SelectItem value="none">Nessuna base</SelectItem>
          </SelectContent>
        </Select>
        <Select value={audienceFilter} onValueChange={setAudienceFilter}>
          <SelectTrigger className="w-[150px]" aria-label="Tipo"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Tutti i tipi</SelectItem>
            <SelectItem value="warm">Caldi</SelectItem>
            <SelectItem value="cold">Freddi</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {isLoading ? (
        <LoadingState />
      ) : contacts.length === 0 ? (
        <EmptyState
          title="Nessun contatto"
          description="Importa una lista CSV o aggiungi un contatto. Ricevono email solo i double opt-in con prova e i clienti che hanno comprato."
          icon={Users}
        />
      ) : (
        <div className="rounded-lg border bg-card divide-y">
          {contacts.map((ct) => {
            const basis = BASIS_BADGE[ct.consent_basis] ?? BASIS_BADGE.none;
            const name = [ct.first_name, ct.last_name].filter(Boolean).join(' ');
            return (
              <div key={ct.id} className="p-3 flex items-center justify-between gap-4 hover:bg-muted/40">
                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    {ct.email ? <Mail className="h-3.5 w-3.5 text-muted-foreground shrink-0" /> : <Phone className="h-3.5 w-3.5 text-muted-foreground shrink-0" />}
                    <span className="text-sm font-medium truncate">{ct.email ?? ct.phone}</span>
                    {name && <span className="text-sm text-muted-foreground truncate">— {name}</span>}
                    <Badge variant={ct.audience_type === 'cold' ? 'outline' : 'secondary'} className="text-[10px]">
                      {ct.audience_type === 'cold' ? 'Freddo' : 'Caldo'}
                    </Badge>
                    <Badge variant={basis.variant} className="text-[10px]">{basis.label}</Badge>
                    {ct.wa_consent === 'opted_in' && <Badge variant="default" className="text-[10px] bg-emerald-600">WA</Badge>}
                  </div>
                  <div className="flex items-center gap-3 text-xs text-muted-foreground flex-wrap">
                    {ct.email_block_reason ? (
                      <span className="text-amber-700 dark:text-amber-400">Non riceve email: {blockText(ct)}</span>
                    ) : (
                      <span className="text-emerald-700 dark:text-emerald-400">
                        Riceve email{ct.consent_basis === 'double_optin' && ct.optin_confirmed_at ? ` · confermato il ${fmtDate(ct.optin_confirmed_at)}` : ''}
                      </span>
                    )}
                    {ct.consent_source && <span>fonte: {ct.consent_source}</span>}
                    {ct.company && <span className="flex items-center gap-1"><Building2 className="h-3 w-3" />{ct.company}</span>}
                    {ct.tags?.length > 0 && (
                      <span className="flex items-center gap-1"><Tag className="h-3 w-3" />{ct.tags.slice(0, 4).join(', ')}</span>
                    )}
                  </div>
                </div>
                <Button size="icon" variant="ghost" onClick={() => setDeleteFor(ct)} aria-label="Elimina" className="h-8 w-8">
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            );
          })}
        </div>
      )}

      <ImportDialog open={importOpen} onOpenChange={setImportOpen} />
      <CreateContactDialog open={createOpen} onOpenChange={setCreateOpen} />
      <ConsentReportDialog open={reportOpen} onOpenChange={setReportOpen} />

      {deleteFor && (
        <AlertDialog open onOpenChange={(o) => !o && setDeleteFor(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Eliminare {deleteFor.email ?? deleteFor.phone}?</AlertDialogTitle>
              <AlertDialogDescription>
                Il contatto esce dall'audience e non riceverà più email marketing: l'indirizzo resta in
                soppressione, le sequenze in corso si fermano e la sincronizzazione notturna non lo reinserisce.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Annulla</AlertDialogCancel>
              <AlertDialogAction
                onClick={(e) => { e.preventDefault(); deleteMutation.mutate(deleteFor.id); }}
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              >
                Elimina
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}

function ConsentReportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { data, isLoading } = useQuery<ConsentReport>({
    queryKey: ['mkt-consent-report'],
    queryFn: () => apiFetch('/api/email-marketing/consent-report'),
    enabled: open,
  });
  const rows = data?.rows ?? [];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Report del consenso</DialogTitle>
          <DialogDescription>
            Passaggio della newsletter nell'audience e regola stretta: ricevono email solo i double opt-in con prova
            e i clienti che hanno comprato.
          </DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <LoadingState />
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nessun conflitto registrato.</p>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {(data?.by_kind ?? []).map((k) => (
                <Badge key={k.kind} variant="outline" className="text-[11px]">{REPORT_KIND[k.kind] ?? k.kind}: {k.n}</Badge>
              ))}
            </div>
            <div className="rounded-lg border divide-y text-sm">
              {rows.map((r) => (
                <div key={r.id} className="p-2.5 space-y-0.5">
                  <div className="font-medium truncate">{r.email ?? '—'}</div>
                  <div className="text-xs text-muted-foreground">
                    {REPORT_KIND[r.kind] ?? r.kind}
                    {typeof r.detail.motivo === 'string' && ` · ${BLOCK_REASON[r.detail.motivo] ?? r.detail.motivo}`}
                    {typeof r.detail.esito === 'string' && ` · ${r.detail.esito}`}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function CreateContactDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ email: '', phone: '', first_name: '', last_name: '', company: '' });

  const mutation = useMutation({
    mutationFn: () => apiFetch('/api/email-marketing/contacts', {
      method: 'POST',
      body: JSON.stringify({
        email: form.email || undefined,
        phone: form.phone || undefined,
        first_name: form.first_name || undefined,
        last_name: form.last_name || undefined,
        company: form.company || undefined,
        audience_type: 'warm',
        consent_source: 'manual',
      }),
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['mkt-contacts'] });
      toast.success('Contatto creato');
      setForm({ email: '', phone: '', first_name: '', last_name: '', company: '' });
      onOpenChange(false);
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Creazione fallita'),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Nuovo contatto</DialogTitle>
          <DialogDescription>
            Un contatto aggiunto a mano non riceve campagne: lo diventa quando conferma l'iscrizione (double opt-in)
            o se è un cliente con un acquisto.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs">Email</Label>
              <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="mario@azienda.it" />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Telefono</Label>
              <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="+39…" />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Nome</Label>
              <Input value={form.first_name} onChange={(e) => setForm({ ...form, first_name: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Cognome</Label>
              <Input value={form.last_name} onChange={(e) => setForm({ ...form, last_name: e.target.value })} />
            </div>
            <div className="space-y-1.5 col-span-2">
              <Label className="text-xs">Azienda</Label>
              <Input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Annulla</Button>
          <Button onClick={() => mutation.mutate()} disabled={mutation.isPending || (!form.email && !form.phone)}>
            Crea
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
