import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Check, Copy, ExternalLink, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Notice } from '@/components/fatture/fatture-ui';
import {
  PERSON_ROLES,
  ROLE_HINTS,
  ROLE_LABELS,
  peopleApi,
  type CustomerPerson,
  type PersonInput,
  type PersonRole,
} from '@/lib/people';

// ─── Aggiungi / modifica persona ───────────────────────────────

export type PersonDialogState = { mode: 'add' } | { mode: 'edit'; person: CustomerPerson };

/**
 * Persona del cliente: nome, contatti, ruoli e referente principale.
 * Aggiungendo un'email già in rubrica l'API collega quella persona invece
 * di crearne un'altra; modificando, un'email di un'altra persona è un
 * conflitto (409) che mostriamo così com'è.
 */
export function PersonDialog({
  customerId,
  state,
  hasPeople,
  onClose,
  onSaved,
}: {
  customerId: string;
  state: PersonDialogState;
  /** false: il cliente non ha ancora persone, la prima diventa il referente. */
  hasPeople: boolean;
  onClose: () => void;
  onSaved: (person: CustomerPerson, typedName: string) => void;
}) {
  const editing = state.mode === 'edit' ? state.person : null;
  const [fullName, setFullName] = useState(editing?.full_name ?? '');
  const [email, setEmail] = useState(editing?.email ?? '');
  const [phone, setPhone] = useState(editing?.phone ?? '');
  const [roles, setRoles] = useState<PersonRole[]>(editing?.roles ?? ['project']);
  const [primary, setPrimary] = useState(editing?.is_primary ?? !hasPeople);

  const trimmedEmail = email.trim();
  const billingWithoutEmail = roles.includes('billing') && !trimmedEmail;
  const noContact = !fullName.trim() && !trimmedEmail && !phone.trim();
  // Senza ruoli resta solo il referente principale già esistente (l'API lo consente solo lì).
  const noRoles = roles.length === 0 && !(editing && primary);
  const valid = !noContact && !billingWithoutEmail && !noRoles && (!editing || fullName.trim().length > 0);

  const mutation = useMutation({
    mutationFn: async () => {
      if (!editing) {
        const input: PersonInput = {
          full_name: fullName.trim() || undefined,
          email: trimmedEmail || null,
          phone: phone.trim() || null,
          roles,
          is_primary: primary || undefined,
        };
        return (await peopleApi.add(customerId, input)).person;
      }
      // Solo i campi cambiati: un'email non toccata non va ricontrollata.
      const patch: PersonInput = {};
      if (fullName.trim() !== editing.full_name) patch.full_name = fullName.trim();
      if (trimmedEmail !== (editing.email ?? '')) patch.email = trimmedEmail || null;
      if (phone.trim() !== (editing.phone ?? '')) patch.phone = phone.trim() || null;
      const sameRoles = roles.length === editing.roles.length && roles.every((r) => editing.roles.includes(r));
      if (!sameRoles) patch.roles = roles;
      if (primary && !editing.is_primary) patch.is_primary = true;
      if (!Object.keys(patch).length) return editing;
      return (await peopleApi.update(customerId, editing.id, patch)).person;
    },
    onSuccess: (person) => onSaved(person, fullName.trim()),
    onError: (err: Error) => toast.error(err.message || 'Persona non salvata'),
  });

  const toggleRole = (role: PersonRole, on: boolean) =>
    setRoles((prev) => (on ? [...prev, role] : prev.filter((r) => r !== role)));

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? `Modifica ${editing.full_name}` : 'Aggiungi persona'}</DialogTitle>
          <DialogDescription>
            {editing
              ? 'Nome e contatti valgono ovunque compaia questa persona; i ruoli solo per questo cliente.'
              : 'Se l\'email è già in rubrica si collega quella persona, senza doppioni.'}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && !mutation.isPending) mutation.mutate();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="person-name">Nome e cognome</Label>
            <Input id="person-name" value={fullName} maxLength={200} autoFocus placeholder="Mario Rossi" onChange={(e) => setFullName(e.target.value)} />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="person-email">Email</Label>
              <Input id="person-email" type="email" value={email} maxLength={320} placeholder="nome@azienda.it" onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="person-phone">Telefono</Label>
              <Input id="person-phone" type="tel" value={phone} maxLength={40} placeholder="+39 333 000 0000" onChange={(e) => setPhone(e.target.value)} />
            </div>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Ruoli</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {PERSON_ROLES.map((role) => (
                <label key={role} className="flex cursor-pointer items-start gap-2 rounded-sm border p-2.5 hover:bg-accent/40">
                  <Checkbox
                    className="mt-0.5"
                    checked={roles.includes(role)}
                    onCheckedChange={(v) => toggleRole(role, v === true)}
                  />
                  <span className="space-y-0.5">
                    <span className="block text-sm leading-tight">{ROLE_LABELS[role]}</span>
                    <span className="block text-[11px] text-muted-foreground">{ROLE_HINTS[role]}</span>
                  </span>
                </label>
              ))}
            </div>
            {billingWithoutEmail && (
              <p className="text-xs text-status-danger-foreground">Per ricevere le fatture serve un&apos;email.</p>
            )}
            {noRoles && <p className="text-xs text-status-danger-foreground">Scegli almeno un ruolo.</p>}
          </fieldset>

          {editing?.is_primary ? (
            <p className="text-xs text-muted-foreground">
              È il referente principale. Per cambiarlo, rendi principale un&apos;altra persona.
            </p>
          ) : (
            <label className="flex cursor-pointer items-start gap-2">
              <Checkbox className="mt-0.5" checked={primary} onCheckedChange={(v) => setPrimary(v === true)} />
              <span className="space-y-0.5">
                <span className="block text-sm leading-tight">Referente principale</span>
                <span className="block text-[11px] text-muted-foreground">
                  Il contatto del cliente in testa alla scheda e il destinatario predefinito dell&apos;accesso al portale.
                </span>
              </span>
            </label>
          )}

          {noContact && !editing && (
            <p className="text-xs text-muted-foreground">Serve almeno un nome, un&apos;email o un telefono.</p>
          )}

          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>Annulla</Button>
            <Button type="submit" disabled={!valid || mutation.isPending}>
              {mutation.isPending && <Loader2 className="animate-spin" />} {editing ? 'Salva' : 'Aggiungi'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ─── Codice del portale (mostrato una volta sola) ───────────────────────────────

export interface PortalCodeView {
  personName: string;
  code: string;
  link: string;
  /** Presente se l'accesso è stato anche inviato. */
  sent?: { channel: 'email' | 'whatsapp'; to: string };
}

function CopyField({ id, label, value, mono }: { id: string; label: string; value: string; mono?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success(`${label} copiato`);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Copia non riuscita: seleziona il testo e copialo a mano');
    }
  };
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input id={id} readOnly value={value} onFocus={(e) => e.currentTarget.select()} className={mono ? 'font-mono text-sm' : 'text-sm'} />
        <Button type="button" variant="outline" size="icon" onClick={copy} aria-label={`Copia ${label.toLowerCase()}`}>
          {copied ? <Check /> : <Copy />}
        </Button>
      </div>
    </div>
  );
}

export function PortalCodeDialog({ view, onClose }: { view: PortalCodeView; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Accesso al portale di {view.personName}</DialogTitle>
          <DialogDescription>
            {view.sent
              ? `Inviato ${view.sent.channel === 'whatsapp' ? 'su WhatsApp' : 'via email'} a ${view.sent.to}.`
              : 'Mandalo tu alla persona, per email o messaggio.'}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Notice tone="warning" title="Lo vedi solo adesso">
            <p>Copialo prima di chiudere: non si può rileggere. Il codice precedente di questa persona non vale più.</p>
          </Notice>
          <CopyField id="portal-code" label="Codice" value={view.code} mono />
          <CopyField id="portal-link" label="Link diretto" value={view.link} />
        </div>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" asChild>
            <a href={view.link} target="_blank" rel="noopener noreferrer">
              <ExternalLink /> Apri il portale
            </a>
          </Button>
          <Button type="button" onClick={onClose}>Ho copiato, chiudi</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
