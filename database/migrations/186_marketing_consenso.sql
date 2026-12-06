-- 186_marketing_consenso.sql — Marketing: una sola audience e regola stretta
-- sul consenso (fase 8, consolidamento).
--
-- Prima gli iscritti alla newsletter vivevano in newsletter_subscribers e
-- venivano proiettati ogni notte in mkt_contacts; ogni lead diventava
-- "soft opt-in" e riceveva le campagne; gli importati da CSV risultavano
-- confermati senza alcuna prova; le disiscrizioni seguivano cinque strade
-- diverse che non si parlavano.
--
-- Da qui:
--
--   1. mkt_contacts porta la prova del double opt-in (data, IP e user agent
--      della CONFERMA: optin_confirmed_*) e una base giuridica esplicita,
--      consent_basis, calcolata dai fatti e mai scritta a mano:
--        double_optin         conferma via link con data e IP registrati
--        customer_soft_optin  cliente che ha comprato (art. 130 c. 4 Codice
--                             privacy): almeno un incasso valido o un
--                             preventivo firmato
--        none                 tutti gli altri (lead, importati, contatti
--                             confermati senza prova)
--      Solo double_optin e customer_soft_optin sono inviabili, e solo se il
--      contatto non ha revocato, non è in soppressione e non si è opposto
--      nelle preferenze (mkt_email_block_reason). La revoca resta
--      registrata (consent_revoked_at/_via).
--   2. Gli iscritti alla newsletter entrano in mkt_contacts con le loro prove
--      (consent_source = 'newsletter') e nella lista di sistema "Newsletter"
--      (quella del brand kit della Palette di settore, rinominata: chi chiede
--      il kit si iscrive alla stessa newsletter). Chi si era disiscritto
--      resta revocato e in mkt_suppression.
--   3. I token dei link già spediti (conferme in attesa e disiscrizioni)
--      restano validi tramite legacy_newsletter_tokens.
--   4. mkt_consent_migration_report raccoglie i conflitti e i contatti che
--      con la regola stretta smettono di essere inviabili.
--   5. Spariscono newsletter_subscribers, newsletter_campaigns (mai usata),
--      mkt_contacts.subscriber_id ed email_legal_basis, il default_legal_basis
--      di liste e form e il single opt-in dei form (double opt-in sempre).
--
-- Distruttiva: backup prima di applicarla (docs/database-migrations.md).
-- Il down ricostruisce le tabelle della newsletter dai contatti con
-- consent_source 'newsletter'; vedi down/186_marketing_consenso.down.sql.

-- ─── 1. Prova del double opt-in e base giuridica ───────────────────────────────

ALTER TABLE mkt_contacts
  ADD COLUMN optin_confirmed_at timestamptz,
  ADD COLUMN optin_confirmed_ip text,
  ADD COLUMN optin_user_agent text,
  ADD COLUMN consent_basis text NOT NULL DEFAULT 'none',
  ADD COLUMN consent_revoked_at timestamptz,
  ADD COLUMN consent_revoked_via text;

ALTER TABLE mkt_contacts ADD CONSTRAINT chk_mkt_contacts_consent_basis
  CHECK (consent_basis IN ('double_optin', 'customer_soft_optin', 'none'));

COMMENT ON COLUMN mkt_contacts.optin_confirmed_at IS 'Double opt-in: quando il contatto ha confermato dal link (prova del consenso).';
COMMENT ON COLUMN mkt_contacts.optin_confirmed_ip IS 'Double opt-in: IP del clic di conferma. Senza IP la conferma non vale come prova.';
COMMENT ON COLUMN mkt_contacts.optin_user_agent IS 'Double opt-in: user agent del clic di conferma (NULL per le conferme precedenti alla 186).';
COMMENT ON COLUMN mkt_contacts.consent_basis IS 'Base giuridica calcolata (trigger e mkt_refresh_consent_basis): double_optin, customer_soft_optin, none.';
COMMENT ON COLUMN mkt_contacts.consent_revoked_at IS 'Revoca del consenso email (disiscrizione da qualunque strada).';
COMMENT ON COLUMN mkt_contacts.consent_revoked_via IS 'Strada della revoca: link, newsletter, sequenza, palette, preferenze, portale, admin.';
COMMENT ON COLUMN mkt_contacts.consent_ip IS 'IP al momento della richiesta (iscrizione, form). La prova della conferma è in optin_confirmed_ip.';

