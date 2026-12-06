/**
 * Profilo aziendale: l'unica lettura dei dati del fornitore.
 *
 * Fonti (site_settings, validate con lib/settings-schema.ts):
 *   - business.profile        anagrafica, fiscale, indirizzo, contatti, logo,
 *                             colore, regime fiscale dell'XML;
 *   - billing.bank_accounts   i conti, uno predefinito (unica fonte dell'IBAN).
 * Lettori: PDF di proforma e fatture (proforma/settings), XML FatturaPA
 * (einvoice/parties), PDF ed email del preventivo (quotes/pdf, quotes/sign),
 * link di pagamento a bonifico (routes/payments), /api/public/site-config,
 * marchio di email e messaggi (companyBrand).
 *
 * Un valore salvato che non passa lo schema è un errore esplicito
 * (CompanyProfileError, 422) con i campi da correggere: prima si tornava ai
 * default vuoti e i documenti uscivano senza fornitore. Con
 * `require: 'fatturapa'` mancano anche i campi obbligatori dell'XML.
 *
 * I documenti già emessi (e_invoices, proforma) e i preventivi firmati hanno
 * il loro snapshot del fornitore e non cambiano se cambia il profilo.
 */
import { HTTPException } from 'hono/http-exception';
import {
  companyDisplayName,
  companyLegalName,
  companyOwnerName,
  defaultBankAccount,
  documentSupplier,
  fatturaPAMissing,
  formatCompanyAddress,
  type BankAccountData,
  type CompanyProfileData,
  type DocumentSupplier,
} from '@calicchia/shared';
import { sql } from '../db';
import { logger } from './logger';
import { loadSettingStrict, SettingValidationError, type SettingIssue } from './settings-store';
import { currentVatRegime } from './tax/default-rate';

const log = logger.child({ scope: 'company-profile' });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export interface CompanyProfile extends CompanyProfileData {
  /** Ditta individuale: nome e cognome del titolare; società: denominazione. */
  legal_name: string;
  /** Titolare o legale rappresentante. */
  owner_name: string;
  /** Nome commerciale, altrimenti la denominazione legale. */
  display_name: string;
  /** Indirizzo su una riga. */
  address_line: string;
  bank_accounts: BankAccountData[];
  default_bank: BankAccountData | null;
}

/**
 * Profilo non valido o incompleto: 422 con i campi da sistemare. È una
 * HTTPException, quindi una rotta che non la intercetta risponde comunque
 * 422 con il messaggio (app.onError).
 */
export class CompanyProfileError extends HTTPException {
  readonly missing: string[];
  readonly issues: SettingIssue[];
  constructor(message: string, opts: { missing?: string[]; issues?: SettingIssue[] } = {}) {
    super(422, { message });
    this.name = 'CompanyProfileError';
    this.missing = opts.missing ?? [];
    this.issues = opts.issues ?? [];
  }
}

const SETTINGS_HINT = 'Impostazioni → Profilo aziendale';

async function strict<K extends 'business.profile' | 'billing.bank_accounts'>(key: K, db: Db) {
  try {
    return await loadSettingStrict(key, db);
  } catch (err) {
    if (!(err instanceof SettingValidationError)) throw err;
    const where = key === 'billing.bank_accounts' ? 'Impostazioni → Conti bancari' : SETTINGS_HINT;
    throw new CompanyProfileError(
      `Dati del fornitore non validi (${where}): ${err.issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
      { issues: err.issues.map((i) => ({ ...i, path: `${key}.${i.path}` })) },
    );
  }
}

/** Campi obbligatori dell'XML mancanti (stessa funzione dell'admin). */
export { fatturaPAMissing };

export async function loadCompanyProfile(opts: { require?: 'fatturapa'; db?: Db } = {}): Promise<CompanyProfile> {
  const db = opts.db ?? sql;
  const [profile, banks] = await Promise.all([
    strict('business.profile', db),
    strict('billing.bank_accounts', db),
  ]);

  if (opts.require === 'fatturapa') {
    const missing = fatturaPAMissing(profile);
    // L'XML è costruito per il forfettario (Natura N2.2, RF19): un regime
    // fiscale diverso nel profilo sarebbe un documento incoerente.
    if (profile.tax_regime && profile.tax_regime !== 'RF19' && (await currentVatRegime()) === 'forfettario') {
      missing.push('business.profile.tax_regime (RF19 per il forfettario)');
    }
    if (missing.length) {
      throw new CompanyProfileError(
        `Mancano dati del fornitore per la fattura elettronica: completa ${SETTINGS_HINT}.`,
        { missing },
      );
    }
  }

  return {
    ...profile,
    legal_name: companyLegalName(profile),
    owner_name: companyOwnerName(profile),
    display_name: companyDisplayName(profile),
    address_line: formatCompanyAddress(profile.address),
    bank_accounts: banks.accounts,
    default_bank: defaultBankAccount(banks.accounts),
  };
}

/** Il fornitore dei documenti (PDF, snapshot) dal profilo corrente. */
export async function loadDocumentSupplier(db: Db = sql): Promise<DocumentSupplier> {
  const profile = await loadCompanyProfile({ db });
  return documentSupplier(profile, profile.bank_accounts);
}

export interface CompanyBrand {
  /** Nome commerciale (o denominazione legale), '' se il profilo è vuoto. */
  name: string;
  /** Firma dei messaggi: titolare, altrimenti il nome. */
  signature: string;
  website: string;
}

/**
 * Marchio per email e messaggi: non lancia mai (un profilo non valido non
 * deve bloccare un'email); in quel caso nome e firma restano vuoti e
 * l'errore va nel log.
 */
export async function companyBrand(): Promise<CompanyBrand> {
  try {
    const p = await loadCompanyProfile();
    return { name: p.display_name, signature: p.owner_name || p.display_name, website: p.website };
  } catch (err) {
    log.error({ err }, 'profilo aziendale non leggibile per il marchio');
    return { name: '', signature: '', website: '' };
  }
}
