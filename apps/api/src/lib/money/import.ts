/**
 * Import dello storico nel registro (fase 3), con anteprima e conferma.
 *
 * Prima gli incassi stavano in sei posti scollegati. Qui ogni riga storica
 * diventa una proposta, con chiave stabile, cliente risolto, credito da
 * creare o già esistente, e avvisi (cliente mancante, importo diverso dal
 * previsto, metodo da confermare, possibile doppione). L'admin vede
 * l'anteprima e conferma le righe: niente entra nel registro senza conferma.
 *
 * Idempotente: ogni proposta usa (provider, provider_ref) come chiave. Link
 * di pagamento, proforma e payment intent Stripe usano la stessa chiave dei
 * percorsi automatici, quindi un evento già registrato non si importa due
 * volte e viceversa.
 */

import { sql } from '../../db';
import {
  type PaymentMethod,
  customerForProject,
  methodFromText,
  recordPayment,
  romeDate,
  toCents,
} from './ledger';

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
  /** Credito pagato da questo incasso: già esistente (rata, proforma) o da creare. */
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

/** Priorità in caso di possibile doppione: vince la fonte più affidabile. */
const PRIORITY: Record<ImportCandidate['origin'], number> = {
  payment_link: 1, stripe: 2, proforma: 3, schedule: 4, invoice: 5, tracker: 6,
};

const dateOf = (v: unknown): string | null => (v ? romeDate(v as Date | string) : null);

async function names(customerIds: string[], projectIds: string[]) {
  const customers = customerIds.length
    ? await sql`SELECT id, COALESCE(company_name, contact_name) AS name FROM customers WHERE id = ANY(${customerIds}::uuid[])`
    : [];
  const projects = projectIds.length
    ? await sql`SELECT id, name FROM client_projects WHERE id = ANY(${projectIds}::uuid[])`
    : [];
  return {
    customer: new Map(customers.map((r) => [String(r.id), String(r.name ?? '')])),
    project: new Map(projects.map((r) => [String(r.id), String(r.name ?? '')])),
  };
}

/** Metodo da note libere (es. "ricevuto su Revolut"): dedotto, da confermare. */
function methodFromNotes(notes: string | null | undefined): PaymentMethod | null {
  const m = methodFromText(notes);
  return m === 'other' ? null : m;
}