-- ─── 2. Funzioni della regola ───────────────────────────────

-- Cliente che ha comprato: un incasso valido (non annullato, non rimborsato
-- per intero) o un preventivo firmato. Clienti considerati: quello collegato
-- al contatto, quelli in cui la persona è referente principale, titolare o
-- contatto marketing, e quello in cui si è convertita la trattativa.
CREATE OR REPLACE FUNCTION mkt_is_buyer(p_customer_id uuid, p_person_id uuid, p_lead_id uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  WITH cust AS (
    SELECT p_customer_id AS id WHERE p_customer_id IS NOT NULL
    UNION
    SELECT cp.customer_id FROM customer_people cp
    WHERE p_person_id IS NOT NULL AND cp.person_id = p_person_id
      AND (cp.is_primary OR cp.roles && ARRAY['owner', 'marketing']::text[])
    UNION
    SELECT COALESCE(l.converted_customer_id, l.customer_id) FROM leads l
    WHERE p_lead_id IS NOT NULL AND l.id = p_lead_id
      AND COALESCE(l.converted_customer_id, l.customer_id) IS NOT NULL
  )
  SELECT EXISTS (
           SELECT 1 FROM payments pa
           WHERE pa.customer_id IN (SELECT id FROM cust)
             AND pa.voided_at IS NULL AND pa.amount_cents > pa.refunded_cents)
      OR EXISTS (
           SELECT 1 FROM quotes q
           WHERE q.status = 'signed'
             AND (q.customer_id IN (SELECT id FROM cust)
                  OR (p_lead_id IS NOT NULL AND q.lead_id = p_lead_id)))
$$;

CREATE OR REPLACE FUNCTION mkt_consent_basis_of(c mkt_contacts)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN c.optin_confirmed_at IS NOT NULL AND c.optin_confirmed_ip IS NOT NULL THEN 'double_optin'
    WHEN mkt_is_buyer(c.customer_id, c.person_id, c.lead_id) THEN 'customer_soft_optin'
    ELSE 'none'
  END
$$;

-- Opposizione espressa nelle preferenze di comunicazione (portale, link
-- pubblico, admin, disiscrizione). Le righe create in automatico e mai
-- toccate (updated_via NULL) non sono una scelta.
CREATE OR REPLACE FUNCTION mkt_email_opposed(c mkt_contacts)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM communication_preferences cp
    WHERE cp.email_marketing = false AND cp.updated_via IS NOT NULL
      AND ((c.customer_id IS NOT NULL AND cp.customer_id = c.customer_id)
        OR (c.lead_id IS NOT NULL AND cp.lead_id = c.lead_id)
        OR (c.email_norm IS NOT NULL AND lower(btrim(cp.email)) = c.email_norm)
        OR (c.person_id IS NOT NULL AND (
              cp.customer_id IN (SELECT customer_id FROM customer_people WHERE person_id = c.person_id)
              OR cp.lead_id IN (SELECT id FROM leads WHERE person_id = c.person_id)))))
$$;

-- Perché il contatto non può ricevere email marketing adesso (NULL = inviabile).
-- Unica fonte della regola: campagne, automazioni, anteprime e Audience.
CREATE OR REPLACE FUNCTION mkt_email_block_reason(c mkt_contacts)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN c.email IS NULL THEN 'no_email'
    WHEN c.status <> 'active' THEN 'archived'
    WHEN c.email_consent = 'bounced' THEN 'bounced'
    WHEN c.email_consent = 'complained' THEN 'complained'
    WHEN c.email_consent = 'unsubscribed' OR c.consent_revoked_at IS NOT NULL THEN 'revoked'
    WHEN EXISTS (SELECT 1 FROM mkt_suppression s WHERE s.email_norm = c.email_norm) THEN 'suppressed'
    WHEN mkt_email_opposed(c) THEN 'opposed'
    WHEN mkt_consent_basis_of(c) <> 'none' THEN NULL
    WHEN c.email_consent = 'confirmed' THEN 'confirmed_without_proof'
    WHEN c.consent_source IN ('newsletter', 'palette-kit') OR c.consent_source LIKE 'form:%' THEN 'awaiting_confirmation'
    ELSE 'no_consent'
  END
