import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Landmark, Plus, Trash2 } from 'lucide-react';
import {
  companyLegalName,
  formatIban,
  isValidBic,
  isValidIban,
  normalizeIban,
  type BankAccountData,
} from '@calicchia/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiFetch } from '@/lib/api';
import { cn } from '@/lib/utils';

const MAX_ACCOUNTS = 10;

type Rec = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

function normalize(raw: unknown): BankAccountData[] {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as Rec).accounts) ? ((raw as Rec).accounts as Rec[]) : [];
  return list.map((a) => ({
    id: str(a.id),
    label: str(a.label),
    bank_name: str(a.bank_name),
    holder_name: str(a.holder_name),
    iban: str(a.iban),
    bic: str(a.bic),
    is_default: a.is_default === true,
    default_causal: str(a.default_causal),
  }));
}

function emptyAccount(isDefault: boolean): BankAccountData {
  return { id: '', label: '', bank_name: '', holder_name: '', iban: '', bic: '', is_default: isDefault, default_causal: '' };
}

/**
 * Impostazioni → Conti bancari (`billing.bank_accounts`): l'unica fonte
 * dell'IBAN per PDF di preventivi, proforma e fatture, XML (DatiPagamento),
 * link di pagamento a bonifico ed email della firma. Uno è il predefinito.
 */
