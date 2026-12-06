/**
 * Migrazione 186 (newsletter → audience, regola stretta sul consenso).
 *
 * In una transazione sempre annullata: il down riporta lo schema di prima,
 * si caricano iscritti, contatti, lead, clienti e brand kit come in
 * produzione, poi si riapplica il file 186 e si verifica:
 *  - copia degli iscritti con le prove, consent_source 'newsletter', lista
 *    di sistema "Newsletter" (la lista del brand kit, rinominata);
 *  - disiscritti → revocati e in soppressione;
 *  - conflitti e confermati senza prova nel report, e non inviabili;
 *  - token vecchi (conferme in attesa, disiscrizioni) in legacy_newsletter_tokens;
 *  - ricalcolo della base: il lead perde il soft opt-in, il cliente con un
 *    incasso lo tiene, il brand kit confermato con IP resta double opt-in;
 *  - via le tabelle e le colonne vecchie; il down ricostruisce gli iscritti.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sql, useTestDatabase } from '../helpers/db';

useTestDatabase();

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../database/migrations');
const UP = readFileSync(resolve(MIGRATIONS_DIR, '186_marketing_consenso.sql'), 'utf8');
const DOWN = readFileSync(resolve(MIGRATIONS_DIR, 'down/186_marketing_consenso.down.sql'), 'utf8');

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tipo tx di postgres-js (stesso pattern di src/)
type Tx = any;

class Rollback extends Error {}

/** Esegue `fn` in una transazione e la annulla sempre. */
async function inRollback(fn: (tx: Tx) => Promise<void>): Promise<void> {
  try {
    await sql.begin(async (tx: Tx) => {
      await fn(tx);
      throw new Rollback('rollback voluto');
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
}

const RUN = randomUUID().slice(0, 8);
const e = (tag: string) => `${tag}-${RUN}@m186.caldes.test`;

test('186: copia degli iscritti, conflitti, report, token vecchi, ricalcolo della base; il down li riporta', async () => {
  await inRollback(async (tx) => {
    await tx.unsafe(DOWN);
    const [{ ledger }] = await tx`SELECT count(*)::int AS ledger FROM schema_migrations WHERE version = '186_marketing_consenso.sql'`;
    assert.equal(ledger, 0, 'il down toglie la riga del ledger');

    // ── Stato di prima ──
    const subs = await tx`
      INSERT INTO newsletter_subscribers (email, name, status, confirmed_at, confirmed_ip, consent_ip, consent_user_agent, source, unsubscribed_at, tags)
      VALUES
        (${e('prova')}, 'Con prova', 'confirmed', now() - interval '10 days', '192.0.2.1', '192.0.2.1', 'UA-iscrizione', 'website', NULL, '["vip"]'::jsonb),
        (${e('importato')}, 'Importato', 'confirmed', now(), NULL, NULL, NULL, 'import', NULL, '[]'::jsonb),
        (${e('attesa')}, 'In attesa', 'pending', NULL, NULL, '192.0.2.2', 'UA', 'website', NULL, '[]'::jsonb),
        (${e('uscito')}, 'Uscito', 'unsubscribed', now() - interval '20 days', '192.0.2.3', '192.0.2.3', 'UA', 'website', now() - interval '1 day', '[]'::jsonb),
        (${e('conflitto-a')}, 'A', 'confirmed', now(), '192.0.2.4', '192.0.2.4', 'UA', 'website', NULL, '[]'::jsonb),
        (${e('conflitto-b')}, 'B', 'unsubscribed', NULL, NULL, NULL, NULL, 'website', now(), '[]'::jsonb),
        (${e('eliminato')}, 'Eliminato', 'confirmed', now(), '192.0.2.5', '192.0.2.5', 'UA', 'website', NULL, '[]'::jsonb)
      RETURNING email, confirmation_token, unsubscribe_token`;
    const tokens = Object.fromEntries(subs.map((s: { email: string; confirmation_token: string; unsubscribe_token: string }) => [s.email, s]));

    await tx`
      INSERT INTO mkt_contacts (email, email_consent, email_legal_basis) VALUES
        (${e('conflitto-a')}, 'unsubscribed', 'consent'),
        (${e('conflitto-b')}, 'confirmed', 'consent'),
        (${e('freddo')}, 'unconfirmed', 'legitimate_interest_b2b')`;
    await tx`INSERT INTO mkt_suppression (email_norm, reason) VALUES (${e('eliminato')}, 'manual')`;

    const [l] = await tx`INSERT INTO leads (name, email, source) VALUES ('Lead 186', ${e('lead')}, 'website_form') RETURNING id`;
    await tx`
      INSERT INTO mkt_contacts (email, email_consent, email_legal_basis, lead_id, consent_source)
      VALUES (${e('lead')}, 'unconfirmed', 'soft_optin', ${l.id}, 'lead:website_form')`;
    const [cu] = await tx`INSERT INTO customers (contact_name, email) VALUES ('Cliente 186', ${e('cliente')}) RETURNING id`;
    await tx`INSERT INTO payments (customer_id, amount_cents, received_on, method, source) VALUES (${cu.id}, 10000, current_date, 'cash', 'manual')`;
    await tx`
      INSERT INTO mkt_contacts (email, email_consent, email_legal_basis, customer_id, consent_source)
      VALUES (${e('cliente')}, 'unconfirmed', 'soft_optin', ${cu.id}, 'customer')`;

    // Brand kit confermato nella lista "Newsletter · Palette di settore" (il
    // down rinomina così quella di sistema; la 186 prende la più vecchia).
    let [kitList] = await tx`
      SELECT id FROM mkt_lists WHERE name = 'Newsletter · Palette di settore' ORDER BY created_at LIMIT 1`;
    if (!kitList) {
      [kitList] = await tx`
        INSERT INTO mkt_lists (name, kind, default_legal_basis) VALUES ('Newsletter · Palette di settore', 'static', 'consent')
        RETURNING id`;
    }
    const [kit] = await tx`
      INSERT INTO mkt_contacts (email, email_consent, email_legal_basis, consent_source)
      VALUES (${e('kit')}, 'confirmed', 'consent', 'palette-kit') RETURNING id`;
    await tx`
      INSERT INTO palette_kit_requests (contact_id, palette, locale, consent_version, confirmed_at, confirm_ip)
      VALUES (${kit.id}, '{}'::jsonb, 'it', 'v1', now() - interval '3 days', '192.0.2.9')`;
    await tx`INSERT INTO mkt_list_members (list_id, contact_id) VALUES (${kitList.id}, ${kit.id})`;
    await tx`INSERT INTO mkt_forms (name, slug, double_optin) VALUES ('Form 186', ${`form-186-${RUN}`}, false)`;

    // ── Migrazione ──
    await tx.unsafe(UP);

    const contacts = await tx`
      SELECT email_norm, email_consent, consent_basis, consent_source, optin_confirmed_at IS NOT NULL AS proof,
             optin_confirmed_ip, consent_revoked_via, consent_revoked_at IS NOT NULL AS revoked,
             consent_user_agent, tags, metadata, mkt_email_block_reason(c) AS reason
      FROM mkt_contacts c WHERE email_norm LIKE ${`%-${RUN}@m186.caldes.test`}`;
    const by = Object.fromEntries(contacts.map((c: { email_norm: string }) => [c.email_norm, c]));

    // Iscritto con prova: double opt-in, inviabile, prove e metadati della newsletter.
    assert.equal(by[e('prova')].consent_source, 'newsletter');
    assert.equal(by[e('prova')].consent_basis, 'double_optin');
    assert.equal(by[e('prova')].optin_confirmed_ip, '192.0.2.1');
    assert.equal(by[e('prova')].consent_user_agent, 'UA-iscrizione');
    assert.equal(by[e('prova')].reason, null);
    assert.deepEqual(by[e('prova')].tags, ['vip']);
    assert.equal(by[e('prova')].metadata.newsletter.source, 'website');
    // Importato: confermato senza prova, non inviabile.
    assert.equal(by[e('importato')].email_consent, 'confirmed');
    assert.equal(by[e('importato')].consent_basis, 'none');
    assert.equal(by[e('importato')].reason, 'confirmed_without_proof');
    // In attesa: da confermare.
    assert.equal(by[e('attesa')].reason, 'awaiting_confirmation');
    // Disiscritto: revocato e soppresso, la prova storica resta.
    assert.equal(by[e('uscito')].email_consent, 'unsubscribed');
    assert.equal(by[e('uscito')].consent_revoked_via, 'newsletter');
    assert.equal(by[e('uscito')].reason, 'revoked');
    // Conflitti: vince la revoca da entrambe le parti.
    assert.equal(by[e('conflitto-a')].reason, 'revoked');
    assert.equal(by[e('conflitto-b')].email_consent, 'unsubscribed');
    assert.equal(by[e('conflitto-b')].revoked, true);
    // Eliminato a mano dall'Audience: non torna.
    assert.equal(by[e('eliminato')], undefined);
    // Ricalcolo: lead e freddo non inviabili, cliente con incasso sì, kit double opt-in.
    assert.equal(by[e('lead')].consent_basis, 'none');
    assert.equal(by[e('lead')].reason, 'no_consent');
    assert.equal(by[e('freddo')].reason, 'no_consent');
    assert.equal(by[e('cliente')].consent_basis, 'customer_soft_optin');
    assert.equal(by[e('cliente')].reason, null);
    assert.equal(by[e('kit')].consent_basis, 'double_optin');
    assert.equal(by[e('kit')].optin_confirmed_ip, '192.0.2.9');

    const supp = await tx`SELECT email_norm, reason FROM mkt_suppression WHERE email_norm LIKE ${`%-${RUN}@m186.caldes.test`} ORDER BY 1`;
    assert.deepEqual(supp.map((s: { email_norm: string; reason: string }) => [s.email_norm, s.reason]).sort(), [
      [e('conflitto-b'), 'unsubscribed'],
      [e('eliminato'), 'manual'],
      [e('uscito'), 'unsubscribed'],
    ].sort());

    // Lista di sistema: è quella del kit, rinominata; dentro chi ha confermato.
    const [nl] = await tx`SELECT id, name FROM mkt_lists WHERE system_key = 'newsletter'`;
    assert.equal(nl.id, kitList.id);
    assert.equal(nl.name, 'Newsletter');
    const members = await tx`
      SELECT c.email_norm FROM mkt_list_members m JOIN mkt_contacts c ON c.id = m.contact_id
      WHERE m.list_id = ${nl.id} AND c.email_norm LIKE ${`%-${RUN}@m186.caldes.test`} ORDER BY 1`;
    assert.deepEqual(members.map((m: { email_norm: string }) => m.email_norm).sort(),
      [e('conflitto-a'), e('importato'), e('kit'), e('prova'), e('uscito')].sort());

    // Report.
    const report = await tx`
      SELECT kind, email FROM mkt_consent_migration_report WHERE email LIKE ${`%-${RUN}@m186.caldes.test`} ORDER BY kind, email`;
    const kinds = report.map((r: { kind: string; email: string }) => `${r.kind} ${r.email}`);
    for (const expected of [
      `confermato_senza_prova ${e('importato')}`,
      `iscritto_confermato_contatto_disiscritto ${e('conflitto-a')}`,
      `iscritto_disiscritto_contatto_confermato ${e('conflitto-b')}`,
      `soppresso_manualmente ${e('eliminato')}`,
      `non_piu_inviabile ${e('lead')}`,
      `non_piu_inviabile ${e('freddo')}`,
      `non_piu_inviabile ${e('conflitto-b')}`,
    ]) assert.ok(kinds.includes(expected), `report: ${expected}`);
    assert.ok(!kinds.includes(`non_piu_inviabile ${e('cliente')}`), 'il cliente con incasso resta inviabile');
    assert.ok(!kinds.includes(`non_piu_inviabile ${e('kit')}`), 'il kit confermato con IP resta inviabile');

    // Token vecchi: disiscrizioni per tutti i copiati, conferma solo per chi era in attesa.
    const legacy = await tx`
      SELECT t.token, t.kind, c.email_norm FROM legacy_newsletter_tokens t JOIN mkt_contacts c ON c.id = t.contact_id
      WHERE c.email_norm LIKE ${`%-${RUN}@m186.caldes.test`}`;
    const has = (token: string, kind: string, email: string) =>
      legacy.some((t: { token: string; kind: string; email_norm: string }) => t.token === token && t.kind === kind && t.email_norm === email);
    assert.ok(has(tokens[e('attesa')].confirmation_token, 'confirm', e('attesa')));
    assert.ok(has(tokens[e('attesa')].unsubscribe_token, 'unsubscribe', e('attesa')));
    assert.ok(has(tokens[e('prova')].unsubscribe_token, 'unsubscribe', e('prova')));
    assert.ok(!legacy.some((t: { kind: string; email_norm: string }) => t.kind === 'confirm' && t.email_norm === e('prova')));

    // Via il vecchio modello.
    const [{ tables }] = await tx`
      SELECT count(*)::int AS tables FROM pg_tables WHERE tablename IN ('newsletter_subscribers', 'newsletter_campaigns')`;
    assert.equal(tables, 0);
    const cols = await tx`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE (table_name = 'mkt_contacts' AND column_name IN ('subscriber_id', 'email_legal_basis'))
         OR (table_name IN ('mkt_lists', 'mkt_forms') AND column_name IN ('default_legal_basis', 'double_optin'))`;
    assert.equal(cols.length, 0);

    // Ritorno: gli iscritti tornano dai contatti, con stato e token dei link.
    await tx.unsafe(DOWN);
    const back = await tx`
      SELECT email, status, confirmed_ip, confirmation_token, unsubscribe_token FROM newsletter_subscribers
      WHERE email LIKE ${`%-${RUN}@m186.caldes.test`} ORDER BY email`;
    const backBy = Object.fromEntries(back.map((b: { email: string }) => [b.email, b]));
    assert.equal(backBy[e('prova')].status, 'confirmed');
    assert.equal(backBy[e('prova')].confirmed_ip, '192.0.2.1');
    assert.equal(backBy[e('prova')].unsubscribe_token, tokens[e('prova')].unsubscribe_token);
    assert.equal(backBy[e('attesa')].status, 'pending');
    assert.equal(backBy[e('attesa')].confirmation_token, tokens[e('attesa')].confirmation_token);
    assert.equal(backBy[e('uscito')].status, 'unsubscribed');
    const [{ linked }] = await tx`
      SELECT count(*)::int AS linked FROM mkt_contacts WHERE subscriber_id IS NOT NULL AND email_norm LIKE ${`%-${RUN}@m186.caldes.test`}`;
    assert.equal(linked, back.length);

    // E di nuovo avanti: il file è riapplicabile dopo il down.
    await tx.unsafe(UP);
    const [{ again }] = await tx`SELECT count(*)::int AS again FROM mkt_contacts WHERE consent_source = 'newsletter' AND email_norm LIKE ${`%-${RUN}@m186.caldes.test`}`;
    assert.ok(again >= 6);
  });
});
