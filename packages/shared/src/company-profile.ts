/**
 * Profilo aziendale: tipi e funzioni pure sui dati di `site_settings`
 * 'business.profile' (anagrafica) e 'billing.bank_accounts' (conti).
 *
 * È l'unica fonte dei dati del fornitore: PDF di preventivi, proforma e
 * fatture, XML FatturaPA, link di pagamento a bonifico, email e sito. Le
 * funzioni stanno qui perché le usano sia l'API (documenti) sia l'admin
 * (anteprima del preventivo): anteprima e PDF devono leggere gli stessi dati
 * nello stesso modo. Lo schema con la validazione è nell'API
 * (lib/settings-schema.ts); qui l'input può essere parziale (risposte
 * dell'API, valori in modifica) e nessuna funzione lancia.
 */

/** Ditta individuale (il titolare è la persona fisica) o società. */
export type CompanyLegalForm = 'individual' | 'company';

export interface CompanyAddress {
  street: string;
  postal_code: string;
  city: string;
  /** Sigla della provincia (2 lettere), obbligatoria per l'XML in Italia. */
  province: string;
  /** Codice ISO a 2 lettere. */
  country: string;
}

/** Valore di 'business.profile' (forma validata dall'API). */
export interface CompanyProfileData {
  legal_form: CompanyLegalForm;
  /** Titolare (ditta individuale) o legale rappresentante (società). */
  owner: { first_name: string; last_name: string };
  /** Denominazione sociale: solo per le società. */
  company_name: string;
  /** Nome commerciale (es. "Calicchia Design"): PDF, email, sito. */
  trade_name: string;
  vat_number: string;
  fiscal_code: string;
  /** RegimeFiscale della FatturaPA (RF19 = forfettario). */
  tax_regime: string;
  address: CompanyAddress;
  pec_email: string;
  /** Codice destinatario per ricevere le fatture dei fornitori. */
  sdi_code: string;
  email: string;
  phone: string;
  website: string;
  logo_url: string;
  brand_color: string;
}

/** Un conto di 'billing.bank_accounts'. */
export interface BankAccountData {
  id: string;
  label: string;
  bank_name: string;
  holder_name: string;
  iban: string;
  bic: string;
  is_default: boolean;
  default_causal: string;
}

/**
 * Fornitore come compare su un documento (preventivo, proforma, fattura di
 * cortesia). È anche la forma degli snapshot: i documenti emessi o firmati
 * conservano il loro e non cambiano se cambia il profilo.
 */
export interface DocumentSupplier {
  /** Nome mostrato: commerciale se c'è, altrimenti la denominazione legale. */
  name: string;
  /** Denominazione legale (ditta individuale: nome e cognome del titolare). */
  legal_name: string;
  /** Chi firma per il fornitore: titolare o legale rappresentante. */
  representative: string;
  vat_number: string;
  fiscal_code: string;
  /** Indirizzo su una riga. */
  address: string;
  email: string;
  phone: string;
  website: string;
  logo_url: string;
  color: string;
  iban: string;
  bic: string;
  bank: string;
  /** Intestatario del conto. */
  holder: string;
}

export const DEFAULT_BRAND_COLOR = '#f57f44';
export const DEFAULT_TAX_REGIME = 'RF19';

/** Codici RegimeFiscale della FatturaPA (tabella dell'Agenzia delle Entrate). */
export const TAX_REGIMES: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'RF01', label: 'Ordinario' },
  { code: 'RF02', label: 'Contribuenti minimi (art. 1, c. 96-117, L. 244/07)' },
  { code: 'RF04', label: 'Agricoltura e attività connesse e pesca' },
  { code: 'RF05', label: 'Vendita sali e tabacchi' },
  { code: 'RF06', label: 'Commercio fiammiferi' },
  { code: 'RF07', label: 'Editoria' },
  { code: 'RF08', label: 'Gestione servizi telefonia pubblica' },
  { code: 'RF09', label: 'Rivendita documenti di trasporto pubblico e di sosta' },
  { code: 'RF10', label: 'Intrattenimenti, giochi e altre attività (DPR 640/72)' },
  { code: 'RF11', label: 'Agenzie viaggi e turismo' },
  { code: 'RF12', label: 'Agriturismo' },
  { code: 'RF13', label: 'Vendite a domicilio' },
  { code: 'RF14', label: 'Rivendita beni usati, oggetti d\'arte, antiquariato' },
  { code: 'RF15', label: 'Agenzie di vendite all\'asta di oggetti d\'arte' },
  { code: 'RF16', label: 'IVA per cassa P.A.' },
  { code: 'RF17', label: 'IVA per cassa (art. 32-bis, DL 83/2012)' },
  { code: 'RF18', label: 'Altro' },
  { code: 'RF19', label: 'Forfettario (art. 1, c. 54-89, L. 190/2014)' },
  { code: 'RF20', label: 'Regime transfrontaliero di franchigia IVA (Direttiva UE 2020/285)' },
];

type Loose = Record<string, unknown> | null | undefined;

