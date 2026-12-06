-- Down di 186_marketing_consenso.sql. Da eseguire dopo aver rimesso in
-- produzione il codice precedente (che legge newsletter_subscribers,
-- email_legal_basis e double_optin).
--
-- Cosa torna:
--   - newsletter_subscribers, ricostruita dai contatti nati dalla newsletter
--     (metadata.newsletter della 186 o consent_source 'newsletter'): stato,
--     prove di iscrizione e conferma, token dei link (quelli vecchi da
--     legacy_newsletter_tokens, altrimenti quelli del contatto);
--   - mkt_contacts.subscriber_id, collegato per email;
--   - email_legal_basis, approssimata: soft_optin per i contatti collegati a
--     un cliente o a un lead senza double opt-in, legitimate_interest_b2b per
--     i freddi, consent per gli altri (il valore originale non è conservato);
--   - default_legal_basis di liste e form ('consent') e double_optin dei form
--     (true, com'era il default);
--   - il nome "Newsletter · Palette di settore" della lista di sistema (gli
--     iscritti arrivati dalla newsletter restano anche in quella lista).
-- Cosa non torna:
--   - newsletter_campaigns torna vuota (era senza dati: nessun codice la
--     scriveva);
--   - gli iscritti non copiati dalla 186 perché eliminati a mano dall'Audience
--     (report 'soppresso_manualmente'; la soppressione 'manual' resta);
--   - le policy RLS delle due tabelle (RLS è disattivata su tutto lo schema,
--     vedi docs/database-rls.md);
--   - il report della migrazione e le colonne di prova e revoca del consenso
--     (le revoche restano come email_consent 'unsubscribed' e mkt_suppression).

-- ─── Newsletter ───────────────────────────────

CREATE TABLE newsletter_subscribers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  name TEXT,
  status TEXT DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'unsubscribed')),
  confirmation_token UUID DEFAULT gen_random_uuid(),
  confirmed_at TIMESTAMPTZ,
  unsubscribed_at TIMESTAMPTZ,
  source TEXT DEFAULT 'website',
  tags JSONB DEFAULT '[]',
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  consent_ip TEXT,
  consent_user_agent TEXT,
  confirmed_ip TEXT,
  unsubscribe_token UUID DEFAULT gen_random_uuid()
);
CREATE INDEX newsletter_email_idx ON newsletter_subscribers(email);
CREATE INDEX newsletter_status_idx ON newsletter_subscribers(status);
CREATE INDEX newsletter_token_idx ON newsletter_subscribers(confirmation_token);
CREATE INDEX newsletter_unsubscribe_token_idx ON newsletter_subscribers(unsubscribe_token);
CREATE TRIGGER newsletter_subscribers_updated
  BEFORE UPDATE ON newsletter_subscribers
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE TABLE newsletter_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  subject TEXT NOT NULL,
  content TEXT NOT NULL,
  preview_text TEXT,
  status TEXT DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'sending', 'sent', 'failed')),
  scheduled_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  total_recipients INTEGER DEFAULT 0,
  total_sent INTEGER DEFAULT 0,
  total_opened INTEGER DEFAULT 0,
  total_clicked INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

INSERT INTO newsletter_subscribers
  (id, email, name, status, confirmation_token, confirmed_at, unsubscribed_at, source, metadata,
   created_at, updated_at, consent_ip, consent_user_agent, confirmed_ip, unsubscribe_token)
