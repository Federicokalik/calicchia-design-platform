/**
 * Fase 5 — anagrafiche: una persona una volta sola.
 *
 *  - normalizzazione di email e telefono identica in SQL e TypeScript;
 *  - upsertInbound: stessa persona = stessa trattativa aperta (niente
 *    doppioni dal form, dalla prenotazione o dal form incorporato), stesso
 *    invio = stesso lead, cliente che torna riconosciuto;
 *  - il form del sito: due messaggi della stessa persona, una trattativa;
 *  - conversione: il cliente si ritrova dalla persona, WhatsApp e posta passano al cliente;
 *  - ruoli: destinatari delle fatture (billing_emails) e referente principale
 *    allineati alle persone, nei due versi;
 *  - portale per persona: due persone, due codici, revoca indipendente;
 *    magic link alla persona; codice scritto sul cliente (SQL di prima) ancora valido;
 *  - WhatsApp collegato a ogni messaggio in E.164; collegamento manuale che
 *    non azzera l'altro; posta collegata al cliente tramite una persona billing;
 *  - GDPR: persona e accessi cancellati; note del cliente nella tabella notes.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import bcrypt from 'bcrypt';
import { onBeforeDatabaseClose, onDatabaseReady, sql, useTestDatabase } from '../helpers/db';
import { useCrmFixtures } from '../helpers/crm';
import { api } from '../helpers/http';
import { normEmail, normPhone } from '../../src/lib/people/normalize';
import { upsertInbound } from '../../src/lib/people/inbound';
import { linkWhatsappConversation, linkWhatsappConversationManually } from '../../src/lib/people/links';
import { autoLinkMessage } from '../../src/lib/mail/auto-link';
import { billingRecipients } from '../../src/lib/customer-recipients';

useTestDatabase();
const crm = useCrmFixtures('people');
const tag = randomUUID().slice(0, 8);
const DOMAIN = `people-${tag}.example.test`;
const mail = (local: string) => `${local}@${DOMAIN}`;
let phoneSeq = 0;
/** Cellulare italiano univoco per il run (formato nazionale senza prefisso). */
const mobile = () => `33${String(Date.now() % 1_000_000).padStart(6, '0')}${(++phoneSeq) % 10}${phoneSeq % 10}`.slice(0, 10);

async function cleanup() {
  const people = (await sql<Array<{ id: string }>>`SELECT id FROM people WHERE email_norm LIKE ${'%@' + DOMAIN} OR source = ${'test-' + tag}`).map((r) => r.id);
  await sql`DELETE FROM whatsapp_conversations WHERE chat_id LIKE ${tag + '%'}`;
  await sql`DELETE FROM calendar_bookings WHERE attendee_email LIKE ${'%@' + DOMAIN}`.catch(() => undefined);
  const leadIds = (await sql<Array<{ id: string }>>`SELECT id FROM leads WHERE email LIKE ${'%@' + DOMAIN} OR person_id = ANY(${people}::uuid[])`).map((r) => r.id);
  await sql`UPDATE customers SET lead_id = NULL WHERE lead_id = ANY(${leadIds}::uuid[])`;
  await sql`UPDATE geo_audits SET lead_id = NULL WHERE lead_id = ANY(${leadIds}::uuid[])`.catch(() => undefined);
  await sql`DELETE FROM leads WHERE id = ANY(${leadIds}::uuid[])`;
  await sql`DELETE FROM contacts WHERE email LIKE ${'%@' + DOMAIN}`;
  await sql`DELETE FROM email_links WHERE message_id IN (SELECT id FROM email_messages WHERE subject LIKE ${tag + '%'})`;
  await sql`DELETE FROM email_messages WHERE subject LIKE ${tag + '%'}`;
  await sql`DELETE FROM notes WHERE title LIKE ${tag + '%'}`;
}
onDatabaseReady(cleanup);
onBeforeDatabaseClose(cleanup);

