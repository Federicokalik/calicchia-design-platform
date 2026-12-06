/**
 * Fase 8 — marketing e consenso (migrazione 186).
 *
 * - Regola stretta: inviabili solo il double opt-in con prova (data, IP e user
 *   agent della conferma) e i clienti che hanno comprato (incasso o preventivo
 *   firmato). Lead, importati senza prova e confermati senza prova restano
 *   nell'audience ma non ricevono campagne; l'Audience dice perché.
 * - Una sola disiscrizione: link delle campagne, newsletter (token vecchi),
 *   sequenze dei lead, link palette già spediti, preferenze pubbliche e del
 *   portale, admin portano allo stesso stato (contatto revocato, soppressione,
 *   preferenze, sequenze chiuse).
 * - Sequenze dei lead: rispettano soppressione e consenso, hanno il link.
 * - GDPR: export e cancellazione dei contatti marketing anche per persona e
 *   telefono.
 *
 * Nessuna email parte davvero: helpers/env.ts toglie SMTP e Resend, sendEmail
 * risponde { success: false } e le righe delle sequenze restano in coda.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import bcrypt from 'bcrypt';
import type { BrandPalette } from '@calicchia/shared/palette';
import { onBeforeDatabaseClose, onDatabaseReady, sql, useTestDatabase } from '../helpers/db';
import { useCrmFixtures } from '../helpers/crm';
import { api } from '../helpers/http';
import { emailBlockReason, isEmailEligible, refreshConsentBasis } from '../../src/lib/marketing/eligibility';
import { leadSequenceUnsubscribeUrl, signLeadSequenceUnsubscribe } from '../../src/lib/marketing/consent';
import { runLeadAuditSequence } from '../../src/jobs/lead-audit-sequence';
import { runLeadPaletteSequence, signPaletteUnsubscribe } from '../../src/jobs/lead-palette-sequence';
import { runMarketingSend } from '../../src/cron/marketing-send';
import { renderAuditEmail1 } from '../../src/templates/audit-email-1';
import { renderAuditEmail2 } from '../../src/templates/audit-email-2';
import { renderAuditEmail3 } from '../../src/templates/audit-email-3';

useTestDatabase();
const crm = useCrmFixtures('mkt-consent');

const DOMAIN = 'mkt-consent.caldes.test';
const RUN = randomUUID().slice(0, 8);
const NAME = `mkt-consent ${RUN}`;
const email = (tag: string) => `${tag}-${RUN}@${DOMAIN}`;
let phoneCounter = 0;
/** Telefono univoco per esecuzione (cellulare italiano fittizio). */
const phone = () => `+39 3${(Date.now() % 1e8).toString().padStart(8, '0').slice(0, 7)}${++phoneCounter}`;

const PALETTE: BrandPalette = {
  v: 1, sector: 'pizzerie', preset: 'morbido', colors: ['#C63D2B', '#EFE5D2', '#2B2B2B'], primary: 0, locale: 'it',
};

async function cleanup(): Promise<void> {
  const like = `%@${DOMAIN}`;
  await sql`DELETE FROM mkt_forms WHERE name LIKE 'mkt-consent %'`;
  await sql`DELETE FROM mkt_campaigns WHERE name LIKE 'mkt-consent %'`;
  await sql`DELETE FROM mkt_lists WHERE name LIKE 'mkt-consent %'`;
  await sql`DELETE FROM mkt_consent_migration_report WHERE email LIKE ${like}`;
  await sql`DELETE FROM mkt_contacts WHERE email LIKE ${like} OR first_name LIKE 'mkt-consent %'`;
  await sql`DELETE FROM mkt_suppression WHERE email_norm LIKE ${like}`;
  await sql`DELETE FROM communication_preferences WHERE email LIKE ${like}
              OR lead_id IN (SELECT id FROM leads WHERE email LIKE ${like} OR name LIKE 'mkt-consent %')`;
  await sql`DELETE FROM contacts WHERE email LIKE ${like}`;
  await sql`DELETE FROM quotes WHERE title LIKE 'mkt-consent %'`;
  await sql`DELETE FROM leads WHERE email LIKE ${like} OR name LIKE 'mkt-consent %'`;
}
onDatabaseReady(cleanup);
onBeforeDatabaseClose(cleanup);

// ─── Utilità ───────────────────────────────

async function insertContact(row: Record<string, unknown>): Promise<string> {
  const [ct] = await sql<Array<{ id: string }>>`INSERT INTO mkt_contacts ${sql(row)} RETURNING id`;
  return ct.id;
}

