import { z } from 'zod';
import {
  DEFAULT_BRAND_COLOR,
  DEFAULT_CONTRACT_ARTICLES,
  DEFAULT_CLAUSOLE_VESSATORIE,
  DEFAULT_TAX_REGIME,
  isValidBic,
  isValidIban,
  normalizeIban,
} from '@calicchia/shared';
import { fiscalCodeError, isValidItalianVat, normalizeVatNumber } from './customers/fiscal';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Stringa ripulita dagli spazi ai lati, vuota di default. */
const text = (max: number) => z.string().trim().max(max).default('');

const optionalEmail = (label: string) => z.string().trim().toLowerCase().max(254)
  .refine((v) => v === '' || EMAIL_RE.test(v), `${label} non valida`)
  .default('');

/**
 * Profilo aziendale (business.profile): unica fonte dei dati del fornitore
 * per PDF, XML FatturaPA, link di pagamento, email e sito. Annidato e senza
 * chiavi piatte (le chiavi sconosciute vengono scartate). La migrazione 187
 * ci ha fuso dentro i campi fornitore di quote.settings, le chiavi piatte del
 * vecchio form e invoice_settings. I conti stanno in billing.bank_accounts.
 */
const businessProfileSchema = z.object({
  /** individual = ditta individuale (anagrafica XML Nome + Cognome), company = società (Denominazione). */
  legal_form: z.enum(['individual', 'company']).default('individual'),
  /** Titolare della ditta individuale o legale rappresentante della società. */
  owner: z.object({
    first_name: text(80),
    last_name: text(80),
  }).default({}),
  /** Denominazione sociale (solo società). */
  company_name: text(160),
  /** Nome commerciale: PDF, email, sito (es. "Calicchia Design"). */
  trade_name: text(120),
  vat_number: z.string().default('')
    .transform((v) => (v.trim() ? normalizeVatNumber(v) : ''))
    .refine((v) => v === '' || isValidItalianVat(v), 'partita IVA non valida: 11 cifre con cifra di controllo'),
  fiscal_code: z.string().default('')
    .transform((v) => v.replace(/[\s.\-/]/g, '').toUpperCase())
    .superRefine((v, ctx) => {
      const err = v ? fiscalCodeError(v) : null;
      if (err) ctx.addIssue({ code: z.ZodIssueCode.custom, message: err });
    }),
  /** RegimeFiscale dell'XML: RF19 forfettario, RF01 ordinario… */
  tax_regime: z.string().trim().toUpperCase()
    .regex(/^RF(0[1-9]|1\d|20)$/, 'regime fiscale non valido (da RF01 a RF20)')
    .refine((v) => v !== 'RF03', 'regime fiscale RF03 non più in uso')
    .default(DEFAULT_TAX_REGIME),
  address: z.object({
    street: text(200),
    postal_code: text(10),
    city: text(100),
    province: z.string().trim().toUpperCase().regex(/^([A-Z]{2})?$/, 'provincia: sigla di 2 lettere').default(''),
    country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'paese: codice ISO di 2 lettere').default('IT'),
  }).default({}),
  pec_email: optionalEmail('PEC'),
  /** Codice destinatario per ricevere le fatture (pubblicato sul sito). */
  sdi_code: z.string().trim().toUpperCase().regex(/^([A-Z0-9]{7})?$/, 'codice destinatario: 7 caratteri').default(''),
  email: optionalEmail('email'),
  phone: text(40),
  website: text(200),
  logo_url: text(500),
  brand_color: z.string().trim().regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, 'colore: esadecimale #rrggbb').default(DEFAULT_BRAND_COLOR),
});

const bankAccountSchema = z.object({
  id: text(64),
  label: text(80),
  bank_name: text(120),
  /** Intestatario; vuoto = la denominazione legale del profilo. */
  holder_name: text(160),
  iban: z.string().transform(normalizeIban).refine(isValidIban, 'IBAN non valido (controlla le cifre)'),
  bic: z.string().default('')
    .transform((v) => v.replace(/\s+/g, '').toUpperCase())
    .refine((v) => v === '' || isValidBic(v), 'BIC non valido: 8 o 11 caratteri'),
  is_default: z.boolean().default(false),
  /** Causale proposta nei link di pagamento a bonifico. */
  default_causal: text(140),
});

