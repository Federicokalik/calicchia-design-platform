/**
 * Fatture elettroniche (fase 4, migrazione 180).
 *
 * Ciclo di vita:
 *   bozza → emessa (numero senza buchi, snapshot di cliente e fornitore, XML
 *   FatturaPA e PDF di cortesia con hash) → inviata allo SDI dal provider →
 *   consegnata / non consegnata (resta nel cassetto fiscale del cliente) /
 *   scartata (si corregge e si rinvia con lo stesso numero e la stessa data).
 * Una fattura emessa non si modifica né si elimina: si storna con una nota di
 * credito (TD04) collegata.
 *
 * Le bozze nascono:
 *  - dagli incassi del registro (cliente "una fattura per incasso");
 *  - dalla proforma pagata (righe della proforma, bollo compreso);
 *  - a mano dall'area Fatture, anche da più incassi (cliente "fattura unica").
 */

import { createHash } from 'node:crypto';
import { sql, jsonb } from '../../db';
import { logger } from '../logger';
import { loadSetting } from '../settings-store';
import { savePrivateFile, readPrivateFile, privateFileExists } from '../private-files';
import { generateFatturaPAXml, type FatturaPALineItem } from '../sdi/xml';
import { computeProformaTotals, STAMP_DUTY_DESCRIPTION } from '../proforma/totals';
import { loadProformaSettings } from '../proforma/settings';
import { renderProformaHtml } from '../proforma/render';
import { htmlToPdf } from '../pdf/render';
import { romeDate, type Tx } from '../money/ledger';
import { buildCedenteConfig, buildCessionarioCustomer } from './parties';
import { documentSupplier } from '@calicchia/shared';
import { CompanyProfileError, loadCompanyProfile, type CompanyProfile } from '../company-profile';
import { allocateInvoiceSeq, formatInvoiceNumber, numberTemplate, seriesOf } from './numbering';

const log = logger.child({ scope: 'einvoice' });

export class EInvoiceError extends Error {
  constructor(message: string, public status: 400 | 404 | 409 | 422 = 400, public details?: unknown) {
    super(message);
    this.name = 'EInvoiceError';
  }
}

export type EInvoiceStatus = 'draft' | 'issued' | 'sent' | 'delivered' | 'not_delivered' | 'rejected' | 'imported';
export type DocumentType = 'TD01' | 'TD04';

export interface EInvoiceLine {
  description: string;
  quantity: number;
  unit_price_cents: number;
  amount_cents: number;
  kind: 'service' | 'stamp_duty';
}

export interface EInvoiceRow {
  id: string;
  document_type: DocumentType;
  status: EInvoiceStatus;
  year: number | null;
  seq: number | null;
  /** Serie di numerazione (migrazione 191). */
  series?: string | null;
  /** xml: elettronica; paper: cartacea importata dal PDF. */
  format?: 'xml' | 'paper';
  number: string | null;
  issue_date: string | null;
  customer_id: string | null;
  customer_snapshot: Record<string, unknown> | null;
  supplier_snapshot: Record<string, unknown> | null;
  project_id: string | null;
  proforma_id: string | null;
  related_invoice_id: string | null;
  line_items: EInvoiceLine[];
  subtotal_cents: number;
  stamp_duty_cents: number;
  total_cents: number;
  stamp_duty_virtual: boolean;
  payment_method: string | null;
  payment_details: Record<string, unknown>;
  causale: string | null;
  notes: string | null;
  provider: string | null;
  provider_ref: string | null;
  sdi_identifier: string | null;
  sdi_state: string | null;
  sdi_state_at: string | null;
  sdi_message: string | null;
  sdi_errors: unknown[];
  sdi_history: unknown[];
  xml_filename: string | null;
  xml_path: string | null;
  xml_sha256: string | null;
  pdf_path: string | null;
  pdf_sha256: string | null;
  issued_at: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  imported_from: string | null;
  courtesy_sent_at: string | null;
  courtesy_sent_to: string[] | null;
  created_at: string;
  updated_at: string;
}

const dateStr = (v: unknown): string | null => (v ? romeDate(v as Date | string) : null);

export function mapInvoice(r: Record<string, unknown>): EInvoiceRow {
  return {
    ...(r as unknown as EInvoiceRow),
    subtotal_cents: Number(r.subtotal_cents ?? 0),
    stamp_duty_cents: Number(r.stamp_duty_cents ?? 0),
    total_cents: Number(r.total_cents ?? 0),
    issue_date: dateStr(r.issue_date),
    line_items: Array.isArray(r.line_items) ? (r.line_items as EInvoiceLine[]) : [],
  };
}

export async function getInvoice(id: string, tx: Tx = sql, lock = false): Promise<EInvoiceRow | null> {
  const [row] = lock
    ? await tx`SELECT * FROM e_invoices WHERE id = ${id} FOR UPDATE`
    : await tx`SELECT * FROM e_invoices WHERE id = ${id}`;
  return row ? mapInvoice(row) : null;
}

