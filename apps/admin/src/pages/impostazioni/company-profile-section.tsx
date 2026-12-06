import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, Building2, FileCode2, MapPin, Palette, User } from 'lucide-react';
import {
  DEFAULT_BRAND_COLOR,
  DEFAULT_TAX_REGIME,
  TAX_REGIMES,
  companyLegalName,
  documentSupplier,
  fatturaPAMissing,
  type CompanyProfileData,
} from '@calicchia/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiFetch } from '@/lib/api';
import { describeMissing } from '@/lib/einvoices';

type Rec = Record<string, unknown>;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});

/** Il valore salvato con tutti i campi (i default dello schema dell'API). */
function normalize(raw: unknown): CompanyProfileData {
  const p = rec(raw);
  const owner = rec(p.owner);
  const address = rec(p.address);
  return {
    legal_form: p.legal_form === 'company' ? 'company' : 'individual',
    owner: { first_name: str(owner.first_name), last_name: str(owner.last_name) },
    company_name: str(p.company_name),
    trade_name: str(p.trade_name),
    vat_number: str(p.vat_number),
    fiscal_code: str(p.fiscal_code),
    tax_regime: str(p.tax_regime) || DEFAULT_TAX_REGIME,
    address: {
      street: str(address.street),
      postal_code: str(address.postal_code),
      city: str(address.city),
      province: str(address.province),
      country: str(address.country) || 'IT',
    },
    pec_email: str(p.pec_email),
    sdi_code: str(p.sdi_code),
    email: str(p.email),
    phone: str(p.phone),
    website: str(p.website),
    logo_url: str(p.logo_url),
    brand_color: str(p.brand_color) || DEFAULT_BRAND_COLOR,
  };
}

function Field({ id, label, value, onChange, placeholder, description, type = 'text', maxLength, className }: {
  id: string; label: string; value: string; onChange: (v: string) => void; placeholder?: string;
  description?: string; type?: string; maxLength?: number; className?: string;
}) {
  return (
    <div className={className ? `space-y-1 ${className}` : 'space-y-1'}>
      <Label htmlFor={id} className="text-xs font-medium">{label}</Label>
      <Input id={id} type={type} value={value} maxLength={maxLength} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="text-sm h-9" />
      {description && <p className="text-[10px] text-muted-foreground">{description}</p>}
    </div>
  );
}

const SELECT_CLASS = 'flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm';

/**
 * Impostazioni → Profilo aziendale (`business.profile`): l'unica fonte dei
 * dati del fornitore per PDF di preventivi, proforma e fatture, XML
 * FatturaPA, email e sito. Si salva il valore intero (PUT
 * /api/settings/business.profile): l'API lo valida (P.IVA, codice fiscale,
 * provincia, email) e scarta le chiavi che non conosce.
 */