/** Contatto con la prova del double opt-in (inviabile). */
function withProof(row: Record<string, unknown>): Record<string, unknown> {
  return {
    email_consent: 'confirmed',
    consent_source: 'newsletter',
    optin_confirmed_at: new Date(),
    optin_confirmed_ip: '203.0.113.20',
    optin_user_agent: 'test',
    ...row,
  };
}

async function lead(tag: string, extra: Record<string, unknown> = {}): Promise<{ id: string; person_id: string; email: string }> {
  const [l] = await sql<Array<{ id: string; person_id: string; email: string }>>`
    INSERT INTO leads ${sql({ name: `${NAME} ${tag}`, email: email(tag), source: 'website_form', ...extra })}
    RETURNING id, person_id, email`;
  return l;
}

/** Messaggio del form (contacts) con una riga della sequenza in attesa. */
async function formMessage(opts: {
  email: string; leadId?: string | null; source: string; step: number; dueInPast?: boolean; brandPalette?: BrandPalette;
}): Promise<{ id: string; sequenceId: number }> {
  const [c] = await sql<Array<{ id: string }>>`
    INSERT INTO contacts ${sql({
      name: `${NAME} form`,
      email: opts.email,
      message: 'Vorrei un audit del sito https://esempio.test',
      lead_source: opts.source,
      lead_id: opts.leadId ?? null,
      ...(opts.brandPalette ? { brand_palette: sql.json(opts.brandPalette as never) } : {}),
    })} RETURNING id`;
  const type = opts.source.startsWith('audit-') ? 'audit-onboarding' : 'palette-onboarding';
  const [seq] = await sql<Array<{ id: number }>>`
    INSERT INTO email_sequences (contact_id, sequence_type, step, scheduled_at)
    VALUES (${c.id}, ${type}, ${opts.step}, ${opts.dueInPast === false ? sql`now() + interval '2 days'` : sql`now() - interval '1 minute'`})
    RETURNING id`;
  return { id: c.id, sequenceId: seq.id };
}

async function sequenceClosed(sequenceId: number): Promise<boolean> {
  const [row] = await sql<Array<{ closed: boolean }>>`SELECT sent_at IS NOT NULL AS closed FROM email_sequences WHERE id = ${sequenceId}`;
  return row.closed;
}

async function customerWithPurchase(tag: string, kind: 'payment' | 'quote' | 'none') {
  const customer = await crm.customer({ email: email(tag), contact_name: `${crm.prefix} ${tag}` });
  if (kind === 'payment') {
    await sql`INSERT INTO payments ${sql({ customer_id: customer.id, amount_cents: 50_000, received_on: '2026-11-30', method: 'bank_transfer', source: 'manual' })}`;
  } else if (kind === 'quote') {
    await sql`INSERT INTO quotes ${sql({ customer_id: customer.id, title: `${NAME} preventivo`, status: 'signed', signed_at: new Date() })}`;
  }
  return customer;
}

async function newsletterListId(): Promise<string> {
  const [l] = await sql<Array<{ id: string }>>`SELECT id FROM mkt_lists WHERE system_key = 'newsletter'`;
  return l.id;
}

// ─── Regola stretta ───────────────────────────────

