/**
 * Fase 4 — fatture elettroniche nel gestionale.
 *
 *  - numerazione: progressivo per anno senza buchi anche con emissioni
 *    concorrenti, formato del numero, continuità dopo l'import dello storico;
 *  - immutabilità: una fattura emessa non cambia contenuto né si cancella
 *    (trigger), si storna con una nota di credito TD04 collegata;
 *  - XML: TD01/TD04, DatiFattureCollegate, DatiPagamento con IBAN, bollo,
 *    nome file IT<P.IVA>_<progressivo> univoco anche al rinvio;
 *  - bozze automatiche dagli incassi (per cliente), dalla proforma pagata,
 *    annullamenti e rimborsi;
 *  - provider Invoicetronic (server finto): invio, esiti anche fuori ordine,
 *    scarto → correzione → rinvio con stesso numero, webhook firmato;
 *  - fatture passive (anche .p7m) → spese; import Desksite da zip con
 *    ricevute SDI; rotte /api/einvoices.
 */

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { zipSync } from 'fflate';
import { onBeforeDatabaseClose, onDatabaseReady, sql, useTestDatabase } from '../helpers/db';
import { TEST_BANK_ACCOUNTS, TEST_BUSINESS_PROFILE, ensureMailKey, findChrome, useCrmFixtures } from '../helpers/crm';
import { purgeEInvoices } from '../helpers/einvoices';
import { startFakeImap, startFakeSmtp, type FakeImapServer, type FakeSmtpServer } from '../helpers/mail-servers';
import { api } from '../helpers/http';
import { jsonb } from '../../src/db';
import { readPrivateFile } from '../../src/lib/private-files';
import { recordPayment, refundPayment, voidPayment, LedgerError } from '../../src/lib/money/ledger';
import { generateFatturaPAXml } from '../../src/lib/sdi/xml';
import { buildCedenteConfig } from '../../src/lib/einvoice/parties';
import { formatInvoiceNumber, seqFromNumber, templateFromNumber } from '../../src/lib/einvoice/numbering';
import {
  EInvoiceError,
  createCreditNote,
  createDraft,
  deleteDraft,
  getInvoice,
  issueInvoice,
  updateDraft,
} from '../../src/lib/einvoice/service';
import {
  applyUpdates,
  confirmReceived,
  decisiveUpdate,
  handleWebhook,
  sendCourtesyCopy,
  sendInvoice,
  syncReceived,
  syncSent,
} from '../../src/lib/einvoice/sdi';
import { InvoicetronicProvider, signWebhook } from '../../src/lib/einvoice/providers/invoicetronic';
import { setProviderForTests } from '../../src/lib/einvoice/providers';
import { extractP7mContent, fatturaXmlFrom } from '../../src/lib/einvoice/p7m';
import { parseFatturaPA } from '../../src/lib/einvoice/parse';
import { applyImport, previewImport } from '../../src/lib/einvoice/import-desksite';

useTestDatabase();
const crm = useCrmFixtures('einvoices');
const marker = `einv-${randomUUID().slice(0, 8)}`;

// Anni lontani e solo dei test: numerazione e import non toccano altri dati.
const YEAR_ISSUE = 2003;
const YEAR_IMPORT = 2002;
const YEAR_SERIES = 2001;

const QUOTE_SETTINGS = { soglia_bollo: 77.47, importo_bollo: 2 };
const SETTINGS: Record<string, unknown> = {
  'business.profile': TEST_BUSINESS_PROFILE,
  'billing.bank_accounts': TEST_BANK_ACCOUNTS,
  'quote.settings': QUOTE_SETTINGS,
  'billing.einvoice': { number_template: '{n}/{yyyy}', payment_method: 'MP05', payment_due_days: 15, send_courtesy_email: false },
  'freelancer.studio': { vat_regime: 'forfettario' },
};
const previousSettings: Array<{ key: string; value: unknown }> = [];
const knownKeys = new Set<string>();

