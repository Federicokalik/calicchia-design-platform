/**
 * Dati dimostrativi per gli screenshot del README (e2e/readme/shots.ts).
 *
 * Tutto inventato (aziende, persone, email @example.com, IBAN di esempio) e
 * creato dai percorsi veri: API admin, firma del cliente con OTP, registro
 * degli incassi. Così gli screenshot mostrano quello che il codice produce
 * davvero (piano rate, progetto e crediti nati dalla firma, copia firmata).
 *
 * Gira su un database dedicato, mai su quello dei test né sulla produzione:
 *
 *   cd apps/api
 *   TEST_DATABASE_URL=postgresql://caldes:caldes@localhost:5432/caldes_readme_test \
 *   pnpm exec tsx --import ./test/helpers/preload.mjs ../admin/e2e/readme/seed.ts
 *
 * Stampa in JSON gli id che servono a shots.ts (salvati anche in
 * e2e/readme/.ids.json).
 */

import '../../../api/test/helpers/env';
import '../stack/origins';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dbUrl = process.env.TEST_DATABASE_URL ?? '';
if (!/\/caldes_readme_test(\?|$)/.test(dbUrl)) {
  console.error('Usa un database dedicato agli screenshot (…/caldes_readme_test): questo script lo riempie di dati dimostrativi.');
  process.exit(1);
}

const { runPendingMigrations } = await import('../../../api/src/lib/db-migrate');
await runPendingMigrations();
const { api, ensureTestAdmin } = await import('../../../api/test/helpers/http');
const { sql, jsonb } = await import('../../../api/src/db');
const { hashOtp } = await import('../../../api/src/lib/signing');
const { recordPayment } = await import('../../../api/src/lib/money/ledger');
const { startFakeSmtp } = await import('../../../api/test/helpers/mail-servers');

await ensureTestAdmin();

// Email (OTP e copia firmata) su un SMTP finto: nulla esce dalla macchina.
const smtp = await startFakeSmtp();
Object.assign(process.env, {
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: String(smtp.port),
  SMTP_SECURE: 'false',
  SMTP_USER: 'demo@example.com',
  SMTP_PASS: 'x',
  EMAIL_FROM: 'Calicchia Design <demo@example.com>',
});

