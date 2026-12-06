/**
 * Fatture cartacee (PDF) e serie di numerazione (migrazione 191).
 *
 *  - anteprima: numero, anno e cliente dal nome del file; stesso numero in
 *    due file segnalato come copia; cliente riconosciuto dal nome;
 *  - applicazione: tutto o niente (una riga senza data annulla l'import),
 *    fattura format = 'paper' con il PDF originale, cliente creato una volta;
 *  - coesiste con la serie elettronica dello stesso anno ("1-2005-FE");
 *  - idempotente; niente storno e niente PDF rigenerato per la cartacea.
 */

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { zipSync } from 'fflate';
import { onBeforeDatabaseClose, sql, useTestDatabase } from '../helpers/db';
import { TEST_BUSINESS_PROFILE, useCrmFixtures, withSettings } from '../helpers/crm';
import { purgeEInvoices } from '../helpers/einvoices';
import { applyPaperImport, parsePaperFileName, previewPaperImport, type PaperRow } from '../../src/lib/einvoice/import-paper';
import { createCreditNote, EInvoiceError, invoiceFile } from '../../src/lib/einvoice/service';
import { jsonb } from '../../src/db';

useTestDatabase();
const crm = useCrmFixtures('paper-invoices');
const marker = `paper-${randomUUID().slice(0, 8)}`;
const YEAR = 2005;

const pdf = (label: string) => Buffer.from(`%PDF-1.4\n% ${marker} ${label}\n%%EOF\n`);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

onBeforeDatabaseClose(async () => {
  await purgeEInvoices({ invoiceIds: (await sql<Array<{ id: string }>>`SELECT id FROM e_invoices WHERE year = ${YEAR}`).map((r) => r.id) });
  await sql`DELETE FROM customers WHERE contact_name LIKE ${marker + '%'}`;
  await sql`DELETE FROM document_sequences WHERE kind = 'invoice' AND year = ${YEAR}`;
});

describe('nome del file', () => {
  test('numero, anno e cliente', () => {
    assert.deepEqual(parsePaperFileName('Fattura 7-2022 Mario Rossi.pdf'), { number: '7-2022', year: 2022, seq: 7, customer: 'Mario Rossi' });
    assert.deepEqual(parsePaperFileName('fattura 4-2021 ACME .pdf'), { number: '4-2021', year: 2021, seq: 4, customer: 'ACME' });
    assert.deepEqual(parsePaperFileName('Fattura n. 12/2022 - Studio Bianchi.pdf'), { number: '12-2022', year: 2022, seq: 12, customer: 'Studio Bianchi' });
    assert.equal(parsePaperFileName('Fattura 2-2023 Studio Bianchi copia.pdf')?.customer, 'Studio Bianchi');
    assert.equal(parsePaperFileName('scansione.pdf'), null);
  });
});