onDatabaseReady(async () => {
  for (const r of await sql<Array<{ key: string; value: unknown }>>`SELECT key, value FROM site_settings WHERE key = ANY(${Object.keys(SETTINGS)})`) {
    previousSettings.push(r);
  }
  Object.keys(SETTINGS).forEach((k) => knownKeys.add(k));
  for (const [key, value] of Object.entries(SETTINGS)) {
    await sql`INSERT INTO site_settings (key, value) VALUES (${key}, ${jsonb(value)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  }
});

onBeforeDatabaseClose(async () => {
  setProviderForTests(null);
  await purgeEInvoices({ invoiceIds: (await sql<Array<{ id: string }>>`SELECT id FROM e_invoices WHERE year IN (${YEAR_ISSUE}, ${YEAR_IMPORT}, ${YEAR_SERIES}) OR causale LIKE ${marker + '%'}`).map((r) => r.id) });
  await sql`DELETE FROM received_invoices WHERE provider IN ('fake-invoicetronic', 'invoicetronic', 'desksite') AND (supplier_name LIKE ${marker + '%'} OR number LIKE ${marker + '%'})`;
  await sql`DELETE FROM expenses WHERE vendor LIKE ${marker + '%'}`;
  await sql`DELETE FROM customers WHERE contact_name LIKE ${marker + '%'} AND notes LIKE 'Creato dall''import%'`;
  await sql`DELETE FROM document_sequences WHERE kind = 'invoice' AND year = ${YEAR_SERIES}`;
  for (const key of knownKeys) {
    const prev = previousSettings.find((p) => p.key === key);
    if (prev) await sql`UPDATE site_settings SET value = ${jsonb(prev.value)} WHERE key = ${key}`;
    else await sql`DELETE FROM site_settings WHERE key = ${key}`;
  }
});

/** Cliente con dati fiscali completi per l'XML. */
async function fiscalCustomer(overrides: Record<string, unknown> = {}) {
  return crm.customer({
    company_name: `${crm.prefix} Srl`,
    vat_number: '12345678903',
    sdi_code: 'M5UXCR1',
    billing_address: { street: 'Via Roma 1', postal_code: '00100', city: 'Roma', province: 'RM', country: 'IT' },
    ...overrides,
  });
}

async function draft(customerId: string, cents = 50_000, extra: Partial<Parameters<typeof createDraft>[0]> = {}) {
  return createDraft({
    customerId,
    lines: [{ description: `${marker} sviluppo sito`, unit_price_cents: cents }],
    causale: `${marker} test`,
    ...extra,
  });
}

// ─── Numerazione ───────────────────────────────

describe('numerazione', () => {
  test('formato del numero e lettura del progressivo', () => {
    assert.equal(formatInvoiceNumber('{n}', 7, 2026), '7');
    assert.equal(formatInvoiceNumber('{n}/{yyyy}', 7, 2026), '7/2026');
    assert.equal(formatInvoiceNumber('FPR {nnn}/{yy}', 7, 2026), 'FPR 007/26');
    assert.equal(seqFromNumber('FPR 12/2026', 2026), 12);
    assert.equal(seqFromNumber('12', 2026), 12);
    assert.equal(seqFromNumber('2026/12', 2026), 12);
    assert.equal(templateFromNumber('FPR 12/2026', 2026), 'FPR {n}/{yyyy}');
    assert.equal(templateFromNumber('12/26', 2026), '{n}/{yy}');
    // Suffisso dopo l'anno (Desksite: serie FE del 2023): il progressivo non è l'anno.
    assert.equal(seqFromNumber('1-2023-FE', 2023), 1);
    assert.equal(seqFromNumber('6-2023-FE', 2023), 6);
    assert.equal(templateFromNumber('1-2023-FE', 2023), '{n}-{yyyy}-FE');
    assert.equal(seqFromNumber('FE/2023/0005', 2023), 5);
    assert.equal(templateFromNumber('FPR 007/26', 2026), 'FPR {nnn}/{yy}');
    assert.equal(formatInvoiceNumber(templateFromNumber('1-2023-FE', 2023)!, 7, 2023), '7-2023-FE');
  });

  test('emissioni concorrenti: progressivi consecutivi, nessun buco, nessun doppione', async () => {
    const c = await fiscalCustomer();
    const drafts = await Promise.all(Array.from({ length: 6 }, (_, i) => draft(c.id, 10_000 + i)));
    const [before] = await sql`SELECT last_number FROM document_sequences WHERE kind = 'invoice' AND series = '{n}/{yyyy}' AND year = ${YEAR_ISSUE}`;
    const base = Number(before?.last_number ?? 0);
    const issued = await Promise.all(drafts.map((d) => issueInvoice(d.id, { issueDate: `${YEAR_ISSUE}-03-01` })));
    const seqs = issued.map((i) => i.seq!).sort((a, b) => a - b);
    assert.deepEqual(seqs, [1, 2, 3, 4, 5, 6].map((n) => base + n));
    for (const inv of issued) {
      assert.equal(inv.status, 'issued');
      assert.equal(inv.number, `${inv.seq}/${YEAR_ISSUE}`);
      assert.equal(inv.year, YEAR_ISSUE);
    }
  });

  test('una data anteriore all\'ultima fattura dell\'anno o futura è rifiutata', async () => {
    const c = await fiscalCustomer();
    const d = await draft(c.id);
    await assert.rejects(issueInvoice(d.id, { issueDate: `${YEAR_ISSUE}-01-15` }), /Data anteriore/);
    await assert.rejects(issueInvoice(d.id, { issueDate: '2999-01-01' }), /futura/);
    const still = await getInvoice(d.id);
    assert.equal(still!.status, 'draft', 'nessun numero consumato');
    await deleteDraft(d.id);
  });

  test('dati fiscali mancanti: 422 con l\'elenco, nessun numero consumato', async () => {
    const c = await crm.customer({ company_name: `${crm.prefix} senza dati` });
    const d = await draft(c.id);
    const [before] = await sql`SELECT last_number FROM document_sequences WHERE kind = 'invoice' AND series = '{n}/{yyyy}' AND year = ${YEAR_ISSUE}`;
    await assert.rejects(issueInvoice(d.id, { issueDate: `${YEAR_ISSUE}-12-01` }), (err: unknown) => {
      assert.ok(err instanceof EInvoiceError);
      assert.equal(err.status, 422);
      assert.ok(((err.details as { missing: string[] }).missing).length > 0);
      return true;
    });
    const [afterSeq] = await sql`SELECT last_number FROM document_sequences WHERE kind = 'invoice' AND series = '{n}/{yyyy}' AND year = ${YEAR_ISSUE}`;
    assert.equal(Number(afterSeq.last_number), Number(before.last_number));
  });
});

// ─── Emissione, XML, immutabilità ───────────────────────────────

describe('emissione e immutabilità', () => {
  test('XML: TD01, bollo, pagamento con IBAN, nome file e hash', async () => {
    const c = await fiscalCustomer();
    const d = await draft(c.id, 50_000);
    assert.equal(d.stamp_duty_cents, 200, 'rivalsa del bollo sopra 77,47 €');
    assert.equal(d.total_cents, 50_200);
    const inv = await issueInvoice(d.id, { issueDate: `${YEAR_ISSUE}-12-02` });
    assert.match(inv.xml_filename!, /^IT12345678903_[0-9A-Z]{5}\.xml$/);
    const xml = (await readPrivateFile('einvoices', inv.xml_path!.replace(/^einvoices\//, ''))).toString('utf8');
    assert.equal(createHash('sha256').update(xml).digest('hex'), inv.xml_sha256);
    assert.match(xml, /<TipoDocumento>TD01<\/TipoDocumento>/);
    assert.match(xml, new RegExp(`<Numero>${inv.number!.replace('/', '\\/')}</Numero>`));
    assert.match(xml, /<DatiBollo>[\s\S]*<BolloVirtuale>SI<\/BolloVirtuale>/);
    assert.match(xml, /<ModalitaPagamento>MP05<\/ModalitaPagamento>/);
    assert.match(xml, /<IBAN>IT60X0542811101000000123456<\/IBAN>/);
    assert.match(xml, /<DataScadenzaPagamento>2003-12-17<\/DataScadenzaPagamento>/);
    const progressive = inv.xml_filename!.replace(/^.*_|\.xml$/g, '');
    assert.match(xml, new RegExp(`<ProgressivoInvio>${progressive}</ProgressivoInvio>`));
    // L'XML si rilegge: totale e numero tornano.
    const parsed = parseFatturaPA(xml);
    assert.equal(parsed.documents[0].number, inv.number);
    assert.equal(parsed.documents[0].total_cents, 50_200);
  });

  test('emessa: contenuto, numero e cancellazione bloccati dal database', async () => {
    const c = await fiscalCustomer();
    const inv = await issueInvoice((await draft(c.id)).id, { issueDate: `${YEAR_ISSUE}-12-02` });
    await assert.rejects(sql`UPDATE e_invoices SET total_cents = 1, subtotal_cents = 1, stamp_duty_cents = 0 WHERE id = ${inv.id}`, /il contenuto non cambia/);
    await assert.rejects(sql`UPDATE e_invoices SET number = 'X' WHERE id = ${inv.id}`, /non cambiano dopo l'emissione/);
    await assert.rejects(sql`UPDATE e_invoices SET status = 'draft' WHERE id = ${inv.id}`, /non torna in bozza/);
    await assert.rejects(sql`DELETE FROM e_invoices WHERE id = ${inv.id}`, /non si elimina/);
    await assert.rejects(deleteDraft(inv.id), (e: unknown) => e instanceof EInvoiceError && e.status === 409);
    await assert.rejects(updateDraft(inv.id, { notes: 'x' }), (e: unknown) => e instanceof EInvoiceError && e.status === 409);
    // Gli esiti SDI invece si aggiornano.
    await sql`UPDATE e_invoices SET sdi_message = 'ok' WHERE id = ${inv.id}`;
  });

  test('nota di credito: TD04 collegata, non oltre il totale', async () => {
    const c = await fiscalCustomer();
    const inv = await issueInvoice((await draft(c.id, 30_000)).id, { issueDate: `${YEAR_ISSUE}-12-03` });
    await assert.rejects(createCreditNote(inv.id, { lines: [{ description: 'troppo', unit_price_cents: 99_999 }] }), /supera il totale/);
    const cn = await createCreditNote(inv.id, { reason: `${marker} storno` });
    assert.equal(cn.document_type, 'TD04');
    assert.equal(cn.related_invoice_id, inv.id);
    assert.equal(cn.total_cents, inv.total_cents);
    const issuedCn = await issueInvoice(cn.id, { issueDate: `${YEAR_ISSUE}-12-03` });
    const xml = (await readPrivateFile('einvoices', issuedCn.xml_path!.replace(/^einvoices\//, ''))).toString('utf8');
    assert.match(xml, /<TipoDocumento>TD04<\/TipoDocumento>/);
    assert.match(xml, new RegExp(`<DatiFattureCollegate>[\\s\\S]*<IdDocumento>${inv.number!.replace('/', '\\/')}</IdDocumento>[\\s\\S]*<Data>${YEAR_ISSUE}-12-03</Data>`));
    assert.doesNotMatch(xml, /<DatiPagamento>/, 'la nota di credito non chiede un pagamento');
    // La numerazione è unica per fatture e note di credito.
    assert.equal(issuedCn.seq, inv.seq! + 1);
  });
});

// ─── Bozze dagli incassi e dalla proforma ───────────────────────────────

describe('bozze automatiche', () => {
  test('incasso di un cliente "per incasso": bozza con le righe del credito; "fattura unica": nessuna', async () => {
    const perPayment = await fiscalCustomer();
    const final = await fiscalCustomer({ invoice_timing: 'final' });
    const p1 = await recordPayment({
      amountCents: 24_400, receivedOn: '2026-02-10', method: 'bank_transfer', source: 'manual',
      customerId: perPayment.id, description: `${marker} acconto`,
    });
    const [link] = await sql`SELECT e.id, e.status, e.total_cents, e.payment_method FROM e_invoice_payments ep JOIN e_invoices e ON e.id = ep.invoice_id WHERE ep.payment_id = ${p1.payment.id}`;
    assert.ok(link, 'bozza creata');
    assert.equal(link.status, 'draft');
    assert.equal(Number(link.total_cents), 24_400, 'il totale è l\'incassato: bollo compreso, non in più');
    const [lines] = await sql`SELECT line_items, stamp_duty_cents FROM e_invoices WHERE id = ${link.id}`;
    assert.equal(Number(lines.stamp_duty_cents), 200);
    assert.equal((lines.line_items as Array<{ kind: string; amount_cents: number }>).find((l) => l.kind === 'service')!.amount_cents, 24_200);

    // Incasso appena sopra soglia: togliendo il bollo si scenderebbe sotto
    // 77,47 €, quindi niente rivalsa ma bollo dichiarato (a carico del fornitore).
    const edge = await recordPayment({
      amountCents: 7_900, receivedOn: '2026-02-12', method: 'bank_transfer', source: 'manual',
      customerId: perPayment.id, description: `${marker} soglia`,
    });
    const [e] = await sql`SELECT e.total_cents, e.stamp_duty_cents, e.stamp_duty_virtual FROM e_invoice_payments ep JOIN e_invoices e ON e.id = ep.invoice_id WHERE ep.payment_id = ${edge.payment.id}`;
    assert.deepEqual([Number(e.total_cents), Number(e.stamp_duty_cents), e.stamp_duty_virtual], [7_900, 0, true]);
    assert.equal(link.payment_method, 'MP05');

    // Stesso incasso registrato di nuovo (idempotente): nessuna seconda bozza.
    await recordPayment({
      amountCents: 24_400, receivedOn: '2026-02-10', method: 'bank_transfer', source: 'manual',
      customerId: perPayment.id, description: `${marker} acconto`, provider: 'test', providerRef: `${marker}-dup`,
    });
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM e_invoices WHERE customer_id = ${perPayment.id}`;
    assert.equal(n, 3, 'il secondo è un incasso diverso (altro provider_ref)');

    const p2 = await recordPayment({
      amountCents: 10_000, receivedOn: '2026-02-11', method: 'bank_transfer', source: 'manual',
      customerId: final.id, description: `${marker} acconto finale`,
    });
    const [none] = await sql`SELECT 1 FROM e_invoice_payments WHERE payment_id = ${p2.payment.id}`;
    assert.equal(none, undefined, 'fattura unica: niente bozza all\'incasso');

    // Storico importato: niente bozza.
    const p3 = await recordPayment({
      amountCents: 10_000, receivedOn: '2025-02-11', method: 'bank_transfer', source: 'import',
      customerId: perPayment.id, description: `${marker} storico`, provider: 'import', providerRef: `${marker}-imp`,
    });
    const [noneImport] = await sql`SELECT 1 FROM e_invoice_payments WHERE payment_id = ${p3.payment.id}`;
    assert.equal(noneImport, undefined);
  });

  test('annullamento e rimborso: la bozza segue l\'incasso; una fattura emessa blocca l\'annullamento', async () => {
    const c = await fiscalCustomer();
    const p = await recordPayment({ amountCents: 20_000, receivedOn: '2026-03-01', method: 'bank_transfer', source: 'manual', customerId: c.id, description: `${marker} da annullare` });
    const [d1] = await sql`SELECT invoice_id FROM e_invoice_payments WHERE payment_id = ${p.payment.id}`;
    await refundPayment({ paymentId: p.payment.id }, 5_000, { reason: 'parziale' });
    const [d2] = await sql`SELECT e.id, e.subtotal_cents FROM e_invoice_payments ep JOIN e_invoices e ON e.id = ep.invoice_id WHERE ep.payment_id = ${p.payment.id}`;
    assert.notEqual(d2.id, d1.invoice_id, 'bozza rifatta');
    assert.equal(Number(d2.subtotal_cents), 14_800, 'sul netto del rimborso, bollo compreso');
    await voidPayment(p.payment.id, 'errore');
    const [gone] = await sql`SELECT 1 FROM e_invoices WHERE id = ${d2.id}`;
    assert.equal(gone, undefined, 'bozza tolta con l\'incasso annullato');

    const q = await recordPayment({ amountCents: 20_000, receivedOn: '2026-03-02', method: 'bank_transfer', source: 'manual', customerId: c.id, description: `${marker} fatturato` });
    const [d3] = await sql`SELECT invoice_id FROM e_invoice_payments WHERE payment_id = ${q.payment.id}`;
    const inv = await issueInvoice(d3.invoice_id, { issueDate: `${YEAR_ISSUE}-12-04` });
    await assert.rejects(voidPayment(q.payment.id, 'errore'), (e: unknown) => e instanceof LedgerError && e.status === 409 && /nota di credito/.test(e.message));
    const cn = await createCreditNote(inv.id);
    await issueInvoice(cn.id, { issueDate: `${YEAR_ISSUE}-12-04` });
    const voided = await voidPayment(q.payment.id, 'stornato');
    assert.ok(voided.voided_at, 'con la nota di credito emessa l\'annullamento passa');
  });

  test('proforma pagata: bozza di fattura con le stesse righe (bollo compreso), idempotente', async () => {
    const c = await fiscalCustomer();
    const res = await api.post('/api/proformas', {
      auth: 'admin',
      body: { customer_id: c.id, lines: [{ description: `${marker} rinnovo`, quantity: 1, unit_price: 149 }] },
    });
    assert.equal(res.status, 201, res.text);
    const id = res.json.proforma.id as string;
    await sql`
      UPDATE proformas SET status = 'issued', year = 2099, seq = ${9000 + Math.floor(Math.random() * 900)},
        issue_date = '2026-11-01', due_date = '2026-11-15',
        customer_snapshot = ${jsonb({ name: `${crm.prefix} Srl` })}
      WHERE id = ${id}
    `;
    const [{ number: pfNumber }] = await sql`SELECT number FROM proformas WHERE id = ${id}`;
    const paid = await api.post(`/api/proformas/${id}/mark-paid`, { auth: 'admin', body: { payment_method: 'bonifico', paid_at: '2026-11-10' } });
    assert.equal(paid.status, 200, paid.text);
    assert.equal(paid.json.invoice.kind, 'e_invoice');
    assert.equal(paid.json.invoice.status, 'draft');
    assert.equal(paid.json.invoice.total_cents, 15_100);
    const inv = (await getInvoice(paid.json.invoice.id))!;
    assert.equal(inv.proforma_id, id);
    assert.ok(inv.line_items.some((l) => l.kind === 'stamp_duty'));
    assert.equal(inv.causale, `Saldo proforma ${pfNumber}`);
    const [pf] = await sql`SELECT converted_einvoice_id, converted_invoice_id FROM proformas WHERE id = ${id}`;
    assert.equal(pf.converted_einvoice_id, inv.id);
    assert.equal(pf.converted_invoice_id, null, 'nessuna riga nella vecchia tabella invoices');
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM e_invoice_payments WHERE invoice_id = ${inv.id}`;
    assert.equal(n, 1, 'collegata all\'incasso della proforma');

    const again = await api.post(`/api/proformas/${id}/mark-paid`, { auth: 'admin', body: {} });
    assert.equal(again.json.already_converted, true);
    assert.equal(again.json.invoice.id, inv.id);
    // I vecchi campi non sono più accettati.
    const old = await api.post(`/api/proformas/${id}/mark-paid`, { auth: 'admin', body: { invoice_status: 'paid' } });
    assert.equal(old.status, 400);
  });
});

// ─── Provider Invoicetronic finto ───────────────────────────────

interface FakeSend { id: number; file_name: string; payload: string; meta_data: unknown }
interface FakeUpdate { id: number; send_id: number; state: string; last_update: string; description?: string; errors?: unknown[]; send?: unknown }

class FakeInvoicetronic {
  server!: Server;
  port = 0;
  sends: FakeSend[] = [];
  updates: FakeUpdate[] = [];
  received: Array<{ id: number; file_name: string; payload: string; encoding: string; identifier: string; last_update: string; prestatore: string }> = [];
  authHeaders: string[] = [];
  payloadFetches = 0;
  nextId = 1000;

  async start(): Promise<void> {
    this.server = createServer((req, res) => this.handle(req, res).catch((err) => {
      res.writeHead(500);
      res.end(String(err));
    }));
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private json(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    this.authHeaders.push(req.headers.authorization ?? '');
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.port}`);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    if (req.method === 'POST' && url.pathname === '/v1/send') {
      const body = JSON.parse(raw) as { file_name: string; payload: string; meta_data: unknown };
      if (url.searchParams.get('validate') !== 'true') return this.json(res, 400, { detail: 'validate atteso' });
      if (body.payload.includes('<Descrizione>INVALIDO')) {
        return this.json(res, 422, { title: 'Validazione fallita', detail: 'Documento non valido', errors: [{ code: '00200', description: 'File non conforme', hint: 'Controlla le righe' }] });
      }
      const send = { id: this.nextId++, file_name: body.file_name, payload: body.payload, meta_data: body.meta_data };
      this.sends.push(send);
      return this.json(res, 201, { ...send, payload: undefined, identifier: null, date_sent: new Date().toISOString() });
    }
    if (req.method === 'GET' && url.pathname === '/v1/update') {
      const sendId = Number(url.searchParams.get('send_id'));
      const page = Number(url.searchParams.get('page') ?? '1');
      return this.json(res, 200, page > 1 ? [] : this.updates.filter((u) => u.send_id === sendId));
    }
    if (req.method === 'GET' && url.pathname === '/v1/receive') {
      const page = Number(url.searchParams.get('page') ?? '1');
      if (url.searchParams.get('include_payload') === 'true') return this.json(res, 400, { detail: 'payload non atteso nell\'elenco' });
      return this.json(res, 200, page > 1 ? [] : this.received.map(({ payload: _p, ...meta }) => meta));
    }
    const m = /^\/v1\/receive\/(\d+)\/payload$/.exec(url.pathname);
    if (req.method === 'GET' && m) {
      const r = this.received.find((x) => x.id === Number(m[1]));
      if (!r) return this.json(res, 404, { detail: 'non trovato' });
      this.payloadFetches++;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end(r.payload);
    }
    return this.json(res, 404, { detail: `rotta ${req.method} ${url.pathname}` });
  }

  update(sendId: number, state: string, at: string, extra: Partial<FakeUpdate> = {}) {
    this.updates.push({ id: this.nextId++, send_id: sendId, state, last_update: at, send: { identifier: `SDI${sendId}` }, ...extra });
  }
}