describe('normalizzazione', () => {
  test('email e telefono: stessi risultati in SQL e in TypeScript', async () => {
    const emails = ['  Mario.Rossi@Example.TEST ', 'non-email', 'erased-1@deleted.invalid', '', 'a@b.it'];
    const phones = ['333 123 4567', '+39 333 1234567', '393331234567', '0039 06 1234567', '06 1234567', '12', '+44 20 7946 0958', '(333) 12-34-567'];
    for (const e of emails) {
      const [{ v }] = await sql`SELECT norm_email(${e}) AS v`;
      assert.equal(normEmail(e), v, `email ${JSON.stringify(e)}`);
    }
    for (const p of phones) {
      const [{ v }] = await sql`SELECT norm_phone(${p}) AS v`;
      assert.equal(normPhone(p), v, `telefono ${JSON.stringify(p)}`);
    }
    assert.equal(normPhone('333 123 4567'), '+393331234567');
    assert.equal(normPhone('393331234567'), '+393331234567', 'formato WhatsApp');
  });
});

describe('arrivo dei contatti (upsertInbound)', () => {
  test('stessa persona: una trattativa aperta, i messaggi si aggiungono; stesso invio = stesso lead', async () => {
    const email = mail('ripetuto');
    const first = await upsertInbound({ name: 'Anna Ripetuta', email, source: 'website_form', sourceId: randomUUID(), message: 'Primo messaggio', notify: false });
    assert.equal(first.created, true);
    const second = await upsertInbound({ name: 'Anna', email: email.toUpperCase(), phone: mobile(), source: 'booking_call', sourceId: randomUUID(), message: 'Secondo canale', notify: false });
    assert.equal(second.created, false, 'riusa la trattativa aperta');
    assert.equal(second.leadId, first.leadId);
    assert.equal(second.personId, first.personId);
    const [lead] = await sql`SELECT notes, phone FROM leads WHERE id = ${first.leadId}`;
    assert.match(lead.notes, /Primo messaggio[\s\S]*Secondo canale/);
    assert.ok(lead.phone, 'il telefono arrivato dopo completa la trattativa');

    const sourceId = randomUUID();
    const a = await upsertInbound({ name: 'X', email: mail('idem'), source: 'website_form', sourceId, notify: false });
    const b = await upsertInbound({ name: 'X', email: mail('idem'), source: 'website_form', sourceId, notify: false });
    assert.equal(b.duplicate, true);
    assert.equal(b.leadId, a.leadId);

    // Trattativa chiusa: il contatto successivo apre una trattativa nuova, stessa persona.
    await sql`UPDATE leads SET status = 'lost' WHERE id = ${first.leadId}`;
    const third = await upsertInbound({ name: 'Anna', email, source: 'website_form', sourceId: randomUUID(), notify: false });
    assert.equal(third.created, true);
    assert.notEqual(third.leadId, first.leadId);
    assert.equal(third.personId, first.personId);
  });

  test('cliente che torna: la trattativa nasce collegata al cliente', async () => {
    const email = mail('torna');
    const customer = await crm.customer({ contact_name: 'Bruno Torna', email });
    const res = await upsertInbound({ name: 'Bruno', email, source: 'embed_form', idempotent: false, notify: false });
    assert.equal(res.customerId, customer.id);
    const [lead] = await sql`SELECT customer_id, is_returning FROM leads WHERE id = ${res.leadId}`;
    assert.equal(lead.customer_id, customer.id);
    assert.equal(lead.is_returning, true, 'cliente che torna, non una conversione');
  });

  test('form del sito: due messaggi della stessa persona = una trattativa', async () => {
    const email = mail('form');
    const body = (msg: string) => ({ name: 'Carla Form', email, message: msg, gdpr_consent: true, turnstile_token: 'test' });
    const r1 = await api.post('/api/contacts', { body: body('Vorrei un sito nuovo per la mia attività.') });
    assert.equal(r1.status, 200, r1.text);
    const r2 = await api.post('/api/contacts', { body: body('Aggiungo: mi serve anche il logo.') });
    assert.equal(r2.status, 200, r2.text);
    const leads = await sql`SELECT id, notes FROM leads WHERE lower(email) = ${email}`;
    assert.equal(leads.length, 1, 'niente doppione in pipeline');
    assert.match(leads[0].notes, /logo/);
    const contacts = await sql`SELECT id, lead_id FROM contacts WHERE email = ${email}`;
    assert.equal(contacts.length, 2, 'i messaggi restano tutti in Contatti');
    assert.ok(contacts.every((c) => c.lead_id === leads[0].id), 'ogni messaggio sa in quale trattativa è finito');
    const [{ is_returning }] = await sql`SELECT is_returning FROM leads WHERE id = ${leads[0].id}`;
    assert.equal(is_returning, false);
  });

  test('ogni lead ha la sua persona, qualunque percorso lo inserisca; stati controllati', async () => {
    const [lead] = await sql`INSERT INTO leads (name, phone) VALUES ('Solo Telefono', ${mobile()}) RETURNING person_id`;
    assert.ok(lead.person_id);
    await assert.rejects(sql`INSERT INTO leads (name, status) VALUES ('X', 'boh')`, /leads_status_check/);
  });
});

