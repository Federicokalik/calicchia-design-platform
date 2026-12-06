import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  KeyRound, Loader2, Mail, MoreHorizontal, Pencil, Phone, Plus, RefreshCw, Send, ShieldOff, Star, UserMinus, Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { SectionCard } from '@/components/money/money-ui';
import { useConfirm } from '@/hooks/use-confirm';
import {
  ROLE_LABELS,
  formatDateTime,
  hasActivePortal,
  peopleApi,
  peopleKeys,
  portalState,
  sortPeople,
  type CustomerPerson,
} from '@/lib/people';
import { PersonDialog, PortalCodeDialog, type PersonDialogState, type PortalCodeView } from './people-dialogs';
import { plural } from '@/lib/format';

/** Badge dei ruoli: referente principale per primo. */
export function PersonRoleBadges({ person }: { person: Pick<CustomerPerson, 'is_primary' | 'roles'> }) {
  return (
    <>
      {person.is_primary && (
        <Badge variant="default" className="gap-1">
          <Star className="h-3 w-3" /> Referente principale
        </Badge>
      )}
      {person.roles.map((role) => (
        <Badge key={role} variant="outline">{ROLE_LABELS[role] ?? role}</Badge>
      ))}
    </>
  );
}

/**
 * Tab "Persone" della scheda cliente (fase 5): chi lavora con noi per il
 * cliente, con i ruoli, il referente principale e l'accesso al portale di
 * ciascuno. Ogni persona ha il suo codice: revocarne uno non tocca gli altri.
 */