// ─── Righe e totali ───────────────────────────────

export interface LineInput {
  description: string;
  quantity?: number;
  unit_price_cents: number;
  kind?: 'service' | 'stamp_duty';
}

/**
 * Totali come la proforma: servizi + rivalsa del bollo (2 € sopra 77,47 € di
 * servizi, in forfettario). Una riga di bollo passata a mano è sostituita dal
 * calcolo, così non si duplica.
 */
/**
 * Come si tratta il bollo (2 € sopra 77,47 € di servizi, forfettario):
 *  - add       la rivalsa si aggiunge alle righe (fattura a mano, proforma);
 *  - included  le righe sono già l'incassato: la rivalsa si ricava dentro,
 *              così il totale della fattura è quanto è entrato. Se togliendo
 *              2 € i servizi scendono sotto soglia, niente rivalsa: il bollo
 *              resta dovuto (DatiBollo) e lo paga il fornitore (→ absorb);
 *  - absorb    nessuna rivalsa, bollo comunque dichiarato se sopra soglia.
 */
export type StampDutyMode = 'add' | 'included' | 'absorb';

export async function computeLines(inputs: readonly LineInput[], mode: StampDutyMode = 'add'): Promise<{
  lines: EInvoiceLine[];
  subtotal_cents: number;
  stamp_duty_cents: number;
  total_cents: number;
  stamp_duty_virtual: boolean;
}> {
  const settings = await loadProformaSettings();
  const services = inputs.filter((l) => l.kind !== 'stamp_duty');
  for (const l of services) {
    if (!l.description?.trim()) throw new EInvoiceError('Ogni riga ha bisogno di una descrizione');
    if (!Number.isFinite(l.unit_price_cents) || l.unit_price_cents < 0) throw new EInvoiceError('Prezzo non valido');
    if (l.quantity !== undefined && (!Number.isFinite(l.quantity) || l.quantity <= 0)) throw new EInvoiceError('Quantità non valida');
  }
  const forfettario = settings.regime === 'forfettario';
  const rule = settings.stampDuty;
  let inputsForTotals = services.map((l) => ({ description: l.description, quantity: l.quantity ?? 1, unit_price_cents: Math.round(l.unit_price_cents) }));
  let applyStampDuty = forfettario && mode !== 'absorb';
  if (forfettario && mode === 'included') {
    const gross = inputsForTotals.reduce((n, l) => n + Math.round(l.quantity * l.unit_price_cents), 0);
    // La riga più grande a quantità 1 cede l'importo del bollo.
    const idx = inputsForTotals.reduce((best, l, i) =>
      l.quantity === 1 && l.unit_price_cents >= rule.amount_cents && (best < 0 || l.unit_price_cents > inputsForTotals[best].unit_price_cents) ? i : best, -1);
    if (gross - rule.amount_cents > rule.threshold_cents && idx >= 0) {
      inputsForTotals = inputsForTotals.map((l, i) => (i === idx ? { ...l, unit_price_cents: l.unit_price_cents - rule.amount_cents } : l));
    } else {
      applyStampDuty = false;
    }
  }
  const totals = computeProformaTotals(inputsForTotals, { applyStampDuty, stampDuty: rule });
  return {
    lines: totals.lines.map((l) => ({
      description: l.kind === 'stamp_duty' ? STAMP_DUTY_DESCRIPTION : l.description,
      quantity: l.quantity,
      unit_price_cents: l.unit_price_cents,
      amount_cents: l.amount_cents,
      kind: l.kind === 'stamp_duty' ? 'stamp_duty' : 'service',
    })),
    subtotal_cents: totals.subtotal_cents,
    stamp_duty_cents: totals.stamp_duty_cents,
    total_cents: totals.total_cents,
    stamp_duty_virtual: forfettario && totals.subtotal_cents > settings.stampDuty.threshold_cents,
  };
}

// ─── Bozze ───────────────────────────────

export interface DraftInput {
  customerId: string;
  projectId?: string | null;
  proformaId?: string | null;
  documentType?: DocumentType;
  relatedInvoiceId?: string | null;
  lines: LineInput[];
  /** Bollo: 'add' (default) o 'included' (righe = incassato). */
  stampDuty?: StampDutyMode;
  /** Incassi documentati: [paymentId, quota in centesimi]. */
  payments?: Array<{ paymentId: string; amountCents: number }>;
  paymentMethod?: string | null;
  causale?: string | null;
  notes?: string | null;
  createdBy?: string | null;
}

