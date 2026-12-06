/**
 * Vendita (fase 6): preventivi con piano rate strutturato e firma che crea
 * progetto, rate, crediti e chiude la trattativa.
 *
 *  - importi della modalità (sconto, importo fisso, bollo, arrotondamento
 *    sull'ultima rata) e scadenze dalla data di firma;
 *  - piano ricavato dalla sezione "pagamento" dell'editor, stabile se non
 *    cambia, e piano strutturato che riscrive la sezione senza perdere le regole;
 *  - firma: solo inviati e validi, modalità obbligatoria se più di una,
 *    una volta sola; progetto 'active' con le fasi delle tempistiche, rate
 *    → crediti con cliente e preventivo, trattativa vinta;
 *  - dopo la firma contenuto, firma e piano non cambiano;
 *  - copia firmata: PDF con SHA-256 del file, email al firmatario con il PDF,
 *    "Rigenera e reinvia" (richiede Chrome/Chromium per il PDF reale);
 *  - scaduti: niente OTP, firma né invio finché non si riattivano;
 *    annullati: link morto; conversione e materiali idempotenti; v1 → 410.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';
import { simpleParser } from 'mailparser';
import { onBeforeDatabaseClose, onDatabaseClosing, onDatabaseReady, sql, useTestDatabase } from '../helpers/db';
import { TEST_BANK_ACCOUNTS, TEST_BUSINESS_PROFILE, findChrome, useCrmFixtures, withSettings } from '../helpers/crm';
import { api } from '../helpers/http';
import { startFakeSmtp, type FakeSmtpServer } from '../helpers/mail-servers';
import { hashOtp } from '../../src/lib/signing';
import { readPrivateFile } from '../../src/lib/private-files';
import {
  installmentDueDate,
  optionAmounts,
  planFromTemplate,
  writePlanIntoTemplate,
  type PaymentOptionInput,
} from '../../src/lib/quotes/plan';
import { ensureProjectForQuoteNow } from '../../src/lib/quotes/project';
import { quotePdfName } from '../../src/lib/quotes/pdf';
import { runQuoteExpiry } from '../../src/cron/quote-expiry';

useTestDatabase();

const crm = useCrmFixtures('crm-quote-sales');

async function cleanup(): Promise<void> {
  const like = `${crm.prefix}%`;
  const quotes = await sql<Array<{ id: string; project_id: string | null }>>`SELECT id, project_id FROM quotes WHERE title LIKE ${like}`;
  const ids = quotes.map((q) => q.id);
  const projectIds = quotes.map((q) => q.project_id).filter((p): p is string => !!p);
  if (ids.length) {
    await sql`DELETE FROM payment_allocations WHERE receivable_id IN (SELECT id FROM receivables WHERE quote_id = ANY(${ids}::uuid[]))`;
    await sql`DELETE FROM receivables WHERE quote_id = ANY(${ids}::uuid[])`;
    await sql`DELETE FROM payment_schedules WHERE quote_id = ANY(${ids}::uuid[])`;
    await sql`DELETE FROM receivables WHERE schedule_id IS NULL AND quote_id IS NULL AND description LIKE ${like}`;
    await sql`DELETE FROM signature_audit_log WHERE quote_id = ANY(${ids}::uuid[])`;
    await sql`UPDATE leads SET converted_project_id = NULL WHERE converted_project_id = ANY(${projectIds}::uuid[])`;
    await sql`DELETE FROM quotes WHERE id = ANY(${ids}::uuid[])`;
  }
  if (projectIds.length) {
    await sql`DELETE FROM project_phases WHERE project_id = ANY(${projectIds}::uuid[])`;
    await sql`DELETE FROM client_projects WHERE id = ANY(${projectIds}::uuid[])`;
  }
  await sql`DELETE FROM client_projects WHERE name LIKE ${like}`;
  await sql`UPDATE customers SET lead_id = NULL WHERE lead_id IN (SELECT id FROM leads WHERE name LIKE ${like})`;
  await sql`DELETE FROM leads WHERE name LIKE ${like}`;
}
onBeforeDatabaseClose(cleanup);

const chrome = findChrome();
const NO_CHROME = chrome ? false : 'Chrome/Chromium non disponibile: PDF reale non generabile';

let smtp: FakeSmtpServer;
onDatabaseReady(async () => {
  smtp = await startFakeSmtp();
  Object.assign(process.env, {
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtp.port),
    SMTP_SECURE: 'false',
    SMTP_USER: 'sistema@example.test',
    SMTP_PASS: 'x',
    EMAIL_FROM: 'Calicchia Design <hi@example.test>',
  });
  if (chrome) process.env.PUPPETEER_EXECUTABLE_PATH ??= chrome;
});
onDatabaseClosing(async () => {
  await smtp?.close();
});

const PAGAMENTO = {
  id: 'pag',
  type: 'pagamento',
  data: {
    modalita: [
      { nome: 'Anticipato', sconto_percentuale: 5, metodo: 'bonifico' },
      { nome: '30/70', rate: [{ percentuale: 30, momento: 'Alla firma' }, { percentuale: 70, momento: 'Alla consegna' }] },
    ],
  },
};
const TEMPISTICHE = {
  id: 'temp',
  type: 'tempistiche',
  data: { prima_bozza: '2 settimane', fasi: [{ label: 'Design', start_pct: 0, width_pct: 40 }, { label: 'Sviluppo', start_pct: 40, width_pct: 60 }] },
};

const OTP = '123456';

async function createQuote(opts: { status?: string; sections?: unknown[]; validUntil?: string | null; leadId?: string | null; autoProject?: boolean } = {}) {
  const customer = await crm.customer({ phone: null });
  const res = await api.post('/api/quotes-v2', {
    auth: 'admin',
    body: {
      customer_id: customer.id,
      lead_id: opts.leadId ?? null,
      title: crm.name('preventivo'),
      items: [{ description: 'Sito', quantity: 1, unit_price: 1490, total: 1490 }],
      tax_rate: 0,
      valid_until: opts.validUntil === undefined ? '2099-12-31' : opts.validUntil,
      auto_create_project: opts.autoProject ?? true,
      project_template: { sections: opts.sections ?? [PAGAMENTO, TEMPISTICHE] },
    },
  });
  assert.equal(res.status, 201, res.text);
  const q = res.json.quote as { id: string; signature_token: string };
  if (opts.status && opts.status !== 'draft') {
    await sql`UPDATE quotes SET status = ${opts.status}, sent_at = now() WHERE id = ${q.id}`;
  }
  return { ...q, customer };
}

async function armOtp(quoteId: string): Promise<void> {
  await sql`UPDATE quotes SET otp_hash = ${hashOtp(OTP)}, otp_expires_at = now() + interval '10 minutes', otp_attempts = 0 WHERE id = ${quoteId}`;
}

const SIGNATURE = `data:image/png;base64,${Buffer.from('firma di test').toString('base64')}`;

function sign(token: string, body: Record<string, unknown> = {}) {
  return api.post(`/api/quote-sign/${token}/sign`, { body: { otp: OTP, signature_image: SIGNATURE, signer_name: 'Mario Prova', ...body } });
}

async function waitForAudit(quoteId: string, actions: string[], timeoutMs = 30_000): Promise<Array<{ action: string; metadata: Record<string, unknown> }>> {
  const start = Date.now();
  for (;;) {
    const rows = await sql<Array<{ action: string; metadata: Record<string, unknown> }>>`
      SELECT action, metadata FROM signature_audit_log WHERE quote_id = ${quoteId} AND action = ANY(${actions}) ORDER BY created_at
    `;
    if (rows.length || Date.now() - start > timeoutMs) return rows;
    await new Promise((r) => setTimeout(r, 250));
  }
}

describe('importi e scadenze del piano', () => {
  test('sconto, bollo, importo fisso e arrotondamento sull\'ultima rata', () => {
    const stamp = { soglia_bollo: 77.47, importo_bollo: 2 };
    const anticipato = optionAmounts({ total: '1490' }, { discount_percent: 5, installments: [{ label: 'Unico', percent: 100 }] }, stamp);
    assert.equal(anticipato.base_cents, 141_550 + 200);
    const split = optionAmounts({ total: 1490 }, { installments: [{ label: 'a', percent: 30 }, { label: 'b', percent: 70 }] }, stamp);
    assert.deepEqual(split.installments.map((i) => i.amount_cents), [44_760, 104_440]);
    assert.equal(split.base_cents, 149_200);
    const thirds = optionAmounts({ total: 1000 }, { installments: [{ label: 'a', percent: 33.33 }, { label: 'b', percent: 33.33 }, { label: 'c', percent: 33.34 }] }, stamp);
    assert.equal(thirds.installments.reduce((s, i) => s + i.amount_cents, 0), thirds.base_cents, 'la somma delle rate è la base');
    const fixed = optionAmounts({ total: 1490 }, { amount_cents: 99_900, installments: [{ label: 'x', percent: 100 }] }, stamp);
    assert.equal(fixed.base_cents, 99_900);
    const small = optionAmounts({ total: 50 }, { installments: [{ label: 'x', percent: 100 }] }, stamp);
    assert.equal(small.bollo_cents, 0, 'sotto soglia niente bollo');
  });

  test('scadenze dalla firma (giorno di Roma)', () => {
    assert.equal(installmentDueDate({ due_rule: 'on_sign' }, '2026-03-30'), '2026-03-30');
    assert.equal(installmentDueDate({ due_rule: 'days_after_sign', due_days: 30 }, '2026-03-30'), '2026-04-29');
    assert.equal(installmentDueDate({ due_rule: 'date', due_date: '2026-06-01' }, '2026-03-30'), '2026-06-01');
    assert.equal(installmentDueDate({ due_rule: 'date', due_date: '2026-01-01' }, '2026-03-30'), '2026-03-30', 'mai prima della firma');
    assert.equal(installmentDueDate({ due_rule: 'milestone' }, '2026-03-30'), null);
  });

  test('piano dal template: momento → regola, percentuali sbagliate → modalità senza rate', () => {
    const plan = planFromTemplate(JSON.stringify({
      sections: [{ type: 'pagamento', data: { modalita: [
        { nome: 'Tre rate', rate: [{ percentuale: '40', momento: '' }, { percentuale: 30, momento: 'entro 30 giorni' }, { percentuale: 30, momento: '60 giorni dalla consegna' }] },
        { nome: 'Rotta', rate: [{ percentuale: 50 }] },
      ] } }],
    }));
    assert.deepEqual(plan[0].installments.map((i) => [i.due_rule, i.due_days ?? null, i.milestone ?? null]), [
      ['on_sign', null, null], ['days_after_sign', 30, null], ['milestone', null, '60 giorni dalla consegna'],
    ]);
    assert.deepEqual(plan[1].installments, []);
    assert.deepEqual(planFromTemplate({ custom_html: true }), []);
  });

  test('piano strutturato → template → piano: le regole non si perdono', () => {
    const plan: PaymentOptionInput[] = [{
      label: 'Due rate',
      installments: [
        { label: 'Acconto', percent: 40, due_rule: 'date', due_date: '2026-05-01' },
        { label: 'Saldo', percent: 60, due_rule: 'milestone', milestone: 'Messa online' },
      ],
    }];
    const template = writePlanIntoTemplate({ sections: [{ type: 'premessa', data: {} }] }, plan);
    const back = planFromTemplate(template);
    assert.deepEqual(back[0].installments.map((i) => [i.label, i.percent, i.due_rule, i.due_date ?? null, i.milestone ?? null]), [
      ['Acconto', 40, 'date', '2026-05-01', null],
      ['Saldo', 60, 'milestone', null, 'Messa online'],
    ]);
  });
});

describe('piano dei pagamenti nell\'admin', () => {
  test('creato dalla sezione pagamento, stabile se non cambia, rifatto se cambia', async () => {
    const q = await createQuote();
    const first = await api.get(`/api/quotes-v2/${q.id}/payment-plan`, { auth: 'admin' });
    assert.equal(first.status, 200, first.text);
    assert.deepEqual(first.json.payment_plan.map((o: { label: string }) => o.label), ['Anticipato', '30/70']);
    assert.equal(first.json.payment_plan[1].installments[1].due_rule, 'milestone');
    assert.equal(first.json.payment_plan[1].total_cents, 149_200);

    const same = await api.put(`/api/quotes-v2/${q.id}`, { auth: 'admin', body: { project_template: { sections: [PAGAMENTO, TEMPISTICHE] } } });
    assert.equal(same.status, 200, same.text);
    const again = await api.get(`/api/quotes-v2/${q.id}/payment-plan`, { auth: 'admin' });
    assert.deepEqual(again.json.payment_plan.map((o: { id: string }) => o.id), first.json.payment_plan.map((o: { id: string }) => o.id), 'id stabili');

    const changed = { ...PAGAMENTO, data: { modalita: [{ nome: 'Unica', importo: 1000 }] } };
    await api.put(`/api/quotes-v2/${q.id}`, { auth: 'admin', body: { project_template: { sections: [changed] } } });
    const after = await api.get(`/api/quotes-v2/${q.id}/payment-plan`, { auth: 'admin' });
    assert.deepEqual(after.json.payment_plan.map((o: { label: string; total_cents: number }) => [o.label, o.total_cents]), [['Unica', 100_000]]);
  });

  test('PUT strutturato: valida le percentuali e riscrive la sezione del documento', async () => {
    const q = await createQuote();
    const bad = await api.put(`/api/quotes-v2/${q.id}/payment-plan`, {
      auth: 'admin', body: [{ label: 'X', installments: [{ label: 'a', percent: 50, due_rule: 'on_sign' }] }],
    });
    assert.equal(bad.status, 400);
    assert.match(bad.json.error, /100%/);
    const both = await api.put(`/api/quotes-v2/${q.id}/payment-plan`, {
      auth: 'admin', body: [{ label: 'X', discount_percent: 5, amount_cents: 1000, installments: [{ label: 'a', percent: 100, due_rule: 'on_sign' }] }],
    });
    assert.equal(both.status, 400);

    const ok = await api.put(`/api/quotes-v2/${q.id}/payment-plan`, {
      auth: 'admin',
      body: [{ label: '50/50', method: 'bonifico', installments: [
        { label: 'Acconto', percent: 50, due_rule: 'on_sign' },
        { label: 'Saldo a 30 giorni', percent: 50, due_rule: 'days_after_sign', due_days: 30 },
      ] }],
    });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(ok.json.payment_plan[0].installments.map((i: { amount_cents: number }) => i.amount_cents), [74_600, 74_600]);
    const [row] = await sql<Array<{ project_template: { sections: Array<{ type: string; data: { modalita: unknown[] } }> } }>>`SELECT project_template FROM quotes WHERE id = ${q.id}`;
    const pag = row.project_template.sections.find((s) => s.type === 'pagamento');
    assert.deepEqual(pag?.data.modalita, [{
      nome: '50/50', metodo: 'bonifico',
      rate: [
        { percentuale: 50, momento: 'Acconto', scadenza: 'on_sign' },
        { percentuale: 50, momento: 'Saldo a 30 giorni', scadenza: 'days_after_sign', giorni: 30 },
      ],
    }]);
    assert.ok(row.project_template.sections.some((s) => s.type === 'tempistiche'), 'le altre sezioni restano');
  });
});

describe('import HTML su misura', () => {
  test('le modalità importate conservano rate e regole', async () => {
    const customer = await crm.customer({ phone: null });
    const html = `<!doctype html><html><head><title>${crm.name('su misura')}</title></head><body>${'<p>Documento su misura di prova.</p>'.repeat(10)}</body></html>`;
    const res = await api.post('/api/quotes-v2/import-html', {
      auth: 'admin',
      body: {
        html, title: crm.name('su-misura'), totale: 2748, customer_id: customer.id,
        pagamento: [
          { nome: 'Saldo anticipato unico', importo: 2500 },
          { nome: '3 rate', importo: 2748, metodo: 'bonifico', rate: [
            { percentuale: 34, momento: 'Alla firma', scadenza: 'on_sign' },
            { percentuale: 33, momento: 'Dopo 30 giorni', scadenza: 'days_after_sign', giorni: 30 },
            { percentuale: 33, momento: 'Dopo 60 giorni', scadenza: 'days_after_sign', giorni: 60 },
          ] },
        ],
      },
    });
    assert.equal(res.status, 201, res.text);
    const plan = await api.get(`/api/quotes-v2/${res.json.quote_id}/payment-plan`, { auth: 'admin' });
    assert.deepEqual(plan.json.payment_plan.map((o: { label: string; total_cents: number; method: string | null }) => [o.label, o.total_cents, o.method]), [
      ['Saldo anticipato unico', 250_000, null], ['3 rate', 274_800, 'bonifico'],
    ]);
    assert.deepEqual(plan.json.payment_plan[1].installments.map((i: { due_rule: string; due_days: number | null }) => [i.due_rule, i.due_days]), [
      ['on_sign', null], ['days_after_sign', 30], ['days_after_sign', 60],
    ]);
  });
});

describe('firma', () => {
  test('bozza: niente OTP né firma', async () => {
    const q = await createQuote();
    await armOtp(q.id);
    assert.equal((await api.post(`/api/quote-sign/${q.signature_token}/otp`, { body: {} })).status, 410);
    assert.equal((await sign(q.signature_token)).status, 410);
  });

  test('modalità obbligatoria con più scelte; firma → progetto, rate, crediti, trattativa vinta', async () => {
    const [lead] = await sql<Array<{ id: string }>>`
      INSERT INTO leads (name, email, status, source) VALUES (${crm.name('lead')}, ${crm.email('lead')}, 'proposal', 'manual') RETURNING id
    `;
    const q = await createQuote({ status: 'sent', leadId: lead.id });
    await armOtp(q.id);

    const page = await api.get(`/api/quote-sign/${q.signature_token}`);
    assert.equal(page.status, 200, page.text);
    const options = page.json.payment_options as Array<{ id: string; label: string; total_cents: number; installments: Array<{ amount_cents: number }> }>;
    assert.deepEqual(options.map((o) => [o.label, o.total_cents]), [['Anticipato', 141_750], ['30/70', 149_200]]);
    assert.equal(page.json.quote.is_expired, false);

    const missing = await sign(q.signature_token);
    assert.equal(missing.status, 400);
    assert.match(missing.json.error, /modalità/i);
    const invalid = await sign(q.signature_token, { payment_option_id: '00000000-0000-4000-8000-000000000000' });
    assert.equal(invalid.status, 400);

    const chosen = options[1];
    const res = await sign(q.signature_token, { payment_option_id: chosen.id });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.payment_option_id, chosen.id);
    assert.equal(res.json.total_cents, 149_200);
    assert.deepEqual(
      res.json.installments.map((i: Record<string, unknown>) => [i.label, i.amount_cents, i.due_rule, i.milestone, Boolean(i.schedule_id)]),
      [['Alla firma', 44_760, 'on_sign', null, true], ['Alla consegna', 104_440, 'milestone', 'Alla consegna', true]],
    );

    const [quote] = await sql<Array<Record<string, any>>>`SELECT * FROM quotes WHERE id = ${q.id}`;
    assert.equal(quote.status, 'signed');
    assert.equal(quote.chosen_payment_option_id, chosen.id);
    assert.match(quote.pdf_hash_sha256, /^[0-9a-f]{64}$/);
    assert.ok(quote.project_id, 'progetto creato');

    const [project] = await sql<Array<Record<string, any>>>`SELECT * FROM client_projects WHERE id = ${quote.project_id}`;
    // Firmato: il progetto parte (il cliente lo vede nel portale), prima fase attiva.
    assert.equal(project.status, 'active');
    assert.ok(project.start_date, 'data di inizio alla firma');
    assert.equal(project.customer_id, q.customer.id);
    assert.equal(Number(project.budget_amount), 1490);
    const phases = await sql<Array<{ name: string; status: string }>>`SELECT name, status FROM project_phases WHERE project_id = ${quote.project_id} ORDER BY position`;
    assert.deepEqual(phases.map((p) => [p.name, p.status]), [['Design', 'active'], ['Sviluppo', 'pending']]);

    const schedules = await sql<Array<Record<string, any>>>`
      SELECT ps.*, r.amount_cents, r.customer_id AS r_customer, r.quote_id AS r_quote, r.project_id AS r_project, r.due_on::text AS r_due
      FROM payment_schedules ps JOIN receivables r ON r.schedule_id = ps.id
      WHERE ps.quote_id = ${q.id} ORDER BY ps.sort_order
    `;
    assert.equal(schedules.length, 2);
    assert.deepEqual(schedules.map((s) => Number(s.amount_cents)), [44_760, 104_440]);
    assert.deepEqual(schedules.map((s) => s.schedule_type), ['deposit', 'milestone']);
    assert.ok(schedules.every((s) => s.r_customer === q.customer.id && s.r_quote === q.id && s.r_project === quote.project_id));
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
    assert.equal(schedules[0].r_due, today, 'acconto alla firma');
    assert.equal(schedules[1].r_due, null, 'saldo alla consegna: senza data');

    const [leadAfter] = await sql<Array<Record<string, any>>>`SELECT status, converted_customer_id, converted_project_id FROM leads WHERE id = ${lead.id}`;
    assert.deepEqual(leadAfter, { status: 'won', converted_customer_id: q.customer.id, converted_project_id: quote.project_id });

    await armOtp(q.id); // il trigger blocca solo contenuto e firma, non l'OTP
    const twice = await sign(q.signature_token, { payment_option_id: chosen.id });
    assert.equal(twice.status, 400);
    const [{ n }] = await sql<Array<{ n: number }>>`SELECT count(*)::int AS n FROM payment_schedules WHERE quote_id = ${q.id}`;
    assert.equal(n, 2, 'nessuna rata in più');
  });

  test('una sola modalità: implicita; firme parallele → una vince', async () => {
    const q = await createQuote({ status: 'viewed', sections: [{ ...PAGAMENTO, data: { modalita: [PAGAMENTO.data.modalita[0]] } }] });
    await armOtp(q.id);
    const results = await Promise.all([sign(q.signature_token), sign(q.signature_token), sign(q.signature_token)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 400, 400]);
    const projects = await sql`SELECT id FROM client_projects WHERE customer_id = ${q.customer.id}`;
    assert.equal(projects.length, 1);
    const [{ n }] = await sql<Array<{ n: number }>>`SELECT count(*)::int AS n FROM payment_schedules WHERE quote_id = ${q.id}`;
    assert.equal(n, 1);
  });

  test('dopo la firma contenuto, firma e piano non cambiano', async () => {
    const q = await createQuote({ status: 'sent' });
    await armOtp(q.id);
    const page = await api.get(`/api/quote-sign/${q.signature_token}`);
    assert.equal((await sign(q.signature_token, { payment_option_id: page.json.payment_options[0].id })).status, 200);

    await assert.rejects(sql`UPDATE quotes SET total = 1 WHERE id = ${q.id}`, /non modificabili/);
    await assert.rejects(sql`UPDATE quotes SET status = 'sent' WHERE id = ${q.id}`, /non torna indietro/);
    await assert.rejects(sql`DELETE FROM quote_installments WHERE option_id IN (SELECT id FROM quote_payment_options WHERE quote_id = ${q.id})`, /non è modificabile/);
    await sql`UPDATE quotes SET internal_notes = 'si può' WHERE id = ${q.id}`;
    assert.equal((await api.put(`/api/quotes-v2/${q.id}`, { auth: 'admin', body: { title: 'altro' } })).status, 409);
    assert.equal((await api.put(`/api/quotes-v2/${q.id}/payment-plan`, {
      auth: 'admin', body: [{ label: 'X', installments: [{ label: 'a', percent: 100, due_rule: 'on_sign' }] }],
    })).status, 409);
  });

  test('copia firmata: PDF hashato, email al firmatario con allegato, rigenera e reinvia', { skip: NO_CHROME, timeout: 120_000 }, async () => {
    const q = await createQuote({ status: 'sent' });
    await armOtp(q.id);
    await withSettings({ 'business.profile': { ...TEST_BUSINESS_PROFILE, trade_name: 'Studio di prova' }, 'billing.bank_accounts': TEST_BANK_ACCOUNTS }, async () => {
      smtp.messages.length = 0;
      const page = await api.get(`/api/quote-sign/${q.signature_token}`);
      const res = await sign(q.signature_token, { payment_option_id: page.json.payment_options[1].id });
      assert.equal(res.status, 200, res.text);

      const delivered = await waitForAudit(q.id, ['signed_copy_sent', 'signed_copy_failed'], 60_000);
      assert.equal(delivered[0]?.action, 'signed_copy_sent', JSON.stringify(delivered));

      const [row] = await sql<Array<{ signed_pdf_path: string; signed_pdf_sha256: string; pdf_path: string | null }>>`
        SELECT signed_pdf_path, signed_pdf_sha256, pdf_path FROM quotes WHERE id = ${q.id}
      `;
      const file = await readPrivateFile('quotes', quotePdfName(row.signed_pdf_path)!);
      assert.equal(createHash('sha256').update(file).digest('hex'), row.signed_pdf_sha256, 'hash del file salvato');
      assert.equal(delivered[0].metadata.sha256, row.signed_pdf_sha256);

      // Solo le email al firmatario (le altre sono notifiche admin o copie di altre firme).
      const parsed = await Promise.all(smtp.messages.map((m) => simpleParser(m.raw)));
      const toSigner = parsed.filter((m) => JSON.stringify(m.to ?? '').includes(q.customer.email!));
      assert.equal(toSigner.length, 1);
      const mail = toSigner[0];
      assert.equal(mail.attachments.length, 1);
      assert.equal(createHash('sha256').update(mail.attachments[0].content).digest('hex'), row.signed_pdf_sha256, 'allegato = file hashato');
      assert.match(mail.text ?? '', /30\/70/);
      // IBAN del conto predefinito (snapshot della firma), stampato a gruppi di 4.
      assert.match(mail.text ?? '', /IT60 X054 2811 1010 0000 0123 456/);

      // Il PDF firmato non si rigenera da "Genera PDF": resta quello consegnato.
      const regen = await api.post(`/api/quotes-v2/${q.id}/generate-pdf`, { auth: 'admin' });
      assert.equal(regen.json.pdf_hash, row.signed_pdf_sha256);

      const detail = await api.get(`/api/quotes-v2/${q.id}`, { auth: 'admin' });
      assert.equal(detail.json.signed_copy.sha256, row.signed_pdf_sha256);
      assert.ok(detail.json.signed_copy.pdf_url);
      assert.ok(detail.json.signed_copy.last_sent_at);

      const again = await api.post(`/api/quotes-v2/${q.id}/signed-copy`, { auth: 'admin', body: { regenerate: true } });
      assert.equal(again.status, 200, again.text);
      const generated = await sql`SELECT 1 FROM signature_audit_log WHERE quote_id = ${q.id} AND action = 'signed_pdf_generated'`;
      assert.equal(generated.length, 2, 'ogni copia lascia il suo hash nel registro');
      const sent = await sql`SELECT 1 FROM signature_audit_log WHERE quote_id = ${q.id} AND action = 'signed_copy_sent'`;
      assert.equal(sent.length, 2);
    });
  });
});

describe('scaduti, riattivazione, annullamento', () => {
  test('validità passata: niente OTP, firma né invio; riattivazione con data futura', async () => {
    const q = await createQuote({ status: 'sent', validUntil: '2020-01-01' });
    await armOtp(q.id);
    const page = await api.get(`/api/quote-sign/${q.signature_token}`);
    assert.equal(page.json.quote.is_expired, true);
    const list = await api.get('/api/quotes-v2', { auth: 'admin' });
    assert.equal(list.json.quotes.find((r: { id: string }) => r.id === q.id)?.is_expired, true, 'anche l\'elenco lo sa');
    assert.equal((await api.post(`/api/quote-sign/${q.signature_token}/otp`, { body: {} })).status, 410);
    assert.equal((await sign(q.signature_token, { payment_option_id: page.json.payment_options[0].id })).status, 410);
    const send = await api.post(`/api/quotes-v2/${q.id}/send`, { auth: 'admin', body: { channels: ['email'] } });
    assert.equal(send.status, 409, 'rifiuto, non errore del server');
    assert.match(send.json.error, /scaduto/);
    const scheduled = await api.post(`/api/quotes-v2/${q.id}/schedule-send`, {
      auth: 'admin', body: { send_at: new Date(Date.now() + 3_600_000).toISOString(), channels: ['email'] },
    });
    assert.equal(scheduled.status, 409);

    assert.equal((await api.post(`/api/quotes-v2/${q.id}/reactivate`, { auth: 'admin', body: { valid_until: '2021-01-01' } })).status, 400);
    const re = await api.post(`/api/quotes-v2/${q.id}/reactivate`, { auth: 'admin', body: { valid_until: '2099-01-31' } });
    assert.equal(re.status, 200, re.text);
    assert.equal(re.json.quote.status, 'viewed', 'la pagina di firma era stata aperta');
    assert.equal(re.json.quote.valid_until.slice(0, 10), '2099-01-31');
    const [audit] = await sql`SELECT metadata FROM signature_audit_log WHERE quote_id = ${q.id} AND action = 'reactivated'`;
    assert.equal(audit.metadata.valid_until, '2099-01-31');

    await armOtp(q.id);
    assert.equal((await sign(q.signature_token, { payment_option_id: page.json.payment_options[0].id })).status, 200);
  });

  test('scaduto dal job: torna allo stato di prima; non scaduto → 409', async () => {
    const q = await createQuote({ status: 'sent', validUntil: '2020-01-01' });
    await sql`UPDATE quotes SET viewed_at = now(), status = 'viewed' WHERE id = ${q.id}`;
    await runQuoteExpiry();
    const [{ status }] = await sql<Array<{ status: string }>>`SELECT status FROM quotes WHERE id = ${q.id}`;
    assert.equal(status, 'expired');
    const re = await api.post(`/api/quotes-v2/${q.id}/reactivate`, { auth: 'admin', body: { valid_until: '2099-02-28' } });
    assert.equal(re.json.quote.status, 'viewed');
    assert.equal((await api.post(`/api/quotes-v2/${q.id}/reactivate`, { auth: 'admin', body: { valid_until: '2099-03-31' } })).status, 409);
  });

  test('annullato: link morto, niente invio; un firmato non si annulla', async () => {
    const q = await createQuote({ status: 'sent' });
    const res = await api.post(`/api/quotes-v2/${q.id}/cancel`, { auth: 'admin', body: { reason: 'cliente ha rinunciato' } });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.quote.status, 'cancelled');
    await armOtp(q.id);
    assert.equal((await sign(q.signature_token)).status, 410);
    assert.equal((await api.post(`/api/quotes-v2/${q.id}/send`, { auth: 'admin', body: { channels: ['email'] } })).status, 409);
    await sql`UPDATE quotes SET valid_until = '2020-01-01' WHERE id = ${q.id}`;
    const reactivated = await api.post(`/api/quotes-v2/${q.id}/reactivate`, { auth: 'admin', body: { valid_until: '2099-01-31' } });
    assert.equal(reactivated.status, 409, 'un annullato non si riattiva');

    const signed = await createQuote({ status: 'sent', sections: [{ ...PAGAMENTO, data: { modalita: [PAGAMENTO.data.modalita[0]] } }] });
    await armOtp(signed.id);
    assert.equal((await sign(signed.signature_token)).status, 200);
    assert.equal((await api.post(`/api/quotes-v2/${signed.id}/cancel`, { auth: 'admin', body: {} })).status, 409);
  });

  test('piano con una modalità senza rate valide: invio bloccato', async () => {
    const broken = { ...PAGAMENTO, data: { modalita: [{ nome: 'Rotta', rate: [{ percentuale: 40, momento: 'Alla firma' }] }] } };
    const q = await createQuote({ sections: [broken] });
    const send = await api.post(`/api/quotes-v2/${q.id}/send`, { auth: 'admin', body: { channels: ['email'] } });
    assert.equal(send.status, 409);
    assert.match(send.json.error, /Piano dei pagamenti/);
  });
});

describe('progetto dal preventivo, idempotente', () => {
  test('conversione manuale: un progetto, trattativa vinta, seconda chiamata 409', async () => {
    const [lead] = await sql<Array<{ id: string }>>`
      INSERT INTO leads (name, email, status, source) VALUES (${crm.name('lead2')}, ${crm.email('lead2')}, 'proposal', 'manual') RETURNING id
    `;
    const draft = await createQuote({ leadId: lead.id });
    assert.equal((await api.post(`/api/quotes-v2/${draft.id}/convert-to-project`, { auth: 'admin', body: {} })).status, 409, 'bozza non convertibile');

    await sql`UPDATE quotes SET status = 'sent' WHERE id = ${draft.id}`;
    const first = await api.post(`/api/quotes-v2/${draft.id}/convert-to-project`, { auth: 'admin', body: { name: crm.name('progetto') } });
    assert.equal(first.status, 201, first.text);
    // Non firmato: il progetto nasce in bozza (il sistema proporrà l'avvio alla firma).
    assert.equal(first.json.project.status, 'draft');
    const second = await api.post(`/api/quotes-v2/${draft.id}/convert-to-project`, { auth: 'admin', body: {} });
    assert.equal(second.status, 409);
    assert.equal(second.json.project_id, first.json.project.id);
    const [l] = await sql`SELECT status, converted_project_id FROM leads WHERE id = ${lead.id}`;
    assert.deepEqual({ ...l }, { status: 'won', converted_project_id: first.json.project.id });
  });

  test('chiamate parallele (firma, MCP, materiali) → un solo progetto', async () => {
    const q = await createQuote({ status: 'sent' });
    const results = await Promise.all([1, 2, 3, 4].map(() => ensureProjectForQuoteNow(q.id, { force: true })));
    assert.equal(new Set(results.map((r) => r?.id)).size, 1);
    assert.equal(results.filter((r) => r?.created).length, 1);
  });

  test('materiali completi: progetto solo per un firmato senza progetto e con checklist', async () => {
    const unsigned = await createQuote({ status: 'sent' });
    const res = await api.post(`/api/quotes-v2/${unsigned.id}/materials`, { auth: 'admin', body: { materials_checklist: [{ label: 'Logo', received: true }] } });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.quote.project_id, null, 'non firmato: nessun progetto');

    const signed = await createQuote({ status: 'sent', autoProject: true });
    await sql`UPDATE quotes SET status = 'signed', signed_at = now() WHERE id = ${signed.id}`;
    const empty = await api.post(`/api/quotes-v2/${signed.id}/materials`, { auth: 'admin', body: { materials_checklist: [] } });
    assert.equal(empty.json.quote.project_id, null, 'checklist vuota: nessun progetto');
    const done = await api.post(`/api/quotes-v2/${signed.id}/materials`, { auth: 'admin', body: { materials_checklist: [{ label: 'Testi', received: true }] } });
    assert.ok(done.json.quote.project_id);
  });

  test('convert-to-quote: items jsonb e niente doppioni', async () => {
    const [lead] = await sql<Array<{ id: string }>>`
      INSERT INTO leads (name, email, status, source) VALUES (${crm.name('lead3')}, ${crm.email('lead3')}, 'new', 'manual') RETURNING id
    `;
    const body = { title: crm.name('da-lead'), items: [{ description: 'Sito', quantity: 1, unit_price: 900, total: 900 }] };
    const a = await api.post(`/api/leads/${lead.id}/convert-to-quote`, { auth: 'admin', body });
    assert.equal(a.status, 201, a.text);
    const b = await api.post(`/api/leads/${lead.id}/convert-to-quote`, { auth: 'admin', body });
    assert.equal(b.status, 200);
    assert.equal(b.json.quote.id, a.json.quote.id);
    const [row] = await sql<Array<{ kind: string }>>`SELECT jsonb_typeof(items) AS kind FROM quotes WHERE id = ${a.json.quote.id}`;
    assert.equal(row.kind, 'array');
    const [l] = await sql`SELECT status FROM leads WHERE id = ${lead.id}`;
    assert.equal(l.status, 'proposal');
  });
});

describe('preventivi v1', () => {
  test('/api/quotes risponde 410', async () => {
    const res = await api.get('/api/quotes', { auth: 'admin' });
    assert.equal(res.status, 410);
    assert.equal((await api.post('/api/quotes/x/send', { auth: 'admin', body: {} })).status, 410);
  });

  test('vista di compatibilità quotes_v2: legge e scrive la tabella', async () => {
    const q = await createQuote();
    const [viaView] = await sql`UPDATE quotes_v2 SET internal_notes = 'via vista' WHERE id = ${q.id} RETURNING internal_notes`;
    assert.equal(viaView.internal_notes, 'via vista');
    await assert.rejects(sql`INSERT INTO quotes (title, status) VALUES (${crm.name('x')}, 'accepted')`, /quotes_status_check/);
  });
});