const fake = new FakeInvoicetronic();
const WEBHOOK_SECRET = 'wh_sec_test_only';
let provider: InvoicetronicProvider;

before(async () => {
  await fake.start();
  provider = new InvoicetronicProvider({ apiKey: 'ik_test_fake', webhookSecret: WEBHOOK_SECRET, baseUrl: `http://127.0.0.1:${fake.port}/v1` });
  setProviderForTests(provider);
});
after(async () => {
  setProviderForTests(null);
  await fake.stop();
});

describe('provider SDI (Invoicetronic finto)', () => {
  test('invio, esiti fuori ordine, consegna', async () => {
    const c = await fiscalCustomer();
    const inv = await issueInvoice((await draft(c.id)).id, { issueDate: `${YEAR_ISSUE}-12-05` });
    const out = await sendInvoice(inv.id, provider);
    assert.equal(out.errors, undefined);
    assert.equal(out.invoice.status, 'sent');
    assert.equal(out.invoice.provider, 'invoicetronic');
    const send = fake.sends.at(-1)!;
    assert.equal(out.invoice.provider_ref, String(send.id));
    assert.equal(send.file_name, inv.xml_filename);
    assert.deepEqual(send.meta_data, { invoice_id: inv.id });
    assert.ok(fake.authHeaders.includes(`Basic ${Buffer.from('ik_test_fake:').toString('base64')}`), 'Basic con chiave e password vuota');
    await assert.rejects(sendInvoice(inv.id, provider), /già trasmessa/);

    // Consegna prima di "Inviato" (consegne fuori ordine): vince l'esito definitivo.
    fake.update(send.id, 'Consegnato', '2026-12-01T10:05:00Z');
    fake.update(send.id, 'Inviato', '2026-12-01T10:00:00Z');
    const sync = await syncSent(provider);
    assert.ok(sync.changed >= 1);
    let row = (await getInvoice(inv.id))!;
    assert.equal(row.status, 'delivered');
    assert.equal(row.sdi_state, 'Consegnato');
    assert.equal(row.sdi_identifier, `SDI${send.id}`);
    assert.ok(row.delivered_at);
    // Ripetuto: idempotente.
    await syncSent(provider);
    row = (await getInvoice(inv.id))!;
    assert.equal((row.sdi_history as unknown[]).filter((h) => (h as { state: string }).state === 'Consegnato').length, 1);
    assert.equal(decisiveUpdate([
      { id: 'a', providerRef: '1', state: 'Inviato', at: '2026-01-02T00:00:00Z', errors: [] },
      { id: 'b', providerRef: '1', state: 'ImpossibilitaDiRecapito', at: '2026-01-01T00:00:00Z', errors: [] },
    ])!.state, 'ImpossibilitaDiRecapito');
  });

  test('validazione rifiutata dal provider: resta da inviare, errori salvati', async () => {
    const c = await fiscalCustomer();
    const d = await createDraft({ customerId: c.id, lines: [{ description: 'INVALIDO riga', unit_price_cents: 5_000 }], causale: `${marker} invalido` });
    const inv = await issueInvoice(d.id, { issueDate: `${YEAR_ISSUE}-12-05` });
    const out = await sendInvoice(inv.id, provider);
    assert.ok(out.errors?.length);
    assert.equal(out.errors![0].code, '00200');
    assert.equal(out.invoice.status, 'rejected', 'non arrivata allo SDI: si corregge e si rinvia');
    assert.equal((out.invoice.sdi_errors as Array<{ hint: string }>)[0].hint, 'Controlla le righe');
    const fixed = await updateDraft(inv.id, { lines: [{ description: `${marker} riga corretta`, unit_price_cents: 5_000 }] });
    assert.equal(fixed.number, inv.number);
    const retry = await sendInvoice(inv.id, provider);
    assert.equal(retry.errors, undefined);
    assert.equal(retry.invoice.status, 'sent');
  });

  test('scarto: si corregge e si rinvia con stesso numero e data, file nuovo', async () => {
    const c = await fiscalCustomer();
    const inv = await issueInvoice((await draft(c.id, 40_000)).id, { issueDate: `${YEAR_ISSUE}-12-06` });
    const first = await sendInvoice(inv.id, provider);
    const ref = Number(first.invoice.provider_ref);
    fake.update(ref, 'Scartato', '2026-12-06T09:00:00Z', { description: 'Scartata', errors: [{ code: '00305', description: 'IdCodice cessionario non valido', hint: 'Controlla la P.IVA' }] });
    const { invoice: rejected } = await applyUpdates(inv.id, await provider.updates(String(ref)));
    assert.equal(rejected.status, 'rejected');
    assert.equal((rejected.sdi_errors as Array<{ code: string }>)[0].code, '00305');

    const fixed = await updateDraft(inv.id, { lines: [{ description: `${marker} sviluppo corretto`, unit_price_cents: 40_000 }] });
    assert.equal(fixed.number, inv.number);
    assert.equal(fixed.issue_date, inv.issue_date);
    assert.notEqual(fixed.xml_filename, inv.xml_filename, 'file nuovo: lo SDI rifiuta i nomi già usati');
    const resent = await sendInvoice(inv.id, provider);
    assert.equal(resent.invoice.status, 'sent');
    assert.notEqual(resent.invoice.provider_ref, String(ref));
    assert.equal(fake.sends.at(-1)!.file_name, fixed.xml_filename);
    // Un esito del vecchio invio non tocca più la fattura.
    fake.update(ref, 'Consegnato', '2026-12-07T09:00:00Z');
    const { invoice: still } = await applyUpdates(inv.id, await provider.updates(String(ref)));
    assert.equal(still.status, 'sent');
  });

  test('webhook: firma HMAC verificata, tolleranza di 5 minuti, poi sincronizza', async () => {
    const body = JSON.stringify({ Id: 1, Endpoint: 'update', Method: 'POST', StatusCode: 200, Success: true });
    const t = Math.floor(Date.now() / 1000);
    const good = new Headers({ 'Invoicetronic-Signature': `t=${t},v1=${signWebhook(WEBHOOK_SECRET, t, body)}` });
    assert.equal((await handleWebhook(body, good, provider)).ok, true);
    const tampered = new Headers({ 'Invoicetronic-Signature': `t=${t},v1=${signWebhook(WEBHOOK_SECRET, t, body + ' ')}` });
    assert.equal((await handleWebhook(body, tampered, provider)).ok, false);
    const old = t - 600;
    const stale = new Headers({ 'Invoicetronic-Signature': `t=${old},v1=${signWebhook(WEBHOOK_SECRET, old, body)}` });
    assert.equal((await handleWebhook(body, stale, provider)).ok, false);
    assert.equal((await handleWebhook(body, new Headers(), provider)).ok, false);

    // Dalla rotta pubblica.
    const res = await api.post('/api/einvoice-webhook/invoicetronic', { body, headers: { 'Invoicetronic-Signature': `t=${t},v1=${signWebhook(WEBHOOK_SECRET, t, body)}`, 'content-type': 'application/json' } });
    assert.equal(res.status, 200, res.text);
    const bad = await api.post('/api/einvoice-webhook/invoicetronic', { body, headers: { 'Invoicetronic-Signature': 't=1,v1=00', 'content-type': 'application/json' } });
    assert.equal(bad.status, 401);
  });
});