function rec(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function s(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** Nome e cognome del titolare o del legale rappresentante. */
export function companyOwnerName(profile: Loose | Partial<CompanyProfileData>): string {
  const owner = rec(rec(profile).owner);
  return [s(owner.first_name), s(owner.last_name)].filter(Boolean).join(' ');
}

/**
 * Denominazione legale: per la ditta individuale nome e cognome del titolare
 * (come nell'XML, Anagrafica/Nome + Cognome), per la società la denominazione.
 */
export function companyLegalName(profile: Loose | Partial<CompanyProfileData>): string {
  const p = rec(profile);
  return p.legal_form === 'company' ? s(p.company_name) : companyOwnerName(p);
}

/** Nome da mostrare: commerciale se c'è, altrimenti la denominazione legale. */
export function companyDisplayName(profile: Loose | Partial<CompanyProfileData>): string {
  return s(rec(profile).trade_name) || companyLegalName(profile);
}

/**
 * Campi obbligatori dell'XML FatturaPA che mancano, con il percorso nel
 * profilo (`business.profile.owner.first_name`…): l'API li restituisce
 * negli errori 422, l'admin li mostra con le etichette.
 */
export function fatturaPAMissing(profile: Loose | Partial<CompanyProfileData>): string[] {
  const p = rec(profile);
  const owner = rec(p.owner);
  const address = rec(p.address);
  const missing: string[] = [];
  const need = (value: unknown, path: string) => { if (!s(value)) missing.push(`business.profile.${path}`); };
  if (p.legal_form === 'company') {
    need(p.company_name, 'company_name');
  } else {
    need(owner.first_name, 'owner.first_name');
    need(owner.last_name, 'owner.last_name');
  }
  need(p.vat_number, 'vat_number');
  need(p.fiscal_code, 'fiscal_code');
  need(address.street, 'address.street');
  need(address.postal_code, 'address.postal_code');
  need(address.city, 'address.city');
  if ((s(address.country) || 'IT').toUpperCase() === 'IT') need(address.province, 'address.province');
  need(p.tax_regime, 'tax_regime');
  return missing;
}

/** "Via Roma 1, 03023 Ceccano (FR)", con il paese se non è l'Italia. */
export function formatCompanyAddress(address: Loose | Partial<CompanyAddress>): string {
  const a = rec(address);
  const province = s(a.province).toUpperCase();
  const country = s(a.country).toUpperCase();
  const locality = [s(a.postal_code), s(a.city), province ? `(${province})` : ''].filter(Boolean).join(' ');
  return [s(a.street), locality, country && country !== 'IT' ? country : ''].filter(Boolean).join(', ');
}

/** IBAN senza spazi e in maiuscolo. */
export function normalizeIban(iban: unknown): string {
  return s(iban).replace(/\s+/g, '').toUpperCase();
}

/**
 * IBAN valido: struttura (paese, 2 cifre di controllo, 11-30 caratteri; 27
 * per l'Italia) e controllo modulo 97 (ISO 13616).
 */
export function isValidIban(iban: unknown): boolean {
  const v = normalizeIban(iban);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(v)) return false;
  if (v.startsWith('IT') && v.length !== 27) return false;
  let rem = 0;
  for (const ch of v.slice(4) + v.slice(0, 4)) {
    const digits = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of digits) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}

/** BIC/SWIFT: 8 o 11 caratteri (banca, paese, località, filiale). */
export function isValidBic(bic: unknown): boolean {
  return /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(s(bic).replace(/\s+/g, '').toUpperCase());
}

/** IBAN in gruppi di 4 caratteri, come si stampa sui documenti. */
export function formatIban(iban: unknown): string {
  return normalizeIban(iban).replace(/(.{4})(?=.)/g, '$1 ');
}

/** Il conto predefinito (o il primo con un IBAN), null se non ce ne sono. */
export function defaultBankAccount(accounts: unknown): BankAccountData | null {
  const list = (Array.isArray(accounts) ? accounts : []).map(rec).filter((a) => normalizeIban(a.iban));
  const chosen = list.find((a) => a.is_default === true) ?? list[0];
  if (!chosen) return null;
  return {
    id: s(chosen.id),
    label: s(chosen.label),
    bank_name: s(chosen.bank_name),
    holder_name: s(chosen.holder_name),
    iban: normalizeIban(chosen.iban),
    bic: s(chosen.bic).toUpperCase(),
    is_default: chosen.is_default === true,
    default_causal: s(chosen.default_causal),
  };
}

/**
 * Il fornitore dei documenti dal profilo e dai conti (il predefinito).
 * `accounts` accetta sia l'array sia il valore intero di
 * 'billing.bank_accounts' ({ accounts: [...] }).
 */
export function documentSupplier(
  profile: Loose | Partial<CompanyProfileData>,
  accounts: unknown,
): DocumentSupplier {
  const p = rec(profile);
  const list = Array.isArray(accounts) ? accounts : rec(accounts).accounts;
  const bank = defaultBankAccount(list);
  const legalName = companyLegalName(p);
  return {
    name: companyDisplayName(p),
    legal_name: legalName,
    representative: companyOwnerName(p) || legalName,
    vat_number: s(p.vat_number),
    fiscal_code: s(p.fiscal_code),
    address: formatCompanyAddress(rec(p.address)),
    email: s(p.email),
    phone: s(p.phone),
    website: s(p.website),
    logo_url: s(p.logo_url),
    color: s(p.brand_color) || DEFAULT_BRAND_COLOR,
    iban: bank?.iban ?? '',
    bic: bank?.bic ?? '',
    bank: bank?.bank_name ?? '',
    holder: bank?.holder_name || legalName,
  };
}
