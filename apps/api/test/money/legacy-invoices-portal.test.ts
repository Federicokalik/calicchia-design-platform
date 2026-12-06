/**
 * Fase 8 — fatture di prima in sola lettura, portale sulle fatture
 * elettroniche, retention ed export GDPR sui documenti veri.
 *
 *  - il portale (e l'anteprima nell'admin) mostra le fatture elettroniche
 *    emesse con stato di pagamento dagli incassi abbinati e il PDF di
 *    cortesia; bozze e scartate no; le fatture di prima restano come storico;
 *  - /api/invoices: lettura sì, scritture e XML fatto a mano 410;
 *  - webhook Stripe: invoice.* non scrive più invoices ma la mappatura
 *    fattura Stripe → abbonamento, che il payment_intent usa per collegare
 *    l'incasso all'abbonamento;
 *  - retention: un cliente con sole fatture elettroniche recenti non si
 *    anonimizza (prima contavano solo le fatture di prima);
 *  - export GDPR con fatture elettroniche, proforma e incassi; ricerca per
 *    numero di fattura elettronica.
 */

import { TEST_STRIPE_SECRET_KEY, TEST_STRIPE_WEBHOOK_SECRET } from '../crm/_stripe-env';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import bcrypt from 'bcrypt';
import Stripe from 'stripe';
import { onBeforeDatabaseClose, sql, useTestDatabase } from '../helpers/db';
import { useCrmFixtures } from '../helpers/crm';
import { withEnv } from '../helpers/env';
import { api } from '../helpers/http';
import { purgeEInvoices } from '../helpers/einvoices';
import { savePrivateFile } from '../../src/lib/private-files';
import { addCustomerPerson } from '../../src/lib/people/service';
import { executeTool } from '../../src/lib/agent/tools';

useTestDatabase();
const crm = useCrmFixtures('legacy-invoices-f8');

// Anno lontano e solo di questi test: la numerazione vera non si tocca.
const YEAR = 2097;
let seq = 1000 + Math.floor(Math.random() * 50_000);

const customerIds: string[] = [];
const einvoiceIds: string[] = [];
const eventIds: string[] = [];
onBeforeDatabaseClose(async () => {
  // Anche le bozze create da sole dagli incassi (fase 4: una bozza per incasso).
  if (einvoiceIds.length || customerIds.length) await purgeEInvoices({ invoiceIds: einvoiceIds, customerIds });
  if (eventIds.length) await sql`DELETE FROM stripe_webhook_logs WHERE event_id = ANY(${eventIds})`;
  if (!customerIds.length) return;
  await sql`DELETE FROM stripe_invoice_subscriptions WHERE customer_id = ANY(${customerIds}::uuid[])`;
  await sql`DELETE FROM payments WHERE customer_id = ANY(${customerIds}::uuid[])`;
  await sql`DELETE FROM subscriptions WHERE customer_id = ANY(${customerIds}::uuid[])`;
  await sql`DELETE FROM proformas WHERE customer_id = ANY(${customerIds}::uuid[])`;
  await sql`DELETE FROM invoices WHERE customer_id = ANY(${customerIds}::uuid[])`;
  await sql`DELETE FROM client_projects WHERE customer_id = ANY(${customerIds}::uuid[])`;
  await sql`DELETE FROM people WHERE email_norm LIKE ${'%@f8-people.example.test'}`;
});

async function customer(overrides: Record<string, unknown> = {}) {
  const c = await crm.customer({ company_name: 'Fatture Srl', ...overrides });
  customerIds.push(c.id);
  return c;
}

/** Fattura elettronica emessa (stato imported: numero, data e snapshot, niente provider). */
async function einvoice(customerId: string, opts: { cents?: number; status?: string; type?: 'TD01' | 'TD04'; issueDate?: string; related?: string } = {}) {
  const n = ++seq;
  const cents = opts.cents ?? 50_000;
  const status = opts.status ?? 'imported';
  const draft = status === 'draft';
  const [row] = await sql<Array<{ id: string; number: string }>>`
    INSERT INTO e_invoices ${sql({
      document_type: opts.type ?? 'TD01',
      status,
      year: draft ? null : YEAR,
      seq: draft ? null : n,
      number: draft ? null : `${n}/${YEAR}`,
      issue_date: draft ? null : (opts.issueDate ?? `${YEAR}-03-10`),
      customer_id: customerId,
      customer_snapshot: draft ? null : (sql.json({ name: 'Fatture Srl', is_company: true }) as unknown as string),
      related_invoice_id: opts.related ?? null,
      line_items: sql.json([{ description: 'Sito web', quantity: 1, unit_price_cents: cents, amount_cents: cents, kind: 'service' }]) as unknown as string,
      subtotal_cents: cents,
      stamp_duty_cents: 0,
      total_cents: cents,
    })}
    RETURNING id, number
  `;
  einvoiceIds.push(row.id);
  return row;
}