export function CompanyProfileSection() {
  const queryClient = useQueryClient();
  const { data } = useQuery<{ settings?: Record<string, unknown> }>({
    queryKey: ['settings'],
    queryFn: () => apiFetch('/api/settings'),
  });
  const stored = normalize(data?.settings?.['business.profile']);
  const vatRegime = str(rec(data?.settings?.['freelancer.studio']).vat_regime) || 'forfettario';
  const [draft, setDraft] = useState<CompanyProfileData | null>(null);
  const value = draft ?? stored;

  const set = (patch: Partial<CompanyProfileData>) => setDraft({ ...value, ...patch });
  const setOwner = (patch: Partial<CompanyProfileData['owner']>) => set({ owner: { ...value.owner, ...patch } });
  const setAddress = (patch: Partial<CompanyProfileData['address']>) => set({ address: { ...value.address, ...patch } });

  const save = useMutation({
    mutationFn: () =>
      apiFetch('/api/settings/business.profile', { method: 'PUT', body: JSON.stringify({ value }) }),
    onSuccess: () => {
      setDraft(null);
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      toast.success('Profilo aziendale salvato');
    },
    onError: (err: Error) => toast.error(err.message || 'Profilo non salvato'),
  });

  const company = value.legal_form === 'company';
  const missing = describeMissing(fatturaPAMissing(value))?.profile ?? [];
  const regimeMismatch = vatRegime === 'forfettario' && value.tax_regime !== 'RF19';
  const supplier = documentSupplier(value, data?.settings?.['billing.bank_accounts']);

  return (
    <>
      <div>
        <h2 className="text-lg font-semibold">Profilo aziendale</h2>
        <p className="text-sm text-muted-foreground">
          L'unica fonte dei tuoi dati: intestazione dei PDF (preventivi, proforma, fatture), XML della fattura elettronica, email e sito.
          I preventivi firmati e i documenti emessi conservano i dati del giorno in cui sono nati.
        </p>
      </div>

      {(missing.length > 0 || regimeMismatch) && (
        <div className="rounded-xl border border-amber-300/60 bg-amber-50 dark:bg-amber-950/20 p-4 text-sm space-y-1">
          <div className="flex items-center gap-2 font-medium"><AlertTriangle className="h-4 w-4 text-amber-600" /> Fattura elettronica non ancora emettibile</div>
          {missing.length > 0 && <p className="text-xs text-muted-foreground">Mancano: {missing.join(', ')}.</p>}
          {regimeMismatch && <p className="text-xs text-muted-foreground">Sei in regime forfettario (Impostazioni → Operatività): il regime fiscale dell'XML deve essere RF19.</p>}
        </div>
      )}

      <div className="rounded-xl border bg-card p-6 space-y-5">
        <div className="flex items-center gap-2 text-sm font-medium"><User className="h-4 w-4 text-muted-foreground" /> Chi emette i documenti</div>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-1">
            <Label htmlFor="cp-form" className="text-xs font-medium">Forma</Label>
            <select id="cp-form" className={SELECT_CLASS} value={value.legal_form}
              onChange={(e) => set({ legal_form: e.target.value === 'company' ? 'company' : 'individual' })}>
              <option value="individual">Ditta individuale / libero professionista</option>
              <option value="company">Società</option>
            </select>
            <p className="text-[10px] text-muted-foreground">
              {company ? 'Nell\'XML compare la denominazione sociale.' : 'Nell\'XML compaiono nome e cognome del titolare.'}
            </p>
          </div>
          <Field id="cp-trade" label="Nome commerciale" value={value.trade_name} onChange={(v) => set({ trade_name: v })}
            placeholder="Calicchia Design" maxLength={120} description="Intestazione di PDF ed email, nome sul sito." />
          <Field id="cp-first" label={company ? 'Nome del legale rappresentante' : 'Nome del titolare'} value={value.owner.first_name}
            onChange={(v) => setOwner({ first_name: v })} maxLength={80} />
          <Field id="cp-last" label={company ? 'Cognome del legale rappresentante' : 'Cognome del titolare'} value={value.owner.last_name}
            onChange={(v) => setOwner({ last_name: v })} maxLength={80} />
          {company && (
            <Field id="cp-company" label="Denominazione sociale" value={value.company_name} onChange={(v) => set({ company_name: v })}
              placeholder="Esempio S.r.l." maxLength={160} className="col-span-2" />
          )}
        </div>
      </div>

      <div className="rounded-xl border bg-card p-6 space-y-5">
        <div className="flex items-center gap-2 text-sm font-medium"><FileCode2 className="h-4 w-4 text-muted-foreground" /> Dati fiscali</div>
        <div className="grid grid-cols-2 gap-4">
          <Field id="cp-vat" label="Partita IVA" value={value.vat_number} onChange={(v) => set({ vat_number: v })} placeholder="11 cifre" maxLength={16} />
          <Field id="cp-cf" label="Codice fiscale" value={value.fiscal_code} onChange={(v) => set({ fiscal_code: v.toUpperCase() })}
            description={company ? '11 cifre (di norma uguale alla P.IVA).' : '16 caratteri, quello del titolare.'} maxLength={16} />
          <div className="space-y-1">
            <Label htmlFor="cp-regime" className="text-xs font-medium">Regime fiscale (XML)</Label>
            <select id="cp-regime" className={SELECT_CLASS} value={value.tax_regime} onChange={(e) => set({ tax_regime: e.target.value })}>
              {TAX_REGIMES.map((r) => <option key={r.code} value={r.code}>{r.code} — {r.label}</option>)}
            </select>
          </div>
          <Field id="cp-pec" label="PEC" type="email" value={value.pec_email} onChange={(v) => set({ pec_email: v })} />
          <Field id="cp-sdi" label="Codice destinatario" value={value.sdi_code} onChange={(v) => set({ sdi_code: v.toUpperCase() })}
            maxLength={7} description="Per ricevere le fatture dei fornitori (7 caratteri). Facoltativo." />
        </div>
      </div>

      <div className="rounded-xl border bg-card p-6 space-y-5">
        <div className="flex items-center gap-2 text-sm font-medium"><MapPin className="h-4 w-4 text-muted-foreground" /> Sede</div>
        <div className="grid grid-cols-2 gap-4">
          <Field id="cp-street" label="Via e numero civico" value={value.address.street} onChange={(v) => setAddress({ street: v })} maxLength={200} className="col-span-2" />
          <Field id="cp-zip" label="CAP" value={value.address.postal_code} onChange={(v) => setAddress({ postal_code: v })} maxLength={10} />
          <Field id="cp-city" label="Comune" value={value.address.city} onChange={(v) => setAddress({ city: v })} maxLength={100} />
          <Field id="cp-prov" label="Provincia" value={value.address.province} onChange={(v) => setAddress({ province: v.toUpperCase() })}
            placeholder="FR" maxLength={2} description="Sigla di 2 lettere (obbligatoria per l'XML in Italia)." />
          <Field id="cp-country" label="Paese" value={value.address.country} onChange={(v) => setAddress({ country: v.toUpperCase() })}
            placeholder="IT" maxLength={2} description="Codice ISO di 2 lettere." />
        </div>
      </div>

      <div className="rounded-xl border bg-card p-6 space-y-5">
        <div className="flex items-center gap-2 text-sm font-medium"><Building2 className="h-4 w-4 text-muted-foreground" /> Contatti</div>
        <div className="grid grid-cols-2 gap-4">
          <Field id="cp-email" label="Email" type="email" value={value.email} onChange={(v) => set({ email: v })}
            description="Sui PDF e sul sito (contatti, footer)." />
          <Field id="cp-phone" label="Telefono" value={value.phone} onChange={(v) => set({ phone: v })} maxLength={40} />
          <Field id="cp-site" label="Sito web" value={value.website} onChange={(v) => set({ website: v })} placeholder="calicchia.design" maxLength={200} />
        </div>
      </div>

      <div className="rounded-xl border bg-card p-6 space-y-5">
        <div className="flex items-center gap-2 text-sm font-medium"><Palette className="h-4 w-4 text-muted-foreground" /> Logo e colore dei documenti</div>
        <div className="grid grid-cols-2 gap-4">
          <Field id="cp-logo" label="Logo (URL)" value={value.logo_url} onChange={(v) => set({ logo_url: v })} placeholder="https://…/logo.svg" maxLength={500}
            description="Wordmark su preventivi, proforma e fatture; vuoto = il nome commerciale in Funnel Display. Proforma e fatture accettano solo https." />
          <Field id="cp-color" label="Colore" type="color" value={value.brand_color} onChange={(v) => set({ brand_color: v })} />
        </div>
      </div>

      <div className="rounded-xl border bg-muted/30 p-4 text-xs text-muted-foreground space-y-1">
        <p className="font-medium text-foreground">Sui documenti</p>
        <p>{supplier.name || '—'}{companyLegalName(value) && companyLegalName(value) !== supplier.name ? ` · ${companyLegalName(value)}` : ''}{supplier.vat_number ? ` · P.IVA ${supplier.vat_number}` : ''}</p>
        <p>{supplier.address || 'Indirizzo mancante'}</p>
        <p>{supplier.iban ? `Bonifico su ${supplier.iban} (Conti bancari)` : 'Nessun conto bancario: aggiungilo in Conti bancari.'}</p>
      </div>

      <Button onClick={() => save.mutate()} disabled={save.isPending || draft === null}>
        {save.isPending ? 'Salvataggio...' : 'Salva profilo'}
      </Button>
    </>
  );
}
