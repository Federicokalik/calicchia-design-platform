/**
 * Fatture elettroniche (fase 4) lato admin: tipi delle risposte di
 * /api/einvoices, etichette italiane, chiamate e piccoli calcoli per le
 * anteprime. Importi in centesimi interi, date `YYYY-MM-DD` (Roma), come il
 * registro dei soldi (lib/money).
 */

import { toast } from 'sonner';
import { apiFetch, apiFetchRaw, type ApiError } from '@/lib/api';
import type { BadgeVariant, PaymentMethod } from '@/lib/money';
import { STATUS } from '@/lib/status';

export { formatDateTime } from '@/lib/format';

// ─── Tipi ───────────────────────────────

export type EInvoiceStatus = 'draft' | 'issued' | 'sent' | 'delivered' | 'not_delivered' | 'rejected' | 'imported';
export type DocumentType = 'TD01' | 'TD04';

export interface EInvoiceLine {
  description: string;
  quantity: number;
  unit_price_cents: number;
  amount_cents: number;
  kind: 'service' | 'stamp_duty';
}

export interface SdiError {
  code: string;
  description: string;
  hint?: string | null;
}

export interface SdiHistoryEntry {
  id: string;
  provider_ref?: string;
  state: string;
  at: string;
  description?: string | null;
  errors?: SdiError[];
}

export interface CustomerSnapshot {
  name?: string | null;
  vat_number?: string | null;
  fiscal_code?: string | null;
  sdi_code?: string | null;
  pec_email?: string | null;
  is_company?: boolean;
  email?: string | null;
  billing_emails?: string[];
  address?: {
    street?: string | null;
    postal_code?: string | null;
    city?: string | null;
    province?: string | null;
    country?: string | null;
  } | null;
}

export interface EInvoice {
  id: string;
  document_type: DocumentType;
  status: EInvoiceStatus;
  year: number | null;
  seq: number | null;
  /** Serie di numerazione ("{n}-{yyyy}-FE"). */
  series?: string | null;
  /** xml: fattura elettronica; paper: cartacea importata dal PDF. */
  format?: 'xml' | 'paper';
  number: string | null;
  issue_date: string | null;
  customer_id: string | null;
  customer_name?: string | null;
  customer_snapshot: CustomerSnapshot | null;
  project_id: string | null;
  proforma_id: string | null;
  related_invoice_id: string | null;
  line_items: EInvoiceLine[];
  subtotal_cents: number;
  stamp_duty_cents: number;
  total_cents: number;
  total: number;
  stamp_duty_virtual: boolean;
  payment_method: string | null;
  payment_details: { due_date?: string | null } | null;
  causale: string | null;
  notes: string | null;
  provider: string | null;
  provider_ref: string | null;
  sdi_identifier: string | null;
  sdi_state: string | null;
  sdi_state_label: string | null;
  sdi_state_at: string | null;
  sdi_message: string | null;
  sdi_errors: SdiError[];
  sdi_history: SdiHistoryEntry[];
  xml_filename: string | null;
  xml_url: string | null;
  pdf_url: string | null;
  issued_at: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  imported_from: string | null;
  courtesy_sent_at: string | null;
  courtesy_sent_to: string[] | null;
  created_at: string;
  updated_at: string;
}

export interface EInvoiceList {
  invoices: EInvoice[];
  total: number;
}

export interface ProviderInfo {
  name: 'invoicetronic' | 'manual';
  transmits: boolean;
  sandbox: boolean;
}

export interface EInvoiceSummary {
  year: number;
  counts: { drafts: number; to_send: number; in_transit: number; rejected: number; courtesy_missing: number };
  invoiced_cents: number;
  credited_cents: number;
  invoices: number;
  credit_notes: number;
  next_seq: number;
  uninvoiced_payments: number;
  uninvoiced_cents: number;
  received_to_review: number;
  provider: ProviderInfo;
}

export interface UninvoicedPayment {
  id: string;
  customer_id: string | null;
  project_id: string | null;
  customer_name: string | null;
  invoice_timing: InvoiceTiming | null;
  amount_cents: number;
  refunded_cents: number;
  uninvoiced_cents: number;
  received_on: string;
  method: PaymentMethod;
  source: string;
  description: string | null;
  has_draft: boolean;
}