function day(offset: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

async function ok<T = any>(res: { status: number; json: T; text: string }, what: string): Promise<T> {
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${res.text.slice(0, 300)}`);
  return res.json;
}

// ─── Pulizia (rilanciabile) ───────────────────────────────
await sql`ALTER TABLE e_invoices DISABLE TRIGGER e_invoices_immutable`.catch(() => undefined);
await sql.begin(async (tx: any) => {
  await tx`DELETE FROM e_invoices`.catch(() => undefined);
  await tx`DELETE FROM payment_allocations`;
  await tx`DELETE FROM payments`;
  await tx`DELETE FROM receivables`;
  await tx`DELETE FROM payment_schedules`;
  await tx`DELETE FROM signature_audit_log`;
  await tx`UPDATE leads SET converted_project_id = NULL, converted_customer_id = NULL`;
  await tx`UPDATE customers SET lead_id = NULL`;
  await tx`DELETE FROM quotes`;
  await tx`DELETE FROM project_phases`;
  await tx`DELETE FROM project_tasks`;
  await tx`DELETE FROM client_projects`;
  await tx`DELETE FROM leads`;
  await tx`DELETE FROM portal_identities`;
  await tx`DELETE FROM customer_people`;
  await tx`DELETE FROM customers`;
  await tx`DELETE FROM people WHERE email_norm LIKE '%@example.com'`;
  await tx`DELETE FROM notifications`.catch(() => undefined);
});
await sql`ALTER TABLE e_invoices ENABLE TRIGGER e_invoices_immutable`.catch(() => undefined);

// Profilo aziendale e conto di fantasia (unica fonte del fornitore, migrazione 187).
await sql`
  INSERT INTO site_settings (key, value) VALUES ('business.profile', ${jsonb({
    legal_form: 'individual',
    owner: { first_name: 'Mario', last_name: 'Rossi' },
    trade_name: 'Calicchia Design',
    vat_number: '12345678903',
    fiscal_code: 'RSSMRA80A01H501U',
    tax_regime: 'RF19',
    address: { street: 'Via Esempio 1', postal_code: '03023', city: 'Ceccano', province: 'FR', country: 'IT' },
    email: 'studio@example.com',
  })})
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
`;
await sql`
  INSERT INTO site_settings (key, value) VALUES ('billing.bank_accounts', ${jsonb({
    accounts: [{ id: 'demo', label: 'Conto principale', bank_name: 'Banca Esempio', iban: 'IT60X0542811101000000123456', is_default: true }],
  })})
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
`;
await sql`
  INSERT INTO site_settings (key, value) VALUES ('quote.settings', ${jsonb({ soglia_bollo: 77.47, importo_bollo: 2 })})
  ON CONFLICT (key) DO UPDATE SET value = site_settings.value || EXCLUDED.value
`;

// ─── Clienti e persone ───────────────────────────────
const CUSTOMERS = [
  { company_name: 'Forno Aurora srl', contact_name: 'Giulia Neri', email: 'giulia.neri@example.com', phone: '+39 333 100 2001' },
  { company_name: 'Studio Verdi Architetti', contact_name: 'Marco Verdi', email: 'marco.verdi@example.com', phone: '+39 333 100 2002' },
  { company_name: 'Palestra Nord asd', contact_name: 'Sara Galli', email: 'sara.galli@example.com', phone: '+39 333 100 2003' },
  { company_name: 'Enoteca Il Tralcio', contact_name: 'Luca Bassi', email: 'luca.bassi@example.com', phone: '+39 333 100 2004' },
];
const customers: Array<{ id: string; company_name: string }> = [];
for (const c of CUSTOMERS) {
  const body = await ok(await api.post('/api/customers', { auth: 'admin', body: { ...c, createOnStripe: false } }), `cliente ${c.company_name}`);
  customers.push(body.customer ?? body);
}
const [aurora, verdi, palestra, enoteca] = customers;
await ok(await api.post(`/api/customers/${aurora.id}/people`, {
  auth: 'admin',
  body: { full_name: 'Paolo Neri', email: 'amministrazione.aurora@example.com', roles: ['billing'] },
}), 'persona amministrazione');

// ─── Trattative ───────────────────────────────
const LEADS = [
  { name: 'Agriturismo Colle Alto', email: 'info.collealto@example.com', status: 'new', value: 3200 },
  { name: 'B&B Le Querce', email: 'lequerce@example.com', status: 'contacted', value: 1500 },
  { name: 'Officina Moretti', email: 'moretti.officina@example.com', status: 'negotiation', value: 2100 },
  { name: 'Forno Aurora — sito', email: 'giulia.neri@example.com', status: 'proposal', value: 2400 },
];
const leadIds: Record<string, string> = {};
for (const l of LEADS) {
  const [row] = await sql<Array<{ id: string }>>`
    INSERT INTO leads (name, email, status, source, estimated_value)
    VALUES (${l.name}, ${l.email}, ${l.status}, 'website', ${l.value}) RETURNING id
  `;
  leadIds[l.name] = row.id;
}

// ─── Preventivi ───────────────────────────────
const offerta = (nome: string, prezzo: number, include: string[]) => ({
  id: 'off', type: 'offerte',
  data: { offerte: [{ id: 'o1', nome, descrizione: '', prezzo, consigliata: true, include, esclude: [] }] },
});
const tempistiche = {
  id: 'temp', type: 'tempistiche',
  data: { prima_bozza: '2 settimane', fasi: [
    { label: 'Analisi e contenuti', start_pct: 0, width_pct: 25 },
    { label: 'Design', start_pct: 25, width_pct: 30 },
    { label: 'Sviluppo', start_pct: 55, width_pct: 35 },
    { label: 'Messa online', start_pct: 90, width_pct: 10 },
  ] },
};
const pagamento = {
  id: 'pag', type: 'pagamento',
  data: { modalita: [
    { nome: 'Anticipato', sconto_percentuale: 5, metodo: 'bonifico' },
    { nome: '30/70', metodo: 'bonifico', rate: [
      { percentuale: 30, momento: 'Alla firma', scadenza: 'on_sign' },
      { percentuale: 70, momento: 'Alla messa online', scadenza: 'milestone', fase: 'Messa online' },
    ] },
    { nome: 'Tre rate', metodo: 'bonifico', rate: [
      { percentuale: 34, momento: 'Alla firma', scadenza: 'on_sign' },
      { percentuale: 33, momento: 'A 30 giorni', scadenza: 'days_after_sign', giorni: 30 },
      { percentuale: 33, momento: 'A 60 giorni', scadenza: 'days_after_sign', giorni: 60 },
    ] },
  ] },
};

async function quote(opts: { customerId: string; leadId?: string; title: string; total: number; validUntil: string; sections: unknown[] }) {
  const body = await ok(await api.post('/api/quotes-v2', {
    auth: 'admin',
    body: {
      customer_id: opts.customerId,
      lead_id: opts.leadId ?? null,
      title: opts.title,
      description: 'Preventivo e Contratto di Incarico',
      items: [{ description: opts.title, quantity: 1, unit_price: opts.total, total: opts.total }],
      tax_rate: 0,
      valid_until: opts.validUntil,
      project_template: { sections: opts.sections },
    },
  }), `preventivo ${opts.title}`);
  return body.quote as { id: string; signature_token: string };
}

const signed = await quote({
  customerId: aurora.id, leadId: leadIds['Forno Aurora — sito'], title: 'Sito vetrina con prenotazioni',
  total: 2400, validUntil: day(30), sections: [offerta('Sito vetrina con prenotazioni', 2400, ['Design su misura', 'Prenotazioni online', 'SEO di base']), tempistiche, pagamento],
});
const viewed = await quote({
  customerId: verdi.id, title: 'Restyling e SEO locale', total: 1800, validUntil: day(20),
  sections: [offerta('Restyling e SEO locale', 1800, ['Nuovo design', 'Schede Google Business', 'Pagine per zona']), tempistiche, pagamento],
});
const expired = await quote({
  customerId: palestra.id, title: 'Landing page iscrizioni', total: 900, validUntil: day(-5),
  sections: [offerta('Landing page iscrizioni', 900, ['Landing page', 'Modulo iscrizioni']), pagamento],
});
const draft = await quote({
  customerId: enoteca.id, title: 'E-commerce vini', total: 4800, validUntil: day(45),
  sections: [offerta('E-commerce vini', 4800, ['Catalogo', 'Pagamenti online', 'Spedizioni']), tempistiche, pagamento],
});

await sql`UPDATE quotes SET status = 'sent', sent_at = now() - interval '3 days', sent_via = ARRAY['email'] WHERE id IN (${signed.id}, ${viewed.id})`;
await sql`UPDATE quotes SET status = 'viewed', viewed_at = now() - interval '1 day' WHERE id = ${viewed.id}`;
await sql`UPDATE quotes SET status = 'expired', sent_at = now() - interval '40 days', viewed_at = now() - interval '38 days' WHERE id = ${expired.id}`;

// Firma vera dalla pagina pubblica: OTP, modalità "30/70".
const OTP = '482913';
await sql`UPDATE quotes SET otp_hash = ${hashOtp(OTP)}, otp_expires_at = now() + interval '10 minutes', otp_attempts = 0 WHERE id = ${signed.id}`;
const page = await ok(await api.get(`/api/quote-sign/${signed.signature_token}`), 'pagina di firma');
const option = (page.payment_options as Array<{ id: string; label: string }>).find((o) => o.label === '30/70')!;
const signature = `data:image/png;base64,${Buffer.from('<firma dimostrativa>').toString('base64')}`;
const signRes = await ok(await api.post(`/api/quote-sign/${signed.signature_token}/sign`, {
  body: { otp: OTP, signature_image: signature, signer_name: 'Giulia Neri', vessatorie_approved: true, payment_option_id: option.id },
}), 'firma');

// La copia firmata parte dopo il commit: aspetta che sia consegnata.
for (let i = 0; i < 120; i++) {
  const [row] = await sql`SELECT 1 FROM signature_audit_log WHERE quote_id = ${signed.id} AND action IN ('signed_copy_sent', 'signed_copy_failed')`;
  if (row) break;
  await new Promise((r) => setTimeout(r, 500));
}

// ─── Incassi ───────────────────────────────
const [deposit] = await sql<Array<{ id: string; amount_cents: number }>>`
  SELECT r.id, r.amount_cents FROM receivables r JOIN payment_schedules ps ON ps.id = r.schedule_id
  WHERE ps.quote_id = ${signed.id} ORDER BY ps.sort_order LIMIT 1
`;
await recordPayment({
  amountCents: Number(deposit.amount_cents), receivedOn: day(0), method: 'bank_transfer', source: 'manual',
  customerId: aurora.id, payerName: 'Forno Aurora srl', description: 'Acconto 30% — Sito vetrina con prenotazioni',
  allocations: [{ receivableId: deposit.id }],
});
await recordPayment({
  amountCents: 149_00, receivedOn: day(-12), method: 'stripe', source: 'manual',
  customerId: verdi.id, payerName: 'Studio Verdi Architetti', description: 'Rinnovo hosting annuale',
});
await recordPayment({
  amountCents: 450_00, receivedOn: day(-26), method: 'bank_transfer', source: 'manual',
  customerId: enoteca.id, payerName: 'Enoteca Il Tralcio', description: 'Consulenza e-commerce',
});

const ids = {
  customer: aurora.id,
  signedQuote: signed.id,
  viewedQuote: viewed.id,
  viewedToken: viewed.signature_token,
  expiredQuote: expired.id,
  draftQuote: draft.id,
  projectId: (await sql`SELECT project_id FROM quotes WHERE id = ${signed.id}`)[0]?.project_id ?? null,
  signedInstallments: signRes.installments?.length ?? 0,
};
writeFileSync(fileURLToPath(new URL('./.ids.json', import.meta.url)), JSON.stringify(ids, null, 2));
console.log(JSON.stringify(ids, null, 2));

await smtp.close();
await sql.end();
process.exit(0);