$$;

-- consent_basis segue i fatti del contatto: nessuna scrittura a mano la cambia.
-- Gira dopo mkt_contacts_attach_person (ordine alfabetico dei trigger BEFORE),
-- quindi vede già la persona collegata.
CREATE OR REPLACE FUNCTION mkt_contacts_set_consent_basis() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.consent_basis := mkt_consent_basis_of(NEW);
  RETURN NEW;
END $$;

CREATE TRIGGER mkt_contacts_consent_basis
  BEFORE INSERT OR UPDATE OF email, phone, optin_confirmed_at, optin_confirmed_ip,
    customer_id, person_id, lead_id, consent_basis ON mkt_contacts
  FOR EACH ROW EXECUTE FUNCTION mkt_contacts_set_consent_basis();

-- Incassi e preventivi firmati cambiano la base senza toccare il contatto:
-- il ricalcolo gira ogni notte e prima di ogni invio (lib/marketing/eligibility.ts).
CREATE OR REPLACE FUNCTION mkt_refresh_consent_basis() RETURNS integer
LANGUAGE sql AS $$
  WITH upd AS (
    UPDATE mkt_contacts c SET consent_basis = mkt_consent_basis_of(c)
    WHERE c.consent_basis IS DISTINCT FROM mkt_consent_basis_of(c)
    RETURNING 1)
  SELECT count(*)::int FROM upd
$$;

-- ─── 3. Lista di sistema "Newsletter" ───────────────────────────────

ALTER TABLE mkt_lists ADD COLUMN system_key text;
CREATE UNIQUE INDEX uq_mkt_lists_system_key ON mkt_lists (system_key) WHERE system_key IS NOT NULL;
COMMENT ON COLUMN mkt_lists.system_key IS 'Liste usate dal codice (newsletter): si cercano per chiave, il nome si può cambiare.';

UPDATE mkt_lists SET system_key = 'newsletter', name = 'Newsletter',
  description = 'Iscritti alla newsletter con double opt-in (sito, brand kit della Palette di settore, link esterni).',
  updated_at = now()
WHERE id = (SELECT id FROM mkt_lists WHERE name = 'Newsletter · Palette di settore' ORDER BY created_at LIMIT 1);

INSERT INTO mkt_lists (name, description, kind, system_key)
SELECT 'Newsletter', 'Iscritti alla newsletter con double opt-in (sito, brand kit della Palette di settore, link esterni).', 'static', 'newsletter'
WHERE NOT EXISTS (SELECT 1 FROM mkt_lists WHERE system_key = 'newsletter');

-- ─── 4. Token dei link già spediti ───────────────────────────────

