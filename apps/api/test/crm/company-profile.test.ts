/**
 * Profilo aziendale: una sola fonte (fase 8, migrazione 187).
 *
 *  - migrazione 187: fusione di quote.settings, chiavi piatte e annidate di
 *    business.profile, billing.bank_accounts e invoice_settings con le
 *    precedenze dichiarate, report dei conflitti per campo, snapshot del
 *    fornitore sui preventivi firmati, chiavi e tabelle morte eliminate;
 *  - XML FatturaPA: Nome/Cognome del titolare (ditta individuale) o
 *    Denominazione (società) e RegimeFiscale dal profilo;
 *  - un solo IBAN (billing.bank_accounts) su proforma, fattura (XML e PDF di
 *    cortesia), link a bonifico ed email della firma; quote.settings non conta più;
 *  - preventivi firmati: snapshot alla firma, immutabile, usato anche dopo
 *    un cambio del profilo;
 *  - errore esplicito (422) con profilo incompleto o non valido invece dei
 *    default vuoti; schema dell'API senza chiavi piatte; site-config dal profilo.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import { onBeforeDatabaseClose, onDatabaseReady, sql, useTestDatabase } from '../helpers/db';
import { TEST_BANK_ACCOUNTS, TEST_BUSINESS_PROFILE, useCrmFixtures, withSettings } from '../helpers/crm';
import { purgeEInvoices } from '../helpers/einvoices';
import { api } from '../helpers/http';
import { jsonb } from '../../src/db';
import { CompanyProfileError, loadCompanyProfile } from '../../src/lib/company-profile';
import { buildCedenteConfig } from '../../src/lib/einvoice/parties';
import { createDraft, EInvoiceError, issueInvoice } from '../../src/lib/einvoice/service';
import { generateFatturaPAXml } from '../../src/lib/sdi/xml';
import { loadProformaSettings } from '../../src/lib/proforma/settings';
import { quoteSupplier } from '../../src/lib/quotes/pdf';
import { commitSignature } from '../../src/lib/quotes/sign';
import { renderQuoteHtml } from '../../src/lib/quote-renderer';
import { loadSetting } from '../../src/lib/settings-store';

useTestDatabase();
const crm = useCrmFixtures('company-profile');
const marker = `cprof-${randomUUID().slice(0, 8)}`;

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../database/migrations');
const UP = readFileSync(resolve(MIGRATIONS, '187_company_profile.sql'), 'utf8');
const DOWN = readFileSync(resolve(MIGRATIONS, 'down/187_company_profile.down.sql'), 'utf8');

const IBAN = 'IT60X0542811101000000123456';
const OTHER_IBAN = 'IT07X0542811101000000654321';
const YEAR = 2004;

async function cleanupQuotes(): Promise<void> {
  const quotes = await sql<Array<{ id: string; project_id: string | null }>>`SELECT id, project_id FROM quotes WHERE title LIKE ${`${marker}%`}`;
  const ids = quotes.map((q) => q.id);
  const projectIds = quotes.map((q) => q.project_id).filter((p): p is string => !!p);
  if (ids.length) {
    await sql`DELETE FROM receivables WHERE quote_id = ANY(${ids}::uuid[])`;
    await sql`DELETE FROM payment_schedules WHERE quote_id = ANY(${ids}::uuid[])`;
    await sql`DELETE FROM signature_audit_log WHERE quote_id = ANY(${ids}::uuid[])`;
    await sql`DELETE FROM quotes WHERE id = ANY(${ids}::uuid[])`;
  }
  if (projectIds.length) {
    await sql`DELETE FROM project_phases WHERE project_id = ANY(${projectIds}::uuid[])`;
    await sql`DELETE FROM client_projects WHERE id = ANY(${projectIds}::uuid[])`;
  }
}

onDatabaseReady(cleanupQuotes);
onBeforeDatabaseClose(async () => {
  await cleanupQuotes();
  await purgeEInvoices({ invoiceIds: (await sql<Array<{ id: string }>>`SELECT id FROM e_invoices WHERE year = ${YEAR} OR causale LIKE ${`${marker}%`}`).map((r) => r.id) });
  await sql`DELETE FROM payment_links WHERE payload_json->>'causal' LIKE ${`${marker}%`}`;
});

const PROFILE_SETTINGS = {
  'business.profile': TEST_BUSINESS_PROFILE,
  'billing.bank_accounts': TEST_BANK_ACCOUNTS,
  'freelancer.studio': { vat_regime: 'forfettario' },
};

// ─── Migrazione 187 ───────────────────────────────

describe('migrazione 187: fusione nel profilo', () => {
  test('precedenze, conflitti nel report, snapshot dei firmati, chiavi e tabelle eliminate', async () => {
    // Stato da ripristinare alla fine: la prova riporta il database a prima
    // della 187 (down), semina i dati di prima, riapplica la 187.
    const settingsBefore = await sql<Array<{ key: string; value: unknown }>>`SELECT key, value FROM site_settings`;
    const reportBefore = await sql`SELECT * FROM company_profile_migration_report ORDER BY id`;
    const backupBefore = await sql`SELECT * FROM company_profile_migration_backup`;
    const signedId = randomUUID();
    const draftId = randomUUID();
    try {
      await sql.unsafe(DOWN);
      await sql`DELETE FROM site_settings`;
      await sql`
        INSERT INTO site_settings (key, value) VALUES
        ('quote.settings', ${jsonb({
          logo_url: 'https://cdn.example.test/logo.svg', colore_primario: '#f57f44', colore_info: '#2563eb', font: 'Inter',
          ragione_sociale: 'Studio Esempio', indirizzo: 'Via Esempio 1, 00100 Roma RM', piva: 'IT 12345678903',
          legale_rappresentante: 'Mario Rossi', telefono: '+39 000 111', email_fornitore: 'preventivi@example.test',
          banca: 'Banca Esempio', iban: 'IT60 X054 2811 1010 0000 0123 456', bic: 'abcditmmxxx', sito_web: 'example.test',
          regime_tipo: 'forfettario', nota_iva: 'Nota IVA', soglia_bollo: 77.47, importo_bollo: 2,
          foro_competente: 'Tribunale di Roma', durata_standard_mesi: 12, materiali_default: ['Logo'],
        })}),
        ('business.profile', ${jsonb({
          company_name: 'Studio Esempio', legal_name: 'Mario Rossi', vat_number: '12345678903', fiscal_code: '',
          email: 'info@example.test', timezone: 'Europe/Rome', document_primary_color: '#000000',
          address: { street: 'Via Esempio 1', city: 'Roma', postal_code: '00100', country: 'IT' },
          address_street: 'Via Vecchia 9', address_zip: '00100', address_city: 'Roma', address_province: 'rm',
          tax_code: 'rssmra80a01h501u', pec: 'Mario@PEC.example.test',
          bank_name: 'Altra Banca', bank_iban: OTHER_IBAN,
        })}),
        ('billing.bank_accounts', ${jsonb({ accounts: [{ id: '', label: 'Revolut', iban: 'DE89 3704 0044 0532 0130 00', is_default: true, default_causal: 'Fattura' }] })}),
        ('billing.defaults', ${jsonb({ default_payment_terms: '30gg', default_tax_rate: 22, default_currency: 'EUR', default_notes: '' })}),
        ('automation.rules', ${jsonb({ quote_accepted_create_project: false })}),
        ('portal.settings', ${jsonb({ enabled: false })}),
        ('freelancer.studio', ${jsonb({ vat_regime: 'forfettario' })})
      `;
      await sql`UPDATE invoice_settings SET company_name = 'Vecchio Nome', bank_iban = ${IBAN}, company_email = 'old@example.test'`;
      await sql`INSERT INTO quotes (id, title, status, signed_at) VALUES (${signedId}, ${`${marker} firmato`}, 'signed', now())`;
      await sql`INSERT INTO quotes (id, title, status) VALUES (${draftId}, ${`${marker} bozza`}, 'draft')`;

      await sql.unsafe(UP);

      // Profilo: valido per lo schema dell'API e completo per l'XML.
      const profile = await loadCompanyProfile({ require: 'fatturapa' });
      assert.equal(profile.legal_form, 'individual');
      assert.deepEqual(profile.owner, { first_name: 'Mario', last_name: 'Rossi' });
      assert.equal(profile.trade_name, 'Studio Esempio', 'la ragione sociale dei PDF, diversa dal titolare');
      assert.equal(profile.vat_number, '12345678903', 'P.IVA dei PDF normalizzata');
      assert.equal(profile.fiscal_code, 'RSSMRA80A01H501U', 'dal form (tax_code) se fiscal_code è vuoto');
      assert.equal(profile.tax_regime, 'RF19');
      assert.deepEqual(profile.address, { street: 'Via Esempio 1', postal_code: '00100', city: 'Roma', province: 'RM', country: 'IT' },
        'annidato prima delle chiavi piatte, provincia dal form');
      assert.equal(profile.email, 'info@example.test', 'email del sito prima di quella dei PDF');
      assert.equal(profile.pec_email, 'mario@pec.example.test');
      assert.equal(profile.phone, '+39 000 111');
      assert.equal(profile.logo_url, 'https://cdn.example.test/logo.svg');
      assert.equal(profile.brand_color, '#f57f44');
      assert.equal(profile.legal_name, 'Mario Rossi');

      // Conti: l'IBAN dei PDF è il predefinito; il conto già definito resta.
      assert.equal(profile.default_bank?.iban, IBAN);
      assert.equal(profile.default_bank?.bic, 'ABCDITMMXXX');
      assert.equal(profile.default_bank?.bank_name, 'Banca Esempio');
      assert.equal(profile.default_bank?.holder_name, 'Mario Rossi');
      assert.deepEqual(profile.bank_accounts.map((a) => [a.iban, a.is_default, a.bank_name]), [
        [IBAN, true, 'Banca Esempio'],
        ['DE89370400440532013000', false, 'Revolut'],
      ]);

      // Report per campo.
      const report = new Map((await sql<Array<{ field: string; chosen: string | null; source: string | null; outcome: string; candidates: Array<{ source: string; value: string }> }>>`
        SELECT field, chosen, source, outcome, candidates FROM company_profile_migration_report
      `).map((r) => [r.field, r]));
      assert.equal(report.get('iban')?.outcome, 'conflitto');
      assert.equal(report.get('iban')?.source, 'quote.settings.iban');
      assert.deepEqual(report.get('iban')?.candidates.map((c) => c.value), [IBAN, 'DE89370400440532013000', OTHER_IBAN, IBAN]);
      assert.equal(report.get('address.street')?.outcome, 'conflitto');
      assert.equal(report.get('address.street')?.chosen, 'Via Esempio 1');
      assert.equal(report.get('email')?.outcome, 'conflitto');
      assert.equal(report.get('vat_number')?.outcome, 'concordi');
      assert.equal(report.get('owner')?.outcome, 'da_verificare', 'nome e cognome divisi alla prima parola');
      assert.equal(report.get('sdi_code')?.outcome, 'vuoto');
      assert.equal(report.get('trade_name')?.outcome, 'conflitto', 'invoice_settings aveva un altro nome');

      // Snapshot: i valori che il PDF del firmato mostrava (quote.settings grezzo).
      const [signed] = await sql<Array<{ supplier_snapshot: Record<string, string> | null }>>`SELECT supplier_snapshot FROM quotes WHERE id = ${signedId}`;
      const [draft] = await sql<Array<{ supplier_snapshot: unknown }>>`SELECT supplier_snapshot FROM quotes WHERE id = ${draftId}`;
      assert.equal(signed.supplier_snapshot?.name, 'Studio Esempio');
      assert.equal(signed.supplier_snapshot?.vat_number, 'IT 12345678903');
      assert.equal(signed.supplier_snapshot?.address, 'Via Esempio 1, 00100 Roma RM');
      assert.equal(signed.supplier_snapshot?.iban, 'IT60 X054 2811 1010 0000 0123 456');
      assert.equal(signed.supplier_snapshot?.holder, 'Mario Rossi');
      assert.equal(draft.supplier_snapshot, null, 'solo i firmati');

      // quote.settings senza fornitore; chiavi e tabelle morte via.
      const qs = await sql<Array<{ value: Record<string, unknown> }>>`SELECT value FROM site_settings WHERE key = 'quote.settings'`;
      assert.deepEqual(Object.keys(qs[0].value).sort(), ['foro_competente', 'importo_bollo', 'materiali_default', 'nota_iva', 'soglia_bollo']);
      const [bd] = await sql<Array<{ value: unknown }>>`SELECT value FROM site_settings WHERE key = 'billing.defaults'`;
      assert.deepEqual(bd.value, { default_tax_rate: 22 });
      const keys = (await sql<Array<{ key: string }>>`SELECT key FROM site_settings`).map((r) => r.key);
      assert.ok(!keys.includes('automation.rules') && !keys.includes('portal.settings'));
      const [tables] = await sql<Array<{ s: string | null; n: string | null; f: string | null }>>`
        SELECT to_regclass('invoice_settings')::text AS s, to_regclass('invoice_numbering')::text AS n,
               to_regprocedure('generate_document_number(text)')::text AS f
      `;
      assert.deepEqual(tables, { s: null, n: null, f: null });
    } finally {
      // Database com'era: righe di prova via, impostazioni, report e copia di sicurezza originali.
      await sql`DELETE FROM quotes WHERE id IN (${signedId}, ${draftId})`;
      await sql`DELETE FROM site_settings`;
      for (const r of settingsBefore) await sql`INSERT INTO site_settings (key, value) VALUES (${r.key}, ${jsonb(r.value)})`;
      await sql`DELETE FROM company_profile_migration_report`;
      for (const r of reportBefore) await sql`INSERT INTO company_profile_migration_report ${sql(r)}`;
      await sql`DELETE FROM company_profile_migration_backup`;
      for (const r of backupBefore) await sql`INSERT INTO company_profile_migration_backup ${sql(r)}`;
    }
  });
});

// ─── XML FatturaPA ───────────────────────────────

describe('XML FatturaPA dal profilo', () => {
  const invoice = {
    id: randomUUID(),
    invoice_number: '1/2004',
    issue_date: '2004-01-10',
    total: 100,
    line_items: [{ description: 'Lavoro', quantity: 1, unit_price: 100, amount: 100 }],
  };
  const customer = { name: 'Cliente Srl', vat_number: '12345678903', sdi_code: 'M5UXCR1', address: { street: 'Via Roma 1', postal_code: '00100', city: 'Roma', province: 'RM' }, is_company: true };

  test('ditta individuale: Anagrafica con Nome e Cognome del titolare, RegimeFiscale dal profilo', () => {
    const { config, missing } = buildCedenteConfig(TEST_BUSINESS_PROFILE);
    assert.deepEqual(missing, []);
    const xml = generateFatturaPAXml(invoice, customer, config!);
    const cedente = xml.slice(xml.indexOf('<CedentePrestatore>'), xml.indexOf('</CedentePrestatore>'));
    assert.match(cedente, /<Anagrafica>\s*<Nome>Mario<\/Nome>\s*<Cognome>Rossi<\/Cognome>\s*<\/Anagrafica>/);
    assert.doesNotMatch(cedente, /<Denominazione>/);
    assert.match(cedente, /<RegimeFiscale>RF19<\/RegimeFiscale>/);
    assert.match(cedente, /<CodiceFiscale>RSSMRA80A01H501U<\/CodiceFiscale>/);
    assert.match(cedente, /<Provincia>FR<\/Provincia>/);

    const other = buildCedenteConfig({ ...TEST_BUSINESS_PROFILE, tax_regime: 'RF02' });
    assert.match(generateFatturaPAXml(invoice, customer, other.config!), /<RegimeFiscale>RF02<\/RegimeFiscale>/);
  });

  test('società: Denominazione; campi mancanti con il percorso nel profilo', () => {
    const company = buildCedenteConfig({ ...TEST_BUSINESS_PROFILE, legal_form: 'company', company_name: 'Esempio S.r.l.', fiscal_code: '12345678903' });
    const xml = generateFatturaPAXml(invoice, customer, company.config!);
    assert.match(xml, /<CedentePrestatore>[\s\S]*<Denominazione>Esempio S\.r\.l\.<\/Denominazione>[\s\S]*<\/CedentePrestatore>/);

    const incomplete = buildCedenteConfig({ ...TEST_BUSINESS_PROFILE, owner: { first_name: 'Mario', last_name: '' }, address: { ...TEST_BUSINESS_PROFILE.address, province: '' } });
    assert.equal(incomplete.config, undefined);
    assert.deepEqual(incomplete.missing, ['business.profile.owner.last_name', 'business.profile.address.province']);
  });

  test('fattura emessa: XML con Nome/Cognome e RF19, IBAN del conto predefinito', async () => {
    await withSettings({ ...PROFILE_SETTINGS, 'quote.settings': { iban: OTHER_IBAN, soglia_bollo: 77.47, importo_bollo: 2 } }, async () => {
      const c = await crm.customer({
        company_name: `${crm.prefix} Srl`, vat_number: '12345678903', sdi_code: 'M5UXCR1',
        billing_address: { street: 'Via Roma 1', postal_code: '00100', city: 'Roma', province: 'RM', country: 'IT' },
      });
      const d = await createDraft({ customerId: c.id, lines: [{ description: `${marker} lavoro`, unit_price_cents: 10_000 }], causale: `${marker} xml` });
      const inv = await issueInvoice(d.id, { issueDate: `${YEAR}-03-01` });
      const supplier = inv.supplier_snapshot as { fatturapa: Record<string, unknown>; pdf: Record<string, unknown> };
      assert.equal(supplier.fatturapa.first_name, 'Mario');
      assert.equal(supplier.fatturapa.last_name, 'Rossi');
      assert.equal(supplier.fatturapa.regime_fiscale, 'RF19');
      assert.equal(supplier.pdf.iban, IBAN, 'PDF di cortesia: IBAN dei conti, non di quote.settings');
      assert.equal(supplier.pdf.name, 'Studio di test');
      assert.equal(supplier.pdf.legal_name, 'Mario Rossi');
      const [row] = await sql<Array<{ xml_path: string }>>`SELECT xml_path FROM e_invoices WHERE id = ${inv.id}`;
      const { readPrivateFile } = await import('../../src/lib/private-files');
      const xml = (await readPrivateFile('einvoices', row.xml_path.replace(/^einvoices\//, ''))).toString('utf8');
      assert.match(xml, /<Nome>Mario<\/Nome>\s*<Cognome>Rossi<\/Cognome>/);
      assert.match(xml, new RegExp(`<IBAN>${IBAN}</IBAN>`));
    });
  });
});

// ─── Un solo IBAN ───────────────────────────────

describe('un solo IBAN: billing.bank_accounts', () => {
  test('proforma, link a bonifico e preventivo leggono il conto predefinito; quote.settings non conta', async () => {
    const accounts = {
      accounts: [
        { id: 'a', label: 'Vecchio', iban: OTHER_IBAN, bank_name: 'Altra Banca', is_default: false },
        { id: 'b', label: 'Principale', iban: IBAN, bic: 'ABCDITMMXXX', bank_name: 'Banca di test', is_default: true, default_causal: `${marker} causale` },
      ],
    };
    // Un IBAN diverso lasciato in quote.settings (chiave non più nello schema) non deve uscire da nessuna parte.
    await withSettings({ ...PROFILE_SETTINGS, 'billing.bank_accounts': accounts, 'quote.settings': { iban: OTHER_IBAN, ragione_sociale: 'Vecchio nome' } }, async () => {
      const proforma = await loadProformaSettings();
      assert.equal(proforma.supplier.iban, IBAN);
      assert.equal(proforma.supplier.bank, 'Banca di test');
      assert.equal(proforma.supplier.holder, 'Mario Rossi', 'senza intestatario: la denominazione legale');
      assert.equal(proforma.supplier.address, 'Via dei Test 1, 03023 Ceccano (FR)');

      const link = await api.post('/api/payments/links', { auth: 'admin', body: { provider: 'bank_transfer', amount: 120 } });
      assert.equal(link.status, 201, link.text);
      assert.equal(link.json.bank_details.iban, IBAN);
      assert.equal(link.json.bank_details.bic, 'ABCDITMMXXX');
      assert.equal(link.json.bank_details.holder_name, 'Mario Rossi');
      assert.equal(link.json.bank_details.causal, `${marker} causale`);

      const html = renderQuoteHtml({ title: `${marker} preventivo`, total: 100, project_template: { sections: [{ type: 'pagamento', data: { modalita: [{ nome: 'Bonifico' }] } }] } },
        { ...(await loadSetting('quote.settings')), supplier: await quoteSupplier({ id: randomUUID(), status: 'draft' }) });
      assert.match(html, /IT60 X054 2811 1010 0000 0123 456/);
      assert.doesNotMatch(html, /IT07 X054|Vecchio nome/);
    });
  });

  test('senza conti: link a bonifico rifiutato con il rimando alle impostazioni', async () => {
    await withSettings({ ...PROFILE_SETTINGS, 'billing.bank_accounts': { accounts: [] } }, async () => {
      const link = await api.post('/api/payments/links', { auth: 'admin', body: { provider: 'bank_transfer', amount: 10 } });
      assert.equal(link.status, 400);
      assert.match(link.json.error, /Conti bancari/);
    });
  });
});

// ─── Preventivi firmati ───────────────────────────────

describe('snapshot del fornitore sui preventivi firmati', () => {
  test('scritto alla firma, usato anche se il profilo cambia, immutabile', async () => {
    await withSettings(PROFILE_SETTINGS, async () => {
      const otpHash = `hash-${randomUUID()}`;
      const [q] = await sql<Array<{ id: string }>>`
        INSERT INTO quotes (title, status, total, otp_hash, valid_until)
        VALUES (${`${marker} da firmare`}, 'sent', 100, ${otpHash}, '2099-12-31')
        RETURNING id
      `;
      await commitSignature({
        quoteId: q.id, otpHash, signedAtIso: new Date().toISOString(), signerName: 'Cliente', signerEmail: null,
        signatureImage: 'data:image/png;base64,AA==', ip: '127.0.0.1', ua: 'test', evidenceHash: 'x'.repeat(64),
        vessatorieList: null, option: null,
      });
      const [row] = await sql<Array<{ id: string; status: string; supplier_snapshot: Record<string, string> }>>`SELECT id, status, supplier_snapshot FROM quotes WHERE id = ${q.id}`;
      assert.equal(row.supplier_snapshot.iban, IBAN);
      assert.equal(row.supplier_snapshot.name, 'Studio di test');
      assert.equal(row.supplier_snapshot.legal_name, 'Mario Rossi');

      // Il profilo cambia: la copia firmata (rigenerata) resta con i dati della firma.
      await withSettings({
        'business.profile': { ...TEST_BUSINESS_PROFILE, trade_name: 'Nome nuovo' },
        'billing.bank_accounts': { accounts: [{ iban: OTHER_IBAN, is_default: true }] },
      }, async () => {
        const supplier = await quoteSupplier(row);
        assert.equal(supplier.iban, IBAN);
        assert.equal(supplier.name, 'Studio di test');
        const fresh = await quoteSupplier({ id: randomUUID(), status: 'sent' });
        assert.equal(fresh.iban, OTHER_IBAN, 'i non firmati leggono il profilo di oggi');
      });

      await assert.rejects(sql`UPDATE quotes SET supplier_snapshot = '{}'::jsonb WHERE id = ${q.id}`, /fornitore della firma non è modificabile/);
    });
  });

  test('firmato senza snapshot (firmato dall\'immagine precedente): congelato una volta alla prima generazione', async () => {
    await withSettings(PROFILE_SETTINGS, async () => {
      const [q] = await sql<Array<{ id: string }>>`
        INSERT INTO quotes (title, status, signed_at) VALUES (${`${marker} senza snapshot`}, 'signed', now()) RETURNING id
      `;
      const [row] = await sql`SELECT id, status, supplier_snapshot FROM quotes WHERE id = ${q.id}`;
      const supplier = await quoteSupplier(row);
      assert.equal(supplier.iban, IBAN);
      const [after] = await sql<Array<{ supplier_snapshot: Record<string, string> }>>`SELECT supplier_snapshot FROM quotes WHERE id = ${q.id}`;
      assert.equal(after.supplier_snapshot.iban, IBAN);
    });
  });
});

// ─── Errore esplicito ───────────────────────────────

describe('profilo incompleto o non valido: errore esplicito', () => {
  test('campi obbligatori dell\'XML mancanti: CompanyProfileError con i percorsi', async () => {
    await withSettings({ 'business.profile': { ...TEST_BUSINESS_PROFILE, owner: { first_name: '', last_name: '' }, vat_number: '' } }, async () => {
      await assert.rejects(loadCompanyProfile({ require: 'fatturapa' }), (err: unknown) => {
        assert.ok(err instanceof CompanyProfileError);
        assert.equal(err.status, 422);
        assert.deepEqual(err.missing, ['business.profile.owner.first_name', 'business.profile.owner.last_name', 'business.profile.vat_number']);
        return true;
      });
      // Senza requisiti il profilo (valido) si legge comunque.
      assert.equal((await loadCompanyProfile()).trade_name, 'Studio di test');
    });
  });

  test('forfettario con un regime fiscale diverso da RF19: incoerente', async () => {
    await withSettings({ ...PROFILE_SETTINGS, 'business.profile': { ...TEST_BUSINESS_PROFILE, tax_regime: 'RF01' } }, async () => {
      await assert.rejects(loadCompanyProfile({ require: 'fatturapa' }), (err: unknown) =>
        err instanceof CompanyProfileError && err.missing.some((m) => m.startsWith('business.profile.tax_regime')));
    });
  });

  test('valore salvato non valido: niente default vuoti, errore con il campo (e 422 dalle rotte)', async () => {
    await withSettings({ ...PROFILE_SETTINGS, 'business.profile': { ...TEST_BUSINESS_PROFILE, vat_number: '12345678900' } }, async () => {
      await assert.rejects(loadCompanyProfile(), (err: unknown) =>
        err instanceof CompanyProfileError && err.issues.some((i) => i.path === 'business.profile.vat_number'));
      const link = await api.post('/api/payments/links', { auth: 'admin', body: { provider: 'bank_transfer', amount: 10 } });
      assert.equal(link.status, 422);
      assert.match(link.json.error, /vat_number/);
    });
    await withSettings({ ...PROFILE_SETTINGS, 'billing.bank_accounts': { accounts: [{ iban: 'IT61X0542811101000000123456', is_default: true }] } }, async () => {
      await assert.rejects(loadCompanyProfile(), (err: unknown) =>
        err instanceof CompanyProfileError && /Conti bancari/.test(err.message) && err.issues.some((i) => i.path.endsWith('iban')));
    });
  });

  test('emissione della fattura con profilo incompleto: 422 con i campi del profilo', async () => {
    await withSettings({ ...PROFILE_SETTINGS, 'business.profile': { ...TEST_BUSINESS_PROFILE, owner: { first_name: 'Mario', last_name: '' } } }, async () => {
      const c = await crm.customer({
        company_name: `${crm.prefix} Srl`, vat_number: '12345678903',
        billing_address: { street: 'Via Roma 1', postal_code: '00100', city: 'Roma', province: 'RM', country: 'IT' },
      });
      const d = await createDraft({ customerId: c.id, lines: [{ description: `${marker} incompleto`, unit_price_cents: 5_000 }], causale: `${marker} incompleto` });
      await assert.rejects(issueInvoice(d.id, { issueDate: `${YEAR}-03-02` }), (err: unknown) =>
        err instanceof EInvoiceError && err.status === 422
        && ((err.details as { missing: string[] }).missing).includes('business.profile.owner.last_name'));
    });
  });
});

// ─── Impostazioni e sito ───────────────────────────────

describe('impostazioni e site-config', () => {
  test('PUT del profilo: chiavi piatte scartate, normalizzazione, validazione di P.IVA e IBAN', async () => {
    await withSettings(PROFILE_SETTINGS, async () => {
      const put = await api.put('/api/settings/business.profile', {
        auth: 'admin',
        body: { value: { ...TEST_BUSINESS_PROFILE, vat_number: 'IT 123 456 789 03', address_street: 'piatta', bank_iban: OTHER_IBAN, address: { ...TEST_BUSINESS_PROFILE.address, province: 'fr' } } },
      });
      assert.equal(put.status, 200, put.text);
      assert.equal(put.json.value.vat_number, '12345678903');
      assert.equal(put.json.value.address.province, 'FR');
      assert.equal('address_street' in put.json.value, false);
      assert.equal('bank_iban' in put.json.value, false);

      const bad = await api.put('/api/settings/business.profile', { auth: 'admin', body: { value: { ...TEST_BUSINESS_PROFILE, vat_number: '12345678900' } } });
      assert.equal(bad.status, 400);

      const accounts = await api.put('/api/settings/billing.bank_accounts', {
        auth: 'admin', body: { value: { accounts: [{ iban: 'it60 x054 2811 1010 0000 0123 456' }, { iban: OTHER_IBAN }] } },
      });
      assert.equal(accounts.status, 200, accounts.text);
      assert.deepEqual(accounts.json.value.accounts.map((a: { iban: string; is_default: boolean; id: string }) => [a.iban, a.is_default, a.id]), [
        [IBAN, true, IBAN],
        [OTHER_IBAN, false, OTHER_IBAN],
      ]);
      const two = await api.put('/api/settings/billing.bank_accounts', {
        auth: 'admin', body: { value: { accounts: [{ iban: IBAN, is_default: true }, { iban: OTHER_IBAN, is_default: true }] } },
      });
      assert.equal(two.status, 400);
      const badIban = await api.put('/api/settings/billing.bank_accounts', { auth: 'admin', body: { value: { accounts: [{ iban: 'IT61X0542811101000000123456' }] } } });
      assert.equal(badIban.status, 400);
    });
  });

  test('chiavi senza lettori non più esposte da /api/settings', async () => {
    const res = await api.get('/api/settings', { auth: 'admin' });
    assert.equal(res.status, 200);
    for (const key of ['automation.rules', 'design.defaults', 'website.defaults', 'delivery.templates', 'quotes.templates', 'portal.settings']) {
      assert.equal(key in res.json.settings, false, key);
    }
    assert.equal('ragione_sociale' in res.json.settings['quote.settings'], false);
    assert.equal((await api.get('/api/settings/automation.rules', { auth: 'admin' })).status, 400);
  });

  test('site-config dal profilo; profilo non valido → null (il sito usa i suoi default)', async () => {
    await withSettings({ ...PROFILE_SETTINGS, 'business.profile': { ...TEST_BUSINESS_PROFILE, phone: '+39 000 222', pec_email: 'studio@pec.example.test' } }, async () => {
      const res = await api.get('/api/public/site-config');
      assert.equal(res.status, 200);
      assert.equal(res.json.legalName, 'Studio di test', 'il nome commerciale (il sito lo usa come nome dell\'attività)');
      assert.equal(res.json.contact.email, 'studio@example.test');
      assert.equal(res.json.contact.phone, '+39 000 222');
      assert.equal(res.json.contact.pec, 'studio@pec.example.test');
      assert.equal(res.json.contact.vat, '12345678903');
      assert.deepEqual(res.json.contact.address, { street: 'Via dei Test 1', city: 'Ceccano', postalCode: '03023', province: 'FR', country: 'IT' });
    });
    await withSettings({ 'business.profile': { ...TEST_BUSINESS_PROFILE, email: 'non-una-email' } }, async () => {
      const res = await api.get('/api/public/site-config');
      assert.equal(res.status, 200);
      assert.equal(res.json.legalName, null);
      assert.equal(res.json.contact.email, null);
    });
  });
});
