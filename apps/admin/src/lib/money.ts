/**
 * Registro dei soldi (fase 3) lato admin: tipi delle risposte di /api/money e
 * /api/tax, etichette italiane, formattazione e conversione degli importi.
 *
 * Tutti gli importi dell'API sono in centesimi interi (`*_cents`), le date
 * sono giorni `YYYY-MM-DD` nel fuso di Roma: qui non si fanno conti in euro
 * con i decimali, si converte solo per mostrare e per leggere un input.
 */

import { apiFetch } from '@/lib/api';

// ─── Tipi ───────────────────────────────

export const PAYMENT_METHODS = ['bank_transfer', 'stripe', 'paypal', 'revolut', 'cash', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export type PaymentSource = 'manual' | 'payment_link' | 'stripe' | 'paypal' | 'proforma' | 'schedule' | 'agent' | 'import';
export type ReceivableStatus = 'open' | 'partial' | 'paid' | 'overdue' | 'cancelled';
export type ReceivableKind = 'installment' | 'proforma' | 'one_off' | 'renewal' | 'subscription' | 'other';
export type ReceivableSource = 'manual' | 'schedule' | 'proforma' | 'import' | 'subscription' | 'domain';

export interface PaymentRefund {
  ref?: string | null;
  amount_cents: number;
  reason?: string | null;
  at?: string;
}

export interface LedgerPayment {
  id: string;
  customer_id: string | null;
  project_id: string | null;
  subscription_id: string | null;
  amount_cents: number;
  refunded_cents: number;
  net_cents: number;
  received_on: string;
  method: PaymentMethod;
  source: PaymentSource;
  provider: string | null;
  provider_ref: string | null;
  payer_name: string | null;
  payer_email: string | null;
  description: string;
  notes: string | null;
  voided_at: string | null;
  void_reason: string | null;
  metadata: { refunds?: PaymentRefund[]; [key: string]: unknown } | null;
  allocated_cents: number;
  unallocated_cents: number;
  created_at: string;
  customer_name?: string | null;
  project_name?: string | null;
}

export interface PaymentsResponse {
  payments: LedgerPayment[];
  count: number;
  has_more: boolean;
}

export interface PaymentAllocation {
  receivable_id: string;
  amount_cents: number;
  created_at: string;
  description: string;
  receivable_amount_cents: number;
  due_on: string | null;
}

export interface PaymentDetail {
  payment: LedgerPayment;
  allocations: PaymentAllocation[];
}

export interface Receivable {
  id: string;
  customer_id: string | null;
  project_id: string | null;
  quote_id: string | null;
  proforma_id: string | null;
  schedule_id: string | null;
  subscription_id: string | null;
  domain_id: string | null;
  description: string;
  amount_cents: number;
  due_on: string | null;
  kind: ReceivableKind;
  source: ReceivableSource;
  cancelled_at: string | null;
  cancel_reason: string | null;
  allocated_cents: number;
  outstanding_cents: number;
  status: ReceivableStatus;
  created_at: string;
  customer_name?: string | null;
  project_name?: string | null;
  proforma_number?: string | null;
}

export interface ReceivableAllocation {
  payment_id: string;
  amount_cents: number;
  created_at: string;
  received_on: string;
  method: PaymentMethod;
  description: string;
}

export interface ReceivableDetail {
  receivable: Receivable;
  allocations: ReceivableAllocation[];
}

export interface CollectedSummary {
  period: { from: string; to: string };
  total_cents: number;
  count: number;
  by_month: Array<{ month: string; total_cents: number; count: number }>;
  by_method: Array<{ method: PaymentMethod; total_cents: number; count: number }>;
  by_customer: Array<{ customer_id: string | null; customer_name: string | null; total_cents: number; count: number }>;
  by_project: Array<{ project_id: string | null; project_name: string | null; total_cents: number; count: number }>;
  unmatched_cents: number;
  unmatched_count: number;
}

export interface ReceivablesSummary {
  open_cents: number;
  open_count: number;
  overdue_cents: number;
  overdue_count: number;
  due_next_30_days_cents: number;
}

export interface MoneyKpi {
  collected: CollectedSummary;
  this_month_cents: number;
  receivables: ReceivablesSummary;
  mrr_cents: number;
  active_subscriptions: number;
}

export interface CustomerMoneySummary {
  customer_id: string;
  revenue_cents: number;
  year: number;
  year_revenue_cents: number;
  receivables: ReceivablesSummary;
}

export interface ImportCandidate {
  key: string;
  type: 'payment' | 'receivable';
  origin: 'tracker' | 'payment_link' | 'schedule' | 'proforma' | 'invoice' | 'stripe';
  origin_label: string;
  amount_cents: number;
  refunded_cents: number;
  received_on: string | null;
  due_on: string | null;
  method: PaymentMethod | null;
  provider: string | null;
  provider_ref: string | null;
  customer_id: string | null;
  customer_name: string | null;
  project_id: string | null;
  project_name: string | null;
  description: string;
  receivable:
    | { mode: 'existing'; receivable_id: string; outstanding_cents: number }
    | { mode: 'create'; amount_cents: number; description: string; due_on: string | null }
    | null;
  allocate_cents: number;
  warnings: string[];
  default_selected: boolean;
  already_imported: boolean;
}

export interface ImportPreview {
  candidates: ImportCandidate[];
  totals: {
    selected_payments_cents: number;
    by_year: Array<{ year: string; payments_cents: number; count: number }>;
  };
}

export interface ImportResult {
  imported: string[];
  skipped: Array<{ key: string; reason: string }>;
  errors: Array<{ key: string; error: string }>;
}

export interface YearTax {
  year: number;
  collected_cents: number;
  coefficient: number;
  income_cents: number;
  inps_paid_in_year_cents: number;
  taxable_cents: number;
  substitute_rate: number;
  substitute_tax_cents: number;
  inps_rate: number;
  inps_due_cents: number;
  basis: 'ledger' | 'history' | 'none';
}

export type TaxKind = 'imposta_sostitutiva' | 'inps' | 'inail' | 'camera_commercio' | 'altro';
export type TaxInstallment = 'saldo' | 'primo_acconto' | 'secondo_acconto' | 'unico' | 'rata';

export interface TaxDeadlineItem {
  kind: 'imposta_sostitutiva' | 'inps';
  installment: 'saldo' | 'primo_acconto' | 'secondo_acconto';
  reference_year: number;
  label: string;
  due_cents: number;
  paid_cents: number;
}

export interface TaxDeadline {
  date: string;
  label: string;
  items: TaxDeadlineItem[];
  due_cents: number;
  paid_cents: number;
  status: 'paid' | 'overdue' | 'upcoming' | 'nothing_due';
  amount_eur: number;
}

export interface TaxForecast {
  year: number;
  basis: 'cash';
  regime: 'forfettario' | 'ordinario' | 'none';
  taxes: {
    gross_revenue_eur: number;
    taxable_eur: number;
    irpef_eur: number;
    inps_eur: number;
    total_due_eur: number;
    plafond_eur: number;
    plafond_percent: number;
    plafond_warning: 'ok' | 'approaching' | 'exceeded';
    effective_tax_rate: number;
    regime: 'forfettario' | 'ordinario' | 'none';
    income_eur: number;
    inps_paid_in_year_eur: number;
  };
  current: YearTax;
  previous: YearTax;
  set_aside_cents: number;
  deadlines: TaxDeadline[];
  monthly_revenue: Array<{ month: string; total: number }>;
}

export interface TaxPayment {
  id: string;
  kind: TaxKind;
  installment: TaxInstallment | null;
  reference_year: number;
  paid_on: string;
  amount_cents: number;
  description: string | null;
  notes: string | null;
  created_at: string;
}

// ─── Etichette ───────────────────────────────

export type BadgeVariant = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

export const METHOD_LABELS: Record<PaymentMethod, string> = {
  bank_transfer: 'Bonifico',
  stripe: 'Carta (Stripe)',
  paypal: 'PayPal',
  revolut: 'Revolut',
  cash: 'Contanti',
  other: 'Altro',
};

export const RECEIVABLE_STATUS: Record<ReceivableStatus, { label: string; variant: BadgeVariant }> = {
  open: { label: 'Aperto', variant: 'info' },
  partial: { label: 'Parziale', variant: 'warning' },
  paid: { label: 'Pagato', variant: 'success' },
  overdue: { label: 'Scaduto', variant: 'danger' },
  cancelled: { label: 'Annullato', variant: 'neutral' },
};

export const PAYMENT_SOURCE_LABELS: Record<PaymentSource, string> = {
  manual: 'Registrato a mano',
  payment_link: 'Link di pagamento',
  stripe: 'Stripe',
  paypal: 'PayPal',
  proforma: 'Proforma',
  schedule: 'Rata',
  agent: 'Assistente',
  import: 'Import dello storico',
};

export const RECEIVABLE_SOURCE_LABELS: Record<ReceivableSource, string> = {
  manual: 'Manuale',
  schedule: 'Rata',
  proforma: 'Proforma',
  import: 'Importato',
  subscription: 'Abbonamento',
  domain: 'Dominio',
};

/** Incassi arrivati da un provider: il rimborso si fa dal link di pagamento. */
export const ONLINE_SOURCES: readonly PaymentSource[] = ['payment_link', 'stripe', 'paypal'];
/** Incassi di cui si possono cambiare importo, data e metodo. */
export const EDITABLE_SOURCES: readonly PaymentSource[] = ['manual', 'agent', 'import'];

export const TAX_KIND_LABELS: Record<TaxKind, string> = {
  imposta_sostitutiva: 'Imposta sostitutiva',
  inps: 'Contributi INPS',
  inail: 'INAIL',
  camera_commercio: 'Camera di commercio',
  altro: 'Altro',
};

export const TAX_INSTALLMENT_LABELS: Record<TaxInstallment, string> = {
  saldo: 'Saldo',
  primo_acconto: '1° acconto',
  secondo_acconto: '2° acconto',
  unico: 'Unico',
  rata: 'Rata',
};

export const DEADLINE_STATUS: Record<TaxDeadline['status'], { label: string; variant: BadgeVariant }> = {
  paid: { label: 'Versato', variant: 'success' },
  overdue: { label: 'Scaduto', variant: 'danger' },
  upcoming: { label: 'Da versare', variant: 'warning' },
  nothing_due: { label: 'Niente da versare', variant: 'neutral' },
};

/** Stato dell'abbinamento di un incasso ai crediti. */
export function allocationState(p: LedgerPayment): { label: string; variant: BadgeVariant } {
  if (p.voided_at) return { label: 'Annullato', variant: 'neutral' };
  if (p.net_cents <= 0) return { label: 'Rimborsato', variant: 'neutral' };
  if (!p.customer_id) return { label: 'Senza cliente', variant: 'warning' };
  if (p.allocated_cents >= p.net_cents) return { label: 'Abbinato', variant: 'success' };
  if (p.allocated_cents > 0) return { label: 'In parte', variant: 'warning' };
  return { label: 'Non abbinato', variant: 'neutral' };
}

// ─── Formattazione ───────────────────────────────

// useGrouping 'always': in italiano il CLDR raggruppa solo da 5 cifre ("2379,00 €"),
// qui si vuole "2.379,00 €" come nei documenti. L'opzione è ES2023: il lib di
// TypeScript (ES2020) la tipizza ancora come booleano.
const EUR = new Intl.NumberFormat('it-IT', {
  style: 'currency',
  currency: 'EUR',
  useGrouping: 'always' as unknown as boolean,
});

/** 123456 → "1.234,56 €". */
export function formatCents(cents: number | null | undefined): string {
  return EUR.format(Math.round(Number(cents ?? 0)) / 100);
}

/** Centesimi → testo per un input ("1234,56", senza separatore delle migliaia). */
export function centsToInput(cents: number | null | undefined): string {
  if (cents == null || !Number.isFinite(cents)) return '';
  const abs = Math.abs(Math.round(cents));
  const euros = Math.floor(abs / 100);
  const rest = abs % 100;
  return `${cents < 0 ? '-' : ''}${euros}${rest ? `,${String(rest).padStart(2, '0')}` : ''}`;
}

/**
 * Importo scritto da una persona → centesimi interi, senza passare dai
 * decimali in virgola mobile. Accetta "1.234,56", "1234,56", "1234.56",
 * "1 234", "€ 50". Restituisce null se non è un importo valido.
 */
export function parseEuroToCents(input: string): number | null {
  let s = input.replace(/[€\s]/g, '');
  if (!s) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    // Il separatore che compare per ultimo è quello dei decimali.
    s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lastComma >= 0) {
    s = s.replace(',', '.');
  } else if (lastDot >= 0 && /^\d{1,3}(\.\d{3})+$/.test(s)) {
    // "1.234" o "12.345.678": punti delle migliaia (un importo non ha 3 decimali).
    s = s.replace(/\./g, '');
  }
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || 0);
  return Number.isSafeInteger(cents) ? cents : null;
}

