/**
 * Fase 3 — registro unico dei soldi.
 *
 * Prima l'incassato si calcolava in cinque modi da tabelle scollegate: una
 * proforma pagata con bonifico non compariva in nessun KPI, le tasse contavano
 * bozze per data di emissione, il fatturato del cliente leggeva solo Stripe.
 *
 * Qui:
 *  - recordPayment idempotente su (provider, provider_ref), in centesimi;
 *  - rate e proforma emesse generano il credito (trigger); pagarle lo chiude;
 *  - abbinamenti entro i limiti (API e vincolo del database), rimborsi e
 *    annullamenti che riaprono il credito;
 *  - fatturato del cliente = incassato netto (trigger);
 *  - ogni ripartizione dei KPI somma al totale del registro;
 *  - tasse per cassa con INPS versato dedotto e acconti sull'anno prima;
 *  - import dello storico con anteprima, doppioni segnalati, idempotente.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { onBeforeDatabaseClose, sql, useTestDatabase } from '../helpers/db';
import { useCrmFixtures } from '../helpers/crm';
import { purgeEInvoices } from '../helpers/einvoices';
import { api } from '../helpers/http';
import {
  LedgerError,
  allocatePayment,
  getReceivable,
  receivableForSchedule,
  recordPayment,
  refundPayment,
  voidPayment,
} from '../../src/lib/money/ledger';
import { collectedSummary } from '../../src/lib/money/kpi';
import { computeYearTax, deadlinesFor } from '../../src/lib/tax/forfettario';
import { applyImport, previewImport } from '../../src/lib/money/import';
import { recordPaymentSuccess } from '../../src/lib/payment-events';

useTestDatabase();
const crm = useCrmFixtures('money-ledger');
const marker = `money-${randomUUID().slice(0, 8)}`;
// Anno lontano: i KPI e le tasse dei test non si mescolano con altri dati.
const YEAR = 2091;

onBeforeDatabaseClose(async () => {
  const ids = (await sql<Array<{ id: string }>>`SELECT id FROM payments WHERE description LIKE ${marker + '%'} OR metadata->>'marker' = ${marker}`).map((r) => r.id);
  await purgeEInvoices({ paymentIds: ids });
  await sql`DELETE FROM payments WHERE description LIKE ${marker + '%'} OR metadata->>'marker' = ${marker}`;
  await sql`DELETE FROM tax_payments WHERE description = ${marker}`;
  await sql`DELETE FROM payment_links WHERE provider_order_id LIKE ${marker + '%'}`;
  await sql`DELETE FROM payment_tracker WHERE description LIKE ${marker + '%'}`;
});

async function project(customerId: string) {
  const [row] = await sql<Array<{ id: string }>>`
    INSERT INTO client_projects ${sql({ customer_id: customerId, name: `${marker} progetto` })} RETURNING id
  `;
  return row.id;
}

async function schedule(projectId: string, amount: number, dueDate: string | null = null) {
  const [row] = await sql<Array<{ id: string }>>`
    INSERT INTO payment_schedules ${sql({ project_id: projectId, title: `${marker} rata`, amount, due_date: dueDate })} RETURNING id
  `;
  return row.id;
}

describe('recordPayment e crediti', () => {
  test('idempotente su provider_ref; il fatturato del cliente segue il registro', async () => {
    const customer = await crm.customer();
    const input = {
      amountCents: 12_345,
      receivedOn: `${YEAR}-03-10`,
      method: 'bank_transfer' as const,
      source: 'manual' as const,
      provider: 'test',
      providerRef: `${marker}-idem`,
      customerId: customer.id,
      description: `${marker} idempotenza`,
    };
    const first = await recordPayment(input);
    const second = await recordPayment(input);
    assert.equal(first.created, true);
    assert.equal(second.created, false);
    assert.equal(second.payment.id, first.payment.id);
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM payments WHERE provider = 'test' AND provider_ref = ${`${marker}-idem`}`;
    assert.equal(n, 1);

    const [cust] = await sql`SELECT total_revenue FROM customers WHERE id = ${customer.id}`;
    assert.equal(Number(cust.total_revenue), 123.45);
    await refundPayment({ paymentId: first.payment.id }, 2_345, { refundRef: 'r1' });
    await refundPayment({ paymentId: first.payment.id }, 2_345, { refundRef: 'r1' }); // stesso rimborso: una volta
    const [after] = await sql`SELECT total_revenue FROM customers WHERE id = ${customer.id}`;
    assert.equal(Number(after.total_revenue), 100);
  });

  test('una rata genera il credito; segnarla pagata registra l\'incasso e chiude il credito', async () => {
    const customer = await crm.customer();
    const projectId = await project(customer.id);
    const scheduleId = await schedule(projectId, 359.75, `${YEAR}-04-01`);
    const receivableId = await receivableForSchedule(scheduleId);
    assert.ok(receivableId, 'credito creato dal trigger');
    const r0 = (await getReceivable(receivableId!))!;
    assert.equal(r0.customer_id, customer.id, 'cliente dal progetto');
    assert.equal(r0.amount_cents, 35_975);

    const res = await api.patch(`/api/payments/schedules/${scheduleId}`, {
      auth: 'admin',
      body: { status: 'paid', paid_at: `${YEAR}-03-28`, payment_method: 'revolut' },
    });
    assert.equal(res.status, 200, res.text);
    assert.ok(res.json.ledger_payment_id);
    const r1 = (await getReceivable(receivableId!))!;
    assert.equal(r1.status, 'paid');
    const [p] = await sql`SELECT method, received_on::text AS d, amount_cents FROM payments WHERE id = ${res.json.ledger_payment_id as string}`;
    assert.deepEqual({ method: p.method, d: p.d, cents: Number(p.amount_cents) }, { method: 'revolut', d: `${YEAR}-03-28`, cents: 35_975 });

    // Una seconda PATCH uguale non registra un altro incasso.
    const again = await api.patch(`/api/payments/schedules/${scheduleId}`, { auth: 'admin', body: { status: 'paid' } });
    assert.equal(again.json.ledger_payment_id, null);
    await purgeEInvoices({ paymentIds: [res.json.ledger_payment_id as string] });
    await sql`DELETE FROM payments WHERE id = ${res.json.ledger_payment_id as string}`;
    await sql`DELETE FROM payment_schedules WHERE id = ${scheduleId}`;
  });

  test('abbinamenti nei limiti, rimborso e annullamento riaprono il credito', async () => {
    const customer = await crm.customer();
    const receivable = await api.post('/api/money/receivables', {
      auth: 'admin',
      body: { customer_id: customer.id, description: `${marker} lavoro`, amount_cents: 50_000, due_on: `${YEAR}-05-01` },
    });
    assert.equal(receivable.status, 201, receivable.text);
    const rid = receivable.json.receivable.id as string;

    const pay = await api.post('/api/money/payments', {
      auth: 'admin',
      body: {
        amount_cents: 60_000, received_on: `${YEAR}-04-20`, method: 'bank_transfer',
        customer_id: customer.id, description: `${marker} bonifico`, allocations: [{ receivable_id: rid }],
      },
    });
    assert.equal(pay.status, 201, pay.text);
    const pid = pay.json.payment.id as string;
    assert.equal(pay.json.payment.allocated_cents, 50_000, 'abbina fino al residuo del credito');
    assert.equal(pay.json.payment.unallocated_cents, 10_000);
    assert.equal((await getReceivable(rid))!.status, 'paid');

    // Oltre il residuo: rifiutato.
    await assert.rejects(allocatePayment(pid, rid, 1), LedgerError);
    // Vincolo del database: anche scrivendo direttamente.
    await assert.rejects(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tx di postgres-js
      sql.begin(async (tx: any) => {
        await tx`UPDATE payment_allocations SET amount_cents = 70000 WHERE payment_id = ${pid}`;
      }),
      /oltre/,
    );

    // Rimborso di 20.000: netto 40.000 → l'abbinamento scende a 40.000, credito parziale.
    await refundPayment({ paymentId: pid }, 20_000, { refundRef: 'rimborso-1' });
    const afterRefund = (await getReceivable(rid))!;
    assert.equal(afterRefund.allocated_cents, 40_000);
    assert.equal(afterRefund.status, 'partial', 'scadenza futura: parziale, non scaduto');
  });

  test('annullare un incasso lo toglie da KPI e abbinamenti', async () => {
    const customer = await crm.customer();
    const res = await recordPayment({
      amountCents: 1_000, receivedOn: `${YEAR}-06-01`, method: 'cash', source: 'manual',
      customerId: customer.id, description: `${marker} da annullare`,
    });
    const before = await collectedSummary({ from: `${YEAR}-06-01`, to: `${YEAR}-06-01` }, { customerId: customer.id });
    await voidPayment(res.payment.id, 'registrato due volte');
    const after = await collectedSummary({ from: `${YEAR}-06-01`, to: `${YEAR}-06-01` }, { customerId: customer.id });
    assert.equal(before.total_cents - after.total_cents, 1_000);
  });
});

describe('controlli sugli incassi', () => {
  test('un incasso annullato non si rimborsa; il progetto deve essere del cliente', async () => {
    const [a, b] = [await crm.customer(), await crm.customer()];
    const projectOfB = await project(b.id);
    const res = await api.post('/api/money/payments', {
      auth: 'admin',
      body: { amount_cents: 5_000, received_on: `${YEAR}-07-01`, method: 'cash', customer_id: a.id, description: `${marker} controlli` },
    });
    const id = res.json.payment.id as string;

    const wrongProject = await api.patch(`/api/money/payments/${id}`, { auth: 'admin', body: { project_id: projectOfB } });
    assert.equal(wrongProject.status, 422, wrongProject.text);

    await voidPayment(id, 'errore di prova');
    const refund = await api.post(`/api/money/payments/${id}/refund`, { auth: 'admin', body: { amount_cents: 1_000 } });
    assert.equal(refund.status, 409, refund.text);

    const detail = await api.get(`/api/money/payments/${id}`, { auth: 'admin' });
    assert.equal(detail.status, 200);
    assert.ok(detail.json.payment.customer_name, 'nome del cliente nel dettaglio');
  });
});

describe('proforma e link di pagamento', () => {
  test('proforma emessa → credito; pagata → incasso abbinato; stessa chiave dell\'import', async () => {
    const customer = await crm.customer();
    const draft = await api.post('/api/proformas', {
      auth: 'admin',
      body: { customer_id: customer.id, lines: [{ description: `${marker} servizio`, quantity: 1, unit_price: 149 }] },
    });
    assert.equal(draft.status, 201, draft.text);
    const id = draft.json.proforma.id as string;
    // Emissione diretta (l'emissione via API chiede i dati del fornitore nelle impostazioni).
    await sql`
      UPDATE proformas SET status = 'issued', year = ${YEAR}, seq = ${9000 + Math.floor(Math.random() * 900)},
        issue_date = ${`${YEAR}-01-10`}, due_date = ${`${YEAR}-01-20`}, subtotal_cents = 14900, stamp_duty_cents = 0, total_cents = 14900
      WHERE id = ${id}
    `;
    const [rec] = await sql`SELECT r.id, b.status, r.amount_cents FROM receivables r JOIN receivable_balances b ON b.receivable_id = r.id WHERE r.proforma_id = ${id}`;
    assert.ok(rec, 'credito della proforma');
    assert.equal(Number(rec.amount_cents), 14_900);

    const paid = await api.post(`/api/proformas/${id}/mark-paid`, { auth: 'admin', body: { payment_method: 'bonifico', paid_at: new Date().toISOString() } });
    assert.equal(paid.status, 200, paid.text);
    const [payment] = await sql`SELECT method, source, amount_cents FROM payments WHERE provider = 'proforma' AND provider_ref = ${id}`;
    assert.equal(payment.method, 'bank_transfer');
    assert.equal(payment.source, 'proforma');
    const [after] = await sql`SELECT status FROM receivable_balances WHERE receivable_id = ${rec.id}`;
    assert.equal(after.status, 'paid');

    // L'import dello storico la riconosce come già registrata.
    const preview = await previewImport();
    const candidate = preview.candidates.find((c) => c.key === `proforma:${id}`);
    assert.ok(candidate);
    assert.equal(candidate!.already_imported, true);
    const [pfPayment] = await sql<Array<{ id: string }>>`SELECT id FROM payments WHERE provider = 'proforma' AND provider_ref = ${id}`;
    await purgeEInvoices({ paymentIds: [pfPayment.id] });
    await sql`DELETE FROM payments WHERE provider = 'proforma' AND provider_ref = ${id}`;
    await sql`DELETE FROM receivables WHERE proforma_id = ${id}`;
    const [{ converted_invoice_id: inv }] = await sql`SELECT converted_invoice_id FROM proformas WHERE id = ${id}`;
    await sql`DELETE FROM proformas WHERE id = ${id}`;
    if (inv) await sql`DELETE FROM invoices WHERE id = ${inv}`;
  });

  test('link pagato (checkout) e payment intent Stripe: un solo incasso, abbinato alla rata', async () => {
    const customer = await crm.customer();
    const projectId = await project(customer.id);
    const scheduleId = await schedule(projectId, 250);
    const sessionId = `${marker}-cs`;
    const piId = `${marker}-pi`;
    await sql`
      INSERT INTO payment_links ${sql({ provider: 'stripe', provider_order_id: sessionId, payment_schedule_id: scheduleId, amount: 250, status: 'active' })}
    `;
    // Il payment intent arriva prima (webhook), senza sapere la rata.
    const early = await recordPayment({
      amountCents: 25_000, receivedOn: new Date(), method: 'stripe', source: 'stripe',
      provider: 'stripe', providerRef: piId, customerId: customer.id, description: `${marker} carta`,
    });
    // Poi il checkout del link: stessa riga, ora abbinata.
    const res = await recordPaymentSuccess({ provider: 'stripe', providerOrderId: sessionId, amount: 250, ledgerRef: piId });
    assert.equal(res.alreadyProcessed, false);
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM payments WHERE provider = 'stripe' AND provider_ref = ${piId}`;
    assert.equal(n, 1, 'nessun doppio conteggio');
    const receivableId = (await receivableForSchedule(scheduleId))!;
    const [bal] = await sql`SELECT status FROM receivable_balances WHERE receivable_id = ${receivableId}`;
    assert.equal(bal.status, 'paid');
    await purgeEInvoices({ paymentIds: [early.payment.id] });
    await sql`DELETE FROM payments WHERE id = ${early.payment.id}`;
    await sql`DELETE FROM payment_links WHERE provider_order_id = ${sessionId}`;
    await sql`DELETE FROM payment_schedules WHERE id = ${scheduleId}`;
  });
});

describe('indicatori', () => {
  test('ogni ripartizione somma al totale del registro', async () => {
    const customers = [await crm.customer(), await crm.customer()];
    const methods = ['bank_transfer', 'stripe', 'paypal', 'revolut', 'cash'] as const;
    let expected = 0;
    for (let i = 0; i < 24; i++) {
      const cents = 1_000 + ((i * 7919) % 50_000);
      expected += cents;
      await recordPayment({
        amountCents: cents,
        receivedOn: `${YEAR}-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 27) + 1).padStart(2, '0')}`,
        method: methods[i % methods.length],
        source: 'manual',
        customerId: i % 5 === 0 ? null : customers[i % 2].id,
        description: `${marker} kpi ${i}`,
        metadata: { marker },
      });
    }
    const s = await collectedSummary({ from: `${YEAR}-01-01`, to: `${YEAR}-12-31` });
    const sum = (rows: Array<{ total_cents: number }>) => rows.reduce((a, r) => a + r.total_cents, 0);
    assert.ok(s.total_cents >= expected);
    assert.equal(sum(s.by_month), s.total_cents);
    assert.equal(sum(s.by_method), s.total_cents);
    assert.equal(sum(s.by_customer), s.total_cents);
    assert.equal(sum(s.by_project), s.total_cents);
    assert.ok(s.unmatched_count >= 5, 'gli incassi senza cliente restano visibili come "da abbinare"');

    const kpi = await api.get(`/api/money/kpi?from=${YEAR}-01-01&to=${YEAR}-12-31`, { auth: 'admin' });
    assert.equal(kpi.status, 200, kpi.text);
    assert.equal(kpi.json.collected.total_cents, s.total_cents);
  });

  test('tasse per cassa: INPS versato dedotto, acconti sull\'anno precedente', async () => {
    const config = { forfettario_coefficient: 0.78, irpef_substitute_rate: 0.15, inps_rate: 0.2607, vat_regime: 'forfettario' as const };
    const before = await computeYearTax(YEAR, config);
    await sql`INSERT INTO tax_payments ${sql({ kind: 'inps', installment: 'saldo', reference_year: YEAR - 1, paid_on: `${YEAR}-06-30`, amount_cents: 100_000, description: marker })}`;
    const after = await computeYearTax(YEAR, config);
    assert.equal(after.collected_cents, before.collected_cents);
    assert.equal(after.income_cents, Math.round(after.collected_cents * 0.78));
    assert.equal(after.inps_paid_in_year_cents - before.inps_paid_in_year_cents, 100_000);
    assert.equal(after.taxable_cents, Math.max(after.income_cents - after.inps_paid_in_year_cents, 0));
    assert.equal(after.substitute_tax_cents, Math.round(after.taxable_cents * 0.15));

    // Scadenze dell'anno dopo: acconti 40/60 dell'imposta e 40/40 dei contributi.
    const deadlines = await deadlinesFor(YEAR + 1, config, `${YEAR + 1}-01-15`);
    const june = deadlines[0];
    const nov = deadlines[1];
    const item = (d: typeof june, kind: string, inst: string) => d.items.find((i) => i.kind === kind && i.installment === inst)?.due_cents ?? 0;
    if (after.substitute_tax_cents >= 25_752) {
      assert.equal(item(june, 'imposta_sostitutiva', 'primo_acconto'), Math.round(after.substitute_tax_cents * 0.4));
      assert.equal(item(nov, 'imposta_sostitutiva', 'secondo_acconto'), after.substitute_tax_cents - Math.round(after.substitute_tax_cents * 0.4));
    }
    assert.equal(item(june, 'inps', 'primo_acconto'), Math.round(after.inps_due_cents * 0.4));
    assert.equal(item(nov, 'inps', 'secondo_acconto'), Math.round(after.inps_due_cents * 0.4));
    assert.ok(june.date.endsWith('-06-30') || june.date.startsWith(`${YEAR + 1}-07-0`), 'giugno (o il lunedì dopo)');

    const forecast = await api.get(`/api/tax/forecast?year=${YEAR}`, { auth: 'admin' });
    assert.equal(forecast.status, 200, forecast.text);
    assert.equal(forecast.json.basis, 'cash');
    assert.equal(forecast.json.taxes.gross_revenue_eur, after.collected_cents / 100);
  });
});

describe('import dello storico', () => {
  test('tracker pagato → incasso + credito abbinato; idempotente; doppione segnalato', async () => {
    const customer = await crm.customer();
    const projectId = await project(customer.id);
    const [tracker] = await sql`
      INSERT INTO payment_tracker ${sql({
        project_id: projectId, description: `${marker} acconto`, amount: 350, paid_amount: 400,
        status: 'pagata', paid_date: `${YEAR}-02-07`, payment_method: 'paypal',
      })} RETURNING id
    `;
    // Stessa somma pagata come rata pochi giorni dopo: possibile doppione.
    const scheduleId = await schedule(projectId, 400);
    await sql`UPDATE payment_schedules SET paid_amount = 400, paid_at = ${`${YEAR}-02-09`}, status = 'paid', notes = 'ricevuto su PayPal' WHERE id = ${scheduleId}`;

    const preview = await previewImport();
    const t = preview.candidates.find((c) => c.key === `tracker:${tracker.id}`)!;
    assert.ok(t, 'proposta dal tracker');
    assert.equal(t.customer_id, customer.id, 'cliente dal progetto');
    assert.equal(t.amount_cents, 40_000);
    assert.equal(t.allocate_cents, 35_000, 'abbina fino al previsto');
    assert.ok(t.warnings.some((w) => w.includes('eccedenza')));
    const s = preview.candidates.find((c) => c.key === `schedule-paid:${scheduleId}`)!;
    assert.ok(s);
    assert.ok(t.warnings.some((w) => w.includes('doppione')) || s.warnings.some((w) => w.includes('doppione')));
    assert.equal(t.default_selected && s.default_selected, false, 'solo uno dei due è proposto');

    const applied = await applyImport([t.key], null);
    assert.deepEqual(applied.imported, [t.key]);
    const [p] = await sql`SELECT id, amount_cents, customer_id FROM payments WHERE provider = 'import' AND provider_ref = ${t.key}`;
    assert.equal(Number(p.amount_cents), 40_000);
    assert.equal(p.customer_id, customer.id);
    const [alloc] = await sql`SELECT a.amount_cents, b.status FROM payment_allocations a JOIN receivable_balances b ON b.receivable_id = a.receivable_id WHERE a.payment_id = ${p.id}`;
    assert.equal(Number(alloc.amount_cents), 35_000);
    assert.equal(alloc.status, 'paid');

    const again = await applyImport([t.key], null);
    assert.equal(again.imported.length, 0);
    assert.equal(again.skipped[0]?.reason, 'Già nel registro');

    await purgeEInvoices({ paymentIds: [p.id] });
    await sql`DELETE FROM payments WHERE id = ${p.id}`;
    await sql`DELETE FROM payment_tracker WHERE id = ${tracker.id}`;
    await sql`DELETE FROM payment_schedules WHERE id = ${scheduleId}`;
  });
});