describe('regola stretta sul consenso', () => {
  test('lead: nell’audience ma non inviabile (niente soft opt-in)', async () => {
    const l = await lead('lead');
    const id = await insertContact({ email: l.email, lead_id: l.id, consent_source: 'lead:website_form' });
    const [row] = await sql<Array<{ consent_basis: string; person_id: string }>>`SELECT consent_basis, person_id FROM mkt_contacts WHERE id = ${id}`;
    assert.equal(row.consent_basis, 'none');
    assert.equal(row.person_id, l.person_id, 'collegato alla persona del lead');
    assert.equal(await emailBlockReason(id), 'no_consent');
    assert.equal(await isEmailEligible(id), false);
  });

  test('cliente con un incasso o un preventivo firmato: soft opt-in; senza acquisti no', async () => {
    const paid = await customerWithPurchase('pagante', 'payment');
    const signed = await customerWithPurchase('firmato', 'quote');
    const none = await customerWithPurchase('nulla', 'none');
    const idPaid = await insertContact({ email: paid.email, customer_id: paid.id, consent_source: 'customer' });
    const idSigned = await insertContact({ email: signed.email, customer_id: signed.id, consent_source: 'customer' });
    const idNone = await insertContact({ email: none.email, customer_id: none.id, consent_source: 'customer' });

    const rows = await sql<Array<{ id: string; consent_basis: string }>>`
      SELECT id, consent_basis FROM mkt_contacts WHERE id = ANY(${[idPaid, idSigned, idNone]}::uuid[])`;
    const basis = Object.fromEntries(rows.map((r) => [r.id, r.consent_basis]));
    assert.equal(basis[idPaid], 'customer_soft_optin');
    assert.equal(basis[idSigned], 'customer_soft_optin');
    assert.equal(basis[idNone], 'none');
    assert.equal(await isEmailEligible(idPaid), true);
    assert.equal(await isEmailEligible(idSigned), true);
    assert.equal(await emailBlockReason(idNone), 'no_consent');

    // Un incasso arrivato dopo: l'idoneità lo vede subito, la base salvata al ricalcolo.
    await sql`INSERT INTO payments ${sql({ customer_id: none.id, amount_cents: 10_000, received_on: '2026-12-01', method: 'cash', source: 'manual' })}`;
    assert.equal(await isEmailEligible(idNone), true);
    const listed = await api.get('/api/email-marketing/contacts', { auth: 'admin', query: { q: none.email ?? '' } });
    assert.equal(listed.status, 200, listed.text);
    assert.equal(listed.json.contacts[0].consent_basis, 'customer_soft_optin', 'l’Audience mostra la base di adesso');
    await refreshConsentBasis();
    const [after] = await sql<Array<{ consent_basis: string }>>`SELECT consent_basis FROM mkt_contacts WHERE id = ${idNone}`;
    assert.equal(after.consent_basis, 'customer_soft_optin');

    // Incasso annullato: la base decade.
    await sql`UPDATE payments SET voided_at = now(), void_reason = 'test' WHERE customer_id = ${none.id}`;
    assert.equal(await emailBlockReason(idNone), 'no_consent');
  });

  test('double opt-in da form: la conferma salva data, IP e user agent; il link vale una volta', async () => {
    const created = await api.post('/api/email-marketing/forms', { auth: 'admin', body: { name: `${NAME} form` } });
    assert.equal(created.status, 201, created.text);
    assert.equal('double_optin' in created.json.form, false, 'niente single opt-in');
    const slug = created.json.form.slug as string;

    const addr = email('form');
    const sub = await api.post(`/api/mkt-forms/${slug}/submit`, { body: { data: { email: addr, first_name: 'Anna' } } });
    assert.equal(sub.status, 200, sub.text);
    const [before] = await sql<Array<{ id: string; double_optin_token: string; email_consent: string }>>`
      SELECT id, double_optin_token, email_consent FROM mkt_contacts WHERE email_norm = ${addr}`;
    assert.equal(before.email_consent, 'unconfirmed');
    assert.equal(await emailBlockReason(before.id), 'awaiting_confirmation');

    const ip = '198.51.100.77';
    const confirm = await api.get('/api/mkt-forms/confirm', {
      query: { token: before.double_optin_token }, ip, headers: { 'user-agent': 'Browser di prova 1.0' },
    });
    assert.equal(confirm.status, 200, confirm.text);
    const [after] = await sql<Array<{ email_consent: string; consent_basis: string; optin_confirmed_ip: string; optin_user_agent: string; optin_confirmed_at: Date }>>`
      SELECT email_consent, consent_basis, optin_confirmed_ip, optin_user_agent, optin_confirmed_at FROM mkt_contacts WHERE id = ${before.id}`;
    assert.equal(after.email_consent, 'confirmed');
    assert.equal(after.consent_basis, 'double_optin');
    assert.equal(after.optin_confirmed_ip, ip);
    assert.equal(after.optin_user_agent, 'Browser di prova 1.0');
    assert.ok(after.optin_confirmed_at);
    assert.equal(await isEmailEligible(before.id), true);

    const again = await api.get('/api/mkt-forms/confirm', { query: { token: before.double_optin_token } });
    assert.equal(again.status, 404, 'token cambiato dopo la conferma');
  });

  test('import CSV: senza prova non inviabile, con data e IP della conferma sì; mai nella Newsletter', async () => {
    const plain = email('importato');
    const proven = email('importato-prova');
    const res = await api.post('/api/email-marketing/import/commit', {
      auth: 'admin',
      body: {
        rows: [
          { email: plain, nome: 'Senza prova' },
          { email: proven, nome: 'Con prova', 'data conferma': '2026-01-10T10:00:00Z', 'ip conferma': '198.51.100.4', 'user agent conferma': 'UA' },
        ],
        new_list_name: `${NAME} import`,
      },
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.imported, 2);
    assert.equal(res.json.with_optin_proof, 1);

    const rows = await sql<Array<{ email_norm: string; id: string; consent_basis: string; email_consent: string }>>`
      SELECT email_norm, id, consent_basis, email_consent FROM mkt_contacts WHERE email_norm = ANY(${[plain, proven]})`;
    const byEmail = Object.fromEntries(rows.map((r) => [r.email_norm, r]));
    assert.equal(byEmail[plain].consent_basis, 'none');
    assert.equal(byEmail[plain].email_consent, 'unconfirmed');
    assert.equal(await emailBlockReason(byEmail[plain].id), 'no_consent');
    assert.equal(byEmail[proven].consent_basis, 'double_optin');
    assert.equal(await isEmailEligible(byEmail[proven].id), true);

    const intoNewsletter = await api.post('/api/email-marketing/import/commit', {
      auth: 'admin', body: { rows: [{ email: email('dentro') }], list_id: await newsletterListId() },
    });
    assert.equal(intoNewsletter.status, 409, intoNewsletter.text);
  });

  test('confermato senza prova (vecchio import): non inviabile, e il motivo lo dice', async () => {
    const id = await insertContact({ email: email('senza-prova'), email_consent: 'confirmed', consent_source: 'import' });
    assert.equal(await emailBlockReason(id), 'confirmed_without_proof');
  });

  test('campagna: anteprima e coda solo con gli inviabili; allo scarico salta chi nel frattempo si è disiscritto', async () => {
    const list = await api.post('/api/email-marketing/lists', { auth: 'admin', body: { name: `${NAME} lista` } });
    assert.equal(list.status, 201, list.text);
    const listId = list.json.list.id as string;
    const ok1 = await insertContact(withProof({ email: email('camp-ok1') }));
    const ok2 = await insertContact(withProof({ email: email('camp-ok2') }));
    const ko = await insertContact({ email: email('camp-ko'), consent_source: 'import' });
    const add = await api.post(`/api/email-marketing/lists/${listId}/members`, { auth: 'admin', body: { contact_ids: [ok1, ok2, ko] } });
    assert.equal(add.status, 200, add.text);

    const camp = await api.post('/api/email-marketing/campaigns', {
      auth: 'admin',
      body: { name: `${NAME} campagna`, subject: 'Novità', content_mode: 'html', content_html: '<p>Ciao</p>', audience_kind: 'list', list_id: listId },
    });
    assert.equal(camp.status, 201, camp.text);
    const campaignId = camp.json.campaign.id as string;

    const preview = await api.get(`/api/email-marketing/campaigns/${campaignId}/audience-preview`, { auth: 'admin' });
    assert.equal(preview.status, 200, preview.text);
    assert.deepEqual([preview.json.total, preview.json.eligible], [3, 2]);
    assert.deepEqual(preview.json.by_reason, [{ reason: 'no_consent', n: 1 }]);

    const send = await api.post(`/api/email-marketing/campaigns/${campaignId}/send`, { auth: 'admin', body: {} });
    assert.equal(send.status, 200, send.text);
    assert.equal(send.json.enqueued, 2);

    // Disiscrizione dall'admin dopo l'accodamento: lo scarico la salta.
    const unsub = await api.patch(`/api/email-marketing/contacts/${ok2}`, { auth: 'admin', body: { email_consent: 'unsubscribed' } });
    assert.equal(unsub.status, 200, unsub.text);
    await runMarketingSend();
    const msgs = await sql<Array<{ contact_id: string; status: string; skip_reason: string | null }>>`
      SELECT contact_id, status, skip_reason FROM mkt_messages WHERE campaign_id = ${campaignId}`;
    const byContact = Object.fromEntries(msgs.map((m) => [m.contact_id, m]));
    assert.equal(byContact[ok2].status, 'skipped');
    assert.equal(byContact[ok2].skip_reason, 'unsubscribed');
    assert.notEqual(byContact[ok1].status, 'skipped', 'l’inviabile prova l’invio (senza trasporto fallisce)');
    assert.equal(byContact[ko], undefined, 'mai accodato');
  });

  test('Audience: filtro lista Newsletter, inviabilità e motivo; la lista di sistema non si elimina né si riempie a mano', async () => {
    const listId = await newsletterListId();
    const member = await insertContact(withProof({ email: email('nl-membro'), first_name: `${NAME} membro` }));
    await sql`INSERT INTO mkt_list_members (list_id, contact_id, source) VALUES (${listId}, ${member}, 'newsletter')`;
    await insertContact({ email: email('nl-fuori'), first_name: `${NAME} fuori` });

    const inList = await api.get('/api/email-marketing/contacts', { auth: 'admin', query: { list_id: listId, q: RUN } });
    assert.equal(inList.status, 200, inList.text);
    assert.deepEqual(inList.json.contacts.map((c: { email: string }) => c.email), [email('nl-membro')]);
    assert.equal(inList.json.contacts[0].consent_basis, 'double_optin');
    assert.equal(inList.json.contacts[0].email_block_reason, null);
    assert.equal(typeof inList.json.stats.sendable, 'number');

    const notSendable = await api.get('/api/email-marketing/contacts', { auth: 'admin', query: { sendable: 'false', q: 'nl-fuori' } });
    assert.equal(notSendable.json.contacts.length, 1);
    assert.equal(notSendable.json.contacts[0].email_block_reason, 'no_consent');

    const seg = await api.post('/api/email-marketing/segments/preview', {
      auth: 'admin', body: { definition: { lists_any: [listId], consent_basis: ['double_optin'] } },
    });
    assert.equal(seg.status, 200, seg.text);
    assert.ok(seg.json.count >= 1);
    assert.ok(seg.json.sendable >= 1);

    assert.equal((await api.delete(`/api/email-marketing/lists/${listId}`, { auth: 'admin' })).status, 409);
    const add = await api.post(`/api/email-marketing/lists/${listId}/members`, { auth: 'admin', body: { contact_ids: [member] } });
    assert.equal(add.status, 409);
  });
});

// ─── Disiscrizione unica ───────────────────────────────

interface Subscriber {
  contactId: string;
  email: string;
  leadId: string;
  formContactId: string;
  sequenceId: number;
  unsubscribeToken: string;
}

/** Iscritto inviabile, con un lead, un messaggio del form e uno step di sequenza in attesa. */
async function subscriber(tag: string): Promise<Subscriber> {
  const l = await lead(tag);
  const [ct] = await sql<Array<{ id: string; unsubscribe_token: string }>>`
    INSERT INTO mkt_contacts ${sql(withProof({ email: l.email, lead_id: l.id }))} RETURNING id, unsubscribe_token`;
  const form = await formMessage({ email: l.email, leadId: l.id, source: 'audit-seo', step: 2, dueInPast: false });
  assert.equal(await isEmailEligible(ct.id), true);
  return { contactId: ct.id, email: l.email, leadId: l.id, formContactId: form.id, sequenceId: form.sequenceId, unsubscribeToken: ct.unsubscribe_token };
}

async function assertRevoked(s: Pick<Subscriber, 'contactId' | 'email'> & Partial<Subscriber>, via: string): Promise<void> {
  const [ct] = await sql<Array<{ email_consent: string; consent_revoked_at: Date | null; consent_revoked_via: string | null }>>`
    SELECT email_consent, consent_revoked_at, consent_revoked_via FROM mkt_contacts WHERE id = ${s.contactId}`;
  assert.equal(ct.email_consent, 'unsubscribed');
  assert.ok(ct.consent_revoked_at, 'data della revoca');
  assert.equal(ct.consent_revoked_via, via);
  assert.equal(await emailBlockReason(s.contactId), 'revoked');
  const [supp] = await sql<Array<{ reason: string }>>`SELECT reason FROM mkt_suppression WHERE email_norm = ${s.email}`;
  assert.equal(supp?.reason, 'unsubscribed', 'in soppressione');
  if (s.leadId) {
    const [pref] = await sql<Array<{ email_marketing: boolean; updated_via: string | null }>>`
      SELECT email_marketing, updated_via FROM communication_preferences WHERE lead_id = ${s.leadId}`;
    assert.equal(pref?.email_marketing, false, 'preferenza del lead spenta');
    assert.ok(pref.updated_via, 'come scelta esplicita');
  }
  if (s.sequenceId) assert.equal(await sequenceClosed(s.sequenceId), true, 'sequenza chiusa');
}

describe('una sola disiscrizione da ogni strada', () => {
  test('link delle campagne /api/mkt-track/u/:token', async () => {
    const s = await subscriber('via-link');
    const res = await api.get(`/api/mkt-track/u/${s.unsubscribeToken}`);
    assert.equal(res.status, 200, res.text);
    await assertRevoked(s, 'link');
  });

  test('newsletter: token di un link spedito prima della 186', async () => {
    const s = await subscriber('via-newsletter');
    const legacy = randomUUID();
    await sql`INSERT INTO legacy_newsletter_tokens (token, contact_id, kind) VALUES (${legacy}, ${s.contactId}, 'unsubscribe')`;
    const res = await api.get('/api/newsletter/unsubscribe', { query: { token: legacy } });
    assert.equal(res.status, 200, res.text);
    await assertRevoked(s, 'newsletter');
    const unknown = await api.get('/api/newsletter/unsubscribe', { query: { token: randomUUID() } });
    assert.equal(unknown.status, 404);
  });

  test('sequenze dei lead /api/mkt-track/sequenza (link firmato)', async () => {
    const s = await subscriber('via-sequenza');
    const bad = await api.get('/api/mkt-track/sequenza', { query: { c: s.formContactId, t: 'sbagliato' } });
    assert.equal(bad.status, 400);
    const res = await api.get('/api/mkt-track/sequenza', { query: { c: s.formContactId, t: signLeadSequenceUnsubscribe(s.formContactId) } });
    assert.equal(res.status, 200, res.text);
    await assertRevoked(s, 'sequenza');
  });

  test('link palette già spediti /api/palette/unsubscribe', async () => {
    const s = await subscriber('via-palette');
    const res = await api.post('/api/palette/unsubscribe', { query: { c: s.formContactId, t: signPaletteUnsubscribe(s.formContactId) } });
    assert.equal(res.status, 200, res.text);
    await assertRevoked(s, 'palette');
  });

  test('preferenze pubbliche (link con token)', async () => {
    const s = await subscriber('via-preferenze');
    const [pref] = await sql<Array<{ preferences_token: string }>>`
      INSERT INTO communication_preferences (lead_id, email, email_marketing) VALUES (${s.leadId}, ${s.email}, true)
      RETURNING preferences_token`;
    const res = await api.patch(`/api/preferences/${pref.preferences_token}`, { body: { email_marketing: false } });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.preferences.email_marketing, false);
    assert.equal('lead_id' in res.json.preferences, false, 'la risposta non espone i collegamenti');
    await assertRevoked(s, 'preferenze');
  });

  test('portale del cliente: spento = revoca, riacceso = torna inviabile', async () => {
    const customer = await customerWithPurchase('portale', 'payment');
    const code = `mktcode${RUN}`;
    await sql`UPDATE customers SET portal_access_code_hash = ${await bcrypt.hash(code, 4)}, portal_access_code_prefix = NULL WHERE id = ${customer.id}`;
    const contactId = await insertContact({ email: customer.email, customer_id: customer.id, consent_source: 'customer' });
    assert.equal(await isEmailEligible(contactId), true, 'cliente con acquisti');

    const login = await api.post('/api/portal/login-by-code', { body: { access_code: code } });
    assert.equal(login.status, 200, login.text);
    const cookie = `portal_token=${(login.headers.get('set-cookie') ?? '').match(/portal_token=([^;]+)/)?.[1]}`;

    const off = await api.patch('/api/portal/preferences', { headers: { cookie }, body: { email_marketing: false } });
    assert.equal(off.status, 200, off.text);
    await assertRevoked({ contactId, email: customer.email! }, 'portale');

    const on = await api.patch('/api/portal/preferences', { headers: { cookie }, body: { email_marketing: true } });
    assert.equal(on.status, 200, on.text);
    assert.equal(await isEmailEligible(contactId), true, 'la revoca decade, vale di nuovo il soft opt-in');
    const supp = await sql`SELECT 1 FROM mkt_suppression WHERE email_norm = ${customer.email}`;
    assert.equal(supp.length, 0);
  });

  test('admin: PATCH email_consent unsubscribed', async () => {
    const s = await subscriber('via-admin');
    const res = await api.patch(`/api/email-marketing/contacts/${s.contactId}`, { auth: 'admin', body: { email_consent: 'unsubscribed' } });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.contact.email_block_reason, 'revoked');
    await assertRevoked(s, 'admin');
  });

  test('chi ha revocato non si riattiva da form o newsletter', async () => {
    const s = await subscriber('revocato');
    await api.get(`/api/mkt-track/u/${s.unsubscribeToken}`);
    const res = await api.post('/api/newsletter/subscribe', { body: { email: s.email, turnstile_token: 'test' } });
    assert.equal(res.status, 200, res.text);
    const [token] = await sql<Array<{ double_optin_token: string }>>`SELECT double_optin_token FROM mkt_contacts WHERE id = ${s.contactId}`;
    const confirm = await api.get('/api/newsletter/confirm', { query: { token: token.double_optin_token } });
    assert.equal(confirm.status, 404);
    assert.equal(await emailBlockReason(s.contactId), 'revoked');
  });
});