export function BankAccountsSection() {
  const queryClient = useQueryClient();
  const { data } = useQuery<{ settings?: Record<string, unknown> }>({
    queryKey: ['settings'],
    queryFn: () => apiFetch('/api/settings'),
  });
  const stored = normalize(data?.settings?.['billing.bank_accounts']);
  const legalName = companyLegalName(data?.settings?.['business.profile'] as Rec | undefined);
  const [draft, setDraft] = useState<BankAccountData[] | null>(null);
  const accounts = draft ?? stored;

  const update = (index: number, patch: Partial<BankAccountData>) =>
    setDraft(accounts.map((a, i) => (i === index ? { ...a, ...patch } : a)));
  const makeDefault = (index: number) => setDraft(accounts.map((a, i) => ({ ...a, is_default: i === index })));
  const remove = (index: number) => {
    const next = accounts.filter((_, i) => i !== index);
    if (next.length && !next.some((a) => a.is_default)) next[0] = { ...next[0], is_default: true };
    setDraft(next);
  };
  const add = () => setDraft([...accounts, emptyAccount(accounts.length === 0)]);

  const ibanErrors = accounts.map((a) => (a.iban.trim() && !isValidIban(a.iban) ? 'IBAN non valido (controlla le cifre)' : !a.iban.trim() ? 'IBAN obbligatorio' : null));
  const bicErrors = accounts.map((a) => (a.bic.trim() && !isValidBic(a.bic) ? 'BIC di 8 o 11 caratteri' : null));
  const duplicates = accounts.map((a, i) => accounts.findIndex((b) => normalizeIban(b.iban) === normalizeIban(a.iban)) !== i);
  const valid = ibanErrors.every((e) => !e) && bicErrors.every((e) => !e) && !duplicates.some(Boolean);

  const save = useMutation({
    mutationFn: () =>
      apiFetch('/api/settings/billing.bank_accounts', { method: 'PUT', body: JSON.stringify({ value: { accounts } }) }),
    onSuccess: () => {
      setDraft(null);
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      toast.success('Conti bancari salvati');
    },
    onError: (err: Error) => toast.error(err.message || 'Conti non salvati'),
  });

  return (
    <>
      <div>
        <h2 className="text-lg font-semibold">Conti bancari</h2>
        <p className="text-sm text-muted-foreground">
          L'IBAN del conto predefinito va su preventivi, proforma, fatture (anche nell'XML), link di pagamento a bonifico ed email della firma.
          I preventivi già firmati e i documenti emessi tengono il conto del giorno in cui sono nati.
        </p>
      </div>

      {accounts.length === 0 && (
        <div className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
          Nessun conto: senza IBAN i documenti escono senza coordinate di pagamento e i link a bonifico non si creano.
        </div>
      )}

      {accounts.map((account, i) => (
        <div key={account.id || `nuovo-${i}`} className={cn('rounded-xl border bg-card p-6 space-y-4', account.is_default && 'border-primary/50')}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-medium">
              <Landmark className="h-4 w-4 text-muted-foreground" />
              {account.label || account.bank_name || `Conto ${i + 1}`}
              {account.is_default && <span className="text-[10px] font-normal uppercase tracking-wide text-primary">Predefinito</span>}
            </div>
            <div className="flex items-center gap-2">
              {!account.is_default && (
                <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => makeDefault(i)}>Rendi predefinito</Button>
              )}
              <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label="Elimina conto" onClick={() => remove(i)}>
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1 col-span-2">
              <Label htmlFor={`ba-iban-${i}`} className="text-xs font-medium">IBAN</Label>
              <Input id={`ba-iban-${i}`} value={account.iban} onChange={(e) => update(i, { iban: e.target.value })}
                onBlur={() => isValidIban(account.iban) && update(i, { iban: formatIban(account.iban) })}
                className="text-sm h-9 font-mono" placeholder="IT00 X000 0000 0000 0000 0000 000" />
              {(ibanErrors[i] || duplicates[i]) && (
                <p className="text-[10px] text-destructive">{duplicates[i] ? 'IBAN già presente in un altro conto' : ibanErrors[i]}</p>
              )}
            </div>
            <div className="space-y-1">
              <Label htmlFor={`ba-bank-${i}`} className="text-xs font-medium">Banca</Label>
              <Input id={`ba-bank-${i}`} value={account.bank_name} maxLength={120} onChange={(e) => update(i, { bank_name: e.target.value })} className="text-sm h-9" />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`ba-bic-${i}`} className="text-xs font-medium">BIC / SWIFT</Label>
              <Input id={`ba-bic-${i}`} value={account.bic} maxLength={14} onChange={(e) => update(i, { bic: e.target.value.toUpperCase() })} className="text-sm h-9 font-mono" />
              {bicErrors[i] && <p className="text-[10px] text-destructive">{bicErrors[i]}</p>}
            </div>
            <div className="space-y-1">
              <Label htmlFor={`ba-holder-${i}`} className="text-xs font-medium">Intestatario</Label>
              <Input id={`ba-holder-${i}`} value={account.holder_name} maxLength={160} onChange={(e) => update(i, { holder_name: e.target.value })}
                className="text-sm h-9" placeholder={legalName || 'Dal profilo aziendale'} />
              <p className="text-[10px] text-muted-foreground">Vuoto: la denominazione del profilo aziendale.</p>
            </div>
            <div className="space-y-1">
              <Label htmlFor={`ba-label-${i}`} className="text-xs font-medium">Etichetta interna</Label>
              <Input id={`ba-label-${i}`} value={account.label} maxLength={80} onChange={(e) => update(i, { label: e.target.value })} className="text-sm h-9" placeholder="Conto principale" />
            </div>
            <div className="space-y-1 col-span-2">
              <Label htmlFor={`ba-causal-${i}`} className="text-xs font-medium">Causale proposta nei link a bonifico</Label>
              <Input id={`ba-causal-${i}`} value={account.default_causal} maxLength={140} onChange={(e) => update(i, { default_causal: e.target.value })} className="text-sm h-9" />
            </div>
          </div>
        </div>
      ))}

      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" onClick={add} disabled={accounts.length >= MAX_ACCOUNTS}>
          <Plus className="h-3.5 w-3.5 mr-1.5" /> Aggiungi conto
        </Button>
        <Button onClick={() => save.mutate()} disabled={save.isPending || draft === null || !valid}>
          {save.isPending ? 'Salvataggio...' : 'Salva conti'}
        </Button>
      </div>
    </>
  );
}