describe('conversione e collegamenti', () => {
  test('lead di una persona già cliente → stesso cliente; WhatsApp passa al cliente', async () => {
    const phone = mobile();
    const customer = await crm.customer({ contact_name: 'Dario Cliente', phone, email: mail('dario') });
    const inbound = await upsertInbound({ name: 'Dario', phone, source: 'whatsapp', notify: false });
    const digits = normPhone(phone)!.slice(1);
    const [conv] = await sql`
      INSERT INTO whatsapp_conversations (chat_id, phone, contact_name, is_group, kind)
      VALUES (${tag + '-dario@s.whatsapp.net'}, ${digits}, 'Dario', false, 'chat') RETURNING id
    `;
    await linkWhatsappConversation(String(conv.id));
    const [linked] = await sql`SELECT person_id, customer_id, lead_id FROM whatsapp_conversations WHERE id = ${conv.id}`;
    assert.equal(linked.person_id, inbound.personId, 'numero WhatsApp (senza +) → persona');
    assert.equal(linked.customer_id, customer.id);
    assert.equal(linked.lead_id, inbound.leadId);

    const res = await api.post(`/api/leads/${inbound.leadId}/convert`, { auth: 'admin', body: {} });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.customer.id, customer.id);
    assert.equal(res.json.customer_created, false);
  });

  test('collegamento manuale: il lead non azzera il cliente; un numero nuovo entra nella persona', async () => {
    const customer = await crm.customer({ contact_name: 'Elena Manuale', email: mail('elena') });
    const phoneDigits = normPhone(mobile())!.slice(1);
    const [conv] = await sql`
      INSERT INTO whatsapp_conversations (chat_id, phone, contact_name, is_group, kind)
      VALUES (${tag + '-elena@s.whatsapp.net'}, ${phoneDigits}, 'Elena WA', false, 'chat') RETURNING id
    `;
    await linkWhatsappConversationManually(String(conv.id), { customer_id: customer.id });
    const { leadId } = await upsertInbound({ name: 'Elena', email: mail('elena'), source: 'manual-test', notify: false });
    await linkWhatsappConversationManually(String(conv.id), { lead_id: leadId });
    const [after] = await sql`SELECT customer_id, lead_id, person_id FROM whatsapp_conversations WHERE id = ${conv.id}`;
    assert.equal(after.customer_id, customer.id, 'collegare il lead non toglie il cliente');
    assert.equal(after.lead_id, leadId);
    const [person] = await sql`SELECT phone_e164 FROM people WHERE id = ${after.person_id}`;
    assert.equal(person.phone_e164, `+${phoneDigits}`);
    const [link] = await sql`SELECT roles FROM customer_people WHERE customer_id = ${customer.id} AND person_id = ${after.person_id}`;
    assert.ok(link, 'la persona del numero è ora del cliente');
  });

  test('posta: un messaggio della persona billing si collega al cliente', async (t) => {
    const customer = await crm.customer({ contact_name: 'Franco Posta', email: mail('franco'), billing_emails: [mail('amministrazione')] });
    const [account] = await sql`SELECT id FROM email_accounts LIMIT 1`;
    if (!account) {
      t.skip('nessuna casella email nel DB di test');
      return;
    }
    const [msg] = await sql`
      INSERT INTO email_messages (account_id, folder, uid, uidvalidity, message_id, from_addr, subject, received_at)
      VALUES (${account.id}, 'INBOX', ${Math.floor(Math.random() * 1e9)}, 1, ${'<' + randomUUID() + '@test>'}, ${mail('amministrazione')}, ${tag + ' fattura'}, now())
      RETURNING id
    `;
    await autoLinkMessage(String(msg.id), mail('amministrazione'), [], []);
    const [link] = await sql`SELECT 1 FROM email_links WHERE message_id = ${msg.id} AND entity_type = 'cliente' AND entity_id = ${customer.id}`;
    assert.ok(link);
  });
});