// ─── Newsletter: rotte sottili ───────────────────────────────

describe('newsletter sopra l’audience', () => {
  test('iscrizione → conferma con prova → lista Newsletter; il link vale una volta', async () => {
    const addr = email('nuovo-iscritto');
    const sub = await api.post('/api/newsletter/subscribe', { body: { email: addr.toUpperCase(), name: 'Luca', turnstile_token: 'test' } });
    assert.equal(sub.status, 200, sub.text);
    const [ct] = await sql<Array<{ id: string; consent_source: string; double_optin_token: string; consent_ip: string | null }>>`
      SELECT id, consent_source, double_optin_token, consent_ip FROM mkt_contacts WHERE email_norm = ${addr}`;
    assert.equal(ct.consent_source, 'newsletter');
    assert.ok(ct.consent_ip, 'IP della richiesta');
    assert.equal(await emailBlockReason(ct.id), 'awaiting_confirmation');

    const confirm = await api.get('/api/newsletter/confirm', { query: { token: ct.double_optin_token }, headers: { 'user-agent': 'Mail client' } });
    assert.equal(confirm.status, 200, confirm.text);
    const [after] = await sql<Array<{ consent_basis: string; optin_user_agent: string }>>`
      SELECT consent_basis, optin_user_agent FROM mkt_contacts WHERE id = ${ct.id}`;
    assert.equal(after.consent_basis, 'double_optin');
    assert.equal(after.optin_user_agent, 'Mail client');
    const member = await sql`SELECT 1 FROM mkt_list_members WHERE list_id = ${await newsletterListId()} AND contact_id = ${ct.id}`;
    assert.equal(member.length, 1);
    assert.equal((await api.get('/api/newsletter/confirm', { query: { token: ct.double_optin_token } })).status, 404);
  });

  test('conferma con il token di un link spedito prima della 186', async () => {
    const id = await insertContact({ email: email('attesa'), consent_source: 'newsletter' });
    const legacy = randomUUID();
    await sql`INSERT INTO legacy_newsletter_tokens (token, contact_id, kind) VALUES (${legacy}, ${id}, 'confirm')`;
    const res = await api.get('/api/newsletter/confirm', { query: { token: legacy } });
    assert.equal(res.status, 200, res.text);
    assert.equal(await isEmailEligible(id), true);
    const left = await sql`SELECT 1 FROM legacy_newsletter_tokens WHERE token = ${legacy}`;
    assert.equal(left.length, 0, 'token usato una volta');
  });

  test('le rotte admin della newsletter non esistono più', async () => {
    for (const [method, path] of [['GET', '/api/newsletter'], ['PUT', `/api/newsletter/${randomUUID()}`], ['DELETE', `/api/newsletter/${randomUUID()}`]] as const) {
      const res = await api[method === 'GET' ? 'get' : method === 'PUT' ? 'put' : 'delete'](path, { auth: 'admin', body: method === 'PUT' ? {} : undefined });
      assert.equal(res.status, 404, `${method} ${path}`);
    }
  });
});