export interface EInvoiceDetail {
  invoice: EInvoice;
  customer: { id: string; name: string | null; invoice_timing: InvoiceTiming } | null;
  payments: Array<{
    id: string;
    amount_cents: number;
    payment_cents: number;
    received_on: string;
    method: PaymentMethod;
    description: string | null;
  }>;
  credit_notes: Array<{ id: string; number: string | null; status: EInvoiceStatus; issue_date: string | null; total_cents: number }>;
  related_invoice: { id: string; number: string | null; issue_date: string | null; total_cents: number } | null;
}

export type ReceivedStatus = 'to_review' | 'confirmed' | 'ignored';

export interface ReceivedLine {
  description: string;
  quantity: number;
  unit_price_cents: number;
  amount_cents: number;
  vat_rate: number;
  natura: string | null;
}

export interface ReceivedDocumentSummary {
  document_type: string;
  number: string;
  date: string;
  total_cents: number;
  taxable_cents: number;
  tax_cents: number;
  causale: string | null;
  lines: ReceivedLine[];
}

export interface ReceivedInvoice {
  id: string;
  provider: string;
  sdi_identifier: string | null;
  document_type: string | null;
  supplier_vat: string | null;
  supplier_name: string | null;
  number: string | null;
  issue_date: string | null;
  total_cents: number | null;
  currency: string;
  status: ReceivedStatus;
  expense_id: string | null;
  received_at: string | null;
  xml_filename: string | null;
  xml_url: string | null;
  summary: { documents?: ReceivedDocumentSummary[]; parse_error?: string } | null;
  created_at: string;
}

export type ImportAction = 'import' | 'duplicate' | 'conflict' | 'received' | 'received_duplicate' | 'skip';

export interface ImportItem {
  file: string;
  action: ImportAction;
  reason?: string;
  document_type?: string;
  number?: string;
  date?: string;
  year?: number;
  seq?: number | null;
  /** Serie di numerazione ("{n}-{yyyy}-FE"). */
  series?: string | null;
  total_cents?: number;
  counterpart?: string | null;
  counterpart_vat?: string | null;
  customer_id?: string | null;
  customer_name?: string | null;
  /** Cessionario non tra i clienti: si crea se "Crea i clienti mancanti" è attivo. */
  new_customer?: CustomerDraft | null;
  payment_ids?: string[];
  sdi_state?: string | null;
}

export interface CustomerDraft {
  name: string;
  kind: 'company' | 'individual';
  vat_number: string | null;
  fiscal_code: string | null;
}

export interface ImportPreview {
  items: ImportItem[];
  counts: Record<ImportAction, number>;
  receipts: number;
  next_numbers: Array<{ year: number; series: string; next_seq: number }>;
  suggested_template: string | null;
  current_template: string;
}

export interface ImportResult extends ImportPreview {
  imported: number;
  received_imported: number;
  customers_created: number;
  template_applied: string | null;
}

// ─── Import fatture cartacee (PDF) ───────────────────────────────

export type PaperAction = 'import' | 'duplicate' | 'conflict' | 'skip';

export interface PaperItem {
  file: string;
  sha256: string;
  action: PaperAction;
  reason?: string;
  number: string | null;
  year: number | null;
  seq: number | null;
  series: string | null;
  date: string | null;
  total_cents: number | null;
  stamp_duty_cents: number;
  customer_id: string | null;
  customer_name: string | null;
  new_customer: CustomerDraft | null;
}

export interface PaperPreview {
  items: PaperItem[];
  counts: Record<PaperAction, number>;
}

export interface PaperRow {
  sha256: string;
  number: string;
  date: string;
  total_cents: number;
  stamp_duty_cents?: number;
  description?: string | null;
  customer_id?: string | null;
  new_customer?: { name: string; kind?: 'company' | 'individual'; vat_number?: string | null; fiscal_code?: string | null } | null;
}