export async function createDraft(input: DraftInput, outerTx?: Tx): Promise<EInvoiceRow> {
  if (!input.customerId) throw new EInvoiceError('Serve il cliente');
  if (!input.lines?.length) throw new EInvoiceError('Serve almeno una riga');
  const computed = await computeLines(input.lines, input.stampDuty ?? 'add');
  if (computed.total_cents <= 0) throw new EInvoiceError('Il totale deve essere maggiore di zero');
  const settings = await loadSetting('billing.einvoice') as { payment_method?: string };
  const run = async (tx: Tx) => {
    const [row] = await tx`
      INSERT INTO e_invoices ${tx({
        document_type: input.documentType ?? 'TD01',
        customer_id: input.customerId,
        project_id: input.projectId ?? null,
        proforma_id: input.proformaId ?? null,
        related_invoice_id: input.relatedInvoiceId ?? null,
        line_items: jsonb(computed.lines),
        subtotal_cents: computed.subtotal_cents,
        stamp_duty_cents: computed.stamp_duty_cents,
        total_cents: computed.total_cents,
        stamp_duty_virtual: computed.stamp_duty_virtual,
        payment_method: input.paymentMethod ?? settings.payment_method ?? 'MP05',
        causale: input.causale ?? null,
        notes: input.notes ?? null,
        created_by: input.createdBy ?? null,
      })}
      RETURNING id
    `;
    for (const p of input.payments ?? []) {
      if (p.amountCents <= 0) continue;
      await tx`
        INSERT INTO e_invoice_payments (invoice_id, payment_id, amount_cents)
        VALUES (${row.id}, ${p.paymentId}, ${Math.round(p.amountCents)})
        ON CONFLICT DO NOTHING
      `;
    }
    return (await getInvoice(row.id, tx))!;
  };
  return outerTx ? run(outerTx) : sql.begin(run) as Promise<EInvoiceRow>;
}

export async function updateDraft(id: string, patch: {
  customer_id?: string;
  project_id?: string | null;
  lines?: LineInput[];
  payment_method?: string | null;
  causale?: string | null;
  notes?: string | null;
}): Promise<EInvoiceRow> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return sql.begin(async (tx: any) => {
    const current = await getInvoice(id, tx, true);
    if (!current) throw new EInvoiceError('Fattura non trovata', 404);
    if (current.status !== 'draft' && current.status !== 'rejected') {
      throw new EInvoiceError('Fattura emessa: non si modifica (stornala con una nota di credito)', 409);
    }
    const set: Record<string, unknown> = { updated_at: new Date() };
    if (patch.customer_id !== undefined) set.customer_id = patch.customer_id;
    if (patch.project_id !== undefined) set.project_id = patch.project_id;
    if (patch.payment_method !== undefined) set.payment_method = patch.payment_method;
    if (patch.causale !== undefined) set.causale = patch.causale;
    if (patch.notes !== undefined) set.notes = patch.notes;
    if (patch.lines) {
      // Bozza con bollo a carico del fornitore (incasso appena sopra soglia): resta così.
      const absorbed = current.stamp_duty_virtual && current.stamp_duty_cents === 0;
      const computed = await computeLines(patch.lines, absorbed ? 'absorb' : 'add');
      if (computed.total_cents <= 0) throw new EInvoiceError('Il totale deve essere maggiore di zero');
      Object.assign(set, {
        line_items: jsonb(computed.lines),
        subtotal_cents: computed.subtotal_cents,
        stamp_duty_cents: computed.stamp_duty_cents,
        total_cents: computed.total_cents,
        stamp_duty_virtual: computed.stamp_duty_virtual,
      });
    }
    await tx`UPDATE e_invoices SET ${tx(set)} WHERE id = ${id}`;
    // Fattura scartata corretta: XML e PDF vanno rigenerati prima del rinvio.
    if (current.status === 'rejected') {
      const updated = (await getInvoice(id, tx))!;
      await refreshSnapshots(tx, updated);
    }
    return (await getInvoice(id, tx))!;
  });
}

export async function deleteDraft(id: string): Promise<void> {
  const rows = await sql`DELETE FROM e_invoices WHERE id = ${id} AND status = 'draft' RETURNING id`;
  if (!rows.length) {
    const current = await getInvoice(id);
    if (!current) throw new EInvoiceError('Fattura non trovata', 404);
    throw new EInvoiceError('Fattura emessa: non si elimina (stornala con una nota di credito)', 409);
  }
}

// ─── Bozze automatiche ───────────────────────────────

/**
 * Bozza per un incasso del registro (cliente "una fattura per incasso"):
 * una riga per credito pagato (descrizione del credito), il resto come
 * "Pagamento del …". Niente se il cliente vuole la fattura unica, se manca il
 * cliente o se l'incasso è già documentato da una fattura.
 */