CREATE TABLE legacy_newsletter_tokens (
  token       uuid PRIMARY KEY,
  contact_id  uuid NOT NULL REFERENCES mkt_contacts(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('confirm', 'unsubscribe')),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_legacy_newsletter_tokens_contact ON legacy_newsletter_tokens (contact_id);
COMMENT ON TABLE legacy_newsletter_tokens IS 'Token di newsletter_subscribers nelle email già spedite: /api/newsletter/confirm e /unsubscribe li risolvono sul contatto.';

-- ─── 5. Report della migrazione ───────────────────────────────

CREATE TABLE mkt_consent_migration_report (
  id          bigserial PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN (
                'iscritto_confermato_contatto_disiscritto',
                'iscritto_disiscritto_contatto_confermato',
                'confermato_senza_prova',
                'soppresso_manualmente',
                'non_piu_inviabile')),
  email       text,
  contact_id  uuid REFERENCES mkt_contacts(id) ON DELETE CASCADE,
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_mkt_consent_report_contact ON mkt_consent_migration_report (contact_id);
CREATE INDEX idx_mkt_consent_report_email ON mkt_consent_migration_report (lower(email));
COMMENT ON TABLE mkt_consent_migration_report IS 'Migrazione 186: conflitti fra newsletter e audience e contatti non più inviabili con la regola stretta. Dati personali: export e cancellazione GDPR.';

-- ─── 6. Dati ───────────────────────────────

-- Chi era inviabile con la regola di prima (lib/marketing/eligibility.ts fino alla 185).
CREATE TEMP TABLE _mkt_old_sendable AS
SELECT mc.id, mc.email_legal_basis, mc.email_consent, mc.consent_source
FROM mkt_contacts mc
WHERE mc.status = 'active'
  AND mc.email IS NOT NULL
  AND mc.email_consent NOT IN ('unsubscribed', 'bounced', 'complained')
  AND (mc.email_consent = 'confirmed' OR mc.email_legal_basis IN ('legitimate_interest_b2b', 'soft_optin'))
  AND NOT EXISTS (SELECT 1 FROM mkt_suppression s WHERE s.email_norm = mc.email_norm)
  AND NOT EXISTS (
    SELECT 1 FROM communication_preferences cp
    WHERE cp.email_marketing = false AND cp.updated_via IS NOT NULL
      AND ((mc.customer_id IS NOT NULL AND cp.customer_id = mc.customer_id)
        OR (mc.lead_id IS NOT NULL AND cp.lead_id = mc.lead_id)
        OR (cp.email IS NOT NULL AND lower(btrim(cp.email)) = mc.email_norm)));

-- Brand kit della Palette: la conferma (data e IP) era registrata sulla
-- richiesta. Prima conferma valida = prova del double opt-in.
UPDATE mkt_contacts c
SET optin_confirmed_at = r.confirmed_at, optin_confirmed_ip = r.confirm_ip
FROM (
  SELECT DISTINCT ON (contact_id) contact_id, confirmed_at, confirm_ip
  FROM palette_kit_requests
  WHERE confirmed_at IS NOT NULL AND confirm_ip IS NOT NULL
  ORDER BY contact_id, confirmed_at
) r
WHERE c.id = r.contact_id AND c.optin_confirmed_at IS NULL
  AND c.email_consent IN ('confirmed', 'unsubscribed');

-- Iscritti alla newsletter → contatti, uno per uno (pochi: nessun form del
-- sito chiamava più /api/newsletter/subscribe).
DO $$
DECLARE
  ns record;
  ct record;
  v_list uuid;
  v_contact uuid;
  v_email text;
  v_proof boolean;
  v_take_proof boolean;
  v_tags text[];
  v_meta jsonb;
BEGIN
  SELECT id INTO v_list FROM mkt_lists WHERE system_key = 'newsletter';

  FOR ns IN SELECT * FROM newsletter_subscribers ORDER BY created_at, id LOOP
    v_email := lower(btrim(ns.email));
    -- Prova del double opt-in: conferma con data e IP (dalla 103). Gli importati
    -- da CSV e gli iscritti precedenti alla 103 risultano confermati senza prova.
    v_proof := ns.confirmed_at IS NOT NULL AND ns.confirmed_ip IS NOT NULL
               AND ns.status IN ('confirmed', 'unsubscribed');
    v_tags := ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(ns.tags) = 'array' THEN ns.tags ELSE '[]'::jsonb END));
    v_meta := jsonb_build_object('newsletter', jsonb_strip_nulls(jsonb_build_object(
      'subscriber_id', ns.id,
      'status', ns.status,
      'source', ns.source,
      'subscribed_at', ns.created_at,
      'confirmed_at', ns.confirmed_at,
      'unsubscribed_at', ns.unsubscribed_at,
      'metadata', NULLIF(ns.metadata, '{}'::jsonb))));

    SELECT * INTO ct FROM mkt_contacts WHERE email IS NOT NULL AND email_norm = v_email;

    IF NOT FOUND THEN
      -- Eliminato a mano dall'Audience (soppressione 'manual'): non si reinserisce.
      IF EXISTS (SELECT 1 FROM mkt_suppression s WHERE s.email_norm = v_email AND s.reason = 'manual') THEN
        INSERT INTO mkt_consent_migration_report (kind, email, detail)
        VALUES ('soppresso_manualmente', v_email, jsonb_build_object('stato_iscritto', ns.status, 'fonte', ns.source));
        CONTINUE;
      END IF;

      INSERT INTO mkt_contacts
        (email, first_name, email_consent, audience_type, consent_source,
         consent_ip, consent_user_agent, consent_collected_at,
         optin_confirmed_at, optin_confirmed_ip,
         consent_revoked_at, consent_revoked_via, tags, metadata, created_at)
      VALUES
        (v_email, NULLIF(btrim(ns.name), ''),
         CASE ns.status WHEN 'confirmed' THEN 'confirmed' WHEN 'unsubscribed' THEN 'unsubscribed' ELSE 'unconfirmed' END,
         'warm', 'newsletter', ns.consent_ip, ns.consent_user_agent, ns.created_at,
         CASE WHEN v_proof THEN ns.confirmed_at END, CASE WHEN v_proof THEN ns.confirmed_ip END,
         CASE WHEN ns.status = 'unsubscribed' THEN COALESCE(ns.unsubscribed_at, ns.updated_at, now()) END,
         CASE WHEN ns.status = 'unsubscribed' THEN 'newsletter' END,
         v_tags, v_meta, COALESCE(ns.created_at, now()))
      RETURNING id INTO v_contact;
    ELSE
      v_contact := ct.id;
      v_take_proof := v_proof AND ct.optin_confirmed_at IS NULL;

      IF ns.status = 'confirmed' AND ct.email_consent IN ('unsubscribed', 'bounced', 'complained') THEN
        INSERT INTO mkt_consent_migration_report (kind, email, contact_id, detail)
        VALUES ('iscritto_confermato_contatto_disiscritto', v_email, v_contact,
                jsonb_build_object('consenso_contatto', ct.email_consent, 'confermato_il', ns.confirmed_at,
                                   'esito', 'resta non inviabile: vince la revoca'));
      ELSIF ns.status = 'unsubscribed' AND ct.email_consent = 'confirmed' THEN
        INSERT INTO mkt_consent_migration_report (kind, email, contact_id, detail)
        VALUES ('iscritto_disiscritto_contatto_confermato', v_email, v_contact,
                jsonb_build_object('disiscritto_il', ns.unsubscribed_at, 'esito', 'revoca applicata al contatto'));
      END IF;

      -- A destra di SET valgono i valori di prima dell'UPDATE.
      UPDATE mkt_contacts SET
        first_name = COALESCE(first_name, NULLIF(btrim(ns.name), '')),
        email_consent = CASE
          WHEN email_consent IN ('unsubscribed', 'bounced', 'complained') THEN email_consent
          WHEN ns.status = 'unsubscribed' THEN 'unsubscribed'
          WHEN ns.status = 'confirmed' THEN 'confirmed'
          ELSE email_consent END,
        optin_confirmed_at = CASE WHEN v_take_proof THEN ns.confirmed_at ELSE optin_confirmed_at END,
        optin_confirmed_ip = CASE WHEN v_take_proof THEN ns.confirmed_ip ELSE optin_confirmed_ip END,
        consent_source = CASE WHEN v_take_proof OR consent_source IS NULL THEN 'newsletter' ELSE consent_source END,
        consent_ip = CASE WHEN v_take_proof THEN ns.consent_ip ELSE COALESCE(consent_ip, ns.consent_ip) END,
        consent_user_agent = CASE WHEN v_take_proof THEN ns.consent_user_agent ELSE COALESCE(consent_user_agent, ns.consent_user_agent) END,
        consent_collected_at = CASE WHEN v_take_proof THEN ns.created_at ELSE COALESCE(consent_collected_at, ns.created_at) END,
        consent_revoked_at = CASE WHEN ns.status = 'unsubscribed'
          THEN COALESCE(consent_revoked_at, ns.unsubscribed_at, ns.updated_at, now()) ELSE consent_revoked_at END,
        consent_revoked_via = CASE WHEN ns.status = 'unsubscribed' AND consent_revoked_via IS NULL
          THEN 'newsletter' ELSE consent_revoked_via END,
        tags = ARRAY(SELECT DISTINCT unnest(tags || v_tags)),
        metadata = metadata || v_meta,
        updated_at = now()
      WHERE id = v_contact;
    END IF;

    IF ns.status = 'confirmed' AND NOT v_proof THEN
      INSERT INTO mkt_consent_migration_report (kind, email, contact_id, detail)
      VALUES ('confermato_senza_prova', v_email, v_contact,
              jsonb_build_object('fonte', ns.source, 'confermato_il', ns.confirmed_at,
                                 'ip_iscrizione', ns.consent_ip IS NOT NULL, 'ip_conferma', ns.confirmed_ip IS NOT NULL,
                                 'esito', 'non inviabile finché non conferma con double opt-in'));
    END IF;

    IF ns.status = 'unsubscribed' THEN
      INSERT INTO mkt_suppression (email_norm, reason) VALUES (v_email, 'unsubscribed')
      ON CONFLICT (email_norm) DO NOTHING;
    END IF;

    IF ns.status = 'confirmed' OR ns.confirmed_at IS NOT NULL THEN
      INSERT INTO mkt_list_members (list_id, contact_id, source, added_at)
      VALUES (v_list, v_contact, 'newsletter', COALESCE(ns.confirmed_at, ns.created_at, now()))
      ON CONFLICT DO NOTHING;
    END IF;

    IF ns.unsubscribe_token IS NOT NULL THEN
      INSERT INTO legacy_newsletter_tokens (token, contact_id, kind)
      VALUES (ns.unsubscribe_token, v_contact, 'unsubscribe') ON CONFLICT (token) DO NOTHING;
    END IF;
    IF ns.status = 'pending' AND ns.confirmation_token IS NOT NULL THEN
      INSERT INTO legacy_newsletter_tokens (token, contact_id, kind)
      VALUES (ns.confirmation_token, v_contact, 'confirm') ON CONFLICT (token) DO NOTHING;
    END IF;
  END LOOP;
