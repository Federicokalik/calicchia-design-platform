/**
 * Registro unico dei soldi (fase 3, migrazione 179).
 *
 *  - payments: ogni euro entrato è una riga, in centesimi, con la data
 *    dell'incasso (per cassa). Idempotente per (provider, provider_ref): lo
 *    stesso evento di Stripe/PayPal, la stessa proforma o la stessa riga
 *    importata non producono mai due incassi.
 *  - receivables: cosa mi devono e quando. Rate e proforma emesse li generano
 *    con un trigger; gli altri si creano da qui.
 *  - payment_allocations: quale incasso paga quale credito. Lo stato del
 *    credito è calcolato (vista receivable_balances).
 *
 * Tutti i percorsi che registrano denaro (link di pagamento, webhook,
 * proforma, incasso manuale, assistente) passano da recordPayment().
 */

import { sql } from '../../db';
import { logger } from '../logger';

const log = logger.child({ scope: 'money-ledger' });

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tx di postgres-js
export type Tx = any;

export const PAYMENT_METHODS = ['bank_transfer', 'stripe', 'paypal', 'revolut', 'cash', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_SOURCES = ['manual', 'payment_link', 'stripe', 'paypal', 'proforma', 'schedule', 'agent', 'import'] as const;
export type PaymentSource = (typeof PAYMENT_SOURCES)[number];

export const RECEIVABLE_KINDS = ['installment', 'proforma', 'one_off', 'renewal', 'subscription', 'other'] as const;
export type ReceivableKind = (typeof RECEIVABLE_KINDS)[number];

export class LedgerError extends Error {
  constructor(message: string, public status: 400 | 404 | 409 | 422 = 400) {
    super(message);
    this.name = 'LedgerError';
  }
}

export interface PaymentRow {
  id: string;
  customer_id: string | null;
  project_id: string | null;
  subscription_id: string | null;
  amount_cents: number;
  refunded_cents: number;
  net_cents: number;
  currency: string;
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
  metadata: Record<string, unknown>;
  allocated_cents: number;
  unallocated_cents: number;
  created_at: string;
}

export interface ReceivableRow {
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
  source: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
  allocated_cents: number;
  outstanding_cents: number;
  status: 'open' | 'partial' | 'paid' | 'overdue' | 'cancelled';
  created_at: string;
}

// ─── Conversioni ───────────────────────────────

/** Euro (numero o stringa NUMERIC) → centesimi interi, arrotondati. */
export function toCents(euro: number | string | null | undefined): number {
  const n = typeof euro === 'string' ? Number(euro) : euro ?? 0;
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

export function fromCents(cents: number | string | null | undefined): number {
  return Math.round(Number(cents ?? 0)) / 100;
}

/** Metodo di pagamento da testo libero (proforma: "bonifico", "carta"...). */
export function methodFromText(text: string | null | undefined): PaymentMethod {
  const t = (text ?? '').toLowerCase();
  if (!t) return 'other';
  if ((PAYMENT_METHODS as readonly string[]).includes(t)) return t as PaymentMethod;
  if (/bonifico|bank|iban|sepa/.test(t)) return 'bank_transfer';
  if (/revolut/.test(t)) return 'revolut';
  if (/paypal/.test(t)) return 'paypal';
  if (/stripe|carta|card/.test(t)) return 'stripe';
  if (/contant|cash/.test(t)) return 'cash';
  return 'other';
}

/** Data YYYY-MM-DD nel fuso di Roma (le date di incasso sono giorni, non istanti). */
export function romeDate(value: string | Date | null | undefined = new Date()): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = value instanceof Date ? value : new Date(value ?? Date.now());
  if (Number.isNaN(d.getTime())) throw new LedgerError('Data non valida');
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** Cliente di un progetto (per gli incassi che conoscono solo il progetto). */
export async function customerForProject(projectId: string | null | undefined, tx: Tx = sql): Promise<string | null> {
  if (!projectId) return null;
  const [row] = await tx`SELECT customer_id FROM client_projects WHERE id = ${projectId}` as Array<{ customer_id: string | null }>;
  return row?.customer_id ?? null;
}

// ─── Letture ───────────────────────────────

function mapPayment(r: Record<string, unknown>): PaymentRow {
  const amount = Number(r.amount_cents);
  const refunded = Number(r.refunded_cents ?? 0);
  const allocated = Number(r.allocated_cents ?? 0);
  return {
    ...(r as unknown as PaymentRow),
    amount_cents: amount,
    refunded_cents: refunded,
    net_cents: amount - refunded,
    allocated_cents: allocated,
    unallocated_cents: r.voided_at ? 0 : Math.max(amount - refunded - allocated, 0),
    received_on: typeof r.received_on === 'string' ? r.received_on : romeDate(r.received_on as Date),
  };
}

function mapReceivable(r: Record<string, unknown>): ReceivableRow {
  return {
    ...(r as unknown as ReceivableRow),
    amount_cents: Number(r.amount_cents),
    allocated_cents: Number(r.allocated_cents ?? 0),
    outstanding_cents: Number(r.outstanding_cents ?? 0),
    due_on: r.due_on ? (typeof r.due_on === 'string' ? r.due_on : romeDate(r.due_on as Date)) : null,
  };
}

export async function getPayment(id: string, tx: Tx = sql, lock = false): Promise<PaymentRow | null> {
  const lockClause = lock ? tx`FOR UPDATE OF p` : tx``;
  const [row] = await tx`
    SELECT p.*, COALESCE((SELECT SUM(a.amount_cents) FROM payment_allocations a WHERE a.payment_id = p.id), 0)::bigint AS allocated_cents
    FROM payments p WHERE p.id = ${id} ${lockClause}
  `;
  return row ? mapPayment(row) : null;
}

export async function getReceivable(id: string, tx: Tx = sql, lock = false): Promise<ReceivableRow | null> {
  if (lock) await tx`SELECT id FROM receivables WHERE id = ${id} FOR UPDATE`;
  const [row] = await tx`
    SELECT r.*, b.allocated_cents, b.outstanding_cents, b.status
    FROM receivables r JOIN receivable_balances b ON b.receivable_id = r.id
    WHERE r.id = ${id}
  `;
  return row ? mapReceivable(row) : null;
}

export async function receivableForSchedule(scheduleId: string, tx: Tx = sql): Promise<string | null> {
  const [row] = await tx`SELECT id FROM receivables WHERE schedule_id = ${scheduleId}` as Array<{ id: string }>;
  return row?.id ?? null;
}

export async function receivableForProforma(proformaId: string, tx: Tx = sql): Promise<string | null> {
  const [row] = await tx`SELECT id FROM receivables WHERE proforma_id = ${proformaId}` as Array<{ id: string }>;
  return row?.id ?? null;
}

// ─── Registrazione degli incassi ───────────────────────────────

export interface RecordPaymentInput {
  amountCents: number;
  /** Data dell'incasso (YYYY-MM-DD o istante, convertito nel giorno di Roma). */
  receivedOn: string | Date;
  method: PaymentMethod;
  source: PaymentSource;
  /** Con providerRef: chiave di idempotenza (es. 'stripe' + payment intent). */
  provider?: string | null;
  providerRef?: string | null;
  customerId?: string | null;
  projectId?: string | null;
  subscriptionId?: string | null;
  payerName?: string | null;
  payerEmail?: string | null;
  description?: string | null;
  notes?: string | null;
  metadata?: Record<string, unknown>;
  createdBy?: string | null;
  /** Crediti da pagare con questo incasso, in ordine. Senza importo: il massimo possibile. */
  allocations?: Array<{ receivableId: string; amountCents?: number }>;
}

export interface RecordPaymentResult {
  payment: PaymentRow;
  /** false se l'incasso c'era già (stesso provider_ref): nessun doppio conteggio. */
  created: boolean;
  allocated: Array<{ receivable_id: string; amount_cents: number }>;
}

/**
 * Registra un incasso (idempotente su provider + providerRef) e lo abbina ai
 * crediti indicati. Se l'incasso esisteva già completa cliente/progetto
 * mancanti e aggiunge gli abbinamenti che non ci sono ancora (es. il payment
 * intent di Stripe arriva prima del checkout che conosce la rata).
 */
export async function recordPayment(input: RecordPaymentInput, outerTx?: Tx): Promise<RecordPaymentResult> {
  const run = async (tx: Tx): Promise<RecordPaymentResult> => {
    const amount = Math.round(input.amountCents);
    if (!Number.isFinite(amount) || amount <= 0) throw new LedgerError('L\'importo dell\'incasso deve essere maggiore di zero');
    if (!(PAYMENT_METHODS as readonly string[]).includes(input.method)) throw new LedgerError(`Metodo non valido: ${input.method}`);
    if (!(PAYMENT_SOURCES as readonly string[]).includes(input.source)) throw new LedgerError(`Origine non valida: ${input.source}`);
    const providerRef = input.providerRef?.trim() || null;
    const provider = providerRef ? (input.provider?.trim() || input.source) : null;
    const receivedOn = romeDate(input.receivedOn);
    const customerId = input.customerId ?? (await customerForProject(input.projectId, tx));

    let created = false;
    let paymentId: string | null = null;
    if (providerRef) {
      const [existing] = await tx`
        SELECT id FROM payments WHERE provider = ${provider} AND provider_ref = ${providerRef} FOR UPDATE
      ` as Array<{ id: string }>;
      paymentId = existing?.id ?? null;
    }

    if (!paymentId) {
      const [inserted] = await tx`
        INSERT INTO payments ${tx({
          customer_id: customerId ?? null,
          project_id: input.projectId ?? null,
          subscription_id: input.subscriptionId ?? null,
          amount_cents: amount,
          received_on: receivedOn,
          method: input.method,
          source: input.source,
          provider,
          provider_ref: providerRef,
          payer_name: input.payerName ?? null,
          payer_email: input.payerEmail ?? null,
          description: input.description?.trim() || '',
          notes: input.notes ?? null,
          metadata: tx.json(input.metadata ?? {}),
          created_by: input.createdBy ?? null,
        })}
        ON CONFLICT (provider, provider_ref) WHERE provider_ref IS NOT NULL DO NOTHING
        RETURNING id
      ` as Array<{ id: string }>;
      if (inserted) {
        paymentId = inserted.id;
        created = true;
      } else {
        // Corsa con un'altra richiesta sullo stesso provider_ref: vince la prima.
        const [row] = await tx`SELECT id FROM payments WHERE provider = ${provider} AND provider_ref = ${providerRef} FOR UPDATE` as Array<{ id: string }>;
        paymentId = row.id;
      }
    } else {
      // Arricchisce un incasso già registrato senza cambiarne l'importo.
      await tx`
        UPDATE payments SET
          customer_id = COALESCE(customer_id, ${customerId ?? null}),
          project_id = COALESCE(project_id, ${input.projectId ?? null}),
          subscription_id = COALESCE(subscription_id, ${input.subscriptionId ?? null}),
          payer_email = COALESCE(payer_email, ${input.payerEmail ?? null}),
          updated_at = now()
        WHERE id = ${paymentId}
      `;
    }

    const allocated: RecordPaymentResult['allocated'] = [];
    for (const a of input.allocations ?? []) {
      const res = await allocateTx(tx, paymentId!, a.receivableId, a.amountCents);
      if (res) allocated.push(res);
    }
    // Fase 4: bozza di fattura per il cliente "una fattura per incasso"
    // (idempotente: niente se l'incasso è già documentato).
    const { autoDraftForPayment } = await import('../einvoice/service');
    await autoDraftForPayment(tx, paymentId!);
    const payment = (await getPayment(paymentId!, tx))!;
    return { payment, created, allocated };
  };
  return outerTx ? run(outerTx) : sql.begin(run) as Promise<RecordPaymentResult>;
}

/**
 * Abbina (una parte di) un incasso a un credito. Importo di default: il
 * massimo fra residuo del credito e parte non abbinata dell'incasso. Se
 * l'abbinamento esiste già lo lascia com'è (idempotente). Completa cliente e
 * progetto dell'incasso dal credito, se mancano.
 */
async function allocateTx(
  tx: Tx,
  paymentId: string,
  receivableId: string,
  requestedCents?: number,
): Promise<{ receivable_id: string; amount_cents: number } | null> {
  const payment = await getPayment(paymentId, tx, true);
  if (!payment) throw new LedgerError('Incasso non trovato', 404);
  if (payment.voided_at) throw new LedgerError('Incasso annullato: non si può abbinare', 409);
  const receivable = await getReceivable(receivableId, tx, true);
  if (!receivable) throw new LedgerError('Credito non trovato', 404);
  if (receivable.cancelled_at) throw new LedgerError('Credito annullato: non si può pagare', 409);
  if (payment.customer_id && receivable.customer_id && payment.customer_id !== receivable.customer_id) {
    throw new LedgerError('Incasso e credito sono di clienti diversi', 422);
  }
  const [existing] = await tx`
    SELECT amount_cents FROM payment_allocations WHERE payment_id = ${paymentId} AND receivable_id = ${receivableId}
  ` as Array<{ amount_cents: string }>;
  if (existing) return null;

  const max = Math.min(receivable.outstanding_cents, payment.unallocated_cents);
  const cents = requestedCents === undefined ? max : Math.round(requestedCents);
  if (cents <= 0 || max <= 0) return null;
  if (cents > max) {
    throw new LedgerError(`Importo da abbinare oltre il possibile (massimo ${fromCents(max).toFixed(2)} €)`, 422);
  }
  await tx`
    INSERT INTO payment_allocations (payment_id, receivable_id, amount_cents)
    VALUES (${paymentId}, ${receivableId}, ${cents})
  `;
  await tx`
    UPDATE payments SET
      customer_id = COALESCE(customer_id, ${receivable.customer_id}),
      project_id = COALESCE(project_id, ${receivable.project_id}),
      updated_at = now()
    WHERE id = ${paymentId}
  `;
  return { receivable_id: receivableId, amount_cents: cents };
}

export async function allocatePayment(paymentId: string, receivableId: string, amountCents?: number) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return sql.begin(async (tx: any) => {
    const res = await allocateTx(tx, paymentId, receivableId, amountCents);
    if (!res) throw new LedgerError('Niente da abbinare: il credito è già pagato o l\'incasso è già tutto abbinato', 409);
    return res;
  });
}

export async function removeAllocation(paymentId: string, receivableId: string): Promise<boolean> {
  const rows = await sql`
    DELETE FROM payment_allocations WHERE payment_id = ${paymentId} AND receivable_id = ${receivableId} RETURNING id
  `;
  return rows.length > 0;
}

/**
 * Riduce gli abbinamenti di un incasso fino a stare nell'importo netto
 * (dopo un rimborso), partendo dai più recenti.
 */
async function trimAllocations(tx: Tx, paymentId: string): Promise<void> {
  const payment = await getPayment(paymentId, tx, true);
  if (!payment) return;
  let excess = payment.allocated_cents - (payment.voided_at ? 0 : payment.net_cents);
  if (excess <= 0) return;
  const allocations = await tx`
    SELECT id, amount_cents FROM payment_allocations WHERE payment_id = ${paymentId} ORDER BY created_at DESC, id DESC
  ` as Array<{ id: string; amount_cents: string }>;
  for (const a of allocations) {
    if (excess <= 0) break;
    const cents = Number(a.amount_cents);
    if (cents <= excess) {
      await tx`DELETE FROM payment_allocations WHERE id = ${a.id}`;
      excess -= cents;
    } else {
      await tx`UPDATE payment_allocations SET amount_cents = ${cents - excess} WHERE id = ${a.id}`;
      excess = 0;
    }
  }
}

/**
 * Rimborso (anche parziale) di un incasso. Idempotente con refundRef (id del
 * rimborso sul provider): lo stesso rimborso non si conta due volte. Gli
 * abbinamenti si riducono di conseguenza: il credito torna da pagare.
 */
export async function refundPayment(
  locator: { paymentId: string } | { provider: string; providerRef: string },
  refundCents: number,
  opts: { refundRef?: string | null; reason?: string | null } = {},
): Promise<PaymentRow | null> {
  let toCredit: Array<{ id: string; number: string }> = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = await sql.begin(async (tx: any) => {
    const [row] = 'paymentId' in locator
      ? await tx`SELECT id FROM payments WHERE id = ${locator.paymentId} FOR UPDATE`
      : await tx`SELECT id FROM payments WHERE provider = ${locator.provider} AND provider_ref = ${locator.providerRef} FOR UPDATE`;
    if (!row) return null;
    const payment = (await getPayment(row.id, tx))!;
    if (payment.voided_at) throw new LedgerError('Incasso annullato: non si rimborsa', 409);
    const refunds = Array.isArray(payment.metadata?.refunds) ? payment.metadata.refunds as Array<{ ref?: string | null }> : [];
    if (opts.refundRef && refunds.some((r) => r.ref === opts.refundRef)) return payment;
    const cents = Math.min(Math.round(refundCents), payment.amount_cents - payment.refunded_cents);
    if (cents <= 0) return payment;
    const entry = { ref: opts.refundRef ?? null, amount_cents: cents, reason: opts.reason ?? null, at: new Date().toISOString() };
    await tx`
      UPDATE payments SET
        refunded_cents = refunded_cents + ${cents},
        metadata = jsonb_set(metadata, '{refunds}', COALESCE(metadata->'refunds', '[]'::jsonb) || ${tx.json([entry])}::jsonb),
        updated_at = now()
      WHERE id = ${row.id}
    `;
    await trimAllocations(tx, row.id);
    // Fase 4: bozze rifatte sul netto; una fattura già emessa va stornata.
    const { issuedInvoicesForPayment, resyncDraftsForPayment } = await import('../einvoice/service');
    await resyncDraftsForPayment(tx, row.id);
    toCredit = (await issuedInvoicesForPayment(tx, row.id)).filter((i) => !i.credited);
    return getPayment(row.id, tx);
  }) as PaymentRow | null;
  if (result && toCredit.length) {
    const { notify } = await import('../notify');
    for (const inv of toCredit) {
      await notify('einvoice.credit_note_needed', {
        title: `Rimborso sulla fattura ${inv.number}`,
        body: 'L\'incasso documentato dalla fattura è stato rimborsato: emetti una nota di credito per lo storno.',
        entity: { type: 'e_invoice', id: inv.id },
        url: `/fatture?id=${inv.id}`,
        dedupeKey: `einvoice:${inv.id}:refund:${result.refunded_cents}`,
      }).catch(() => undefined);
    }
  }
  return result;
}

/** Annulla un incasso registrato per errore: resta visibile, esce da KPI e abbinamenti. */
export async function voidPayment(paymentId: string, reason: string): Promise<PaymentRow> {
  if (!reason?.trim()) throw new LedgerError('Serve il motivo dell\'annullamento');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return sql.begin(async (tx: any) => {
    const payment = await getPayment(paymentId, tx, true);
    if (!payment) throw new LedgerError('Incasso non trovato', 404);
    if (payment.voided_at) return payment;
    const { issuedInvoicesForPayment, dropDraftsForVoidedPayment } = await import('../einvoice/service');
    const open = (await issuedInvoicesForPayment(tx, paymentId)).filter((i) => !i.credited);
    if (open.length) {
      throw new LedgerError(`L'incasso è documentato dalla fattura ${open.map((i) => i.number).join(', ')}: emetti prima la nota di credito`, 409);
    }
    await dropDraftsForVoidedPayment(tx, paymentId);
    await tx`DELETE FROM payment_allocations WHERE payment_id = ${paymentId}`;
    await tx`UPDATE payments SET voided_at = now(), void_reason = ${reason.trim()}, updated_at = now() WHERE id = ${paymentId}`;
    return (await getPayment(paymentId, tx))!;
  });
}

/** Campi modificabili di un incasso: non importo né data se viene da un provider. */
export async function updatePayment(paymentId: string, patch: {
  customer_id?: string | null;
  project_id?: string | null;
  description?: string;
  notes?: string | null;
  received_on?: string;
  method?: PaymentMethod;
  amount_cents?: number;
}): Promise<PaymentRow> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return sql.begin(async (tx: any) => {
    const payment = await getPayment(paymentId, tx, true);
    if (!payment) throw new LedgerError('Incasso non trovato', 404);
    if (payment.voided_at) throw new LedgerError('Incasso annullato: non si modifica', 409);
    const fromProvider = !['manual', 'agent', 'import'].includes(payment.source);
    if (fromProvider && (patch.amount_cents !== undefined || patch.received_on !== undefined || patch.method !== undefined)) {
      throw new LedgerError('Importo, data e metodo di un incasso automatico non si modificano', 409);
    }
    if (patch.customer_id !== undefined && payment.allocated_cents > 0 && patch.customer_id !== payment.customer_id) {
      throw new LedgerError('Togli prima gli abbinamenti: l\'incasso paga crediti di questo cliente', 409);
    }
    const nextCustomer = patch.customer_id !== undefined ? patch.customer_id : payment.customer_id;
    const nextProject = patch.project_id !== undefined ? patch.project_id : payment.project_id;
    if (nextProject) {
      const projectCustomer = await customerForProject(nextProject, tx);
      if (nextCustomer && projectCustomer && projectCustomer !== nextCustomer) {
        throw new LedgerError('Il progetto è di un altro cliente', 422);
      }
    }
    const set: Record<string, unknown> = { updated_at: new Date() };
    if (patch.customer_id !== undefined) set.customer_id = patch.customer_id;
    if (patch.project_id !== undefined) set.project_id = patch.project_id;
    // Progetto senza cliente indicato: il cliente è quello del progetto.
    if (nextProject && !nextCustomer) set.customer_id = await customerForProject(nextProject, tx);
    if (patch.description !== undefined) set.description = patch.description;
    if (patch.notes !== undefined) set.notes = patch.notes;
    if (patch.received_on !== undefined) set.received_on = romeDate(patch.received_on);
    if (patch.method !== undefined) {
      if (!(PAYMENT_METHODS as readonly string[]).includes(patch.method)) throw new LedgerError(`Metodo non valido: ${patch.method}`);
      set.method = patch.method;
    }
    if (patch.amount_cents !== undefined) {
      const cents = Math.round(patch.amount_cents);
      if (cents <= 0) throw new LedgerError('L\'importo deve essere maggiore di zero');
      if (cents - payment.refunded_cents < payment.allocated_cents) {
        throw new LedgerError('L\'importo è sotto quanto già abbinato: togli prima gli abbinamenti', 409);
      }
      set.amount_cents = cents;
    }
    const touchesInvoice = set.amount_cents !== undefined || set.customer_id !== undefined;
    if (touchesInvoice) {
      const { issuedInvoicesForPayment } = await import('../einvoice/service');
      const issued = (await issuedInvoicesForPayment(tx, paymentId)).filter((i) => !i.credited);
      const amountChanged = set.amount_cents !== undefined && set.amount_cents !== payment.amount_cents;
      const customerChanged = set.customer_id !== undefined && set.customer_id !== payment.customer_id;
      if (issued.length && (amountChanged || customerChanged)) {
        throw new LedgerError(`L'incasso è documentato dalla fattura ${issued.map((i) => i.number).join(', ')}: importo e cliente non cambiano (storna con una nota di credito)`, 409);
      }
    }
    await tx`UPDATE payments SET ${tx(set)} WHERE id = ${paymentId}`;
    if (touchesInvoice) {
      const { resyncDraftsForPayment } = await import('../einvoice/service');
      await resyncDraftsForPayment(tx, paymentId);
    }
    return (await getPayment(paymentId, tx))!;
  });
}