// ─── Sequenze dei lead ───────────────────────────────

describe('sequenze dei lead: consenso e link', () => {
  test('audit: lo step 2 (servizio) parte ma non dopo un’opposizione; lo step 3 (promozionale) solo con consenso', async () => {
    const free = await lead('audit-libero');
    const step2 = await formMessage({ email: free.email, leadId: free.id, source: 'audit-seo', step: 2 });
    const opposed = await lead('audit-opposto');
    const step2Opposed = await formMessage({ email: opposed.email, leadId: opposed.id, source: 'audit-seo', step: 2 });
    await sql`INSERT INTO mkt_suppression (email_norm, reason) VALUES (${opposed.email}, 'unsubscribed')`;
    const noConsent = await lead('audit-senza');
    const step3 = await formMessage({ email: noConsent.email, leadId: noConsent.id, source: 'audit-seo', step: 3 });
    const withConsent = await lead('audit-con');
    await insertContact(withProof({ email: withConsent.email, lead_id: withConsent.id }));
    const step3Ok = await formMessage({ email: withConsent.email, leadId: withConsent.id, source: 'audit-seo', step: 3 });

    await runLeadAuditSequence();

    // Senza trasporto l'invio fallisce e la riga resta in coda: "in coda" = invio tentato.
    assert.equal(await sequenceClosed(step2.sequenceId), false, 'step 2 tentato');
    assert.equal(await sequenceClosed(step2Opposed.sequenceId), true, 'step 2 chiuso: opposizione');
    assert.equal(await sequenceClosed(step3.sequenceId), true, 'step 3 chiuso: niente consenso');
    assert.equal(await sequenceClosed(step3Ok.sequenceId), false, 'step 3 tentato: double opt-in');
  });

  test('palette: lo step 1 (la palette applicata) parte, il caso studio no senza consenso', async () => {
    const l = await lead('palette-lead');
    const s1 = await formMessage({ email: l.email, leadId: l.id, source: 'palette-di-settore', step: 1, brandPalette: PALETTE });
    const l2 = await lead('palette-lead-2');
    const s2 = await formMessage({ email: l2.email, leadId: l2.id, source: 'palette-di-settore', step: 2, brandPalette: PALETTE });
    await runLeadPaletteSequence();
    assert.equal(await sequenceClosed(s1.sequenceId), false, 'step 1 tentato');
    assert.equal(await sequenceClosed(s2.sequenceId), true, 'step 2 chiuso: niente consenso');
  });

  test('ogni email dell’audit ha il link di disiscrizione unico', () => {
    const url = leadSequenceUnsubscribeUrl(randomUUID());
    assert.match(url, /\/api\/mkt-track\/sequenza\?c=/);
    for (const mail of [
      renderAuditEmail1({ name: 'Mario', service: 'SEO', bookingUrl: 'https://x.test/b', siteUrl: 'https://x.test', unsubscribeUrl: url }),
      renderAuditEmail2({ name: 'Mario', siteUrl: 'https://x.test', bookingUrl: 'https://x.test/b', unsubscribeUrl: url }),
      renderAuditEmail3({ name: 'Mario', industrySimilar: 'Studio', microCase: 'Caso', bookingUrl: 'https://x.test/b', unsubscribeUrl: url }),
    ]) {
      assert.ok(mail.html.includes(url.replace(/&/g, '&amp;')), mail.subject);
      assert.match(mail.html, /Non voglio più ricevere queste email/);
    }
  });
});