export interface UnlinkedGroup {
  key: string;
  name: string;
  vat_number: string | null;
  fiscal_code: string | null;
  invoices: number;
  total_cents: number;
  first_date: string | null;
  last_date: string | null;
  numbers: string[];
  match: { id: string; name: string } | null;
  draft: CustomerDraft;
}

export interface PaperResult extends PaperPreview {
  imported: number;
  customers_created: number;
}

export type InvoiceTiming = 'per_payment' | 'final';

export interface EInvoiceSettings {
  number_template: string;
  payment_method: string;
  payment_due_days: number;
  send_courtesy_email: boolean;
}

export const DEFAULT_EINVOICE_SETTINGS: EInvoiceSettings = {
  number_template: '{n}',
  payment_method: 'MP05',
  payment_due_days: 0,
  send_courtesy_email: true,
};

// ─── Etichette ───────────────────────────────

/** Stati della fattura elettronica: dalla mappa unica (lib/status.ts). */
export const STATUS_INFO = STATUS.einvoice as Record<EInvoiceStatus, { label: string; variant: BadgeVariant; hint: string }>;

/** Stati per il filtro dell'elenco, nell'ordine del ciclo di vita. */
export const STATUS_FILTERS: Array<{ value: EInvoiceStatus; label: string }> = [
  { value: 'draft', label: 'Bozze' },
  { value: 'issued', label: 'Da inviare' },
  { value: 'sent', label: 'In viaggio' },
  { value: 'rejected', label: 'Scartate' },
  { value: 'delivered', label: 'Consegnate' },
  { value: 'not_delivered', label: 'Nel cassetto fiscale' },
  { value: 'imported', label: 'Importate' },
];

export const DOCUMENT_TYPE_LABELS: Record<DocumentType, string> = {
  TD01: 'Fattura',
  TD04: 'Nota di credito',
};

/** Esiti SDI (e passaggi interni) per lo storico della fattura. */
export const SDI_STATE_LABELS: Record<string, string> = {
  InvioProvider: 'Partita verso lo SDI',
  Inviato: 'Ricevuta dallo SDI',
  Consegnato: 'Consegnata al cliente',
  NonConsegnato: 'Non consegnata',
  Scartato: 'Scartata dallo SDI',
  AccettatoDalDestinatario: 'Accettata dal destinatario',
  RifiutatoDalDestinatario: 'Rifiutata dal destinatario',
  ImpossibilitaDiRecapito: 'Nel cassetto fiscale del cliente (recapito non riuscito)',
  DecorrenzaTermini: 'Decorrenza termini',
  AttestazioneTrasmissioneFattura: 'Attestazione di trasmissione',
};

export function sdiStateTone(state: string): 'success' | 'danger' | 'warning' | 'neutral' {
  switch (state) {
    case 'Consegnato':
    case 'AccettatoDalDestinatario':
    case 'DecorrenzaTermini':
      return 'success';
    case 'Scartato':
    case 'RifiutatoDalDestinatario':
      return 'danger';
    case 'ImpossibilitaDiRecapito':
    case 'NonConsegnato':
    case 'AttestazioneTrasmissioneFattura':
      return 'warning';
    default:
      return 'neutral';
  }
}

/** Esiti che si segnano a mano (provider manuale: XML caricato sul portale). */
export const MANUAL_STATES: Array<{ value: string; label: string; hint: string }> = [
  { value: 'Consegnato', label: 'Consegnata', hint: 'Lo SDI l\'ha recapitata al cliente.' },
  {
    value: 'ImpossibilitaDiRecapito',
    label: 'Impossibilità di recapito',
    hint: 'Emessa comunque: il cliente la trova nel suo cassetto fiscale.',
  },
  { value: 'Scartato', label: 'Scartata', hint: 'Lo SDI l\'ha rifiutata: correggila e rinviala entro 5 giorni.' },
  { value: 'Inviato', label: 'Caricata, esito in attesa', hint: 'L\'hai caricata sul portale ma l\'esito non c\'è ancora.' },
];