/**
 * Conti bancari (billing.bank_accounts): unica fonte dell'IBAN per PDF di
 * preventivi, proforma e fatture, link di pagamento ed email della firma.
 * Al più un predefinito; senza, lo diventa il primo.
 */
const bankAccountsSchema = z.object({
  accounts: z.array(bankAccountSchema).max(10).default([]),
}).superRefine((v, ctx) => {
  if (v.accounts.filter((a) => a.is_default).length > 1) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['accounts'], message: 'un solo conto può essere il predefinito' });
  }
  const seen = new Set<string>();
  v.accounts.forEach((a, i) => {
    if (seen.has(a.iban)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['accounts', i, 'iban'], message: 'IBAN ripetuto' });
    seen.add(a.iban);
  });
}).transform((v) => {
  const hasDefault = v.accounts.some((a) => a.is_default);
  return {
    accounts: v.accounts.map((a, i) => ({
      ...a,
      id: a.id || a.iban,
      is_default: hasDefault ? a.is_default : i === 0,
    })),
  };
});

const settingsSchemas = {
  'business.profile': businessProfileSchema,

  'freelancer.studio': z.object({
    max_clients_per_month: z.number().int().nonnegative().default(3),
    weekly_capacity_hours: z.number().int().nonnegative().default(40),
    default_hourly_rate_cents: z.number().int().nonnegative().default(5000),
    vat_regime: z.enum(['forfettario', 'ordinario', 'none']).default('forfettario'),
    forfettario_coefficient: z.number().min(0).max(1).default(0.78),
    inps_rate: z.number().min(0).max(1).default(0.2607),
    irpef_substitute_rate: z.number().min(0).max(1).default(0.05),
    forfettario_plafond_eur: z.number().nonnegative().default(85000),
    // Imposta e contributi di anni senza incassi nel registro (dalla
    // dichiarazione): base di saldo e acconti nella pagina Tasse (fase 3).
    tax_history: z.record(
      z.string().regex(/^\d{4}$/),
      z.object({
        imposta_sostitutiva_eur: z.number().nonnegative().optional(),
        inps_eur: z.number().nonnegative().optional(),
      }).strict(),
    ).optional(),
  }).passthrough(),

  // Aliquota IVA di default in regime ordinario (lib/tax/default-rate.ts).
  // Termini, note e valuta di default non avevano lettori: tolti nella 187.
  'billing.defaults': z.object({
    default_tax_rate: z.number().min(0).max(100).default(22),
  }),

  // Fatturazione elettronica (fase 4): formato del numero (continua quello di
  // Desksite), modalità di pagamento di default, copia di cortesia via email.
  'billing.einvoice': z.object({
    number_template: z.string().trim().max(40).default('{n}'),
    payment_method: z.string().regex(/^MP\d{2}$/).default('MP05'),
    payment_due_days: z.number().int().min(0).max(365).default(0),
    send_courtesy_email: z.boolean().default(true),
  }).passthrough(),

  'billing.bank_accounts': bankAccountsSchema,

  'payments.providers': z.object({
    allow_bank_transfer: z.boolean().default(true),
    paypal: z.object({
      enabled: z.boolean().default(false),
      paypal_me_url: z.string().default(''),
      client_id: z.string().default(''),
      client_secret: z.string().default(''),
      mode: z.enum(['sandbox', 'live']).default('sandbox'),
    }).default({}),
    revolut: z.object({
      enabled: z.boolean().default(false),
      revolut_pay_url: z.string().default(''),
      api_key: z.string().default(''),
      mode: z.enum(['sandbox', 'live']).default('sandbox'),
    }).default({}),
    stripe: z.object({
      enabled: z.boolean().default(false),
      secret_key: z.string().default(''),
      webhook_secret: z.string().default(''),
      checkout_mode: z.enum(['hosted', 'embedded']).default('hosted'),
    }).default({}),
  }).passthrough(),

  'marketing.defaults': z.object({
    default_channels: z.array(z.string()).default([]),
    default_kpis: z.array(z.string()).default([]),
    default_budget: z.number().nonnegative().default(0),
  }).passthrough(),

  'whatsapp': z.object({
    default_ai_mode: z.enum(['off', 'triage', 'auto_reply']).default('off'),
    // First-contact GDPR disclaimer template. Empty string falls back to the
    // hardcoded default in `apps/api/src/lib/whatsapp-disclaimer.ts`.
    first_contact_disclaimer: z.string().default(''),
    // Admin-curated quick reply snippets shown in the WhatsApp composer.
    quick_replies: z
      .array(
        z.object({
          label: z.string().min(1).max(60),
          text: z.string().min(1).max(2000),
        }),
      )
      .default([]),
    // Override of the AI triage system prompt. Empty string falls back to
    // TRIAGE_SYSTEM_PROMPT_DEFAULT in `apps/api/src/lib/ai/prompts/whatsapp.ts`.
    ai_system_prompt: z.string().default(''),
  }).passthrough(),

  // Impostazioni proprie del preventivo: diciture fiscali, bollo, contratto e
  // materiali di default. Fornitore, logo, colore e banca stanno nel profilo
  // aziendale e nei conti (migrazione 187); le chiavi sconosciute si scartano.
  'quote.settings': z.object({
    nota_iva: z.string().default("Regime forfettario ai sensi dell'art. 1, commi 54–89, L. 190/2014 e successive modifiche. Operazione senza applicazione IVA ex art. 1, comma 58, L. 190/2014. Ritenuta d'acconto non applicata ai sensi dell'art. 1, comma 67, L. 190/2014."),
    marca_bollo_nota: z.string().default('Su importi superiori a € 77,47 verrà applicata marca da bollo da € 2,00 come previsto dalla normativa vigente.'),
    soglia_bollo: z.number().default(77.47),
    importo_bollo: z.number().default(2.00),

    // Contratto
    foro_competente: z.string().default('Tribunale di Frosinone'),
    clausole_vessatorie: z.array(z.number()).default(DEFAULT_CLAUSOLE_VESSATORIE),
    contratto_articoli: z.array(z.string()).default(DEFAULT_CONTRACT_ARTICLES),

    // Editor
    materiali_default: z.array(z.string()).default(['Logo (vettoriale)', 'Testi / Copy', 'Foto / Immagini', 'Accessi (hosting, dominio)']),
  }),

  // Audit C-013/C-014: site marketing surface that the public sito-v3 reads
  // through /api/public/site-config. Lets admin edit brand/description/
  // social/geo/cal without a code change + redeploy. Contact email/phone/
  // address/vat live in 'business.profile' (the company profile: same data
  // on PDFs, XML and the public footer). All strings default to empty so
  // the consumer (see apps/sito-v3/src/lib/site-config.ts) can fall back
  // to data/site.ts when nothing has been set yet.
  'site.public': z.object({
    brand: z.string().default(''),
    description: z.string().default(''),
    cal: z.string().default(''),
    social: z
      .array(
        z.object({
          label: z.string().min(1).max(60),
          url: z.string().url(),
          icon: z.string().max(60).optional(),
        }),
      )
      .default([]),
    geo: z.object({
      lat: z.number().optional(),
      lng: z.number().optional(),
      city: z.string().optional(),
      province: z.string().optional(),
      region: z.string().optional(),
      country: z.string().optional(),
      postalCode: z.string().optional(),
    }).default({}),
  }).passthrough(),
} as const;

export type SettingKey = keyof typeof settingsSchemas;
export const SETTINGS_KEYS = Object.keys(settingsSchemas) as SettingKey[];

export function isSettingKey(value: string): value is SettingKey {
  return value in settingsSchemas;
}

/** Valore validato (forma di output dello schema) di un'impostazione. */
export type SettingValue<K extends SettingKey> = z.output<(typeof settingsSchemas)[K]>;

export function getDefaultSettingValue<K extends SettingKey>(key: K): SettingValue<K> {
  return settingsSchemas[key].parse({}) as SettingValue<K>;
}

export function validateSettingValue<K extends SettingKey>(key: K, value: unknown): z.SafeParseReturnType<unknown, SettingValue<K>> {
  return settingsSchemas[key].safeParse(value) as z.SafeParseReturnType<unknown, SettingValue<K>>;
}