SELECT
  COALESCE((c.metadata #>> '{newsletter,subscriber_id}')::uuid, gen_random_uuid()),
  c.email,
  c.first_name,
  CASE
    WHEN c.email_consent IN ('unsubscribed', 'bounced', 'complained') OR c.consent_revoked_at IS NOT NULL THEN 'unsubscribed'
    WHEN c.email_consent = 'confirmed' THEN 'confirmed'
    ELSE 'pending'
  END,
  COALESCE(
    (SELECT t.token FROM legacy_newsletter_tokens t WHERE t.contact_id = c.id AND t.kind = 'confirm' LIMIT 1),
    c.double_optin_token),
  COALESCE(c.optin_confirmed_at, (c.metadata #>> '{newsletter,confirmed_at}')::timestamptz),
  COALESCE(c.consent_revoked_at, (c.metadata #>> '{newsletter,unsubscribed_at}')::timestamptz),
  COALESCE(c.metadata #>> '{newsletter,source}', 'website'),
  COALESCE(c.metadata #> '{newsletter,metadata}', '{}'::jsonb),
  COALESCE((c.metadata #>> '{newsletter,subscribed_at}')::timestamptz, c.created_at),
  c.updated_at,
  c.consent_ip,
  c.consent_user_agent,
  c.optin_confirmed_ip,
  COALESCE(
    (SELECT t.token FROM legacy_newsletter_tokens t WHERE t.contact_id = c.id AND t.kind = 'unsubscribe' LIMIT 1),
    c.unsubscribe_token)
FROM mkt_contacts c
WHERE c.email IS NOT NULL
  AND (c.metadata ? 'newsletter' OR c.consent_source = 'newsletter')
ON CONFLICT (email) DO NOTHING;

ALTER TABLE mkt_contacts ADD COLUMN subscriber_id UUID REFERENCES newsletter_subscribers(id) ON DELETE SET NULL;
CREATE INDEX idx_mkt_contacts_subscriber ON mkt_contacts (subscriber_id);
UPDATE mkt_contacts c SET subscriber_id = ns.id
FROM newsletter_subscribers ns
WHERE c.email IS NOT NULL AND c.email_norm = lower(btrim(ns.email));

-- ─── Base giuridica di prima ───────────────────────────────

ALTER TABLE mkt_contacts ADD COLUMN email_legal_basis TEXT NOT NULL DEFAULT 'consent';
UPDATE mkt_contacts SET email_legal_basis = CASE
    WHEN consent_basis <> 'double_optin' AND (customer_id IS NOT NULL OR lead_id IS NOT NULL) THEN 'soft_optin'
    WHEN consent_basis <> 'double_optin' AND audience_type = 'cold' THEN 'legitimate_interest_b2b'
    ELSE 'consent'
  END;
ALTER TABLE mkt_contacts ADD CONSTRAINT chk_mkt_contacts_email_legal_basis
  CHECK (email_legal_basis IN ('consent', 'legitimate_interest_b2b', 'soft_optin'));
CREATE INDEX idx_mkt_contacts_eligibility ON mkt_contacts (audience_type, email_consent, email_legal_basis);

ALTER TABLE mkt_lists ADD COLUMN default_legal_basis TEXT NOT NULL DEFAULT 'consent';
ALTER TABLE mkt_lists ADD CONSTRAINT chk_mkt_lists_legal_basis
  CHECK (default_legal_basis IN ('consent', 'legitimate_interest_b2b', 'soft_optin'));
ALTER TABLE mkt_forms ADD COLUMN default_legal_basis TEXT NOT NULL DEFAULT 'consent';
ALTER TABLE mkt_forms ADD CONSTRAINT chk_mkt_forms_legal_basis
  CHECK (default_legal_basis IN ('consent', 'legitimate_interest_b2b', 'soft_optin'));
ALTER TABLE mkt_forms ADD COLUMN double_optin BOOLEAN NOT NULL DEFAULT true;

-- ─── Lista di sistema ───────────────────────────────

UPDATE mkt_lists SET name = 'Newsletter · Palette di settore', updated_at = now()
WHERE system_key = 'newsletter';
DROP INDEX IF EXISTS uq_mkt_lists_system_key;
ALTER TABLE mkt_lists DROP COLUMN system_key;

-- ─── Regola del consenso ───────────────────────────────

DROP TABLE mkt_consent_migration_report;
DROP TABLE legacy_newsletter_tokens;

DROP TRIGGER mkt_contacts_consent_basis ON mkt_contacts;
DROP FUNCTION mkt_contacts_set_consent_basis();
DROP FUNCTION mkt_refresh_consent_basis();
DROP FUNCTION mkt_email_block_reason(mkt_contacts);
DROP FUNCTION mkt_email_opposed(mkt_contacts);
DROP FUNCTION mkt_consent_basis_of(mkt_contacts);
DROP FUNCTION mkt_is_buyer(uuid, uuid, uuid);

DROP INDEX IF EXISTS idx_mkt_contacts_consent;
ALTER TABLE mkt_contacts DROP CONSTRAINT chk_mkt_contacts_consent_basis;
ALTER TABLE mkt_contacts
  DROP COLUMN optin_confirmed_at,
  DROP COLUMN optin_confirmed_ip,
  DROP COLUMN optin_user_agent,
  DROP COLUMN consent_basis,
  DROP COLUMN consent_revoked_at,
  DROP COLUMN consent_revoked_via;
COMMENT ON COLUMN mkt_contacts.consent_ip IS NULL;

DELETE FROM schema_migrations WHERE version = '186_marketing_consenso.sql';