export async function draftForPayment(
  paymentId: string,
  opts: { createdBy?: string | null; force?: boolean } = {},
  outerTx?: Tx,
): Promise<EInvoiceRow | null> {
  const db = outerTx ?? sql;
  const [p] = await db`
    SELECT p.*, c.invoice_timing,
           (SELECT COALESCE(SUM(amount_cents), 0) FROM e_invoice_payments ep
            JOIN e_invoices e ON e.id = ep.invoice_id
            WHERE ep.payment_id = p.id AND e.document_type = 'TD01') AS invoiced_cents
    FROM payments p LEFT JOIN customers c ON c.id = p.customer_id
    WHERE p.id = ${paymentId}
  `;
  if (!p || p.voided_at || !p.customer_id) return null;
  if (!opts.force && (p.invoice_timing === 'final' || AUTO_DRAFT_SKIP_SOURCES.has(String(p.source)))) return null;
  const net = Number(p.amount_cents) - Number(p.refunded_cents);
  const remaining = net - Number(p.invoiced_cents);
  if (remaining <= 0) return null;

  const allocations = await db`
    SELECT a.amount_cents, r.description FROM payment_allocations a JOIN receivables r ON r.id = a.receivable_id
    WHERE a.payment_id = ${paymentId} ORDER BY a.created_at
  `;
  const lines: LineInput[] = [];
  let covered = 0;
  for (const a of allocations) {
    const cents = Math.min(Number(a.amount_cents), remaining - covered);
    if (cents <= 0) break;
    lines.push({ description: String(a.description), unit_price_cents: cents });
    covered += cents;
  }
  if (covered < remaining) {
    lines.push({
      description: (p.description as string)?.trim() || `Pagamento del ${romeDate(p.received_on as Date)}`,
      unit_price_cents: remaining - covered,
    });
  }
  return createDraft({
    customerId: String(p.customer_id),
    projectId: (p.project_id as string) ?? null,
    lines,
    // Il totale della fattura è l'incassato: bollo compreso, non in più.
    stampDuty: 'included',
    payments: [{ paymentId, amountCents: remaining }],
    paymentMethod: methodCode(String(p.method)),
    createdBy: opts.createdBy ?? null,
  }, outerTx);
}

/**
 * Incassi che non generano una bozza da soli: lo storico importato (già
 * fatturato su Desksite) e la proforma (bozza dalle sue righe, in
 * markProformaPaid).
 */
const AUTO_DRAFT_SKIP_SOURCES = new Set(['import', 'proforma']);

/**
 * Bozza automatica dopo un incasso, dentro la transazione del registro ma in
 * un savepoint: un errore (dati del cliente incompleti, impostazioni) non
 * annulla l'incasso, resta nel log e la bozza si crea a mano da Fatture.
 */
export async function autoDraftForPayment(tx: Tx, paymentId: string): Promise<void> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (tx as any).savepoint((sp: Tx) => draftForPayment(paymentId, {}, sp));
  } catch (err) {
    log.warn({ err, paymentId }, 'bozza di fattura per l\'incasso non creata');
  }
}

/** Incasso annullato: le bozze che documentano solo quell'incasso spariscono. */
export async function dropDraftsForVoidedPayment(tx: Tx, paymentId: string): Promise<number> {
  const rows = await tx`
    DELETE FROM e_invoices e
    WHERE e.status = 'draft'
      AND EXISTS (SELECT 1 FROM e_invoice_payments ep WHERE ep.invoice_id = e.id AND ep.payment_id = ${paymentId})
      AND NOT EXISTS (SELECT 1 FROM e_invoice_payments ep WHERE ep.invoice_id = e.id AND ep.payment_id <> ${paymentId})
    RETURNING e.id
  `;
  return rows.length;
}

/** Fatture emesse (TD01) che documentano l'incasso, con lo storno se c'è. */
export async function issuedInvoicesForPayment(tx: Tx, paymentId: string): Promise<Array<{ id: string; number: string; credited: boolean }>> {
  const rows = await tx`
    SELECT e.id, e.number,
           EXISTS (SELECT 1 FROM e_invoices cn WHERE cn.related_invoice_id = e.id AND cn.document_type = 'TD04' AND cn.status <> 'draft') AS credited
    FROM e_invoice_payments ep JOIN e_invoices e ON e.id = ep.invoice_id
    WHERE ep.payment_id = ${paymentId} AND e.document_type = 'TD01' AND e.status <> 'draft'
  `;
  return rows.map((r: Record<string, unknown>) => ({ id: String(r.id), number: String(r.number), credited: !!r.credited }));
}

/** Incasso cambiato (importo, cliente, rimborso): le sue bozze si rifanno. */
export async function resyncDraftsForPayment(tx: Tx, paymentId: string): Promise<void> {
  await dropDraftsForVoidedPayment(tx, paymentId);
  await autoDraftForPayment(tx, paymentId);
}