async function payment(customerId: string, cents: number, receivedOn = `${YEAR}-03-12`) {
  const [row] = await sql<Array<{ id: string }>>`
    INSERT INTO payments ${sql({ customer_id: customerId, amount_cents: cents, received_on: receivedOn, method: 'bank_transfer', source: 'manual' })}
    RETURNING id
  `;
  return row.id;
}

let codeCounter = 0;
async function portalCookie(customerId: string): Promise<string> {
  const code = `f8inv${Date.now().toString(36)}${++codeCounter}`;
  await sql`UPDATE customers SET portal_access_code_hash = ${await bcrypt.hash(code, 4)} WHERE id = ${customerId}`;
  const res = await api.post('/api/portal/login-by-code', { body: { access_code: code } });
  assert.equal(res.status, 200, res.text);
  const match = (res.headers.get('set-cookie') ?? '').match(/portal_token=([^;]+)/);
  assert.ok(match);
  return `portal_token=${match[1]}`;
}

describe('portale: fatture elettroniche', () => {
  test('emesse sì, bozze e scartate no; pagamento dagli incassi abbinati; storico di prima in coda', async () => {
    const c = await customer();
    const paid = await einvoice(c.id, { cents: 30_000, issueDate: `${YEAR}-03-01` });
    const partial = await einvoice(c.id, { cents: 20_000, issueDate: `${YEAR}-04-01` });
    await einvoice(c.id, { status: 'draft' });
    await einvoice(c.id, { status: 'rejected', issueDate: `${YEAR}-04-02` });
    const credit = await einvoice(c.id, { cents: 5_000, type: 'TD04', issueDate: `${YEAR}-05-01`, related: paid.id });
    await sql`INSERT INTO e_invoice_payments ${sql({ invoice_id: paid.id, payment_id: await payment(c.id, 30_000), amount_cents: 30_000 })}`;
    await sql`INSERT INTO e_invoice_payments ${sql({ invoice_id: partial.id, payment_id: await payment(c.id, 5_000), amount_cents: 5_000 })}`;
    await sql`INSERT INTO invoices ${sql({ customer_id: c.id, status: 'open', invoice_number: `OLD-${crm.prefix}`, subtotal: 65, total: 65, issue_date: '2026-01-10' })}`;
    await sql`INSERT INTO invoices ${sql({ customer_id: c.id, status: 'draft', subtotal: 10, total: 10 })}`;

    const cookie = await portalCookie(c.id);
    const res = await api.get('/api/portal/invoices', { headers: { cookie } });
    assert.equal(res.status, 200, res.text);
    const rows = res.json.invoices as Array<Record<string, any>>;
    assert.deepEqual(rows.map((r) => [r.invoice_number, r.source, r.status]), [
      [credit.number, 'einvoice', 'credit_note'],
      [partial.number, 'einvoice', 'open'],
      [paid.number, 'einvoice', 'paid'],
      [`OLD-${crm.prefix}`, 'legacy', 'open'],
    ]);
    const p = rows.find((r) => r.id === partial.id)!;
    assert.deepEqual([p.total, p.amount_paid, p.amount_due, p.payment_status], [200, 50, 150, 'partial']);
    assert.equal(p.pdf_url, `/api/portal/invoices/${partial.id}/pdf`);
    // Da pagare: 150 € della parziale + 65 € della vecchia aperta; pagato: 300 + 50.
    assert.deepEqual(res.json.totals, { total_paid: 350, total_pending: 215 });

    const detail = await api.get(`/api/portal/invoices/${paid.id}`, { headers: { cookie } });
    assert.equal(detail.status, 200, detail.text);
    assert.equal(detail.json.invoice.status, 'paid');
    assert.equal(detail.json.invoice.line_items[0].unit_price, 300);

    const dash = await api.get('/api/portal/dashboard', { headers: { cookie } });
    assert.equal(dash.json.stats.open_invoices, 2, 'la parziale elettronica e la vecchia aperta');

    const preview = await api.get(`/api/portal-admin/preview/${c.id}`, { auth: 'admin' });
    assert.equal(preview.status, 200, preview.text);
    assert.deepEqual(preview.json.invoices.map((i: { id: string }) => i.id), rows.map((r) => r.id), 'l’anteprima nell’admin mostra le stesse fatture');
  });

  test('PDF di cortesia: solo le proprie fatture elettroniche', async () => {
    const c = await customer();
    const other = await customer({ company_name: 'Altro Srl' });
    const inv = await einvoice(c.id);
    const name = `test-${inv.id}.pdf`;
    await savePrivateFile('einvoices', name, Buffer.from('%PDF-1.4 cortesia'));
    await sql`UPDATE e_invoices SET pdf_path = ${`einvoices/${name}`} WHERE id = ${inv.id}`;
    const foreign = await einvoice(other.id);
    const [legacy] = await sql<Array<{ id: string }>>`
      INSERT INTO invoices ${sql({ customer_id: c.id, status: 'open', invoice_number: `OLDPDF-${crm.prefix}`, subtotal: 5, total: 5 })} RETURNING id
    `;

    const cookie = await portalCookie(c.id);
    const ok = await api.get(`/api/portal/invoices/${inv.id}/pdf`, { headers: { cookie } });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.headers.get('content-type'), 'application/pdf');
    assert.match(ok.text, /^%PDF/);
    assert.equal((await api.get(`/api/portal/invoices/${foreign.id}/pdf`, { headers: { cookie } })).status, 404, 'fattura di un altro cliente');
    assert.equal((await api.get(`/api/portal/invoices/${legacy.id}/pdf`, { headers: { cookie } })).status, 404, 'le fatture di prima non hanno PDF di cortesia');
  });
});

