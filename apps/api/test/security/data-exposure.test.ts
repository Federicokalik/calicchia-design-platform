/**
 * Fase 0 del refactoring — dati riservati nelle risposte dell'API admin.
 *
 * Prima: `GET /api/invoices/:id`, `/:id/sdi-xml` e `GET /api/subscriptions/:id`
 * incorporavano l'intera riga del cliente (`to_jsonb(c.*)`), con
 * portal_access_code_hash e search_vector; l'elenco `GET /api/quotes-v2`
 * restituiva `q.*` con signature_token, otp_hash e l'immagine della firma;
 * clienti, blog e portfolio esponevano search_vector. Tutto questo finiva anche
 * nel contesto dei modelli tramite il gateway MCP.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { onBeforeDatabaseClose, sql, useTestDatabase } from '../helpers/db';
import { jsonb } from '../../src/db';
import { useCrmFixtures } from '../helpers/crm';
import { api } from '../helpers/http';

useTestDatabase();
const crm = useCrmFixtures('sec-exposure');

const FORBIDDEN_CUSTOMER_KEYS = ['portal_access_code_hash', 'portal_access_code', 'search_vector'];
const FORBIDDEN_QUOTE_KEYS = ['signature_token', 'otp_code', 'otp_hash', 'otp_expires_at', 'otp_attempts', 'signature_image'];

const createdBlogSlugs: string[] = [];
onBeforeDatabaseClose(async () => {
  if (createdBlogSlugs.length) await sql`DELETE FROM blog_posts WHERE slug = ANY(${createdBlogSlugs})`;
});

function assertNoKeys(obj: Record<string, unknown>, keys: string[], where: string): void {
  for (const key of keys) assert.ok(!(key in obj), `${where} non deve contenere ${key}`);
}

async function customerWithPortalCode() {
  const customer = await crm.customer({ company_name: 'Esposizione Srl' });
  // Hash finto ma con la forma di un bcrypt (unico per cliente: c'è un indice UNIQUE).
  const fakeHash = `$2b$04$${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '').slice(0, 21)}`;
  await sql`
    UPDATE customers
    SET portal_access_code_hash = ${fakeHash}, portal_access_code_prefix = ${randomUUID().slice(0, 4)}
    WHERE id = ${customer.id}
  `;
  return customer;
}

describe('cliente incorporato in fatture e abbonamenti', () => {
  test('GET /api/invoices/:id: il cliente non porta hash del portale né search_vector', async () => {
    const customer = await customerWithPortalCode();
    const [invoice] = await sql<Array<{ id: string }>>`
      INSERT INTO invoices ${sql({ customer_id: customer.id, subtotal: 100, total: 100, status: 'draft', line_items: jsonb([]) })}
      RETURNING id
    `;
    try {
      const res = await api.get(`/api/invoices/${invoice.id}`, { auth: 'admin' });
      assert.equal(res.status, 200, res.text);
      const embedded = res.json.invoice.customers as Record<string, unknown>;
      assert.equal(embedded.id, customer.id);
      assert.equal(embedded.company_name, 'Esposizione Srl');
      assertNoKeys(embedded, FORBIDDEN_CUSTOMER_KEYS, 'invoice.customers');
      assert.ok(!res.text.includes('$2b$04$'), 'nessun hash bcrypt nel corpo della risposta');
    } finally {
      await sql`DELETE FROM invoices WHERE id = ${invoice.id}`;
    }
  });

  test('GET /api/subscriptions/:id: stesso cliente ridotto', async () => {
    const customer = await customerWithPortalCode();
    const [sub] = await sql<Array<{ id: string }>>`
      INSERT INTO subscriptions ${sql({ customer_id: customer.id, name: 'Hosting', amount: 149, start_date: '2026-01-01', status: 'active', provider: 'stripe' })}
      RETURNING id
    `;
    const res = await api.get(`/api/subscriptions/${sub.id}`, { auth: 'admin' });
    assert.equal(res.status, 200, res.text);
    const embedded = res.json.subscription.customers as Record<string, unknown>;
    assert.equal(embedded.contact_name, customer.contact_name);
    assertNoKeys(embedded, FORBIDDEN_CUSTOMER_KEYS, 'subscription.customers');
  });
});

describe('preventivi', () => {
  async function signedQuote(customerId: string) {
    const [quote] = await sql<Array<{ id: string; signature_token: string }>>`
      INSERT INTO quotes_v2 ${sql({
        customer_id: customerId,
        title: 'Preventivo esposizione',
        items: jsonb([{ description: 'Sito', quantity: 1, unit_price: 1000, total: 1000 }]),
        subtotal: 1000,
        total: 1000,
        status: 'signed',
        signature_token: randomUUID(),
        otp_hash: 'hash-segreto-otp',
        otp_code: '123456',
        signature_image: 'data:image/png;base64,AAAA',
        signature_ip: '203.0.113.7',
        signed_at: new Date().toISOString(),
      })}
      RETURNING id, signature_token
    `;
    return quote;
  }

  test('elenco senza token, OTP, immagine né dati della firma', async () => {
    const customer = await crm.customer();
    const quote = await signedQuote(customer.id);
    try {
      const res = await api.get(`/api/quotes-v2?customer_id=${customer.id}`, { auth: 'admin' });
      assert.equal(res.status, 200, res.text);
      const row = (res.json.quotes as Array<Record<string, unknown>>).find((q) => q.id === quote.id);
      assert.ok(row, 'il preventivo è in elenco');
      assertNoKeys(row!, [...FORBIDDEN_QUOTE_KEYS, 'signature_ip', 'signature_user_agent'], 'quotes-v2 elenco');
      assert.ok(!res.text.includes(quote.signature_token), 'il token di firma non compare');
    } finally {
      await sql`DELETE FROM quotes_v2 WHERE id = ${quote.id}`;
    }
  });

  test('dettaglio: niente segreti, link di firma pronto e IP del firmatario come prova', async () => {
    const customer = await crm.customer();
    const quote = await signedQuote(customer.id);
    try {
      const res = await api.get(`/api/quotes-v2/${quote.id}`, { auth: 'admin' });
      assert.equal(res.status, 200, res.text);
      const detail = res.json.quote as Record<string, unknown>;
      assertNoKeys(detail, FORBIDDEN_QUOTE_KEYS, 'quotes-v2 dettaglio');
      assert.equal(detail.signature_ip, '203.0.113.7');
      assert.equal(typeof detail.sign_url, 'string');
      assert.ok(String(detail.sign_url).includes(quote.signature_token), 'il link contiene il token, che resta la capability');
    } finally {
      await sql`DELETE FROM quotes_v2 WHERE id = ${quote.id}`;
    }
  });
});

describe('search_vector e testi completi fuori dalle risposte', () => {
  test('clienti: elenco e dettaglio', async () => {
    const customer = await customerWithPortalCode();
    const list = await api.get(`/api/customers?search=${encodeURIComponent(customer.contact_name)}`, { auth: 'admin' });
    assert.equal(list.status, 200, list.text);
    const row = (list.json.customers as Array<Record<string, unknown>>).find((c) => c.id === customer.id);
    assert.ok(row);
    assertNoKeys(row!, FORBIDDEN_CUSTOMER_KEYS, 'customers elenco');
    assert.equal(row!.has_portal_access, true);

    const detail = await api.get(`/api/customers/${customer.id}`, { auth: 'admin' });
    assert.equal(detail.status, 200, detail.text);
    assertNoKeys(detail.json.customer, FORBIDDEN_CUSTOMER_KEYS, 'customers dettaglio');
  });

  test('blog: elenco senza content né search_vector, dettaglio con content', async () => {
    const slug = `sec-exposure-${randomUUID().slice(0, 8)}`;
    createdBlogSlugs.push(slug);
    const [post] = await sql<Array<{ id: string }>>`
      INSERT INTO blog_posts ${sql({ slug, title: 'Articolo di prova', content: 'Testo lungo '.repeat(50) })}
      RETURNING id
    `;
    const list = await api.get('/api/blog/posts?search=Articolo%20di%20prova', { auth: 'admin' });
    assert.equal(list.status, 200, list.text);
    const row = (list.json.posts as Array<Record<string, unknown>>).find((p) => p.id === post.id);
    assert.ok(row);
    assertNoKeys(row!, ['content', 'search_vector'], 'blog elenco');

    const detail = await api.get(`/api/blog/posts/${post.id}`, { auth: 'admin' });
    assert.equal(detail.status, 200, detail.text);
    assert.ok(String(detail.json.post.content).startsWith('Testo lungo'));
    assertNoKeys(detail.json.post, ['search_vector'], 'blog dettaglio');
  });
});