/** Modalità di pagamento della FatturaPA (codici SDI). */
export const SDI_PAYMENT_METHODS: Array<{ value: string; label: string }> = [
  { value: 'MP05', label: 'Bonifico' },
  { value: 'MP08', label: 'Carta di pagamento' },
  { value: 'MP01', label: 'Contanti' },
  { value: 'MP02', label: 'Assegno' },
];

export function paymentMethodLabel(code: string | null | undefined): string {
  if (!code) return '—';
  return SDI_PAYMENT_METHODS.find((m) => m.value === code)?.label ?? code;
}

export const EXPENSE_CATEGORIES: Array<{ value: string; label: string }> = [
  { value: 'software', label: 'Software & SaaS' },
  { value: 'hardware', label: 'Hardware' },
  { value: 'office', label: 'Ufficio' },
  { value: 'travel', label: 'Viaggi' },
  { value: 'meals', label: 'Pasti' },
  { value: 'training', label: 'Formazione' },
  { value: 'marketing', label: 'Marketing' },
  { value: 'professional_services', label: 'Servizi professionali' },
  { value: 'utilities', label: 'Utenze' },
  { value: 'other', label: 'Altro' },
];

export const RECEIVED_STATUS: Record<ReceivedStatus, { label: string; variant: BadgeVariant }> = STATUS.einvoiceReceived;

export const IMPORT_ACTIONS: Record<ImportAction, { label: string; variant: BadgeVariant; hint: string }> = {
  import: { label: 'Da importare', variant: 'success', hint: 'Fatture e note di credito emesse che entrano nel gestionale.' },
  received: { label: 'Fattura passiva', variant: 'info', hint: 'Fatture dei fornitori: finiscono in Ricevute, da confermare come spese.' },
  conflict: { label: 'In conflitto', variant: 'danger', hint: 'Il numero si scontra con una fattura già presente: non viene importata.' },
  duplicate: { label: 'Già presente', variant: 'neutral', hint: 'Già nel gestionale o ripetuta nel caricamento: saltata.' },
  received_duplicate: { label: 'Passiva già presente', variant: 'neutral', hint: 'Già in Ricevute: saltata.' },
  skip: { label: 'Saltata', variant: 'neutral', hint: 'File che non si possono importare: il motivo è accanto a ciascuno. Le ricevute SDI si leggono a parte e danno l\'esito alle fatture.' },
};

export const IMPORT_ACTION_ORDER: ImportAction[] = ['import', 'received', 'conflict', 'duplicate', 'received_duplicate', 'skip'];

export const INVOICE_TIMING_OPTIONS: Array<{ value: InvoiceTiming; label: string; hint: string }> = [
  {
    value: 'per_payment',
    label: 'Una fattura per ogni incasso',
    hint: 'A ogni acconto o saldo registrato nasce una bozza di fattura da emettere.',
  },
  {
    value: 'final',
    label: 'Fattura unica a fine lavoro',
    hint: 'Gli incassi si accumulano in Fatture → Da fatturare: a fine lavoro li raccogli in una sola fattura.',
  },
];

// ─── Calcoli ───────────────────────────────

/** Soglia e importo della rivalsa del bollo in forfettario (il server ha l'ultima parola). */
export const STAMP_DUTY_THRESHOLD_CENTS = 7747;
export const STAMP_DUTY_CENTS = 200;

/** Anteprima dei totali di una bozza: servizi + bollo sopra 77,47 €. */
export function previewTotals(servicesCents: number): { subtotal: number; stamp: number; total: number } {
  const stamp = servicesCents > STAMP_DUTY_THRESHOLD_CENTS ? STAMP_DUTY_CENTS : 0;
  return { subtotal: servicesCents, stamp, total: servicesCents + stamp };
}

/** Numero stampato dal modello (stessa regola dell'API: {n}, {nnn}, {yyyy}, {yy}). */
export function formatInvoiceNumber(template: string | null | undefined, seq: number, year: number): string {
  const tpl = template?.trim() || '{n}';
  return tpl
    .replace(/\{(n+)\}/g, (_m, ns: string) => String(seq).padStart(ns.length, '0'))
    .replace(/\{yyyy\}/g, String(year))
    .replace(/\{yy\}/g, String(year).slice(-2));
}