// ─── GDPR ───────────────────────────────

describe('GDPR: contatti marketing per persona e telefono', () => {
  test('export e cancellazione prendono anche il contatto di solo telefono della persona', async () => {
    const tel = phone();
    const l = await lead('gdpr', { phone: tel });
    const byEmail = await insertContact(withProof({ email: l.email, lead_id: l.id }));
    const phoneOnly = await insertContact({ phone: tel, first_name: `${NAME} solo telefono`, wa_consent: 'opted_in' });
    const [linked] = await sql<Array<{ person_id: string | null }>>`SELECT person_id FROM mkt_contacts WHERE id = ${phoneOnly}`;
    assert.equal(linked.person_id, l.person_id, 'collegato alla persona per telefono');
    await sql`INSERT INTO mkt_consent_migration_report (kind, email, detail) VALUES ('soppresso_manualmente', ${l.email}, '{}'::jsonb)`;

    const exp = await api.get(`/api/gdpr-requests/export/${encodeURIComponent(l.email)}`, { auth: 'admin' });
    assert.equal(exp.status, 200, exp.text);
    assert.equal('newsletter' in exp.json, false);
    assert.equal(exp.json.marketing_contacts.length, 2);
    assert.ok(exp.json.marketing_contacts.some((c: { phone: string | null; email: string | null }) => !c.email && c.phone));
    assert.equal(exp.json.marketing_consent_report.length, 1);

    const erase = await api.delete(`/api/gdpr-requests/erase/${encodeURIComponent(l.email)}`, { auth: 'admin' });
    assert.equal(erase.status, 200, erase.text);
    assert.equal(erase.json.deleted.marketing_contacts, 2);
    assert.equal(erase.json.deleted.marketing_consent_report, 1);
    assert.equal('newsletter' in erase.json.deleted, false);
    const left = await sql`SELECT 1 FROM mkt_contacts WHERE id = ANY(${[byEmail, phoneOnly]}::uuid[])`;
    assert.equal(left.length, 0);
  });
});