// ─── Fatture passive ───────────────────────────────

/** XML di una fattura passiva con IVA 22% (fornitore in regime ordinario). */
function passiveXml(number: string, supplierName: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<p:FatturaElettronica versione="FPR12" xmlns:p="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2">
  <FatturaElettronicaHeader>
    <DatiTrasmissione><IdTrasmittente><IdPaese>IT</IdPaese><IdCodice>01234567897</IdCodice></IdTrasmittente><ProgressivoInvio>00001</ProgressivoInvio><FormatoTrasmissione>FPR12</FormatoTrasmissione><CodiceDestinatario>0000000</CodiceDestinatario></DatiTrasmissione>
    <CedentePrestatore><DatiAnagrafici><IdFiscaleIVA><IdPaese>IT</IdPaese><IdCodice>01234567897</IdCodice></IdFiscaleIVA><Anagrafica><Denominazione>${supplierName}</Denominazione></Anagrafica><RegimeFiscale>RF01</RegimeFiscale></DatiAnagrafici><Sede><Indirizzo>Via Fornitore 2</Indirizzo><CAP>20100</CAP><Comune>Milano</Comune><Provincia>MI</Provincia><Nazione>IT</Nazione></Sede></CedentePrestatore>
    <CessionarioCommittente><DatiAnagrafici><IdFiscaleIVA><IdPaese>IT</IdPaese><IdCodice>${TEST_BUSINESS_PROFILE.vat_number}</IdCodice></IdFiscaleIVA><Anagrafica><Denominazione>Studio di test</Denominazione></Anagrafica></DatiAnagrafici><Sede><Indirizzo>Via dei Test 1</Indirizzo><CAP>03023</CAP><Comune>Ceccano</Comune><Provincia>FR</Provincia><Nazione>IT</Nazione></Sede></CessionarioCommittente>
  </FatturaElettronicaHeader>
  <FatturaElettronicaBody>
    <DatiGenerali><DatiGeneraliDocumento><TipoDocumento>TD01</TipoDocumento><Divisa>EUR</Divisa><Data>2026-11-20</Data><Numero>${number}</Numero><ImportoTotaleDocumento>122.00</ImportoTotaleDocumento><Causale>Hosting annuale</Causale></DatiGeneraliDocumento></DatiGenerali>
    <DatiBeniServizi>
      <DettaglioLinee><NumeroLinea>1</NumeroLinea><Descrizione>Hosting</Descrizione><Quantita>1.00</Quantita><PrezzoUnitario>100.00</PrezzoUnitario><PrezzoTotale>100.00</PrezzoTotale><AliquotaIVA>22.00</AliquotaIVA></DettaglioLinee>
      <DatiRiepilogo><AliquotaIVA>22.00</AliquotaIVA><ImponibileImporto>100.00</ImponibileImporto><Imposta>22.00</Imposta></DatiRiepilogo>
    </DatiBeniServizi>
  </FatturaElettronicaBody>
</p:FatturaElettronica>`;
}

// DER minimo per una busta CMS SignedData con contenuto incapsulato.
function der(tag: number, content: Buffer): Buffer {
  const len = content.length;
  const head = len < 0x80 ? Buffer.from([tag, len])
    : len < 0x100 ? Buffer.from([tag, 0x81, len])
      : len < 0x10000 ? Buffer.from([tag, 0x82, len >> 8, len & 0xff])
        : Buffer.from([tag, 0x83, len >> 16, (len >> 8) & 0xff, len & 0xff]);
  return Buffer.concat([head, content]);
}
const OID_SIGNED = Buffer.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02]);
const OID_DATA = Buffer.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x01]);
function p7m(content: Buffer, chunked = false): Buffer {
  const octets = chunked
    // OCTET STRING costruito a lunghezza indefinita, in tre pezzi (BER).
    ? Buffer.concat([Buffer.from([0x24, 0x80]), der(0x04, content.subarray(0, 100)), der(0x04, content.subarray(100, 250)), der(0x04, content.subarray(250)), Buffer.from([0, 0])])
    : der(0x04, content);
  const encap = der(0x30, Buffer.concat([der(0x06, OID_DATA), der(0xa0, octets)]));
  const signed = der(0x30, Buffer.concat([der(0x02, Buffer.from([1])), der(0x31, Buffer.alloc(0)), encap, der(0x31, Buffer.alloc(0))]));
  return der(0x30, Buffer.concat([der(0x06, OID_SIGNED), der(0xa0, signed)]));
}

describe('fatture passive', () => {
  test('busta .p7m: contenuto semplice, a pezzi e in base64', () => {
    const xml = Buffer.from(passiveXml('P-1', 'Fornitore'));
    assert.equal(extractP7mContent(p7m(xml)).toString(), xml.toString());
    assert.equal(extractP7mContent(p7m(xml, true)).toString(), xml.toString());
    assert.equal(fatturaXmlFrom(Buffer.from(p7m(xml).toString('base64')), 'x.xml.p7m'), xml.toString());
  });

  test('sincronizzazione: solo le nuove scaricate, poi conferma come spesa', async () => {
    const supplier = `${marker} Hosting Spa`;
    const plain = passiveXml(`${marker}-A1`, supplier);
    const signed = p7m(Buffer.from(passiveXml(`${marker}-A2`, supplier)), true);
    fake.received.push(
      { id: 77001, file_name: 'IT01234567897_A0001.xml', payload: plain, encoding: 'Xml', identifier: 'SDIR1', last_update: '2026-11-20T10:00:00Z', prestatore: 'IT01234567897' },
      { id: 77002, file_name: 'IT01234567897_A0002.xml.p7m', payload: signed.toString('base64'), encoding: 'Base64', identifier: 'SDIR2', last_update: '2026-11-21T10:00:00Z', prestatore: 'IT01234567897' },
    );
    const before = fake.payloadFetches;
    const first = await syncReceived(provider);
    assert.equal(first.imported, 2, JSON.stringify(first));
    const second = await syncReceived(provider);
    assert.equal(second.imported, 0, 'già presenti');
    assert.equal(fake.payloadFetches - before, 2, 'contenuto scaricato una volta sola (operazioni a pagamento)');

    const rows = await sql`SELECT * FROM received_invoices WHERE supplier_name = ${supplier} ORDER BY number`;
    assert.equal(rows.length, 2);
    assert.equal(Number(rows[0].total_cents), 12_200);
    assert.equal(rows[1].number, `${marker}-A2`, 'letta dalla busta .p7m');
    const confirmed = await confirmReceived(String(rows[0].id), { category: 'software' });
    assert.equal(confirmed.status, 'confirmed');
    const [expense] = await sql`SELECT amount, vat_amount, vendor, category FROM expenses WHERE id = ${confirmed.expense_id as string}`;
    assert.equal(Number(expense.amount), 122);
    assert.equal(Number(expense.vat_amount), 22);
    assert.equal(expense.vendor, supplier);
    const again = await confirmReceived(String(rows[0].id), { category: 'software' });
    assert.equal(again.expense_id, confirmed.expense_id, 'idempotente');
  });
});

// ─── Import dello storico ───────────────────────────────

function ownInvoiceXml(number: string, date: string, customer: { name: string; vat: string }, cents: number): string {
  const { config } = buildCedenteConfig(TEST_BUSINESS_PROFILE);
  return generateFatturaPAXml(
    {
      id: randomUUID(),
      invoice_number: number,
      issue_date: date,
      total: cents / 100,
      line_items: [{ description: `${marker} lavoro`, quantity: 1, unit_price: cents / 100, amount: cents / 100 }],
      progressivo: '0000A',
    },
    { name: customer.name, vat_number: customer.vat, sdi_code: '0000000', address: { street: 'Via Roma 1', postal_code: '00100', city: 'Roma', province: 'RM' }, is_company: true },
    config!,
  );
}

describe('import dello storico (Desksite)', () => {
  test('zip con fatture, ricevuta di consegna e passiva: anteprima, import, numerazione che continua', async () => {
    const c = await fiscalCustomer({ vat_number: '01234567897' });
    const payment = await recordPayment({
      amountCents: 30_000, receivedOn: `${YEAR_IMPORT}-05-08`, method: 'bank_transfer', source: 'import',
      customerId: c.id, description: `${marker} incasso storico`, provider: 'import', providerRef: `${marker}-hist`,
    });
    const f2 = ownInvoiceXml(`FPR 2/${YEAR_IMPORT}`, `${YEAR_IMPORT}-04-02`, { name: 'Cliente Storico', vat: '01234567897' }, 12_000);
    const f3 = ownInvoiceXml(`FPR 3/${YEAR_IMPORT}`, `${YEAR_IMPORT}-05-10`, { name: 'Cliente Storico', vat: '01234567897' }, 30_000);
    const receipt = `<?xml version="1.0"?><ns3:RicevutaConsegna xmlns:ns3="http://www.fatturapa.gov.it/sdi/messaggi/v1.0"><IdentificativoSdI>999111</IdentificativoSdI><NomeFile>IT12345678903_0FPR3.xml</NomeFile><DataOraRicezione>${YEAR_IMPORT}-05-10T10:00:00</DataOraRicezione><DataOraConsegna>${YEAR_IMPORT}-05-10T10:05:00</DataOraConsegna></ns3:RicevutaConsegna>`;
    const passive = passiveXml(`${marker}-P9`, `${marker} Fornitore storico`);
    const zip = Buffer.from(zipSync({
      'export/IT12345678903_0FPR2.xml': Buffer.from(f2),
      'export/IT12345678903_0FPR3.xml': Buffer.from(f3),
      'export/IT12345678903_0FPR3_RC_001.xml': Buffer.from(receipt),
      'export/passive/IT01234567897_P0009.xml': Buffer.from(passive),
      'export/note.txt': Buffer.from('ignorato'),
      'export/rotto.xml': Buffer.from('<non-xml'),
    }));
    const files = [{ name: 'desksite.zip', data: zip }];

    const preview = await previewImport(files);
    assert.equal(preview.counts.import, 2, JSON.stringify(preview.items));
    assert.equal(preview.counts.received, 1);
    assert.equal(preview.counts.skip, 1, 'XML rotto segnalato');
    assert.equal(preview.receipts, 1);
    assert.equal(preview.suggested_template, 'FPR {n}/{yyyy}');
    const item3 = preview.items.find((i) => i.number === `FPR 3/${YEAR_IMPORT}`)!;
    assert.equal(item3.customer_id, c.id, 'cliente riconosciuto dalla P.IVA');
    assert.deepEqual(item3.payment_ids, [payment.payment.id], 'incasso collegato (stesso importo, date vicine)');
    assert.equal(item3.sdi_state, 'Consegnato');
    const [seqBefore] = await sql`SELECT last_number FROM document_sequences WHERE kind = 'invoice' AND series = 'FPR {n}/{yyyy}' AND year = ${YEAR_IMPORT}`;
    const [{ count: invoicesBefore }] = await sql`SELECT count(*)::int AS count FROM e_invoices WHERE year = ${YEAR_IMPORT}`;
    assert.equal(invoicesBefore, 0, 'l\'anteprima non scrive');

    const applied = await applyImport(files, { applyTemplate: true });
    assert.equal(applied.imported, 2);
    assert.equal(applied.received_imported, 1);
    assert.equal(applied.template_applied, 'FPR {n}/{yyyy}');
    const rows = await sql`SELECT number, status, seq, sdi_state, sdi_identifier, customer_id, provider FROM e_invoices WHERE year = ${YEAR_IMPORT} ORDER BY seq`;
    assert.deepEqual(rows.map((r) => [r.number, r.status, r.seq]), [[`FPR 2/${YEAR_IMPORT}`, 'imported', 2], [`FPR 3/${YEAR_IMPORT}`, 'imported', 3]]);
    assert.equal(rows[1].sdi_state, 'Consegnato');
    assert.equal(rows[1].sdi_identifier, '999111');
    const [{ n: links }] = await sql`SELECT count(*)::int AS n FROM e_invoice_payments WHERE payment_id = ${payment.payment.id}`;
    assert.equal(links, 1);

    // Idempotente.
    const again = await applyImport(files, {});
    assert.equal(again.imported, 0);
    assert.equal(again.counts.duplicate, 2);

    // Le importate non si cancellano.
    await assert.rejects(sql`DELETE FROM e_invoices WHERE year = ${YEAR_IMPORT}`, /non si elimina/);

    // Il gestionale continua dal numero più alto dell'anno, nel formato dell'archivio.
    const expected = Math.max(Number(seqBefore?.last_number ?? 0), 3) + 1;
    const next = await issueInvoice((await draft(c.id, 5_000)).id, { issueDate: `${YEAR_IMPORT}-06-01` });
    assert.equal(next.seq, expected);
    assert.equal(next.number, `FPR ${expected}/${YEAR_IMPORT}`);
    await sql`UPDATE site_settings SET value = ${jsonb(SETTINGS['billing.einvoice'])} WHERE key = 'billing.einvoice'`;
  });
});

// ─── Rotte ───────────────────────────────

describe('rotte /api/einvoices', () => {
  test('bozza, modifica, emissione, file, elenco; protette da autenticazione', async () => {
    const unauth = await api.get('/api/einvoices');
    assert.equal(unauth.status, 401);

    const c = await fiscalCustomer();
    const created = await api.post('/api/einvoices', {
      auth: 'admin',
      body: { customer_id: c.id, lines: [{ description: `${marker} consulenza`, quantity: 2, unit_price: 40 }], causale: `${marker} rotta` },
    });
    assert.equal(created.status, 201, created.text);
    const id = created.json.invoice.id as string;
    assert.equal(created.json.invoice.total_cents, 8_200, '80 € + bollo');

    const patched = await api.patch(`/api/einvoices/${id}`, { auth: 'admin', body: { lines: [{ description: `${marker} consulenza`, unit_price_cents: 5_000 }] } });
    assert.equal(patched.status, 200, patched.text);
    assert.equal(patched.json.invoice.total_cents, 5_000, 'sotto soglia: niente bollo');

    const bad = await api.patch(`/api/einvoices/${id}`, { auth: 'admin', body: { total_cents: 1 } });
    assert.equal(bad.status, 400, 'campi fuori whitelist rifiutati');

    const issued = await api.post(`/api/einvoices/${id}/issue`, { auth: 'admin', body: { issue_date: `${YEAR_ISSUE}-12-08` } });
    assert.equal(issued.status, 200, issued.text);
    assert.equal(issued.json.invoice.status, 'issued');
    assert.ok(issued.json.invoice.xml_url);

    const del = await api.delete(`/api/einvoices/${id}`, { auth: 'admin' });
    assert.equal(del.status, 409);

    const xml = await api.get(`/api/einvoices/${id}/file/xml`, { auth: 'admin' });
    assert.equal(xml.status, 200);
    assert.match(xml.text, /FatturaElettronica/);

    const detail = await api.get(`/api/einvoices/${id}`, { auth: 'admin' });
    assert.equal(detail.status, 200);
    assert.equal(detail.json.invoice.number, issued.json.invoice.number);

    const list = await api.get('/api/einvoices', { auth: 'admin', query: { customer_id: c.id } });
    assert.equal(list.status, 200);
    assert.ok(list.json.invoices.some((i: { id: string }) => i.id === id));

    const summary = await api.get('/api/einvoices/summary', { auth: 'admin', query: { year: String(YEAR_ISSUE) } });
    assert.equal(summary.status, 200);
    assert.equal(summary.json.provider.name, 'invoicetronic');
    assert.equal(summary.json.provider.sandbox, true);

    const notFound = await api.get(`/api/einvoices/${randomUUID()}`, { auth: 'admin' });
    assert.equal(notFound.status, 404);
    const badId = await api.post('/api/einvoices/not-a-uuid/issue', { auth: 'admin', body: {} });
    assert.equal(badId.status, 400);
  });

  test('customer: invoice_timing via API', async () => {
    const c = await fiscalCustomer();
    const res = await api.put(`/api/customers/${c.id}`, { auth: 'admin', body: { invoice_timing: 'final' } });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.customer.invoice_timing, 'final');
    const bad = await api.put(`/api/customers/${c.id}`, { auth: 'admin', body: { invoice_timing: 'sempre' } });
    assert.equal(bad.status, 400);
  });
});

// ─── Copia di cortesia ───────────────────────────────

describe('copia di cortesia', () => {
  let smtp: FakeSmtpServer;
  let imap: FakeImapServer;
  before(async () => {
    ensureMailKey();
    smtp = await startFakeSmtp();
    imap = await startFakeImap();
  });
  after(async () => {
    await smtp?.close();
    await imap?.close();
  });

  test('PDF e XML al cliente, data di invio salvata', async (t) => {
    if (!findChrome()) {
      t.skip('Chrome non disponibile per il PDF');
      return;
    }
    const account = await crm.mailAccount({ smtpPort: smtp.port, imapPort: imap.port });
    const c = await fiscalCustomer({ email: crm.email('cortesia') });
    const inv = await issueInvoice((await draft(c.id, 12_000)).id, { issueDate: `${YEAR_ISSUE}-12-09` });
    const res = await sendCourtesyCopy(inv.id, { account_id: account.id });
    assert.deepEqual(res.to, [crm.email('cortesia')]);
    assert.ok(res.invoice.courtesy_sent_at);
    const raw = smtp.messages.at(-1)!.raw.toString('utf8');
    assert.match(raw, /\.pdf/);
    assert.match(raw, /IT12345678903_[0-9A-Z]{5}\.xml/);
  });
});

describe('import: serie di numerazione e clienti dalle fatture', () => {
  test('"1-2001" e "1-2001-FE" coesistono; il cessionario sconosciuto diventa cliente una volta sola', async () => {
    const who = { name: `${marker} Cliente Nuovo`, vat: '09876543217' };
    const files = [{
      name: 'serie.zip',
      data: Buffer.from(zipSync({
        'a/IT12345678903_0S001.xml': Buffer.from(ownInvoiceXml(`1-${YEAR_SERIES}-FE`, `${YEAR_SERIES}-03-01`, who, 10_000)),
        'a/IT12345678903_0S002.xml': Buffer.from(ownInvoiceXml(`2-${YEAR_SERIES}-FE`, `${YEAR_SERIES}-04-01`, who, 20_000)),
        'a/IT12345678903_0S003.xml': Buffer.from(ownInvoiceXml(`1-${YEAR_SERIES}`, `${YEAR_SERIES}-02-01`, who, 5_000)),
        // Stesso progressivo e serie di un altro file del caricamento, numero diverso.
        'a/IT12345678903_0S004.xml': Buffer.from(ownInvoiceXml(`01-${YEAR_SERIES}-FE`, `${YEAR_SERIES}-05-01`, who, 1_000)),
      })),
    }];
    const preview = await previewImport(files);
    const by = (n: string) => preview.items.find((i) => i.number === n)!;
    assert.equal(by(`1-${YEAR_SERIES}-FE`).seq, 1, 'il progressivo non è l\'anno');
    assert.equal(by(`1-${YEAR_SERIES}-FE`).series, '{n}-{yyyy}-FE');
    assert.equal(by(`1-${YEAR_SERIES}`).series, '{n}-{yyyy}');
    assert.equal(by(`1-${YEAR_SERIES}`).action, 'import');
    assert.equal(by(`01-${YEAR_SERIES}-FE`).action, 'conflict');
    assert.match(by(`01-${YEAR_SERIES}-FE`).reason!, /già usato dalla fattura 1-2001-FE di questo caricamento/);
    assert.equal(by(`2-${YEAR_SERIES}-FE`).customer_id, null);
    assert.equal(by(`2-${YEAR_SERIES}-FE`).new_customer?.vat_number, who.vat);
    assert.deepEqual(
      preview.next_numbers.filter((n) => n.year === YEAR_SERIES),
      [{ year: YEAR_SERIES, series: '{n}-{yyyy}', next_seq: 2 }, { year: YEAR_SERIES, series: '{n}-{yyyy}-FE', next_seq: 3 }],
    );

    const applied = await applyImport(files, { createCustomers: true });
    assert.equal(applied.imported, 3);
    assert.equal(applied.customers_created, 1);
    const rows = await sql`SELECT number, series, seq, customer_id FROM e_invoices WHERE year = ${YEAR_SERIES} ORDER BY series, seq`;
    assert.deepEqual(rows.map((r) => [r.number, r.series, r.seq]), [
      [`1-${YEAR_SERIES}`, '{n}-{yyyy}', 1],
      [`1-${YEAR_SERIES}-FE`, '{n}-{yyyy}-FE', 1],
      [`2-${YEAR_SERIES}-FE`, '{n}-{yyyy}-FE', 2],
    ]);
    assert.equal(new Set(rows.map((r) => r.customer_id)).size, 1, 'un solo cliente per le tre fatture');
    const [cust] = await sql`SELECT company_name, vat_number, kind, email FROM customers WHERE id = ${rows[0].customer_id}`;
    assert.equal(cust.company_name, who.name);
    assert.equal(cust.vat_number, who.vat);
    assert.equal(cust.kind, 'company');
    assert.equal(cust.email, null);
    const seqs = await sql`SELECT series, last_number FROM document_sequences WHERE kind = 'invoice' AND year = ${YEAR_SERIES} ORDER BY series`;
    assert.deepEqual(seqs.map((r) => [r.series, r.last_number]), [['{n}-{yyyy}', 1], ['{n}-{yyyy}-FE', 2]]);

    // Rifatto: tutto già presente, nessun cliente in più.
    const again = await applyImport(files, { createCustomers: true });
    assert.equal(again.imported, 0);
    assert.equal(again.customers_created, 0);
  });
});