/** Bozza unica da più incassi dello stesso cliente (cliente "fattura unica"). */
export async function draftFromPayments(paymentIds: string[], opts: { createdBy?: string | null; lines?: LineInput[] } = {}): Promise<EInvoiceRow> {
  if (!paymentIds.length) throw new EInvoiceError('Scegli almeno un incasso');
  const rows = await sql`
    SELECT p.id, p.customer_id, p.project_id, p.amount_cents, p.refunded_cents, p.voided_at, p.description, p.received_on, p.method,
           (SELECT COALESCE(SUM(amount_cents), 0) FROM e_invoice_payments ep JOIN e_invoices e ON e.id = ep.invoice_id
            WHERE ep.payment_id = p.id AND e.document_type = 'TD01') AS invoiced_cents
    FROM payments p WHERE p.id = ANY(${paymentIds}::uuid[])
  `;
  if (rows.length !== new Set(paymentIds).size) throw new EInvoiceError('Incasso non trovato', 404);
  const customers = new Set(rows.map((r) => r.customer_id));
  if (customers.size !== 1 || !rows[0].customer_id) throw new EInvoiceError('Gli incassi devono essere dello stesso cliente', 422);
  const parts = rows.map((r) => ({
    id: String(r.id),
    remaining: Number(r.amount_cents) - Number(r.refunded_cents) - Number(r.invoiced_cents),
    voided: !!r.voided_at,
    description: String(r.description ?? ''),
    received_on: romeDate(r.received_on as Date),
  }));
  if (parts.some((p) => p.voided)) throw new EInvoiceError('Un incasso annullato non si fattura', 409);
  const payable = parts.filter((p) => p.remaining > 0);
  if (!payable.length) throw new EInvoiceError('Gli incassi scelti sono già fatturati', 409);
  const total = payable.reduce((s, p) => s + p.remaining, 0);
  const lines: LineInput[] = opts.lines?.length
    ? opts.lines
    : payable.map((p) => ({ description: p.description || `Pagamento del ${p.received_on}`, unit_price_cents: p.remaining }));
  const linesTotal = lines.filter((l) => l.kind !== 'stamp_duty').reduce((s, l) => s + Math.round((l.quantity ?? 1) * l.unit_price_cents), 0);
  if (linesTotal !== total) {
    throw new EInvoiceError(`Le righe (${(linesTotal / 100).toFixed(2)} €) devono sommare agli incassi (${(total / 100).toFixed(2)} €)`, 422);
  }
  const projects = new Set(rows.map((r) => r.project_id).filter(Boolean));
  return createDraft({
    customerId: String(rows[0].customer_id),
    projectId: projects.size === 1 ? String([...projects][0]) : null,
    lines,
    stampDuty: 'included',
    payments: payable.map((p) => ({ paymentId: p.id, amountCents: p.remaining })),
    paymentMethod: methodCode(String(rows[0].method)),
    createdBy: opts.createdBy ?? null,
  });
}

/** Bozza dalla proforma pagata: stesse righe (bollo compreso), collegata all'incasso. */
export async function draftFromProforma(tx: Tx, proformaId: string, paymentId: string | null, paidCents?: number): Promise<EInvoiceRow> {
  const [pf] = await tx`SELECT * FROM proformas WHERE id = ${proformaId}`;
  if (!pf) throw new EInvoiceError('Proforma non trovata', 404);
  const lines = (pf.line_items as Array<{ kind: string; description: string; quantity: number; unit_price_cents: number }>)
    .filter((l) => l.kind !== 'stamp_duty')
    .map((l) => ({ description: l.description, quantity: Number(l.quantity), unit_price_cents: Number(l.unit_price_cents) }));
  const [existing] = await tx`SELECT id FROM e_invoices WHERE proforma_id = ${proformaId} AND document_type = 'TD01'`;
  if (existing) return (await getInvoice(String(existing.id), tx))!;
  return createDraft({
    customerId: String(pf.customer_id),
    proformaId,
    lines,
    payments: paymentId ? [{ paymentId, amountCents: paidCents ?? Number(pf.paid_amount_cents ?? pf.total_cents) }] : [],
    paymentMethod: 'MP05',
    causale: `Saldo proforma ${pf.number}`,
  }, tx);
}

/** Modalità di pagamento SDI dal metodo del registro. */
export function methodCode(method: string): string {
  switch (method) {
    case 'bank_transfer': case 'revolut': return 'MP05';
    case 'cash': return 'MP01';
    case 'stripe': case 'paypal': return 'MP08';
    default: return 'MP05';
  }
}

// ─── Emissione ───────────────────────────────