export function CustomerPeoplePanel({ customerId, customerName }: { customerId: string; customerName: string }) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [dialog, setDialog] = useState<PersonDialogState | null>(null);
  const [codeView, setCodeView] = useState<PortalCodeView | null>(null);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: peopleKeys.customer(customerId),
    queryFn: () => peopleApi.listForCustomer(customerId),
  });
  const people = sortPeople(data?.people ?? []);
  const activeAccess = people.filter(hasActivePortal).length;

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: peopleKeys.customer(customerId) });
    queryClient.invalidateQueries({ queryKey: peopleKeys.overview(customerId) });
    // Referente e destinatari delle fatture tornano anche sul cliente (contact_name, email, billing_emails).
    queryClient.invalidateQueries({ queryKey: ['customer', customerId] });
    queryClient.invalidateQueries({ queryKey: ['customers'] });
  };

  const makePrimary = useMutation({
    mutationFn: (person: CustomerPerson) => peopleApi.update(customerId, person.id, { is_primary: true }),
    onSuccess: (_res, person) => {
      refresh();
      toast.success(`${person.full_name} è il referente principale`);
    },
    onError: (err: Error) => toast.error(err.message || 'Referente non cambiato'),
  });

  const remove = useMutation({
    mutationFn: (person: CustomerPerson) => peopleApi.remove(customerId, person.id),
    onSuccess: (_res, person) => {
      refresh();
      toast.success(`${person.full_name} non è più tra le persone del cliente`);
    },
    onError: (err: Error) => toast.error(err.message || 'Persona non tolta'),
  });

  const generateCode = useMutation({
    mutationFn: (person: CustomerPerson) => peopleApi.portalCode(customerId, person.id),
    onSuccess: (res, person) => {
      refresh();
      setCodeView({ personName: person.full_name, code: res.portal_access_code, link: res.link });
    },
    onError: (err: Error) => toast.error(err.message || 'Codice non generato'),
  });

  const sendAccess = useMutation({
    mutationFn: (person: CustomerPerson) => peopleApi.sendPortalAccess(customerId, person.id),
    onSuccess: (res, person) => {
      refresh();
      toast.success(`Accesso inviato ${res.channel === 'whatsapp' ? 'su WhatsApp' : 'via email'} a ${person.full_name}`);
      setCodeView({ personName: person.full_name, code: res.portal_access_code, link: res.link, sent: { channel: res.channel, to: res.to } });
    },
    onError: (err: Error) => toast.error(err.message || 'Accesso non inviato'),
  });

  const revoke = useMutation({
    mutationFn: (person: CustomerPerson) => peopleApi.revokePortal(customerId, person.id),
    onSuccess: (_res, person) => {
      refresh();
      toast.success(`Accesso di ${person.full_name} revocato`);
    },
    onError: (err: Error) => toast.error(err.message || 'Revoca non riuscita'),
  });

  const revokeAll = useMutation({
    mutationFn: () => peopleApi.revokeAllSessions(customerId),
    onSuccess: () => toast.success('Sessioni del portale chiuse per tutte le persone'),
    onError: (err: Error) => toast.error(err.message || 'Sessioni non chiuse'),
  });

  const askGenerate = async (person: CustomerPerson) => {
    const replacing = !!person.portal?.has_code && !person.portal.revoked;
    if (replacing && !(await confirm({
      title: `Nuovo codice per ${person.full_name}?`,
      description: 'Il codice attuale smette di funzionare e le sue sessioni aperte si chiudono. Le altre persone del cliente non sono toccate.',
      confirmText: 'Genera nuovo codice',
      variant: 'default',
    }))) return;
    generateCode.mutate(person);
  };

  const askSend = async (person: CustomerPerson) => {
    const where = person.email ? `via email a ${person.email}` : `su WhatsApp al ${person.phone}`;
    const replacing = !!person.portal?.has_code && !person.portal.revoked;
    if (!(await confirm({
      title: `Inviare l'accesso a ${person.full_name}?`,
      description: `Riceve ${where} il link al portale e un codice nuovo.${replacing ? ' Il codice attuale smette di funzionare.' : ''}`,
      confirmText: 'Invia',
      variant: 'default',
    }))) return;
    sendAccess.mutate(person);
  };

  const askRevoke = async (person: CustomerPerson) => {
    if (!(await confirm({
      title: `Revocare l'accesso di ${person.full_name}?`,
      description: 'Non potrà più entrare nel portale finché non le dai un nuovo codice. Le altre persone del cliente continuano a entrare.',
      confirmText: 'Revoca accesso',
    }))) return;
    revoke.mutate(person);
  };

  const askRemove = async (person: CustomerPerson) => {
    if (!(await confirm({
      title: `Togliere ${person.full_name} da ${customerName}?`,
      description: 'Perde i ruoli e l\'accesso al portale di questo cliente. Resta in rubrica con le sue trattative e conversazioni.',
      confirmText: 'Togli dal cliente',
    }))) return;
    remove.mutate(person);
  };

  const askRevokeAll = async () => {
    if (!(await confirm({
      title: 'Chiudere tutte le sessioni del portale?',
      description: 'Tutte le persone del cliente escono dal portale e devono rientrare (codice o link via email). I codici non cambiano. L\'operazione resta nel registro.',
      confirmText: 'Chiudi le sessioni',
    }))) return;
    revokeAll.mutate();
  };

  const busy = (person: CustomerPerson) =>
    [makePrimary, remove, generateCode, sendAccess, revoke].some((m) => m.isPending && m.variables?.id === person.id);

  if (isLoading) return <LoadingState />;
  if (isError) {
    return <EmptyState title="Persone non caricate" description={(error as Error)?.message || 'Riprova tra poco.'} icon={Users} />;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-[65ch] space-y-1 text-sm text-muted-foreground">
          <p>
            Chi lavora con te per {customerName}. Le fatture, i rinnovi e i solleciti vanno a chi ha il ruolo{' '}
            <span className="font-medium text-foreground">{ROLE_LABELS.billing}</span>.
          </p>
          <p>Ogni persona ha il suo accesso al portale: revocarne uno non tocca gli altri.</p>
        </div>
        <Button size="sm" onClick={() => setDialog({ mode: 'add' })}>
          <Plus /> Aggiungi persona
        </Button>
      </div>

      {people.length === 0 ? (
        <EmptyState
          title="Nessuna persona"
          description="Aggiungi il referente del cliente: diventa il contatto principale e può ricevere l'accesso al portale."
          icon={Users}
        >
          <Button size="sm" variant="outline" onClick={() => setDialog({ mode: 'add' })}>
            <Plus /> Aggiungi persona
          </Button>
        </EmptyState>
      ) : (
        <SectionCard
          icon={Users}
          title={`${plural(people.length, 'persona', 'persone')}`}
          actions={
            <span className="text-xs text-muted-foreground">
              {activeAccess === 0 ? 'Nessuno entra nel portale' : `${activeAccess} con accesso al portale`}
            </span>
          }
        >
          <ul className="divide-y">
            {people.map((person) => {
              const state = portalState(person);
              const active = hasActivePortal(person);
              const canSend = !!(person.email || person.phone);
              return (
                <li key={person.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="mr-1 font-medium">{person.full_name}</span>
                      <PersonRoleBadges person={person} />
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      {person.email ? (
                        <a href={`mailto:${person.email}`} className="inline-flex items-center gap-1 hover:text-foreground">
                          <Mail className="h-3 w-3" /> {person.email}
                        </a>
                      ) : (
                        <span className="inline-flex items-center gap-1"><Mail className="h-3 w-3" /> Nessuna email</span>
                      )}
                      {person.phone && (
                        <a href={`tel:${person.phone}`} className="inline-flex items-center gap-1 hover:text-foreground">
                          <Phone className="h-3 w-3" /> {person.phone}
                        </a>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5" title={state.hint}>
                        <KeyRound className="h-3 w-3" /> <Badge variant={state.variant}>{state.label}</Badge>
                      </span>
                      {person.portal && (
                        <span>
                          {person.portal.last_login_at ? `Ultimo accesso ${formatDateTime(person.portal.last_login_at)}` : 'Nessun accesso finora'}
                        </span>
                      )}
                      {person.portal?.rotated_at && person.portal.has_code && (
                        <span>Codice del {formatDateTime(person.portal.rotated_at)}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {busy(person) && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="In corso" />}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!canSend || busy(person)}
                      title={canSend ? undefined : 'Serve un\'email o un telefono'}
                      onClick={() => askSend(person)}
                    >
                      <Send /> Invia accesso
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="h-9 w-9" aria-label={`Altre azioni per ${person.full_name}`}>
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setDialog({ mode: 'edit', person })}>
                          <Pencil /> Modifica
                        </DropdownMenuItem>
                        {!person.is_primary && (
                          <DropdownMenuItem onSelect={() => makePrimary.mutate(person)}>
                            <Star /> Rendi referente principale
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={() => askGenerate(person)}>
                          {active && person.portal?.has_code ? <RefreshCw /> : <KeyRound />}
                          {active && person.portal?.has_code ? 'Genera un nuovo codice' : 'Genera codice'}
                        </DropdownMenuItem>
                        {active && (
                          <DropdownMenuItem className="text-status-danger-foreground" onSelect={() => askRevoke(person)}>
                            <ShieldOff /> Revoca accesso al portale
                          </DropdownMenuItem>
                        )}
                        {!person.is_primary && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem className="text-status-danger-foreground" onSelect={() => askRemove(person)}>
                              <UserMinus /> Togli dal cliente
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </li>
              );
            })}
          </ul>
        </SectionCard>
      )}

      {people.length > 0 && (
        <div className="flex flex-col gap-2 rounded-sm border bg-muted/20 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
          <p className="text-muted-foreground">
            Sospetti che un accesso sia finito nelle mani sbagliate? Chiudi le sessioni di tutti: i codici restano validi.
          </p>
          <Button size="sm" variant="outline" className="shrink-0" onClick={askRevokeAll} disabled={revokeAll.isPending}>
            {revokeAll.isPending ? <Loader2 className="animate-spin" /> : <ShieldOff />} Chiudi tutte le sessioni
          </Button>
        </div>
      )}

      {dialog && (
        <PersonDialog
          key={dialog.mode === 'edit' ? dialog.person.id : 'add'}
          customerId={customerId}
          state={dialog}
          hasPeople={people.length > 0}
          onClose={() => setDialog(null)}
          onSaved={(person, typedName) => {
            refresh();
            setDialog(null);
            if (dialog.mode === 'add' && typedName && person.full_name !== typedName) {
              toast.success(`Trovata in rubrica: ${person.full_name} è ora tra le persone del cliente`);
            } else {
              toast.success(dialog.mode === 'add' ? `Persona aggiunta: ${person.full_name}` : 'Persona aggiornata');
            }
          }}
        />
      )}

      {codeView && <PortalCodeDialog view={codeView} onClose={() => setCodeView(null)} />}
    </div>
  );
}