export async function previewImport(): Promise<ImportPreview> {
  const candidates: ImportCandidate[] = [];

  // 1. Link di pagamento pagati (Stripe, PayPal, Revolut, bonifico).
  const links = await sql`
    SELECT l.*, s.project_id AS schedule_project_id
    FROM payment_links l LEFT JOIN payment_schedules s ON s.id = l.payment_schedule_id
    WHERE l.status IN ('paid', 'partially_refunded', 'refunded') AND l.provider_order_id IS NOT NULL
  `;
  for (const l of links) {
    const receivable = l.payment_schedule_id
      ? await sql`SELECT r.id, b.outstanding_cents FROM receivables r JOIN receivable_balances b ON b.receivable_id = r.id WHERE r.schedule_id = ${l.payment_schedule_id}`
      : [];
    const projectId = (l.schedule_project_id as string) ?? null;
    const amount = toCents(l.amount);
    candidates.push({
      key: `link:${l.id}`,
      type: 'payment',
      origin: 'payment_link',
      origin_label: 'Link di pagamento',
      amount_cents: amount,
      refunded_cents: Math.min(toCents(l.refunded_amount), amount),
      received_on: dateOf(l.paid_at ?? l.updated_at),
      due_on: null,
      method: (['stripe', 'paypal', 'revolut', 'bank_transfer'].includes(String(l.provider)) ? l.provider : 'other') as PaymentMethod,
      provider: String(l.provider),
      provider_ref: String(l.provider_order_id),
      customer_id: await customerForProject(projectId),
      customer_name: null,
      project_id: projectId,
      project_name: null,
      description: 'Pagamento online',
      receivable: receivable[0] ? { mode: 'existing', receivable_id: String(receivable[0].id), outstanding_cents: Number(receivable[0].outstanding_cents) } : null,
      allocate_cents: 0,
      warnings: [],
      default_selected: true,
      already_imported: false,
    });
  }

  // 2. Rate pagate senza un link pagato che le copra (pagate a mano: bonifico, Revolut...).
  const schedules = await sql`
    SELECT s.*, r.id AS receivable_id, b.outstanding_cents,
           COALESCE((SELECT SUM(l.amount) FROM payment_links l
                     WHERE l.payment_schedule_id = s.id AND l.status IN ('paid', 'partially_refunded', 'refunded')), 0) AS links_paid
    FROM payment_schedules s
    LEFT JOIN receivables r ON r.schedule_id = s.id
    LEFT JOIN receivable_balances b ON b.receivable_id = r.id
    WHERE s.paid_amount > 0
  `;
  for (const s of schedules) {
    const manual = toCents(s.paid_amount) - toCents(s.links_paid);
    if (manual <= 0) continue;
    const method = methodFromNotes(s.notes as string | null);
    const projectId = (s.project_id as string) ?? null;
    candidates.push({
      key: `schedule-paid:${s.id}`,
      type: 'payment',
      origin: 'schedule',
      origin_label: 'Rata segnata pagata',
      amount_cents: manual,
      refunded_cents: 0,
      received_on: dateOf(s.paid_at ?? s.updated_at),
      due_on: dateOf(s.due_date),
      method: method ?? 'bank_transfer',
      provider: 'import',
      provider_ref: `schedule-paid:${s.id}`,
      customer_id: await customerForProject(projectId),
      customer_name: null,
      project_id: projectId,
      project_name: null,
      description: String(s.title || 'Rata'),
      receivable: s.receivable_id ? { mode: 'existing', receivable_id: String(s.receivable_id), outstanding_cents: Number(s.outstanding_cents) } : null,
      allocate_cents: 0,
      warnings: method ? [`Metodo dedotto dalle note: ${method}`] : ['Metodo non indicato: proposto bonifico, controlla'],
      default_selected: true,
      already_imported: false,
    });
  }

  // 3. Proforma pagate (convertite).
  const proformas = await sql`
    SELECT p.*, r.id AS receivable_id, b.outstanding_cents
    FROM proformas p LEFT JOIN receivables r ON r.proforma_id = p.id LEFT JOIN receivable_balances b ON b.receivable_id = r.id
    WHERE p.status = 'converted' AND COALESCE(p.paid_amount_cents, 0) > 0
  `;
  for (const p of proformas) {
    candidates.push({
      key: `proforma:${p.id}`,
      type: 'payment',
      origin: 'proforma',
      origin_label: 'Proforma pagata',
      amount_cents: Number(p.paid_amount_cents),
      refunded_cents: 0,
      received_on: dateOf(p.paid_at),
      due_on: dateOf(p.due_date),
      method: methodFromText(p.payment_method as string | null),
      provider: 'proforma',
      provider_ref: String(p.id),
      customer_id: (p.customer_id as string) ?? null,
      customer_name: null,
      project_id: null,
      project_name: null,
      description: `Proforma ${p.number}`,
      receivable: p.receivable_id ? { mode: 'existing', receivable_id: String(p.receivable_id), outstanding_cents: Number(p.outstanding_cents) } : null,
      allocate_cents: 0,
      warnings: Number(p.paid_amount_cents) !== Number(p.total_cents) ? ['Incassato diverso dal totale della proforma'] : [],
      default_selected: true,
      already_imported: false,
    });
  }

  // 4. Fatture segnate pagate (non da proforma, non Stripe: quelle arrivano dai payment intent).
  const invoices = await sql`
    SELECT * FROM invoices
    WHERE status = 'paid' AND deleted_at IS NULL AND COALESCE(source, '') <> 'proforma' AND stripe_invoice_id IS NULL
  `;
  for (const i of invoices) {
    const amount = toCents(i.amount_paid) > 0 ? toCents(i.amount_paid) : toCents(i.total);
    if (amount <= 0) continue;
    const customerId = (i.customer_id as string) ?? null;
    candidates.push({
      key: `invoice-paid:${i.id}`,
      type: 'payment',
      origin: 'invoice',
      origin_label: 'Fattura segnata pagata',
      amount_cents: amount,
      refunded_cents: 0,
      received_on: dateOf(i.paid_at ?? i.issue_date),
      due_on: dateOf(i.due_date),
      method: methodFromText(i.payment_method as string | null),
      provider: 'import',
      provider_ref: `invoice-paid:${i.id}`,
      customer_id: customerId,
      customer_name: null,
      project_id: (i.project_id as string) ?? null,
      project_name: null,
      description: i.invoice_number ? `Fattura ${i.invoice_number}` : 'Fattura pagata',
      receivable: customerId ? { mode: 'create', amount_cents: toCents(i.total), description: i.invoice_number ? `Fattura ${i.invoice_number}` : 'Fattura', due_on: dateOf(i.due_date) } : null,
      allocate_cents: 0,
      warnings: i.paid_at ? [] : ['Data di pagamento assente: usata la data della fattura'],
      default_selected: true,
      already_imported: false,
    });
  }

  // 5. Payment intent Stripe riusciti (tabella di prima).
  const intents = await sql`SELECT * FROM payments_stripe_legacy WHERE status IN ('succeeded', 'refunded')`;
  for (const pi of intents) {
    candidates.push({
      key: `stripe:${pi.stripe_payment_intent_id ?? pi.id}`,
      type: 'payment',
      origin: 'stripe',
      origin_label: 'Pagamento Stripe',
      amount_cents: toCents(pi.amount),
      refunded_cents: Math.min(toCents(pi.refunded_amount), toCents(pi.amount)),
      received_on: dateOf(pi.created_at),
      due_on: null,
      method: 'stripe',
      provider: 'stripe',
      provider_ref: String(pi.stripe_payment_intent_id ?? pi.id),
      customer_id: (pi.customer_id as string) ?? null,
      customer_name: null,
      project_id: null,
      project_name: null,
      description: 'Pagamento con carta',
      receivable: null,
      allocate_cents: 0,
      warnings: [],
      default_selected: true,
      already_imported: false,
    });
  }

  // 6. Tracker manuale: righe pagate → incasso + credito; righe da incassare → solo credito.
  const tracker = await sql`SELECT * FROM payment_tracker WHERE status IS DISTINCT FROM 'annullata'`;
  for (const t of tracker) {
    const projectId = (t.project_id as string) ?? null;
    const customerId = (t.customer_id as string) ?? await customerForProject(projectId);
    const expected = toCents(t.amount);
    const paid = toCents(t.paid_amount) > 0 ? toCents(t.paid_amount) : expected;
    const isPaid = t.status === 'pagata' || t.status === 'parziale';
    const description = String(t.description || 'Pagamento');
    const warnings: string[] = [];
    if (!customerId) warnings.push('Nessun cliente: finirà in "Da abbinare"');
    if (isPaid) {
      if (paid > expected) warnings.push(`Incassato ${(paid / 100).toFixed(2)} € su ${(expected / 100).toFixed(2)} € previsti: l'eccedenza resta non abbinata`);
      if (!t.paid_date) warnings.push('Data di incasso assente: usata la data di inserimento');
      candidates.push({
        key: `tracker:${t.id}`,
        type: 'payment',
        origin: 'tracker',
        origin_label: 'Tracker manuale',
        amount_cents: paid,
        refunded_cents: 0,
        received_on: dateOf(t.paid_date ?? t.created_at),
        due_on: dateOf(t.due_date),
        method: methodFromText(t.payment_method as string | null),
        provider: 'import',
        provider_ref: `tracker:${t.id}`,
        customer_id: customerId,
        customer_name: null,
        project_id: projectId,
        project_name: null,
        description,
        receivable: customerId ? { mode: 'create', amount_cents: expected, description, due_on: dateOf(t.due_date) } : null,
        allocate_cents: 0,
        warnings,
        default_selected: true,
        already_imported: false,
      });
    } else if (expected > 0 && customerId) {
      candidates.push({
        key: `tracker-open:${t.id}`,
        type: 'receivable',
        origin: 'tracker',
        origin_label: 'Tracker: da incassare',
        amount_cents: expected,
        refunded_cents: 0,
        received_on: null,
        due_on: dateOf(t.due_date),
        method: null,
        provider: null,
        provider_ref: null,
        customer_id: customerId,
        customer_name: null,
        project_id: projectId,
        project_name: null,
        description,
        receivable: { mode: 'create', amount_cents: expected, description, due_on: dateOf(t.due_date) },
        allocate_cents: 0,
        warnings,
        default_selected: true,
        already_imported: false,
      });
    }
  }

  // Abbinamento proposto, già importati, nomi.
  for (const c of candidates) {
    if (c.type === 'payment' && c.receivable) {
      const net = c.amount_cents - c.refunded_cents;
      const room = c.receivable.mode === 'existing' ? c.receivable.outstanding_cents : c.receivable.amount_cents;
      c.allocate_cents = Math.max(Math.min(net, room), 0);
    }
  }
  const refs = candidates.filter((c) => c.provider_ref).map((c) => `${c.provider}\u0000${c.provider_ref}`);
  if (refs.length) {
    const existing = await sql`SELECT provider, provider_ref FROM payments WHERE provider_ref IS NOT NULL`;
    const done = new Set(existing.map((e) => `${e.provider}\u0000${e.provider_ref}`));
    for (const c of candidates) if (c.provider_ref && done.has(`${c.provider}\u0000${c.provider_ref}`)) c.already_imported = true;
  }
  const openKeys = candidates.filter((c) => c.type === 'receivable').map((c) => c.key);
  if (openKeys.length) {
    const existing = await sql`SELECT metadata->>'import_key' AS k FROM receivables WHERE metadata->>'import_key' = ANY(${openKeys})`;
    const done = new Set(existing.map((e) => String(e.k)));
    for (const c of candidates) if (c.type === 'receivable' && done.has(c.key)) c.already_imported = true;
  }

  // Possibili doppioni: stesso cliente (o progetto), stesso importo, entro 45 giorni.
  const payments = candidates.filter((c) => c.type === 'payment').sort((a, b) => PRIORITY[a.origin] - PRIORITY[b.origin]);
  for (let i = 0; i < payments.length; i++) {
    for (let j = i + 1; j < payments.length; j++) {
      const a = payments[i];
      const b = payments[j];
      const sameOwner = (a.customer_id && a.customer_id === b.customer_id) || (a.project_id && a.project_id === b.project_id);
      if (!sameOwner || a.amount_cents !== b.amount_cents || !a.received_on || !b.received_on) continue;
      const days = Math.abs(Date.parse(a.received_on) - Date.parse(b.received_on)) / 86_400_000;
      if (days > 45) continue;
      b.warnings.push(`Possibile doppione di "${a.origin_label}" del ${a.received_on}: non selezionato`);
      a.warnings.push(`Possibile doppione: "${b.origin_label}" del ${b.received_on} con lo stesso importo`);
      b.default_selected = false;
    }
  }

  const lookup = await names(
    [...new Set(candidates.map((c) => c.customer_id).filter(Boolean) as string[])],
    [...new Set(candidates.map((c) => c.project_id).filter(Boolean) as string[])],
  );
  for (const c of candidates) {
    c.customer_name = c.customer_id ? lookup.customer.get(c.customer_id) ?? null : null;
    c.project_name = c.project_id ? lookup.project.get(c.project_id) ?? null : null;
    if (c.already_imported) c.default_selected = false;
  }

  candidates.sort((a, b) => (b.received_on ?? b.due_on ?? '').localeCompare(a.received_on ?? a.due_on ?? ''));
  const selected = candidates.filter((c) => c.type === 'payment' && c.default_selected);
  const byYear = new Map<string, { cents: number; n: number }>();
  for (const c of selected) {
    const y = (c.received_on ?? '').slice(0, 4) || '—';
    const cur = byYear.get(y) ?? { cents: 0, n: 0 };
    cur.cents += c.amount_cents - c.refunded_cents;
    cur.n++;
    byYear.set(y, cur);
  }
  return {
    candidates,
    totals: {
      selected_payments_cents: selected.reduce((s, c) => s + c.amount_cents - c.refunded_cents, 0),
      by_year: [...byYear].sort(([a], [b]) => b.localeCompare(a)).map(([year, v]) => ({ year, payments_cents: v.cents, count: v.n })),
    },
  };
}