/** Dati di cliente e fornitore al momento dell'emissione, con quello che manca. */
async function partiesFor(tx: Tx, customerId: string) {
  const [customer] = await tx`SELECT * FROM customers WHERE id = ${customerId}`;
  if (!customer) throw new EInvoiceError('Cliente non trovato', 404);
  let profile: CompanyProfile;
  try {
    profile = await loadCompanyProfile({ db: tx });
  } catch (err) {
    if (err instanceof CompanyProfileError) throw new EInvoiceError(err.message, 422, { missing: err.issues.map((i) => i.path) });
    throw err;
  }
  const cedente = buildCedenteConfig(profile);
  const cessionario = buildCessionarioCustomer(customer);
  const missing = [...cedente.missing, ...cessionario.missing];
  // L'XML è quello del forfettario (Natura N2.2): RegimeFiscale RF19.
  if (cedente.config && cedente.config.regime_fiscale !== 'RF19') missing.push('business.profile.tax_regime (RF19 per il forfettario)');
  if (!cedente.config || !cessionario.customer || missing.length) {
    throw new EInvoiceError(
      'Mancano dati per la fattura elettronica: completa Impostazioni → Profilo aziendale e i dati fiscali del cliente.',
      422,
      { missing },
    );
  }
  const pdfSettings = await loadProformaSettings({ supplier: documentSupplier(profile, profile.bank_accounts) });
  if (pdfSettings.regime !== 'forfettario') {
    throw new EInvoiceError('La fattura elettronica è supportata solo in regime forfettario', 422);
  }
  return {
    customerSnapshot: {
      ...cessionario.customer,
      email: (customer.email as string) ?? null,
      billing_emails: Array.isArray(customer.billing_emails) ? customer.billing_emails : [],
    },
    supplierSnapshot: {
      fatturapa: { ...cedente.config, stamp_duty: { threshold: pdfSettings.stampDuty.threshold_cents / 100, amount: pdfSettings.stampDuty.amount_cents / 100 } },
      pdf: pdfSettings.supplier,
    },
  };
}

/**
 * Nome del file per lo SDI: IT + P.IVA del cedente + "_" + progressivo di 5
 * caratteri alfanumerici, univoco per ogni invio (sequenza dedicata, anche
 * per il rinvio di una fattura scartata). Lo stesso progressivo va in
 * ProgressivoInvio.
 */
async function nextFileName(tx: Tx, supplierSnapshot: Record<string, unknown>): Promise<{ name: string; progressive: string }> {
  const vat = String((supplierSnapshot as { fatturapa?: { vat_number?: string } }).fatturapa?.vat_number ?? '').replace(/\D/g, '');
  if (!vat) throw new EInvoiceError('Manca la partita IVA del fornitore', 422);
  const [{ n }] = await tx`SELECT nextval('e_invoice_file_seq') AS n`;
  const progressive = Number(n).toString(36).toUpperCase().padStart(5, '0');
  if (progressive.length > 5) throw new EInvoiceError('Progressivo dei file SDI esaurito', 409);
  return { name: `IT${vat}_${progressive}.xml`, progressive };
}

/** XML FatturaPA della fattura emessa (snapshot, numero, collegata, pagamento). */
export async function buildXml(row: EInvoiceRow, tx: Tx = sql, progressive?: string): Promise<string> {
  if (!row.number || !row.issue_date || !row.customer_snapshot || !row.supplier_snapshot) {
    throw new EInvoiceError('Fattura non ancora emessa: nessun XML', 409);
  }
  let related: { number: string; date: string } | null = null;
  if (row.related_invoice_id) {
    const original = await getInvoice(row.related_invoice_id, tx);
    if (original?.number && original.issue_date) related = { number: original.number, date: original.issue_date };
  }
  const supplier = row.supplier_snapshot as { fatturapa: Parameters<typeof generateFatturaPAXml>[2]; pdf?: { iban?: string; bank?: string } };
  const lines: FatturaPALineItem[] = row.line_items.map((l) => ({
    description: l.description,
    quantity: l.quantity,
    unit_price: l.unit_price_cents / 100,
    amount: l.amount_cents / 100,
    kind: l.kind,
  }));
  const details = row.payment_details ?? {};
  return generateFatturaPAXml(
    {
      id: row.id,
      invoice_number: row.number,
      issue_date: row.issue_date,
      total: row.total_cents / 100,
      line_items: lines,
      notes: row.causale,
      document_type: row.document_type,
      related_invoice: related,
      progressivo: progressive ?? row.xml_filename?.replace(/^.*_|\.xml$/g, '') ?? row.id.replace(/-/g, '').slice(0, 10),
      payment: row.document_type === 'TD01'
        ? {
            method: row.payment_method ?? 'MP05',
            amount: row.total_cents / 100,
            due_date: (details.due_date as string) ?? null,
            iban: row.payment_method === 'MP05' ? (supplier.pdf?.iban ?? null) : null,
            bank: row.payment_method === 'MP05' ? (supplier.pdf?.bank ?? null) : null,
          }
        : null,
    },
    row.customer_snapshot as unknown as Parameters<typeof generateFatturaPAXml>[1],
    supplier.fatturapa,
  );
}