describe('persone del cliente e ruoli', () => {
  test('billing_emails e referente principale seguono le persone, nei due versi', async () => {
    const customer = await crm.customer({ contact_name: 'Giulia Referente', email: mail('giulia') });
    const add = await api.post(`/api/customers/${customer.id}/people`, {
      auth: 'admin', body: { full_name: 'Ufficio Amministrazione', email: mail('admin-office'), roles: ['billing'] },
    });
    assert.equal(add.status, 201, add.text);
    let [c] = await sql`SELECT billing_emails, contact_name, email FROM customers WHERE id = ${customer.id}`;
    assert.deepEqual(c.billing_emails, [mail('admin-office')]);
    assert.deepEqual(billingRecipients(c as unknown as { email: string | null; billing_emails: string[] }), [mail('admin-office')]);

    const noEmail = await api.post(`/api/customers/${customer.id}/people`, { auth: 'admin', body: { full_name: 'Senza Email', roles: ['billing'] } });
    assert.equal(noEmail.status, 422);

    // Nuovo referente principale: le colonne del cliente seguono.
    const personId = add.json.person.id as string;
    const primary = await api.patch(`/api/customers/${customer.id}/people/${personId}`, { auth: 'admin', body: { is_primary: true } });
    assert.equal(primary.status, 200, primary.text);
    [c] = await sql`SELECT contact_name, email FROM customers WHERE id = ${customer.id}`;
    assert.equal(c.contact_name, 'Ufficio Amministrazione');
    assert.equal(c.email, mail('admin-office'));
    const removePrimary = await api.delete(`/api/customers/${customer.id}/people/${personId}`, { auth: 'admin' });
    assert.equal(removePrimary.status, 409);

    // Verso opposto: il PUT del cliente (come prima) aggiorna le persone.
    const put = await api.put(`/api/customers/${customer.id}`, { auth: 'admin', body: { billing_emails: [mail('altro-billing')] } });
    assert.equal(put.status, 200, put.text);
    const list = await api.get(`/api/customers/${customer.id}/people`, { auth: 'admin' });
    const billing = list.json.people.filter((p: { roles: string[] }) => p.roles.includes('billing')).map((p: { email: string }) => p.email);
    assert.deepEqual(billing, [mail('altro-billing')]);

    // Email già di un'altra persona: conflitto, non sovrascrittura.
    const conflict = await api.patch(`/api/customers/${customer.id}/people/${personId}`, { auth: 'admin', body: { email: mail('giulia') } });
    assert.equal(conflict.status, 409);

    const overview = await api.get(`/api/customers/${customer.id}/overview`, { auth: 'admin' });
    assert.equal(overview.status, 200, overview.text);
    assert.ok(Array.isArray(overview.json.people) && overview.json.people.length >= 2);
    assert.ok(Array.isArray(overview.json.leads) && Array.isArray(overview.json.conversations));
  });

  test('il dettaglio del cliente non espone prefisso del codice né versione di sessione', async () => {
    const customer = await crm.customer({ contact_name: 'Hugo Interni', email: mail('hugo') });
    const res = await api.get(`/api/customers/${customer.id}`, { auth: 'admin' });
    assert.equal(res.status, 200);
    for (const key of ['portal_access_code_hash', 'portal_access_code_prefix', 'session_version', 'search_vector']) {
      assert.ok(!(key in res.json.customer), key);
    }
  });
});