/** Quantità scritta da una persona ("1", "1,5") → numero, null se non valida. */
export function parseQuantity(input: string): number | null {
  const s = input.trim().replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** "1.5" → "1,5" per mostrare una quantità. */
export function formatQuantity(q: number): string {
  return q.toLocaleString('it-IT', { maximumFractionDigits: 3 });
}

/** Righe di servizio (il bollo lo aggiunge il server). */
export function serviceLines(lines: EInvoiceLine[]): EInvoiceLine[] {
  return lines.filter((l) => l.kind !== 'stamp_duty');
}

/** Totale "con segno" per gli elenchi: la nota di credito storna. */
export function signedTotal(inv: Pick<EInvoice, 'document_type' | 'total_cents'>): number {
  return inv.document_type === 'TD04' ? -inv.total_cents : inv.total_cents;
}

/** Giorni passati da una data ISO (per i 5 giorni del rinvio dopo uno scarto). */
export function daysSince(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.floor((Date.now() - t) / 86_400_000);
}

// ─── Dati mancanti per l'emissione ───────────────────────────────

// Percorsi nel profilo aziendale (business.profile, schema annidato).
const PROFILE_FIELDS: Record<string, string> = {
  'owner.first_name': 'Nome del titolare',
  'owner.last_name': 'Cognome del titolare',
  company_name: 'Denominazione sociale',
  vat_number: 'Partita IVA',
  fiscal_code: 'Codice fiscale',
  tax_regime: 'Regime fiscale',
  'address.street': 'Via',
  'address.postal_code': 'CAP',
  'address.city': 'Comune',
  'address.province': 'Provincia',
  'address.country': 'Paese',
};

const CUSTOMER_FIELDS: Record<string, string> = {
  contact_name: 'Nome o ragione sociale',
  vat_number: 'Partita IVA o codice fiscale',
  'billing_address.street': 'Via dell\'indirizzo di fatturazione',
  'billing_address.postal_code': 'CAP',
  'billing_address.city': 'Città',
  'billing_address.province': 'Provincia',
};

export interface MissingData {
  profile: string[];
  customer: string[];
  other: string[];
}

/**
 * I campi mancanti dell'API (`business.profile.owner.last_name`,
 * `customer.billing_address.city (…)`) in italiano, divisi fra il tuo
 * profilo (Impostazioni → Profilo aziendale) e i dati del cliente.
 */
export function describeMissing(missing: unknown): MissingData | null {
  if (!Array.isArray(missing) || missing.length === 0) return null;
  const out: MissingData = { profile: [], customer: [], other: [] };
  for (const raw of missing) {
    if (typeof raw !== 'string') continue;
    const key = raw.replace(/\s*\(.*\)\s*$/, '').trim();
    if (key.startsWith('business.profile.')) {
      out.profile.push(PROFILE_FIELDS[key.slice('business.profile.'.length)] ?? raw);
    } else if (key.startsWith('customer.')) {
      out.customer.push(CUSTOMER_FIELDS[key.slice('customer.'.length)] ?? raw);
    } else {
      out.other.push(raw);
    }
  }
  return out;
}

/** Campi mancanti da un errore dell'API (422 con details.missing). */
export function missingFromError(err: unknown): MissingData | null {
  const details = (err as ApiError | null)?.details as { missing?: unknown } | undefined;
  return describeMissing(details?.missing);
}

/** Errori di validazione del provider in un errore dell'API (422/502 con `errors`). */
export function providerErrorsFromError(err: unknown): SdiError[] {
  const body = (err as ApiError | null)?.body as { errors?: unknown; send_errors?: unknown } | undefined;
  const list = Array.isArray(body?.send_errors) ? body.send_errors : Array.isArray(body?.errors) ? body.errors : [];
  return list.filter((e): e is SdiError => !!e && typeof e === 'object' && 'description' in e);
}

// ─── API ───────────────────────────────

function qs(params: Record<string, string | number | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== null && v !== undefined && v !== '') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

function send<T = unknown>(path: string, method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', body?: unknown): Promise<T> {
  return apiFetch(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
}

export interface EInvoiceListQuery {
  status?: string | null;
  year?: number | null;
  customer_id?: string | null;
  document_type?: DocumentType | null;
  q?: string | null;
  limit?: number;
  offset?: number;
}

export interface LineInput {
  description: string;
  quantity?: number;
  unit_price_cents: number;
}

export interface DraftInput {
  customer_id: string;
  project_id?: string | null;
  lines: LineInput[];
  payment_ids?: string[];
  payment_method?: string;
  causale?: string | null;
  notes?: string | null;
}

export type DraftPatch = Partial<Omit<DraftInput, 'payment_ids' | 'payment_method'>> & { payment_method?: string | null };

/** Esito di emissione/invio: la fattura e, se il provider ha rifiutato l'invio, i suoi errori. */
export interface SendOutcome {
  invoice: EInvoice;
  send_errors?: SdiError[];
}

/**
 * Emissione e invio rispondono 422 con `{ invoice, send_errors }` quando il
 * provider rifiuta la validazione: la fattura c'è (e l'emissione è
 * avvenuta), quindi non è un errore da toast ma un esito da mostrare.
 */
async function withSendErrors(p: Promise<SendOutcome>): Promise<SendOutcome> {
  try {
    return await p;
  } catch (err) {
    const body = (err as ApiError)?.body as Partial<SendOutcome> | undefined;
    if (body?.invoice && Array.isArray(body.send_errors)) return { invoice: body.invoice, send_errors: body.send_errors };
    throw err;
  }
}

function filesForm(files: File[]): FormData {
  const form = new FormData();
  for (const f of files) form.append('files', f, f.name);
  return form;
}

export const einvoiceApi = {
  list: (query: EInvoiceListQuery): Promise<EInvoiceList> => apiFetch(`/api/einvoices${qs({ ...query })}`),
  summary: (year?: number): Promise<EInvoiceSummary> => apiFetch(`/api/einvoices/summary${qs({ year })}`),
  uninvoiced: (customerId?: string | null): Promise<{ payments: UninvoicedPayment[] }> =>
    apiFetch(`/api/einvoices/uninvoiced-payments${qs({ customer_id: customerId })}`),
  get: (id: string): Promise<EInvoiceDetail> => apiFetch(`/api/einvoices/${id}`),
  create: (data: DraftInput): Promise<{ invoice: EInvoice }> => send('/api/einvoices', 'POST', data),
  fromPayments: (paymentIds: string[], lines?: LineInput[]): Promise<{ invoice: EInvoice }> =>
    send('/api/einvoices/from-payments', 'POST', { payment_ids: paymentIds, ...(lines?.length ? { lines } : {}) }),
  fromPayment: (paymentId: string): Promise<{ invoice: EInvoice }> => send(`/api/einvoices/from-payment/${paymentId}`, 'POST'),
  update: (id: string, patch: DraftPatch): Promise<{ invoice: EInvoice }> => send(`/api/einvoices/${id}`, 'PATCH', patch),
  remove: (id: string): Promise<{ deleted: boolean }> => send(`/api/einvoices/${id}`, 'DELETE'),
  issue: (id: string, body: { issue_date?: string; send?: boolean }): Promise<SendOutcome> =>
    withSendErrors(send(`/api/einvoices/${id}/issue`, 'POST', body)),
  send: (id: string): Promise<SendOutcome> => withSendErrors(send(`/api/einvoices/${id}/send`, 'POST', {})),
  sync: (id: string): Promise<{ invoice: EInvoice }> => send(`/api/einvoices/${id}/sync`, 'POST', {}),
  syncAll: (): Promise<{ sent: { checked: number; changed: number }; received: { listed: number; imported: number; failed: number } }> =>
    send('/api/einvoices/sync', 'POST', {}),
  manualState: (id: string, body: { state: string; sdi_identifier?: string | null; message?: string | null }): Promise<{ invoice: EInvoice }> =>
    send(`/api/einvoices/${id}/manual-state`, 'POST', body),
  creditNote: (id: string, body: { reason?: string; lines?: LineInput[] }): Promise<{ invoice: EInvoice }> =>
    send(`/api/einvoices/${id}/credit-note`, 'POST', body),
  courtesy: (id: string, to?: string[]): Promise<{ invoice: EInvoice; to: string[] }> =>
    send(`/api/einvoices/${id}/courtesy-email`, 'POST', to?.length ? { to: to.map((address) => ({ name: '', address })) } : {}),
  regeneratePdf: (id: string): Promise<{ invoice: EInvoice }> => send(`/api/einvoices/${id}/pdf`, 'POST', {}),
  received: (status?: ReceivedStatus | null): Promise<{ received: ReceivedInvoice[] }> =>
    apiFetch(`/api/einvoices/received${qs({ status })}`),
  confirmReceived: (id: string, body: { category: string; description?: string; deductible_percent?: number }) =>
    send(`/api/einvoices/received/${id}/confirm`, 'POST', body),
  ignoreReceived: (id: string) => send(`/api/einvoices/received/${id}/ignore`, 'POST', {}),
  importPreview: (files: File[]): Promise<ImportPreview> =>
    apiFetch('/api/einvoices/import/preview', { method: 'POST', body: filesForm(files) }),
  importApply: (files: File[], applyTemplate: boolean, createCustomers: boolean): Promise<ImportResult> =>
    apiFetch(`/api/einvoices/import/apply${qs({ apply_template: applyTemplate ? 'true' : 'false', create_customers: createCustomers ? 'true' : 'false' })}`, { method: 'POST', body: filesForm(files) }),
  unlinkedCustomers: (): Promise<{ groups: UnlinkedGroup[] }> => apiFetch('/api/einvoices/unlinked-customers'),
  linkCustomers: (items: Array<{ key: string; customer_id?: string | null; create?: boolean }>): Promise<{ linked: number; created: number }> =>
    send('/api/einvoices/link-customers', 'POST', { items }),
  linkCustomer: (id: string, customerId: string): Promise<{ invoice: EInvoice }> =>
    send(`/api/einvoices/${id}/link-customer`, 'POST', { customer_id: customerId }),
  paperPreview: (files: File[]): Promise<PaperPreview> =>
    apiFetch('/api/einvoices/import/paper/preview', { method: 'POST', body: filesForm(files) }),
  paperApply: (files: File[], rows: PaperRow[]): Promise<PaperResult> => {
    const form = filesForm(files);
    form.append('rows', JSON.stringify(rows));
    return apiFetch('/api/einvoices/import/paper/apply', { method: 'POST', body: form });
  },
};

/** Scarica XML o PDF della fattura (il PDF si genera se manca). */
export async function downloadInvoiceFile(id: string, kind: 'xml' | 'pdf'): Promise<void> {
  const res = await apiFetchRaw(`/api/einvoices/${id}/file/${kind}`);
  const disposition = res.headers.get('Content-Disposition') || '';
  const match = /filename="?([^"]+)"?/.exec(disposition);
  const filename = match?.[1] || `fattura-${id}.${kind}`;
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Scarica XML o PDF con un toast in caso di errore. */
export async function downloadWithToast(id: string, kind: 'xml' | 'pdf'): Promise<void> {
  try {
    await downloadInvoiceFile(id, kind);
  } catch (err) {
    toast.error(err instanceof Error && err.message ? err.message : `${kind.toUpperCase()} non disponibile`);
  }
}

/** Chiavi di react-query: tutte sotto 'einvoices', così un'azione le rinfresca insieme. */
export const einvoiceKeys = {
  all: ['einvoices'] as const,
  summary: (year: number) => ['einvoices', 'summary', year] as const,
  list: (query: EInvoiceListQuery) => ['einvoices', 'list', query] as const,
  detail: (id: string) => ['einvoices', 'detail', id] as const,
  uninvoiced: ['einvoices', 'uninvoiced'] as const,
  unlinked: ['einvoices', 'unlinked-customers'] as const,
  received: (status: string) => ['einvoices', 'received', status] as const,
};