// ─── Crediti manuali ───────────────────────────────

export interface CreateReceivableInput {
  customerId: string;
  projectId?: string | null;
  quoteId?: string | null;
  subscriptionId?: string | null;
  domainId?: string | null;
  description: string;
  amountCents: number;
  dueOn?: string | null;
  kind?: ReceivableKind;
  createdBy?: string | null;
}

export async function createReceivable(input: CreateReceivableInput): Promise<ReceivableRow> {
  const cents = Math.round(input.amountCents);
  if (!input.customerId) throw new LedgerError('Serve il cliente');
  if (!input.description?.trim()) throw new LedgerError('Serve una descrizione');
  if (!Number.isFinite(cents) || cents <= 0) throw new LedgerError('L\'importo deve essere maggiore di zero');
  const [row] = await sql`
    INSERT INTO receivables ${sql({
      customer_id: input.customerId,
      project_id: input.projectId ?? null,
      quote_id: input.quoteId ?? null,
      subscription_id: input.subscriptionId ?? null,
      domain_id: input.domainId ?? null,
      description: input.description.trim(),
      amount_cents: cents,
      due_on: input.dueOn ? romeDate(input.dueOn) : null,
      kind: input.kind ?? 'one_off',
      source: 'manual',
      created_by: input.createdBy ?? null,
    })}
    RETURNING id
  ` as Array<{ id: string }>;
  return (await getReceivable(row.id))!;
}