describe('fatture di prima: storico in sola lettura', () => {
  test('lettura sì; creazione, modifica, stato, eliminazione e XML fatto a mano 410', async () => {
    const c = await customer();
    const [inv] = await sql<Array<{ id: string }>>`
      INSERT INTO invoices ${sql({ customer_id: c.id, status: 'open', invoice_number: `RO-${crm.prefix}`, subtotal: 100, total: 100 })} RETURNING id
    `;
    assert.equal((await api.get(`/api/invoices?customer_id=${c.id}`, { auth: 'admin' })).json.invoices.length, 1);
    assert.equal((await api.get(`/api/invoices/${inv.id}`, { auth: 'admin' })).status, 200);

    const calls = [
      api.post('/api/invoices', { auth: 'admin', body: { customer_id: c.id, subtotal: 1, total: 1 } }),
      api.put(`/api/invoices/${inv.id}`, { auth: 'admin', body: { notes: 'x' } }),
      api.put(`/api/invoices/${inv.id}/status`, { auth: 'admin', body: { action: 'pay' } }),
      api.post(`/api/invoices/${inv.id}/status`, { auth: 'admin', body: { action: 'pay' } }),
      api.delete(`/api/invoices/${inv.id}`, { auth: 'admin' }),
      api.get(`/api/invoices/${inv.id}/sdi-xml`, { auth: 'admin' }),
    ];
    for (const res of await Promise.all(calls)) assert.equal(res.status, 410, res.text);
    const [row] = await sql`SELECT status, notes FROM invoices WHERE id = ${inv.id}`;
    assert.deepEqual({ ...row }, { status: 'open', notes: null }, 'nessuna scrittura');
  });
});