/** "2026-12-03" → Date locale a mezzogiorno (nessuno slittamento di fuso). */
export function dayToDate(day: string): Date {
  const [y, m, d] = day.slice(0, 10).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12);
}

/** "2026-12-03" → "3 dic 2026" (o con le opzioni date). */
export function formatDay(day: string | null | undefined, options?: Intl.DateTimeFormatOptions): string {
  if (!day) return '—';
  return dayToDate(day).toLocaleDateString('it-IT', options ?? { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Oggi nel fuso di Roma, YYYY-MM-DD. */
export function romeToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function currentYear(): number {
  return Number(romeToday().slice(0, 4));
}

/** "2026-03" → "mar" (o "marzo 2026" con long). */
export function formatMonth(month: string, long = false): string {
  const d = dayToDate(`${month.slice(0, 7)}-01`);
  return d.toLocaleDateString('it-IT', long ? { month: 'long', year: 'numeric' } : { month: 'short' });
}

/** "1 credito", "3 crediti": evita "1 crediti" (audit §9.4). */
export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Percentuale da un rapporto: 0.2607 → "26,07%". */
export function formatRate(rate: number): string {
  return `${(rate * 100).toLocaleString('it-IT', { maximumFractionDigits: 2 })}%`;
}

// ─── Periodi del registro ───────────────────────────────

export type PeriodPreset = 'month' | 'year' | 'last12' | 'prevYear' | 'all' | 'custom';

export const PERIOD_LABELS: Record<PeriodPreset, string> = {
  month: 'Questo mese',
  year: "Quest'anno",
  last12: 'Ultimi 12 mesi',
  prevYear: 'Anno scorso',
  all: 'Tutto',
  custom: 'Date a scelta',
};

export function periodRange(preset: PeriodPreset, custom?: { from: string; to: string }): { from: string | null; to: string | null } {
  const today = romeToday();
  const year = Number(today.slice(0, 4));
  switch (preset) {
    case 'month':
      return { from: `${today.slice(0, 7)}-01`, to: today };
    case 'year':
      return { from: `${year}-01-01`, to: `${year}-12-31` };
    case 'last12': {
      const d = dayToDate(today);
      d.setFullYear(d.getFullYear() - 1);
      d.setDate(d.getDate() + 1);
      const from = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return { from, to: today };
    }
    case 'prevYear':
      return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` };
    case 'custom':
      return { from: custom?.from || null, to: custom?.to || null };
    default:
      return { from: null, to: null };
  }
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

export interface PaymentsQuery {
  from?: string | null;
  to?: string | null;
  customer_id?: string | null;
  project_id?: string | null;
  method?: PaymentMethod | null;
  view?: 'all' | 'unmatched' | 'unallocated' | 'voided';
  q?: string | null;
  limit?: number;
  offset?: number;
}

export const fetchPayments = (query: PaymentsQuery): Promise<PaymentsResponse> =>
  apiFetch(`/api/money/payments${qs({ ...query })}`);

export const fetchPayment = (id: string): Promise<PaymentDetail> => apiFetch(`/api/money/payments/${id}`);

export interface ReceivablesQuery {
  status?: 'outstanding' | 'overdue' | 'paid' | 'cancelled' | 'all';
  customer_id?: string | null;
  project_id?: string | null;
}

export const fetchReceivables = (query: ReceivablesQuery): Promise<{ receivables: Receivable[] }> =>
  apiFetch(`/api/money/receivables${qs({ ...query })}`);

export const fetchReceivable = (id: string): Promise<ReceivableDetail> => apiFetch(`/api/money/receivables/${id}`);

export const fetchSuggestions = (q: { customer_id?: string | null; project_id?: string | null; amount_cents?: number | null }): Promise<{ receivables: Receivable[] }> =>
  apiFetch(`/api/money/receivables/suggest${qs(q)}`);

export const fetchKpi = (q: { from?: string; to?: string; customer_id?: string; project_id?: string } = {}): Promise<MoneyKpi> =>
  apiFetch(`/api/money/kpi${qs(q)}`);

export const fetchCustomerSummary = (customerId: string): Promise<CustomerMoneySummary> =>
  apiFetch(`/api/money/customers/${customerId}/summary`);

export const fetchTaxForecast = (year?: number): Promise<TaxForecast> =>
  apiFetch(`/api/tax/forecast${qs({ year })}`);

export const fetchTaxPayments = (year?: number): Promise<{ payments: TaxPayment[] }> =>
  apiFetch(`/api/tax/payments${qs({ year })}`);

function send(path: string, method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', body?: unknown) {
  return apiFetch(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
}

export interface NewPayment {
  amount_cents: number;
  received_on: string;
  method: PaymentMethod;
  customer_id?: string | null;
  project_id?: string | null;
  description?: string;
  notes?: string | null;
  payer_name?: string | null;
  allocations?: Array<{ receivable_id: string; amount_cents?: number }>;
}

export const moneyApi = {
  createPayment: (data: NewPayment): Promise<{ payment: LedgerPayment; allocated: Array<{ receivable_id: string; amount_cents: number }> }> =>
    send('/api/money/payments', 'POST', data),
  updatePayment: (id: string, data: Partial<Pick<LedgerPayment, 'customer_id' | 'project_id' | 'description' | 'notes' | 'received_on' | 'method' | 'amount_cents'>>) =>
    send(`/api/money/payments/${id}`, 'PATCH', data),
  voidPayment: (id: string, reason: string) => send(`/api/money/payments/${id}/void`, 'POST', { reason }),
  refundPayment: (id: string, amount_cents: number, reason?: string) =>
    send(`/api/money/payments/${id}/refund`, 'POST', { amount_cents, ...(reason ? { reason } : {}) }),
  allocate: (id: string, receivable_id: string, amount_cents?: number) =>
    send(`/api/money/payments/${id}/allocations`, 'POST', { receivable_id, ...(amount_cents ? { amount_cents } : {}) }),
  removeAllocation: (id: string, receivableId: string) => send(`/api/money/payments/${id}/allocations/${receivableId}`, 'DELETE'),
  createReceivable: (data: { customer_id: string; project_id?: string | null; description: string; amount_cents: number; due_on?: string | null; kind?: ReceivableKind }) =>
    send('/api/money/receivables', 'POST', data),
  updateReceivable: (id: string, data: { description?: string; amount_cents?: number; due_on?: string | null; project_id?: string | null }) =>
    send(`/api/money/receivables/${id}`, 'PATCH', data),
  cancelReceivable: (id: string, reason: string) => send(`/api/money/receivables/${id}/cancel`, 'POST', { reason }),
  importPreview: (): Promise<ImportPreview> => apiFetch('/api/money/import/preview'),
  importApply: (keys: string[]): Promise<ImportResult> => send('/api/money/import/apply', 'POST', { keys }),
  createTaxPayment: (data: Omit<TaxPayment, 'id' | 'created_at'>) => send('/api/tax/payments', 'POST', data),
  updateTaxPayment: (id: string, data: Partial<Omit<TaxPayment, 'id' | 'created_at'>>) => send(`/api/tax/payments/${id}`, 'PUT', data),
  deleteTaxPayment: (id: string) => send(`/api/tax/payments/${id}`, 'DELETE'),
};

/** Crediti scelti in un elenco con l'importo da abbinare a ciascuno (testo digitato). */
export type AllocationDraft = Record<string, string>;

/**
 * Controlla gli abbinamenti scelti: ogni importo > 0 e non oltre il residuo
 * del credito, il totale non oltre quanto c'è da abbinare dell'incasso.
 */
export function draftToAllocations(
  draft: AllocationDraft,
  receivables: Receivable[],
  availableCents: number,
): { allocations: Array<{ receivable_id: string; amount_cents: number }>; totalCents: number; error: string | null } {
  const byId = new Map(receivables.map((r) => [r.id, r]));
  const allocations: Array<{ receivable_id: string; amount_cents: number }> = [];
  let error: string | null = null;
  for (const [id, text] of Object.entries(draft)) {
    const r = byId.get(id);
    if (!r) continue;
    const cents = parseEuroToCents(text);
    if (cents === null || cents <= 0) {
      error ??= `Importo non valido per "${r.description}"`;
      continue;
    }
    if (cents > r.outstanding_cents) error ??= `"${r.description}": al massimo ${formatCents(r.outstanding_cents)}`;
    allocations.push({ receivable_id: id, amount_cents: cents });
  }
  const totalCents = allocations.reduce((s, a) => s + a.amount_cents, 0);
  if (!error && totalCents > availableCents) error = `Abbini ${formatCents(totalCents)} ma l'incasso ne ha ${formatCents(availableCents)}`;
  return { allocations, totalCents, error };
}

/** Un credito di rata o proforma si modifica dalla sua scheda, non da qui. */
export function isReceivableReadOnly(r: Receivable): boolean {
  return Boolean(r.schedule_id || r.proforma_id);
}

/** Nome mostrato di un cliente (come l'API: ragione sociale, poi referente). */
export function customerDisplayName(c: { company_name?: string | null; contact_name?: string | null } | null | undefined): string {
  return c?.company_name || c?.contact_name || '';
}