/** Rigenera snapshot, XML e file (emissione o correzione dopo uno scarto). */
export async function refreshSnapshots(tx: Tx, row: EInvoiceRow): Promise<void> {
  if (!row.customer_id) throw new EInvoiceError('Serve il cliente', 422);
  const parties = await partiesFor(tx, row.customer_id);
  await tx`
    UPDATE e_invoices SET customer_snapshot = ${jsonb(parties.customerSnapshot)}, supplier_snapshot = ${jsonb(parties.supplierSnapshot)}, updated_at = now()
    WHERE id = ${row.id}
  `;
  const fresh = (await getInvoice(row.id, tx))!;
  const { name, progressive } = await nextFileName(tx, parties.supplierSnapshot);
  const xml = await buildXml(fresh, tx, progressive);
  await savePrivateFile('einvoices', name, Buffer.from(xml, 'utf8'));
  await tx`
    UPDATE e_invoices SET xml_filename = ${name}, xml_path = ${`einvoices/${name}`},
      xml_sha256 = ${createHash('sha256').update(xml).digest('hex')}, pdf_path = NULL, pdf_sha256 = NULL, updated_at = now()
    WHERE id = ${row.id}
  `;
}

/**
 * Emette una bozza: numero (senza buchi), data, snapshot, XML. Il PDF di
 * cortesia si genera dopo (fuori dalla transazione: usa Chromium).
 */
export async function issueInvoice(id: string, opts: { issueDate?: string } = {}): Promise<EInvoiceRow> {
  const template = await numberTemplate();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const issued = await sql.begin(async (tx: any) => {
    const current = await getInvoice(id, tx, true);
    if (!current) throw new EInvoiceError('Fattura non trovata', 404);
    if (current.status !== 'draft') return current;
    if (!current.customer_id) throw new EInvoiceError('Serve il cliente', 422);
    if (current.total_cents <= 0) throw new EInvoiceError('Il totale deve essere maggiore di zero', 422);
    if (current.document_type === 'TD04') {
      const original = current.related_invoice_id ? await getInvoice(current.related_invoice_id, tx) : null;
      if (!original || original.status === 'draft') throw new EInvoiceError('La nota di credito deve stornare una fattura emessa', 422);
    }
    const today = romeDate();
    const issueDate = opts.issueDate ? romeDate(opts.issueDate) : today;
    // Lo SDI scarta una fattura con data successiva alla ricezione.
    if (issueDate > today) throw new EInvoiceError('La data della fattura non può essere futura', 422);
    const year = Number(issueDate.slice(0, 4));
    // Data non anteriore all'ultima fattura emessa dell'anno: numeri e date crescono insieme.
    const series = seriesOf(template);
    const [last] = await tx`
      SELECT number, issue_date FROM e_invoices
      WHERE year = ${year} AND series = ${series} AND format = 'xml' AND status <> 'draft' AND issue_date > ${issueDate}::date
      ORDER BY seq DESC LIMIT 1
    `;
    if (last) throw new EInvoiceError(`Data anteriore alla fattura ${last.number} del ${romeDate(last.issue_date as Date)}: usa una data uguale o successiva`, 422);
    const parties = await partiesFor(tx, current.customer_id);
    const seq = await allocateInvoiceSeq(tx, year, series);
    const number = formatInvoiceNumber(template, seq, year);
    const settings = await loadSetting('billing.einvoice') as { payment_due_days?: number };
    const dueDays = Number(settings.payment_due_days ?? 0);
    const due = new Date(`${issueDate}T12:00:00Z`);
    due.setUTCDate(due.getUTCDate() + dueDays);
    await tx`
      UPDATE e_invoices SET
        status = 'issued', year = ${year}, series = ${series}, seq = ${seq}, number = ${number}, issue_date = ${issueDate},
        customer_snapshot = ${jsonb(parties.customerSnapshot)}, supplier_snapshot = ${jsonb(parties.supplierSnapshot)},
        payment_details = ${jsonb({ due_date: due.toISOString().slice(0, 10) })},
        issued_at = now(), updated_at = now()
      WHERE id = ${id}
    `;
    const row = (await getInvoice(id, tx))!;
    const { name, progressive } = await nextFileName(tx, parties.supplierSnapshot);
    const xml = await buildXml(row, tx, progressive);
    await savePrivateFile('einvoices', name, Buffer.from(xml, 'utf8'));
    await tx`
      UPDATE e_invoices SET xml_filename = ${name}, xml_path = ${`einvoices/${name}`},
        xml_sha256 = ${createHash('sha256').update(xml).digest('hex')}
      WHERE id = ${id}
    `;
    return (await getInvoice(id, tx))!;
  });
  await generatePdf(issued.id).catch((err) => log.warn({ err, id }, 'PDF di cortesia non generato'));
  return (await getInvoice(id))!;
}

// ─── PDF di cortesia ───────────────────────────────

export const COURTESY_NOTICE = 'Copia di cortesia. Il documento fiscale è il file XML trasmesso al Sistema di Interscambio.';

