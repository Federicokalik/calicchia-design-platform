/**
 * Clienti sulle fatture già importate (migrazione 193): gruppi per P.IVA/CF/
 * nome, collegamento a un cliente esistente o creato, una volta sola; i dati
 * stampati e gli importi restano immutabili.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { onBeforeDatabaseClose, sql, useTestDatabase } from '../helpers/db';
import { useCrmFixtures } from '../helpers/crm';
import { purgeEInvoices } from '../helpers/einvoices';
import { api } from '../helpers/http';
import { jsonb } from '../../src/db';

useTestDatabase();
const crm = useCrmFixtures('einv-link');
const marker = `link-${randomUUID().slice(0, 8)}`;
const YEAR = 2006;
let seq = 0;

onBeforeDatabaseClose(async () => {
  await purgeEInvoices({ invoiceIds: (await sql<Array<{ id: string }>>`SELECT id FROM e_invoices WHERE year = ${YEAR}`).map((r) => r.id) });
  await sql`DELETE FROM customers WHERE contact_name LIKE ${marker + '%'}`;
});

async function imported(snapshot: Record<string, unknown>, cents: number): Promise<string> {
  seq++;
  const [row] = await sql`
    INSERT INTO e_invoices ${sql({
      document_type: 'TD01', status: 'imported', year: YEAR, series: '{n}', seq, number: String(seq),
      issue_date: `${YEAR}-03-${String(seq).padStart(2, '0')}`, customer_snapshot: jsonb(snapshot),
      line_items: jsonb([]), subtotal_cents: cents, stamp_duty_cents: 0, total_cents: cents,
    })}
    RETURNING id
  `;
  return String(row.id);
}

describe('clienti sulle fatture importate', () => {
  test('gruppi, collegamento e creazione; una volta collegato il cliente non cambia', async () => {
    const known = await crm.customer({ company_name: `${marker} Noto`, vat_number: '01234567897' });
    const a1 = await imported({ name: `${marker} Noto srl`, vat_number: 'IT01234567897', is_company: true }, 10_000);
    const b1 = await imported({ name: `${marker} Nuovo`, vat_number: '09876543217', is_company: true, sdi_code: 'ABC1234', address: { city: 'Roma', province: 'RM', country: 'IT' } }, 20_000);
    const b2 = await imported({ name: `${marker} Nuovo`, vat_number: '09876543217', is_company: true }, 5_000);

    const res = await api.get('/api/einvoices/unlinked-customers', { auth: 'admin' });
    assert.equal(res.status, 200);
    const mine = res.json.groups.filter((g: { name: string }) => g.name.startsWith(marker));
    const ga = mine.find((g: { key: string }) => g.key === 'vat:01234567897');
    const gb = mine.find((g: { key: string }) => g.key === 'vat:09876543217');
    assert.equal(ga.match.id, known.id, 'cliente esistente riconosciuto dalla P.IVA');
    assert.equal(gb.match, null);
    assert.equal(gb.invoices, 2);
    assert.equal(gb.total_cents, 25_000);

    const linked = await api.post('/api/einvoices/link-customers', {
      auth: 'admin',
      body: { items: [{ key: ga.key, customer_id: known.id }, { key: gb.key, create: true }] },
    });
    assert.equal(linked.status, 200, linked.text);
    assert.deepEqual(linked.json, { linked: 3, created: 1 });
    const rows = await sql`SELECT id, customer_id, customer_snapshot->>'name' AS printed FROM e_invoices WHERE id = ANY(${[a1, b1, b2]}::uuid[])`;
    const by = new Map(rows.map((r) => [String(r.id), r]));
    assert.equal(by.get(a1)!.customer_id, known.id);
    assert.equal(by.get(a1)!.printed, `${marker} Noto srl`, 'dati stampati invariati');
    assert.equal(by.get(b1)!.customer_id, by.get(b2)!.customer_id);
    const [created] = await sql`SELECT vat_number, sdi_code, billing_address FROM customers WHERE id = ${by.get(b1)!.customer_id}`;
    assert.equal(created.vat_number, '09876543217');
    assert.equal(created.sdi_code, 'ABC1234');
    assert.equal(created.billing_address.city, 'Roma');

    // Già collegato: non cambia (né dall'API né dal database).
    const again = await api.post(`/api/einvoices/${a1}/link-customer`, { auth: 'admin', body: { customer_id: by.get(b1)!.customer_id } });
    assert.equal(again.status, 409);
    await assert.rejects(sql`UPDATE e_invoices SET customer_id = ${by.get(b1)!.customer_id} WHERE id = ${a1}`, /il cliente collegato non cambia/);
    await assert.rejects(sql`UPDATE e_invoices SET total_cents = 1, subtotal_cents = 1 WHERE id = ${a1}`, /contenuto non cambia/);
  });

  test('singola fattura: collega a un cliente esistente', async () => {
    const c = await crm.customer({ company_name: `${marker} Singolo` });
    const id = await imported({ name: `${marker} Senza piva`, is_company: false }, 3_000);
    const res = await api.post(`/api/einvoices/${id}/link-customer`, { auth: 'admin', body: { customer_id: c.id } });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.invoice.customer_id, c.id);
    assert.equal((await api.post('/api/einvoices/link-customers', { auth: 'admin', body: { items: [{ key: 'vat:00000000000', create: true }] } })).status, 409);
  });
});
