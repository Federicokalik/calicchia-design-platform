import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookUser, Building2, Handshake, Loader2, Mail, MessageCircle, Pencil, Phone, Search, Star,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { SectionCard } from '@/components/money/money-ui';
import { useTopbar } from '@/hooks/use-topbar';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { cn } from '@/lib/utils';
import {
  ROLE_LABELS,
  formatDate,
  formatDateTime,
  formatEuro,
  peopleApi,
  peopleKeys,
  type Person,
  type PersonOverview,
} from '@/lib/people';
import { LEAD_STATUS_CONFIG, getLeadSourceConfig } from '@/types/lead';

const MIN_QUERY = 2;

/**
 * Rubrica (fase 5): ogni persona una volta sola, che sia cliente, contatto
 * di un cliente, chi ha scritto dal sito o su WhatsApp. Si cerca per nome,
 * email o telefono; la scheda (?id=) mostra clienti, trattative,
 * conversazioni e posta della persona.
 */
export default function PersonePage() {
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState(params.get('q') ?? '');
  const term = useDebouncedValue(query.trim(), 300);
  const selectedId = params.get('id');

  useTopbar({ title: 'Rubrica', subtitle: 'Ogni persona una volta sola: clienti, trattative, conversazioni' });

  const enabled = term.length >= MIN_QUERY;
  const { data, isFetching } = useQuery({
    queryKey: peopleKeys.search(term),
    queryFn: () => peopleApi.search(term),
    enabled,
    placeholderData: (prev) => prev,
  });
  const results = enabled ? data?.people ?? [] : [];

  const update = (fn: (next: URLSearchParams) => void) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      fn(next);
      return next;
    }, { replace: true });

  return (
    <div className="space-y-4">
      <div className="max-w-xl space-y-1">
        <Label htmlFor="people-search" className="text-xs text-muted-foreground">Cerca</Label>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            id="people-search"
            className="h-10 pl-8"
            placeholder="Nome, email o telefono"
            value={query}
            autoFocus
            onChange={(e) => {
              setQuery(e.target.value);
              update((next) => (e.target.value.trim() ? next.set('q', e.target.value.trim()) : next.delete('q')));
            }}
          />
          {isFetching && <Loader2 className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-muted-foreground" />}
        </div>
      </div>

      {!enabled ? (
        <EmptyState
          title="Cerca una persona"
          description="Scrivi almeno due lettere del nome, un pezzo dell'email o il numero di telefono."
          icon={BookUser}
        />
      ) : results.length === 0 && !isFetching ? (
        <EmptyState title="Nessuna persona trovata" description={`Niente per “${term}”. Prova con l'email o il telefono.`} icon={BookUser} />
      ) : (
        <ul className="divide-y rounded-md border bg-card">
          {results.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => update((next) => next.set('id', p.id))}
                className={cn(
                  'flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors hover:bg-accent/40 sm:flex-row sm:items-center sm:gap-4',
                  selectedId === p.id && 'bg-accent/40',
                )}
              >
                <span className="min-w-0 flex-1 truncate font-medium">{p.full_name}</span>
                <span className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  {p.email && <span className="inline-flex items-center gap-1"><Mail className="h-3 w-3" /> {p.email}</span>}
                  {p.phone && <span className="inline-flex items-center gap-1"><Phone className="h-3 w-3" /> {p.phone}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {selectedId && (
        <PersonSheet key={selectedId} personId={selectedId} onClose={() => update((next) => next.delete('id'))} />
      )}
    </div>
  );
}

function PersonSheet({ personId, onClose }: { personId: string; onClose: () => void }) {
  const [editing, setEditing] = useState(false);
  const { data, isLoading, isError, error } = useQuery({
    queryKey: peopleKeys.person(personId),
    queryFn: () => peopleApi.get(personId),
  });

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="flex w-full flex-col gap-5 overflow-y-auto sm:max-w-2xl">
        {isLoading ? (
          <>
            <SheetHeader><SheetTitle>Persona</SheetTitle></SheetHeader>
            <LoadingState />
          </>
        ) : isError || !data ? (
          <>
            <SheetHeader><SheetTitle>Persona non trovata</SheetTitle></SheetHeader>
            <p className="text-sm text-muted-foreground">{(error as Error)?.message || 'Riprova tra poco.'}</p>
          </>
        ) : (
          <>
            <SheetHeader className="space-y-1 text-left">
              <SheetTitle className="pr-8">{data.person.full_name}</SheetTitle>
              <SheetDescription asChild>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  {data.person.email ? (
                    <a href={`mailto:${data.person.email}`} className="inline-flex items-center gap-1 hover:text-foreground"><Mail className="h-3.5 w-3.5" /> {data.person.email}</a>
                  ) : <span className="inline-flex items-center gap-1"><Mail className="h-3.5 w-3.5" /> Nessuna email</span>}
                  {data.person.phone && (
                    <a href={`tel:${data.person.phone}`} className="inline-flex items-center gap-1 hover:text-foreground"><Phone className="h-3.5 w-3.5" /> {data.person.phone}</a>
                  )}
                </div>
              </SheetDescription>
            </SheetHeader>

            {editing ? (
              <PersonEditForm person={data.person} onDone={() => setEditing(false)} />
            ) : (
              <div className="flex flex-wrap items-start justify-between gap-3">
                <p className="max-w-[60ch] whitespace-pre-wrap text-sm text-muted-foreground">
                  {data.person.notes || 'Nessuna nota sulla persona.'}
                </p>
                <Button size="sm" variant="outline" onClick={() => setEditing(true)} disabled={!!data.person.anonymized_at}>
                  <Pencil /> Modifica
                </Button>
              </div>
            )}

            <PersonLinks data={data} />
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function PersonEditForm({ person, onDone }: { person: Person; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [fullName, setFullName] = useState(person.full_name);
  const [email, setEmail] = useState(person.email ?? '');
  const [phone, setPhone] = useState(person.phone ?? '');
  const [notes, setNotes] = useState(person.notes ?? '');

  const save = useMutation({
    mutationFn: () => {
      const patch: { full_name?: string; email?: string | null; phone?: string | null; notes?: string | null } = {};
      if (fullName.trim() !== person.full_name) patch.full_name = fullName.trim();
      if (email.trim() !== (person.email ?? '')) patch.email = email.trim() || null;
      if (phone.trim() !== (person.phone ?? '')) patch.phone = phone.trim() || null;
      if (notes !== (person.notes ?? '')) patch.notes = notes.trim() ? notes : null;
      return peopleApi.patch(person.id, patch);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['people'] });
      // Referente e destinatari delle fatture dei suoi clienti si aggiornano con lei.
      queryClient.invalidateQueries({ queryKey: ['customer-people'] });
      queryClient.invalidateQueries({ queryKey: ['customer-overview'] });
      queryClient.invalidateQueries({ queryKey: ['customer'] });
      toast.success('Persona aggiornata');
      onDone();
    },
    onError: (err: Error) => toast.error(err.message || 'Persona non salvata'),
  });

  return (
    <form
      className="space-y-3 rounded-md border p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (fullName.trim() && !save.isPending) save.mutate();
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="pe-name">Nome e cognome</Label>
        <Input id="pe-name" value={fullName} maxLength={200} onChange={(e) => setFullName(e.target.value)} />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="pe-email">Email</Label>
          <Input id="pe-email" type="email" value={email} maxLength={320} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pe-phone">Telefono</Label>
          <Input id="pe-phone" type="tel" value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pe-notes">Note</Label>
        <Textarea id="pe-notes" rows={3} value={notes} maxLength={5000} onChange={(e) => setNotes(e.target.value)} />
      </div>
      <p className="text-xs text-muted-foreground">Valgono ovunque compaia la persona, anche come referente dei suoi clienti.</p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onDone}>Annulla</Button>
        <Button type="submit" size="sm" disabled={!fullName.trim() || save.isPending}>
          {save.isPending && <Loader2 className="animate-spin" />} Salva
        </Button>
      </div>
    </form>
  );
}

function Row({ to, children, trailing }: { to: string; children: React.ReactNode; trailing?: React.ReactNode }) {
  return (
    <li>
      <Link to={to} className="flex items-start gap-3 px-4 py-2.5 transition-colors hover:bg-accent/40">
        <div className="min-w-0 flex-1 space-y-0.5">{children}</div>
        {trailing && <div className="flex shrink-0 flex-col items-end gap-1">{trailing}</div>}
      </Link>
    </li>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="px-4 py-3 text-sm text-muted-foreground">{children}</p>;
}

function PersonLinks({ data }: { data: PersonOverview }) {
  return (
    <div className="space-y-3">
      <SectionCard icon={Building2} title={`Clienti (${data.customers.length})`}>
        {data.customers.length === 0 ? <Empty>Non è tra le persone di nessun cliente.</Empty> : (
          <ul className="divide-y">
            {data.customers.map((c) => (
              <Row key={c.id} to={`/clienti/${c.id}?tab=persone`}>
                <p className="truncate text-sm font-medium">{c.name || 'Cliente senza nome'}</p>
                <div className="flex flex-wrap gap-1">
                  {c.is_primary && <Badge variant="default" className="gap-1"><Star className="h-3 w-3" /> Referente principale</Badge>}
                  {(c.roles ?? []).map((r) => <Badge key={r} variant="outline">{ROLE_LABELS[r] ?? r}</Badge>)}
                </div>
              </Row>
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard icon={Handshake} title={`Trattative (${data.leads.length})`}>
        {data.leads.length === 0 ? <Empty>Nessuna trattativa.</Empty> : (
          <ul className="divide-y">
            {data.leads.map((l) => {
              const cfg = LEAD_STATUS_CONFIG[l.status];
              return (
                <Row
                  key={l.id}
                  to={`/pipeline?lead=${l.id}`}
                  trailing={l.estimated_value != null && Number(l.estimated_value) > 0
                    ? <span className="text-sm font-medium tabular-nums">{formatEuro(l.estimated_value)}</span>
                    : undefined}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-medium">{l.name}</span>
                    {cfg && <Badge variant="outline" className={cn('border-transparent', cfg.bgColor, cfg.color)}>{cfg.label}</Badge>}
                    {l.customer_id && <Badge variant="info" title="Trattativa collegata a un cliente">Cliente</Badge>}
                  </div>
                  <p className="text-xs text-muted-foreground">{getLeadSourceConfig(l.source).label} · aperta il {formatDate(l.created_at)}</p>
                </Row>
              );
            })}
          </ul>
        )}
      </SectionCard>

      <SectionCard icon={MessageCircle} title={`WhatsApp (${data.conversations.length})`}>
        {data.conversations.length === 0 ? <Empty>Nessuna conversazione.</Empty> : (
          <ul className="divide-y">
            {data.conversations.map((c) => (
              <Row
                key={c.id}
                to={`/whatsapp/${c.id}`}
                trailing={Number(c.unread_count) > 0 ? <Badge variant="warning">{c.unread_count} da leggere</Badge> : undefined}
              >
                <p className="text-sm font-medium tabular-nums">{c.phone}</p>
                {c.last_message_preview && <p className="line-clamp-1 text-xs text-muted-foreground">{c.last_message_preview}</p>}
                <p className="text-xs text-muted-foreground">{formatDateTime(c.last_message_at)}</p>
              </Row>
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard icon={Mail} title={`Email (${data.emails.length})`}>
        {data.emails.length === 0 ? <Empty>{data.person.email ? 'Nessuna email con questo indirizzo.' : 'La persona non ha un\'email.'}</Empty> : (
          <ul className="divide-y">
            {data.emails.map((m) => (
              <Row key={m.id} to={`/posta?msg=${m.id}`}>
                <p className="truncate text-sm font-medium">{m.subject || '(senza oggetto)'}</p>
                <p className="text-xs text-muted-foreground">{m.from_name || m.from_addr} · {formatDateTime(m.received_at)}</p>
              </Row>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}