export async function generatePdf(id: string): Promise<EInvoiceRow> {
  const row = await getInvoice(id);
  if (!row) throw new EInvoiceError('Fattura non trovata', 404);
  if (!row.number || !row.issue_date || !row.customer_snapshot) throw new EInvoiceError('Fattura non emessa: nessun PDF', 409);
  // Della cartacea vale solo il PDF originale importato: non se ne genera un altro.
  if (row.format === 'paper') throw new EInvoiceError('PDF originale della fattura cartacea non disponibile', 404);
  const customer = row.customer_snapshot as Record<string, unknown>;
  const supplier = (row.supplier_snapshot as { pdf?: Record<string, unknown> } | null)?.pdf ?? {};
  const settings = await loadProformaSettings();
  let causale = row.causale ?? undefined;
  if (row.document_type === 'TD04' && row.related_invoice_id) {
    const original = await getInvoice(row.related_invoice_id);
    causale = `Storno della fattura ${original?.number ?? ''} del ${original?.issue_date ?? ''}`.trim();
  }
  const html = renderProformaHtml({
    title: row.document_type === 'TD04' ? 'Nota di credito' : 'Fattura',
    notice: COURTESY_NOTICE,
    number: row.number,
    issue_date: row.issue_date,
    due_date: (row.payment_details?.due_date as string) ?? null,
    customer: {
      name: String(customer.name ?? ''),
      company_name: customer.is_company ? String(customer.name ?? '') : null,
      address: customer.address as Record<string, string>,
      vat_number: (customer.vat_number as string) ?? null,
      fiscal_code: (customer.fiscal_code as string) ?? null,
      sdi_code: (customer.sdi_code as string) ?? null,
      pec: (customer.pec_email as string) ?? null,
    },
    supplier: { ...settings.supplier, ...(supplier as object) } as typeof settings.supplier,
    lines: row.line_items.map((l) => ({ ...l, kind: l.kind })),
    subtotal_cents: row.subtotal_cents,
    stamp_duty_cents: row.stamp_duty_cents,
    total_cents: row.total_cents,
    legal_notes: [settings.notaIva, row.stamp_duty_virtual ? settings.bolloNota : ''].filter(Boolean).join('\n'),
    notes: row.notes,
    causale: causale ?? `Fattura ${row.number}`,
  });
  const pdf = await htmlToPdf(html);
  const name = `${(row.xml_filename ?? `fattura-${row.id}`).replace(/\.xml$/, '')}.pdf`;
  await savePrivateFile('einvoices', name, pdf);
  await sql`
    UPDATE e_invoices SET pdf_path = ${`einvoices/${name}`}, pdf_sha256 = ${createHash('sha256').update(pdf).digest('hex')}, updated_at = now()
    WHERE id = ${id}
  `;
  return (await getInvoice(id))!;
}

export async function invoiceFile(id: string, kind: 'xml' | 'pdf'): Promise<{ buffer: Buffer; filename: string; contentType: string }> {
  let row = await getInvoice(id);
  if (!row) throw new EInvoiceError('Fattura non trovata', 404);
  if (kind === 'pdf' && (!row.pdf_path || !privateFileExists('einvoices', row.pdf_path.replace(/^einvoices\//, '')))) {
    row = await generatePdf(id);
  }
  const path = kind === 'xml' ? row.xml_path : row.pdf_path;
  if (!path) throw new EInvoiceError(kind === 'xml' ? 'XML non disponibile' : 'PDF non disponibile', 404);
  const name = path.replace(/^einvoices\//, '');
  return {
    buffer: await readPrivateFile('einvoices', name),
    filename: name,
    contentType: kind === 'xml' ? 'application/xml' : 'application/pdf',
  };
}

// ─── Note di credito ───────────────────────────────

/** Bozza di nota di credito (TD04) che storna, in tutto o in parte, una fattura emessa. */
export async function createCreditNote(invoiceId: string, opts: { lines?: LineInput[]; reason?: string | null; createdBy?: string | null } = {}): Promise<EInvoiceRow> {
  const original = await getInvoice(invoiceId);
  if (!original) throw new EInvoiceError('Fattura non trovata', 404);
  if (original.document_type !== 'TD01') throw new EInvoiceError('Si storna solo una fattura', 422);
  if (original.format === 'paper') throw new EInvoiceError('Fattura cartacea: lo storno non passa dal gestionale', 422);
  if (original.status === 'draft') throw new EInvoiceError('Una bozza non si storna: modificala o eliminala', 409);
  if (!original.customer_id) throw new EInvoiceError('Fattura senza cliente', 422);
  const lines = opts.lines?.length
    ? opts.lines
    : original.line_items.filter((l) => l.kind !== 'stamp_duty').map((l) => ({ description: l.description, quantity: l.quantity, unit_price_cents: l.unit_price_cents }));
  const draft = await createDraft({
    customerId: original.customer_id,
    projectId: original.project_id,
    documentType: 'TD04',
    relatedInvoiceId: original.id,
    lines,
    causale: opts.reason?.trim() || `Storno della fattura ${original.number}`,
    createdBy: opts.createdBy ?? null,
  });
  if (draft.total_cents > original.total_cents) {
    await deleteDraft(draft.id);
    throw new EInvoiceError('La nota di credito supera il totale della fattura', 422);
  }
  return draft;
}