END $$;

-- Ricalcolo della base per tutti: i lead perdono il soft opt-in, i clienti
-- con acquisti lo tengono, i double opt-in con prova restano.
SELECT mkt_refresh_consent_basis();

INSERT INTO mkt_consent_migration_report (kind, email, contact_id, detail)
SELECT 'non_piu_inviabile', mc.email, mc.id,
       jsonb_build_object('base_precedente', o.email_legal_basis, 'consenso_precedente', o.email_consent,
                          'fonte', o.consent_source, 'motivo', mkt_email_block_reason(mc))
FROM _mkt_old_sendable o
JOIN mkt_contacts mc ON mc.id = o.id
WHERE mkt_email_block_reason(mc) IS NOT NULL;

DROP TABLE _mkt_old_sendable;

-- ─── 7. Via il vecchio modello ───────────────────────────────

ALTER TABLE mkt_contacts DROP COLUMN subscriber_id;
ALTER TABLE mkt_contacts DROP COLUMN email_legal_basis;
CREATE INDEX idx_mkt_contacts_consent ON mkt_contacts (consent_basis, email_consent);

ALTER TABLE mkt_lists DROP COLUMN default_legal_basis;
ALTER TABLE mkt_forms DROP COLUMN default_legal_basis;
-- Single opt-in non prova il consenso: tutti i form chiedono la conferma.
ALTER TABLE mkt_forms DROP COLUMN double_optin;

DROP TABLE newsletter_campaigns;
DROP TABLE newsletter_subscribers;