/** Rate e proforma si modificano dalla loro scheda: il trigger tiene il credito allineato. */
function assertManual(r: ReceivableRow) {
  if (r.schedule_id || r.proforma_id) {
    throw new LedgerError(r.proforma_id ? 'Credito di una proforma: si modifica dalla proforma' : 'Credito di una rata: si modifica dalla rata', 409);
  }
}

export async function updateReceivable(id: string, patch: {
  description?: string;
  amount_cents?: number;
  due_on?: string | null;
  project_id?: string | null;
}): Promise<ReceivableRow> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return sql.begin(async (tx: any) => {
    const r = await getReceivable(id, tx, true);
    if (!r) throw new LedgerError('Credito non trovato', 404);
    assertManual(r);
    const set: Record<string, unknown> = { updated_at: new Date() };
    if (patch.description !== undefined) {
      if (!patch.description.trim()) throw new LedgerError('Serve una descrizione');
      set.description = patch.description.trim();
    }
    if (patch.amount_cents !== undefined) {
      const cents = Math.round(patch.amount_cents);
      if (cents <= 0) throw new LedgerError('L\'importo deve essere maggiore di zero');
      if (cents < r.allocated_cents) throw new LedgerError('L\'importo è sotto quanto già incassato su questo credito', 409);
      set.amount_cents = cents;
    }
    if (patch.due_on !== undefined) set.due_on = patch.due_on ? romeDate(patch.due_on) : null;
    if (patch.project_id !== undefined) set.project_id = patch.project_id;
    await tx`UPDATE receivables SET ${tx(set)} WHERE id = ${id}`;
    return (await getReceivable(id, tx))!;
  });
}