export interface ImportResult {
  imported: string[];
  skipped: Array<{ key: string; reason: string }>;
  errors: Array<{ key: string; error: string }>;
}

/** Importa le proposte confermate. Ogni proposta in una transazione sua. */
export async function applyImport(keys: string[], createdBy: string | null): Promise<ImportResult> {
  const preview = await previewImport();
  const byKey = new Map(preview.candidates.map((c) => [c.key, c]));
  const result: ImportResult = { imported: [], skipped: [], errors: [] };

  for (const key of [...new Set(keys)]) {
    const c = byKey.get(key);
    if (!c) { result.skipped.push({ key, reason: 'Proposta non trovata (dati cambiati?)' }); continue; }
    if (c.already_imported) { result.skipped.push({ key, reason: 'Già nel registro' }); continue; }
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await sql.begin(async (tx: any) => {
        let receivableId: string | null = null;
        if (c.receivable?.mode === 'existing') receivableId = c.receivable.receivable_id;
        if (c.receivable?.mode === 'create') {
          const [row] = await tx`
            INSERT INTO receivables ${tx({
              customer_id: c.customer_id,
              project_id: c.project_id,
              description: c.receivable.description,
              amount_cents: c.receivable.amount_cents,
              due_on: c.receivable.due_on,
              kind: 'one_off',
              source: 'import',
              metadata: tx.json({ import_key: c.key }),
              created_by: createdBy,
            })}
            RETURNING id
          `;
          receivableId = row.id;
        }
        if (c.type === 'receivable') return;
        const res = await recordPayment({
          amountCents: c.amount_cents,
          receivedOn: c.received_on ?? romeDate(),
          method: c.method ?? 'other',
          source: 'import',
          provider: c.provider,
          providerRef: c.provider_ref,
          customerId: c.customer_id,
          projectId: c.project_id,
          description: c.description,
          metadata: { import_key: c.key, origin: c.origin, warnings: c.warnings },
          createdBy,
          allocations: receivableId && c.allocate_cents > 0 ? [{ receivableId, amountCents: c.allocate_cents }] : [],
        }, tx);
        if (c.refunded_cents > 0) {
          await tx`
            UPDATE payments SET refunded_cents = ${c.refunded_cents},
              metadata = jsonb_set(metadata, '{refunds}', ${tx.json([{ ref: 'import', amount_cents: c.refunded_cents, at: new Date().toISOString() }])}::jsonb)
            WHERE id = ${res.payment.id} AND refunded_cents = 0
          `;
        }
      });
      result.imported.push(key);
    } catch (err) {
      result.errors.push({ key, error: (err as Error).message });
    }
  }
  return result;
}