describe('portale per persona', () => {
  async function login(code: string) {
    const res = await api.post('/api/portal/login-by-code', { body: { access_code: code } });
    const match = (res.headers.get('set-cookie') ?? '').match(/portal_token=([^;]+)/);
    return { status: res.status, cookie: match ? `portal_token=${match[1]}` : null, json: res.json };
  }

  test('due persone, due codici, revoca indipendente; il portale sa chi è entrato', async () => {
    const customer = await crm.customer({ contact_name: 'Ivo Titolare', email: mail('ivo'), company_name: 'Portale Multi Srl' });
    const second = await api.post(`/api/customers/${customer.id}/people`, {
      auth: 'admin', body: { full_name: 'Lia Progetto', email: mail('lia'), roles: ['project'] },
    });
    const ivo = await api.post(`/api/customers/${customer.id}/generate-portal-code`, { auth: 'admin', body: {} });
    assert.equal(ivo.status, 200, ivo.text);
    const lia = await api.post(`/api/customers/${customer.id}/people/${second.json.person.id}/portal-code`, { auth: 'admin' });
    assert.equal(lia.status, 200, lia.text);

    const s1 = await login(ivo.json.customer.portal_access_code);
    const s2 = await login(lia.json.portal_access_code);
    assert.equal(s1.status, 200);
    assert.equal(s2.status, 200);
    const me2 = await api.get('/api/portal/me', { headers: { cookie: s2.cookie! } });
    assert.equal(me2.json.customer.contact_name, 'Lia Progetto', 'nome della persona entrata');
    assert.equal(me2.json.customer.id, customer.id);

    const revoke = await api.delete(`/api/customers/${customer.id}/people/${second.json.person.id}/portal-access`, { auth: 'admin' });
    assert.equal(revoke.status, 200);
    assert.equal((await api.get('/api/portal/me', { headers: { cookie: s2.cookie! } })).status, 401, 'sessione di Lia chiusa');
    assert.equal((await api.get('/api/portal/me', { headers: { cookie: s1.cookie! } })).status, 200, 'Ivo resta dentro');
    assert.equal((await login(lia.json.portal_access_code)).status, 401, 'codice di Lia non valido');

    // Revoca di tutte le sessioni: cade anche Ivo.
    await api.post(`/api/customers/${customer.id}/revoke-portal-sessions`, { auth: 'admin' });
    assert.equal((await api.get('/api/portal/me', { headers: { cookie: s1.cookie! } })).status, 401);

    // Magic link: alla persona con accesso attivo, token legato al suo accesso.
    const link = await api.post('/api/portal/request-link', { body: { email: mail('ivo'), turnstile_token: 'test' } });
    assert.equal(link.status, 200);
    const [token] = await sql`SELECT identity_id FROM portal_login_tokens WHERE customer_id = ${customer.id} ORDER BY created_at DESC LIMIT 1`;
    assert.ok(token?.identity_id, 'token per la persona');
  });

  test('codice scritto sul cliente (SQL di prima della 181) vale per il referente', async () => {
    const customer = await crm.customer({ contact_name: 'Marta Legacy', email: mail('marta') });
    const code = `legacy${tag}`;
    await sql`UPDATE customers SET portal_access_code_hash = ${await bcrypt.hash(code, 4)} WHERE id = ${customer.id}`;
    const s = await login(code);
    assert.equal(s.status, 200);
    assert.equal(s.json.customer.id, customer.id);
  });
});

describe('note e cancellazione', () => {
  test('note del cliente in notes; erase GDPR anonimizza la persona e chiude gli accessi', async () => {
    const email = mail('nora');
    const customer = await crm.customer({ contact_name: 'Nora Erase', email });
    const note = await api.post('/api/customer-notes', { auth: 'admin', body: { customer_id: customer.id, content: `${tag} nota sul cliente` } });
    assert.equal(note.status, 201, note.text);
    const list = await api.get('/api/customer-notes', { auth: 'admin', query: { customer_id: customer.id } });
    assert.equal(list.json.notes[0].content, `${tag} nota sul cliente`);
    const [stored] = await sql`SELECT linked_type, source FROM notes WHERE id = ${note.json.note.id}`;
    assert.deepEqual([stored.linked_type, stored.source], ['customer', 'customer_note']);

    await api.post(`/api/customers/${customer.id}/generate-portal-code`, { auth: 'admin', body: {} });
    const erase = await api.delete(`/api/gdpr-requests/erase/${encodeURIComponent(email)}`, { auth: 'admin' });
    assert.equal(erase.status, 200, erase.text);
    const [person] = await sql`SELECT email, anonymized_at FROM people WHERE id IN (SELECT person_id FROM customer_people WHERE customer_id = ${customer.id})`;
    assert.equal(person.email, null);
    assert.ok(person.anonymized_at);
    const [identity] = await sql`SELECT access_code_hash, revoked_at FROM portal_identities WHERE customer_id = ${customer.id}`;
    assert.equal(identity.access_code_hash, null);
    assert.ok(identity.revoked_at);
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM notes WHERE linked_type = 'customer' AND linked_id = ${customer.id}`;
    assert.equal(n, 0, 'note sul cliente cancellate');
  });

  test('API collaboratori v1 dismessa', async () => {
    const res = await api.get('/api/collaborators', { auth: 'admin' });
    assert.equal(res.status, 410);
  });
});