describe('webhook Stripe', () => {
  const signer = new Stripe(TEST_STRIPE_SECRET_KEY, { apiVersion: '2025-02-24.acacia' });

  async function webhook(type: string, object: Record<string, unknown>) {
    const id = `evt_${randomBytes(8).toString('hex')}`;
    eventIds.push(id);
    const payload = JSON.stringify({ id, object: 'event', type, created: Math.floor(Date.now() / 1000), data: { object }, livemode: false, api_version: '2025-02-24.acacia' });
    const signature = signer.webhooks.generateTestHeaderString({ payload, secret: TEST_STRIPE_WEBHOOK_SECRET });
    // La chiave serve solo a far accettare il webhook: la mappatura c'è già,
    // quindi nessuna chiamata parte verso api.stripe.com.
    return withEnv({ STRIPE_SECRET_KEY: TEST_STRIPE_SECRET_KEY }, () =>
      api.post('/api/stripe/webhook', { body: payload, headers: { 'content-type': 'application/json', 'stripe-signature': signature } }));
  }

  test('invoice.paid non scrive le fatture di prima; il payment_intent trova l’abbonamento', async () => {
    const stripeCustomer = `cus_${randomBytes(6).toString('hex')}`;
    const stripeSub = `sub_${randomBytes(6).toString('hex')}`;
    const stripeInvoice = `in_${randomBytes(6).toString('hex')}`;
    const c = await customer({ stripe_customer_id: stripeCustomer });
    const [sub] = await sql<Array<{ id: string }>>`
      INSERT INTO subscriptions ${sql({ customer_id: c.id, name: 'Hosting', status: 'active', amount: 120, currency: 'EUR', billing_interval: 'year', start_date: '2026-01-01', stripe_subscription_id: stripeSub })}
      RETURNING id
    `;

    const inv = await webhook('invoice.paid', {
      id: stripeInvoice, object: 'invoice', customer: stripeCustomer, subscription: stripeSub, status: 'paid',
      number: 'STRIPE-0001', total: 12_000, subtotal: 12_000, amount_paid: 12_000, amount_due: 0, currency: 'eur', created: Math.floor(Date.now() / 1000),
    });
    assert.equal(inv.status, 200, inv.text);
    const [{ n }] = await sql<Array<{ n: number }>>`SELECT count(*)::int AS n FROM invoices WHERE stripe_invoice_id = ${stripeInvoice}`;
    assert.equal(n, 0, 'niente più righe nella tabella di prima');
    const [map] = await sql`SELECT subscription_id, customer_id FROM stripe_invoice_subscriptions WHERE stripe_invoice_id = ${stripeInvoice}`;
    assert.deepEqual({ ...map }, { subscription_id: sub.id, customer_id: c.id });

    const pi = `pi_${randomBytes(6).toString('hex')}`;
    const paid = await webhook('payment_intent.succeeded', {
      id: pi, object: 'payment_intent', amount: 12_000, amount_received: 12_000, currency: 'eur', customer: stripeCustomer,
      invoice: stripeInvoice, created: Math.floor(Date.now() / 1000), description: null, receipt_email: null,
    });
    assert.equal(paid.status, 200, paid.text);
    const [pay] = await sql`SELECT subscription_id, customer_id, amount_cents FROM payments WHERE provider_ref = ${pi}`;
    assert.deepEqual({ ...pay, amount_cents: Number(pay.amount_cents) }, { subscription_id: sub.id, customer_id: c.id, amount_cents: 12_000 });
  });
});

describe('retention e GDPR', () => {
  test('un cliente vecchio con fatture elettroniche recenti non si anonimizza; senza attività sì', async () => {
    const active = await customer({ company_name: 'Attivo Srl' });
    const dormant = await customer({ company_name: 'Dormiente Srl' });
    await sql`UPDATE customers SET created_at = now() - interval '12 years' WHERE id = ANY(${[active.id, dormant.id]}::uuid[])`;
    await einvoice(active.id, { issueDate: new Date().toISOString().slice(0, 10) });

    await sql`SELECT anonymize_customers_post_retention(10)`;
    const rows = await sql<Array<{ id: string; anonymized_at: Date | null }>>`
      SELECT id, anonymized_at FROM customers WHERE id = ANY(${[active.id, dormant.id]}::uuid[])
    `;
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.anonymized_at !== null]));
    assert.equal(byId[active.id], false, 'fattura elettronica recente: si conserva');
    assert.equal(byId[dormant.id], true, 'nessuna attività fiscale da oltre 10 anni');
  });

  test('export: fatture elettroniche, proforma e incassi', async () => {
    const email = `gdpr-f8-${randomUUID().slice(0, 8)}@example.test`;
    const c = await customer({ email });
    const inv = await einvoice(c.id);
    await payment(c.id, 50_000);
    const res = await api.get(`/api/gdpr-requests/export/${encodeURIComponent(email)}`, { auth: 'admin' });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.json.e_invoices.map((r: { id: string }) => r.id), [inv.id]);
    assert.equal(res.json.payments.length, 1);
    assert.ok(Array.isArray(res.json.proformas));
  });

  test('ricerca: numero di fattura elettronica', async () => {
    const c = await customer();
    const inv = await einvoice(c.id);
    const res = await api.get(`/api/search?q=${encodeURIComponent(inv.number)}`, { auth: 'admin' });
    assert.equal(res.status, 200, res.text);
    const hit = res.json.results.invoices.find((r: { id: string }) => r.id === inv.id);
    assert.equal(hit?.source, 'einvoice');
  });
});

describe('assistente: cliente trovato da una qualunque sua persona', () => {
  test('l’email di chi riceve le fatture (non referente) porta al cliente', async () => {
    const c = await customer();
    const billing = `amministrazione-${randomUUID().slice(0, 8)}@f8-people.example.test`;
    await addCustomerPerson(c.id, { full_name: 'Ufficio amministrazione', email: billing, roles: ['billing'] });

    const res = JSON.parse(await executeTool('create_project', { customer_email: billing.toUpperCase(), name: crm.name('progetto da MCP') }));
    assert.equal(res.created?.customer_id, c.id, JSON.stringify(res));

    const dup = JSON.parse(await executeTool('create_customer', { contact_name: 'Doppione', email: billing }));
    assert.match(String(dup.error), /già esistente/);
    assert.equal(dup.existing?.id, c.id);
  });
});