describe('import delle fatture cartacee', () => {
  test('anteprima, tutto o niente, import, coesistenza con la serie FE, idempotenza', async () => {
    const known = await crm.customer({ company_name: `${marker} Cliente Noto` });
    // Fattura elettronica dello stesso anno con lo stesso progressivo, serie diversa.
    await sql`
      INSERT INTO e_invoices ${sql({
        document_type: 'TD01', status: 'imported', year: YEAR, series: '{n}-{yyyy}-FE', seq: 1, number: `1-${YEAR}-FE`,
        issue_date: `${YEAR}-06-01`, customer_id: known.id, customer_snapshot: jsonb({ name: 'x' }),
        line_items: jsonb([]), subtotal_cents: 100, stamp_duty_cents: 0, total_cents: 100,
      })}
    `;
    const f1 = pdf('1');
    const f2 = pdf('2');
    const f2copy = pdf('2-copia');
    const f3 = pdf('3');
    const files = [{
      name: 'cartacee.zip',
      data: Buffer.from(zipSync({
        [`Fattura/Fattura 1-${YEAR} ${marker} Cliente Noto.pdf`]: f1,
        [`Fattura/Fattura 2-${YEAR} ${marker} Nuovo Srl.pdf`]: f2,
        [`Fattura/copia/Fattura 2-${YEAR} ${marker} Nuovo Srl.pdf`]: f2copy,
        [`Fattura/Fattura 3-${YEAR} ${marker} Nuovo Srl.pdf`]: f3,
        'Fattura/leggimi.txt': Buffer.from('ignorato'),
        [`FE/Fattura elettronica 1-${YEAR}-FE - Noi.pdf`]: pdf('fe'),
      })),
    }];

    const preview = await previewPaperImport(files);
    const bySha = (b: Buffer) => preview.items.find((i) => i.sha256 === sha(b))!;
    assert.equal(preview.counts.import, 3, JSON.stringify(preview.items));
    assert.equal(preview.counts.duplicate, 1);
    assert.equal(preview.counts.skip, 1, 'PDF di una fattura elettronica saltato');
    assert.equal(bySha(f1).customer_id, known.id, 'cliente riconosciuto dal nome');
    assert.equal(bySha(f1).series, '{n}-{yyyy}');
    assert.equal(bySha(f1).action, 'import', 'coesiste con 1-2005-FE');
    assert.equal(bySha(f2).new_customer?.kind, 'company');
    assert.equal(bySha(f2copy).action, 'duplicate');
    assert.equal(bySha(f1).date, null, 'data da confermare');

    const rows: PaperRow[] = [
      { sha256: sha(f1), number: `1-${YEAR}`, date: `${YEAR}-02-10`, total_cents: 20_200, stamp_duty_cents: 200, customer_id: known.id },
      { sha256: sha(f2), number: `2-${YEAR}`, date: `${YEAR}-03-10`, total_cents: 30_000, new_customer: { name: `${marker} Nuovo Srl`, vat_number: 'IT01234567897' } },
      { sha256: sha(f3), number: `3-${YEAR}`, date: `${YEAR}-13-40`, total_cents: 5_000, new_customer: { name: `${marker} Nuovo Srl` } },
    ];
    await assert.rejects(applyPaperImport(files, rows), (err: unknown) => {
      assert.ok(err instanceof EInvoiceError);
      assert.equal(err.status, 422);
      assert.match(err.message, /data mancante o non valida/);
      return true;
    });
    const [{ n: none }] = await sql`SELECT count(*)::int AS n FROM e_invoices WHERE year = ${YEAR} AND format = 'paper'`;
    assert.equal(none, 0, 'tutto o niente');

    rows[2].date = `${YEAR}-04-10`;
    const applied = await applyPaperImport(files, rows);
    assert.equal(applied.imported, 3);
    assert.equal(applied.customers_created, 1, 'stesso cliente per due fatture');
    const inv = await sql`
      SELECT id, number, series, seq, format, status, total_cents, stamp_duty_cents, customer_id, pdf_path, xml_path
      FROM e_invoices WHERE year = ${YEAR} ORDER BY series, seq
    `;
    assert.deepEqual(inv.map((r) => [r.number, r.series, r.seq, r.format]), [
      [`1-${YEAR}`, '{n}-{yyyy}', 1, 'paper'],
      [`2-${YEAR}`, '{n}-{yyyy}', 2, 'paper'],
      [`3-${YEAR}`, '{n}-{yyyy}', 3, 'paper'],
      [`1-${YEAR}-FE`, '{n}-{yyyy}-FE', 1, 'xml'],
    ]);
    assert.equal(Number(inv[0].stamp_duty_cents), 200);
    assert.equal(inv[0].xml_path, null);
    assert.equal(inv[1].customer_id, inv[2].customer_id);
    const [created] = await sql`SELECT vat_number, kind FROM customers WHERE id = ${inv[1].customer_id}`;
    assert.equal(created.vat_number, '01234567897');
    assert.equal(created.kind, 'company');

    const file = await invoiceFile(inv[0].id, 'pdf');
    assert.ok(file.buffer.equals(f1), 'il PDF è l\'originale');
    await assert.rejects(invoiceFile(inv[0].id, 'xml'), /XML non disponibile/);
    await assert.rejects(createCreditNote(inv[0].id), /cartacea/);

    const again = await applyPaperImport(files, rows);
    assert.equal(again.imported, 0);
    const preview2 = await previewPaperImport(files);
    assert.equal(preview2.counts.import, 0);
  });

  test('il nostro nome nel file (emittente) non diventa un cliente', async () => {
    const f = pdf('nostro');
    const preview = await withSettings({ 'business.profile': TEST_BUSINESS_PROFILE }, () => previewPaperImport([
      { name: `Fattura 9-${YEAR} STUDIO DI TEST di Mario Rossi.pdf`, data: f },
    ]));
    assert.equal(preview.items[0].action, 'import');
    assert.equal(preview.items[0].customer_name, null);
    assert.equal(preview.items[0].new_customer, null);
  });

  test('il vincolo del database: niente cartacea che non sia importata', async () => {
    await assert.rejects(sql`
      INSERT INTO e_invoices ${sql({
        document_type: 'TD01', format: 'paper', status: 'issued', year: YEAR, series: '{n}/x', seq: 99, number: `99/x`,
        issue_date: `${YEAR}-06-01`, customer_snapshot: jsonb({ name: 'x' }),
        line_items: jsonb([]), subtotal_cents: 100, stamp_duty_cents: 0, total_cents: 100,
      })}
    `, /e_invoices_paper_imported/);
  });
});