/** Annulla un credito non più dovuto. Con incassi abbinati: prima toglierli (o ridurre l'importo). */
export async function cancelReceivable(id: string, reason: string): Promise<ReceivableRow> {
  if (!reason?.trim()) throw new LedgerError('Serve il motivo dell\'annullamento');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return sql.begin(async (tx: any) => {
    const r = await getReceivable(id, tx, true);
    if (!r) throw new LedgerError('Credito non trovato', 404);
    assertManual(r);
    if (r.allocated_cents > 0) throw new LedgerError('Il credito ha incassi abbinati: togli prima gli abbinamenti', 409);
    await tx`UPDATE receivables SET cancelled_at = now(), cancel_reason = ${reason.trim()}, updated_at = now() WHERE id = ${id}`;
    return (await getReceivable(id, tx))!;
  });
}

/**
 * Crediti aperti che un incasso potrebbe pagare: stesso cliente (o progetto),
 * poi importo residuo uguale, poi scadenza più vicina. Per "Registra incasso".
 */
export async function suggestReceivables(opts: { customerId?: string | null; projectId?: string | null; amountCents?: number | null; limit?: number }) {
  const limit = Math.min(Math.max(opts.limit ?? 10, 1), 50);
  const rows = await sql`
    SELECT r.*, b.allocated_cents, b.outstanding_cents, b.status,
           COALESCE(c.company_name, c.contact_name) AS customer_name, cp.name AS project_name
    FROM receivables r JOIN receivable_balances b ON b.receivable_id = r.id
    LEFT JOIN customers c ON c.id = r.customer_id
    LEFT JOIN client_projects cp ON cp.id = r.project_id
    WHERE b.status IN ('open', 'partial', 'overdue')
      AND (
        ${opts.customerId ?? null}::uuid IS NULL AND ${opts.projectId ?? null}::uuid IS NULL
        OR r.customer_id = ${opts.customerId ?? null}::uuid
        OR r.project_id = ${opts.projectId ?? null}::uuid
      )
    ORDER BY
      (b.outstanding_cents = ${opts.amountCents ?? -1}) DESC,
      r.due_on NULLS LAST,
      r.created_at
    LIMIT ${limit}
  `;
  return rows.map((r) => ({ ...mapReceivable(r), customer_name: (r.customer_name as string) ?? null, project_name: (r.project_name as string) ?? null }));
}

export { mapPayment, mapReceivable, log as ledgerLog };
