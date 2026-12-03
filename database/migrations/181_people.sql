-- 181_people.sql — anagrafiche: una persona una volta sola (fase 5).
--
-- Prima la stessa persona esisteva in cinque posti scollegati: il contatto
-- del cliente (customers.contact_name/email/phone), ogni lead (uno nuovo a
-- ogni form o prenotazione, mai deduplicato), gli indirizzi di fatturazione
-- (billing_emails), le conversazioni WhatsApp (per cifre esatte, solo alla
-- creazione) e la posta. Il portale aveva un solo codice per azienda.
--
--   people             la persona: nome, email e telefono normalizzati
--                      (email unica quando c'è; il telefono è indice, non
--                      vincolo: un centralino condiviso non fonde due persone)
--   customer_people    ruoli della persona nel cliente (owner, billing,
--                      project, marketing) e il referente principale
--   portal_identities  un accesso al portale per persona e cliente (più
--                      utenti per azienda); i codici già dati restano validi
--   leads.person_id    ogni trattativa ha la sua persona (NOT NULL); con
--                      customer_id se la persona è già cliente (cliente che torna)
--
-- Compatibilità: customers.contact_name/email/phone e billing_emails restano
-- e chi li scrive (admin, Stripe, assistente, import, GDPR) aggiorna le
-- persone tramite trigger. I lead nuovi trovano o creano la loro persona da
-- soli (trigger), qualunque percorso li inserisca.

-- ─── Normalizzazione ───────────────────────────────

-- Email confrontabile: minuscola, senza spazi; NULL se non è un'email o se
-- è il segnaposto dell'anonimizzazione GDPR (erased-…@deleted.invalid).
CREATE OR REPLACE FUNCTION norm_email(e text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN lower(btrim(e)) ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' AND lower(btrim(e)) !~ '@deleted\.invalid$'
              THEN lower(btrim(e)) END
$$;

-- Telefono in E.164 (+39…): + o 00 iniziali = prefisso internazionale;
-- cellulari 3xx e fissi 0x senza prefisso = Italia; 11–15 cifre senza +
-- (come le salva WhatsApp) = prefisso già incluso. NULL se non si capisce.
CREATE OR REPLACE FUNCTION norm_phone(p text) RETURNS text
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  d text;
  intl boolean;
BEGIN
  IF p IS NULL THEN RETURN NULL; END IF;
  intl := btrim(p) LIKE '+%';
  d := regexp_replace(p, '[^0-9]', '', 'g');
  IF d = '' THEN RETURN NULL; END IF;
  IF NOT intl AND d LIKE '00%' THEN
    d := substr(d, 3);
    intl := true;
  END IF;
  IF intl THEN
    RETURN CASE WHEN length(d) BETWEEN 6 AND 15 THEN '+' || d END;
  END IF;
  IF d ~ '^3[0-9]{8,9}$' OR d ~ '^0[0-9]{5,10}$' THEN
    RETURN '+39' || d;
  END IF;
  IF length(d) BETWEEN 11 AND 15 THEN
    RETURN '+' || d;
  END IF;
  RETURN NULL;
END $$;

-- ─── Persone ───────────────────────────────

CREATE TABLE people (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name      text NOT NULL,
  email          text,
  phone          text,
  email_norm     text GENERATED ALWAYS AS (norm_email(email)) STORED,
  phone_e164     text GENERATED ALWAYS AS (norm_phone(phone)) STORED,
  notes          text,
  -- Da dove è arrivata la prima volta (form, booking, cliente, whatsapp...).
  source         text,
  anonymized_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX people_email_norm_key ON people (email_norm) WHERE email_norm IS NOT NULL;
CREATE INDEX people_phone_e164_idx ON people (phone_e164) WHERE phone_e164 IS NOT NULL;
CREATE INDEX people_full_name_idx ON people (lower(full_name));

COMMENT ON TABLE people IS 'Persone: una volta sola in tutto il gestionale (clienti, lead, portale, WhatsApp, posta, collaboratori).';

CREATE TRIGGER update_people_updated_at
  BEFORE UPDATE ON people
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Trova la persona per email, poi per telefono; altrimenti la crea. Completa
-- i dati mancanti (telefono, email su una persona nota solo per telefono,
-- nome al posto del segnaposto). Mai sovrascrive un dato già presente.
CREATE OR REPLACE FUNCTION upsert_person(p_name text, p_email text, p_phone text, p_source text DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  e text := norm_email(p_email);
  ph text := norm_phone(p_phone);
  nm text := NULLIF(btrim(COALESCE(p_name, '')), '');
  pid uuid;
BEGIN
  IF e IS NOT NULL THEN
    SELECT id INTO pid FROM people WHERE email_norm = e;
  END IF;
  IF pid IS NULL AND ph IS NOT NULL THEN
    -- Per telefono solo chi non ha un'email diversa: due email diverse sono due persone.
    SELECT id INTO pid FROM people
    WHERE phone_e164 = ph AND anonymized_at IS NULL AND (e IS NULL OR email_norm IS NULL)
    ORDER BY created_at LIMIT 1;
  END IF;
  IF pid IS NULL THEN
    INSERT INTO people (full_name, email, phone, source)
    VALUES (COALESCE(nm, split_part(e, '@', 1), ph, 'Senza nome'),
            CASE WHEN e IS NOT NULL THEN btrim(p_email) END,
            CASE WHEN ph IS NOT NULL THEN btrim(p_phone) END,
            p_source)
    ON CONFLICT (email_norm) WHERE email_norm IS NOT NULL DO UPDATE SET updated_at = now()
    RETURNING id INTO pid;
    RETURN pid;
  END IF;
  UPDATE people SET
    email = CASE WHEN email_norm IS NULL AND e IS NOT NULL THEN btrim(p_email) ELSE email END,
    phone = CASE WHEN phone_e164 IS NULL AND ph IS NOT NULL THEN btrim(p_phone) ELSE phone END,
    full_name = CASE
      WHEN nm IS NOT NULL AND (full_name = 'Senza nome' OR lower(full_name) = email_norm OR full_name = split_part(email_norm, '@', 1) OR full_name = phone_e164)
      THEN nm ELSE full_name END
  WHERE id = pid
    AND ((email_norm IS NULL AND e IS NOT NULL) OR (phone_e164 IS NULL AND ph IS NOT NULL)
         OR (nm IS NOT NULL AND nm <> full_name AND (full_name = 'Senza nome' OR lower(full_name) = email_norm OR full_name = split_part(email_norm, '@', 1) OR full_name = phone_e164)));
  RETURN pid;
END $$;

-- ─── Ruoli nel cliente ───────────────────────────────

ALTER TABLE customers ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'company';
ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_kind_check;
ALTER TABLE customers ADD CONSTRAINT customers_kind_check CHECK (kind IN ('company', 'individual'));
UPDATE customers SET kind = 'individual' WHERE NULLIF(btrim(COALESCE(company_name, '')), '') IS NULL;

CREATE TABLE customer_people (
  customer_id  uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  person_id    uuid NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  roles        text[] NOT NULL DEFAULT '{}'
               CHECK (roles <@ ARRAY['owner', 'billing', 'project', 'marketing']::text[]),
  is_primary   boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, person_id)
);
CREATE UNIQUE INDEX customer_people_one_primary ON customer_people (customer_id) WHERE is_primary;
CREATE INDEX customer_people_person_idx ON customer_people (person_id);

COMMENT ON TABLE customer_people IS 'Persone del cliente con i loro ruoli: owner, billing (destinatari delle fatture), project, marketing; un referente principale.';

-- ─── Accessi al portale (uno per persona) ───────────────────────────────

CREATE TABLE portal_identities (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id            uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  person_id              uuid NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  access_code_hash       text,
  access_code_prefix     text,
  access_code_rotated_at timestamptz,
  session_version        integer NOT NULL DEFAULT 1,
  revoked_at             timestamptz,
  last_login_at          timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer_id, person_id)
);
CREATE UNIQUE INDEX portal_identities_hash_key ON portal_identities (access_code_hash) WHERE access_code_hash IS NOT NULL;
CREATE INDEX portal_identities_prefix_idx ON portal_identities (access_code_prefix) WHERE access_code_prefix IS NOT NULL;
CREATE INDEX portal_identities_person_idx ON portal_identities (person_id);

COMMENT ON TABLE portal_identities IS 'Accesso al portale per persona e cliente: codice (hash bcrypt + prefisso), sessioni revocabili per persona.';

CREATE TRIGGER update_portal_identities_updated_at
  BEFORE UPDATE ON portal_identities
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE portal_login_tokens ADD COLUMN IF NOT EXISTS identity_id uuid REFERENCES portal_identities(id) ON DELETE CASCADE;
ALTER TABLE portal_login_events ADD COLUMN IF NOT EXISTS person_id uuid;

-- ─── Cliente → persone (trigger) ───────────────────────────────

-- Togli 'billing' da chi non è più tra i destinatari; il collegamento senza
-- ruoli, non principale e senza accesso al portale sparisce.
CREATE OR REPLACE FUNCTION customer_people_sync_billing(p_customer uuid, p_emails text[])
RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  e text;
  pid uuid;
  wanted text[] := ARRAY(SELECT DISTINCT norm_email(x) FROM unnest(COALESCE(p_emails, '{}')) x WHERE norm_email(x) IS NOT NULL);
BEGIN
  FOREACH e IN ARRAY wanted LOOP
    pid := upsert_person(NULL, e, NULL, 'billing');
    INSERT INTO customer_people (customer_id, person_id, roles)
    VALUES (p_customer, pid, ARRAY['billing'])
    ON CONFLICT (customer_id, person_id) DO UPDATE
      SET roles = CASE WHEN 'billing' = ANY (customer_people.roles) THEN customer_people.roles
                       ELSE customer_people.roles || 'billing'::text END;
  END LOOP;

  -- Due istruzioni: un UPDATE e un DELETE della stessa riga nello stesso
  -- statement (CTE) non si vedono a vicenda.
  UPDATE customer_people cp SET roles = array_remove(cp.roles, 'billing')
  FROM people p
  WHERE cp.customer_id = p_customer AND p.id = cp.person_id AND 'billing' = ANY (cp.roles)
    AND (p.email_norm IS NULL OR NOT (p.email_norm = ANY (wanted)));
  DELETE FROM customer_people cp
  WHERE cp.customer_id = p_customer AND cp.roles = '{}' AND NOT cp.is_primary
    AND NOT EXISTS (SELECT 1 FROM portal_identities pi WHERE pi.customer_id = p_customer AND pi.person_id = cp.person_id);
END $$;

-- Il referente principale segue contact_name/email/phone del cliente:
--  - email di una persona già nota → è lei (si completa nome/telefono);
--  - email nuova con lo stesso nome → la stessa persona ha cambiato email;
--  - email e nome nuovi → un'altra persona diventa il referente (la prima
--    resta collegata, senza essere più principale).
CREATE OR REPLACE FUNCTION customers_people_sync() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  cur uuid;
  cur_email text;
  target uuid;
  e_new text;
BEGIN
  IF NEW.anonymized_at IS NOT NULL THEN
    IF TG_OP = 'UPDATE' AND OLD.anonymized_at IS NULL THEN
      -- GDPR: le persone di questo solo cliente perdono i dati; accessi revocati.
      UPDATE people p SET full_name = 'Anonimizzato', email = NULL, phone = NULL, notes = NULL, anonymized_at = now()
      WHERE p.id IN (SELECT person_id FROM customer_people WHERE customer_id = NEW.id)
        AND p.anonymized_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM customer_people cp2 JOIN customers c2 ON c2.id = cp2.customer_id
          WHERE cp2.person_id = p.id AND cp2.customer_id <> NEW.id AND c2.anonymized_at IS NULL);
      UPDATE portal_identities
      SET access_code_hash = NULL, access_code_prefix = NULL, revoked_at = now(), session_version = session_version + 1
      WHERE customer_id = NEW.id;
    END IF;
    RETURN NULL;
  END IF;

  IF TG_OP = 'INSERT' OR NEW.contact_name IS DISTINCT FROM OLD.contact_name
     OR NEW.email IS DISTINCT FROM OLD.email OR NEW.phone IS DISTINCT FROM OLD.phone THEN
    SELECT cp.person_id, p.email_norm INTO cur, cur_email
    FROM customer_people cp JOIN people p ON p.id = cp.person_id
    WHERE cp.customer_id = NEW.id AND cp.is_primary;
    e_new := norm_email(NEW.email);

    IF cur IS NULL THEN
      IF e_new IS NOT NULL OR norm_phone(NEW.phone) IS NOT NULL OR NULLIF(btrim(NEW.contact_name), '') IS NOT NULL THEN
        target := upsert_person(NEW.contact_name, NEW.email, NEW.phone, 'customer');
      END IF;
    ELSIF e_new IS NOT NULL AND e_new IS DISTINCT FROM cur_email THEN
      SELECT id INTO target FROM people WHERE email_norm = e_new;
      IF target IS NULL THEN
        IF TG_OP = 'UPDATE' AND NEW.contact_name IS NOT DISTINCT FROM OLD.contact_name THEN
          UPDATE people SET email = btrim(NEW.email) WHERE id = cur;
          target := cur;
        ELSE
          target := upsert_person(NEW.contact_name, NEW.email, NEW.phone, 'customer');
        END IF;
      END IF;
    ELSE
      target := cur;
    END IF;

    IF target IS NOT NULL THEN
      IF target = cur AND TG_OP = 'UPDATE' THEN
        UPDATE people SET
          full_name = CASE WHEN NEW.contact_name IS DISTINCT FROM OLD.contact_name AND NULLIF(btrim(NEW.contact_name), '') IS NOT NULL
                           THEN btrim(NEW.contact_name) ELSE full_name END,
          phone = CASE WHEN NEW.phone IS DISTINCT FROM OLD.phone THEN NULLIF(btrim(COALESCE(NEW.phone, '')), '') ELSE phone END
        WHERE id = target
          AND ((NEW.contact_name IS DISTINCT FROM OLD.contact_name AND NULLIF(btrim(NEW.contact_name), '') IS NOT NULL)
               OR NEW.phone IS DISTINCT FROM OLD.phone);
      ELSE
        -- Persona trovata altrove: si completa, non si sovrascrive.
        PERFORM upsert_person(NEW.contact_name, NEW.email, NEW.phone, 'customer');
      END IF;
      IF cur IS DISTINCT FROM target THEN
        UPDATE customer_people SET is_primary = false WHERE customer_id = NEW.id AND is_primary;
      END IF;
      INSERT INTO customer_people (customer_id, person_id, roles, is_primary)
      VALUES (NEW.id, target, ARRAY['owner'], true)
      ON CONFLICT (customer_id, person_id) DO UPDATE
        SET is_primary = true,
            roles = CASE WHEN 'owner' = ANY (customer_people.roles) THEN customer_people.roles
                         ELSE customer_people.roles || 'owner'::text END;
    END IF;
  END IF;

  IF TG_OP = 'INSERT' OR NEW.billing_emails IS DISTINCT FROM OLD.billing_emails THEN
    PERFORM customer_people_sync_billing(NEW.id, NEW.billing_emails);
  END IF;

  -- Codice del portale scritto ancora sul cliente (SQL di prima della 181):
  -- diventa l'accesso del referente principale.
  IF (TG_OP = 'INSERT' AND NEW.portal_access_code_hash IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND NEW.portal_access_code_hash IS DISTINCT FROM OLD.portal_access_code_hash) THEN
    SELECT person_id INTO cur FROM customer_people WHERE customer_id = NEW.id AND is_primary;
    IF cur IS NOT NULL THEN
      IF NEW.portal_access_code_hash IS NOT NULL THEN
        INSERT INTO portal_identities (customer_id, person_id, access_code_hash, access_code_prefix, access_code_rotated_at)
        VALUES (NEW.id, cur, NEW.portal_access_code_hash, NEW.portal_access_code_prefix, COALESCE(NEW.portal_access_code_rotated_at, now()))
        ON CONFLICT (customer_id, person_id) DO UPDATE SET
          access_code_hash = EXCLUDED.access_code_hash, access_code_prefix = EXCLUDED.access_code_prefix,
          access_code_rotated_at = EXCLUDED.access_code_rotated_at, revoked_at = NULL,
          session_version = portal_identities.session_version + 1;
      ELSE
        UPDATE portal_identities SET access_code_hash = NULL, access_code_prefix = NULL, session_version = session_version + 1
        WHERE customer_id = NEW.id AND person_id = cur;
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END $$;

-- ─── Backfill dei clienti ───────────────────────────────

DO $$
DECLARE
  c record;
BEGIN
  FOR c IN SELECT * FROM customers ORDER BY created_at NULLS FIRST, id LOOP
    IF c.anonymized_at IS NULL THEN
      IF norm_email(c.email) IS NOT NULL OR norm_phone(c.phone) IS NOT NULL OR NULLIF(btrim(c.contact_name), '') IS NOT NULL THEN
        INSERT INTO customer_people (customer_id, person_id, roles, is_primary)
        VALUES (c.id, upsert_person(c.contact_name, c.email, c.phone, 'customer'), ARRAY['owner'], true)
        ON CONFLICT (customer_id, person_id) DO UPDATE SET is_primary = true;
      END IF;
      PERFORM customer_people_sync_billing(c.id, c.billing_emails);
    END IF;
  END LOOP;
END $$;

CREATE TRIGGER customers_people_sync
  AFTER INSERT OR UPDATE OF contact_name, email, phone, billing_emails, anonymized_at, portal_access_code_hash ON customers
  FOR EACH ROW EXECUTE FUNCTION customers_people_sync();

-- I codici del portale già consegnati restano validi: passano al referente.
INSERT INTO portal_identities (customer_id, person_id, access_code_hash, access_code_prefix, access_code_rotated_at, session_version)
SELECT c.id, cp.person_id, c.portal_access_code_hash, c.portal_access_code_prefix, c.portal_access_code_rotated_at, c.session_version
FROM customers c
JOIN customer_people cp ON cp.customer_id = c.id AND cp.is_primary
WHERE c.portal_access_code_hash IS NOT NULL AND c.anonymized_at IS NULL
ON CONFLICT (customer_id, person_id) DO NOTHING;

-- ─── Trattative ───────────────────────────────

ALTER TABLE leads ADD COLUMN IF NOT EXISTS person_id uuid REFERENCES people(id) ON DELETE RESTRICT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES customers(id) ON DELETE SET NULL;
-- La persona era già cliente quando è arrivata la trattativa (diverso da una
-- trattativa che diventa cliente con la conversione).
ALTER TABLE leads ADD COLUMN IF NOT EXISTS is_returning boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS leads_person_id_idx ON leads (person_id);
CREATE INDEX IF NOT EXISTS leads_customer_id_idx ON leads (customer_id);

DO $$
DECLARE
  n integer;
BEGIN
  UPDATE leads SET status = 'new' WHERE status IS NULL OR status NOT IN ('new', 'contacted', 'proposal', 'negotiation', 'won', 'lost');
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN RAISE NOTICE '181: % trattative con stato non valido riportate a new', n; END IF;
END $$;
ALTER TABLE leads ALTER COLUMN status SET DEFAULT 'new';
ALTER TABLE leads ALTER COLUMN status SET NOT NULL;
ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_status_check;
ALTER TABLE leads ADD CONSTRAINT leads_status_check CHECK (status IN ('new', 'contacted', 'proposal', 'negotiation', 'won', 'lost'));

-- Persona di ogni trattativa (anonimizzate: una persona anonima ciascuna).
UPDATE leads SET person_id = CASE
    WHEN anonymized_at IS NOT NULL THEN NULL
    ELSE upsert_person(name, email, phone, 'lead:' || COALESCE(source, 'manual'))
  END
WHERE person_id IS NULL;
DO $$
DECLARE
  l record;
  pid uuid;
BEGIN
  FOR l IN SELECT id FROM leads WHERE person_id IS NULL LOOP
    INSERT INTO people (full_name, source, anonymized_at) VALUES ('Anonimizzato', 'lead', now()) RETURNING id INTO pid;
    UPDATE leads SET person_id = pid WHERE id = l.id;
  END LOOP;
END $$;
ALTER TABLE leads ALTER COLUMN person_id SET NOT NULL;

-- Cliente della trattativa: quello della conversione, o quello della persona (cliente che torna).
UPDATE leads l SET customer_id = l.converted_customer_id WHERE l.customer_id IS NULL AND l.converted_customer_id IS NOT NULL;
UPDATE leads l SET customer_id = (
  SELECT cp.customer_id FROM customer_people cp JOIN customers c ON c.id = cp.customer_id
  WHERE cp.person_id = l.person_id AND c.anonymized_at IS NULL
  ORDER BY cp.is_primary DESC, cp.created_at LIMIT 1)
WHERE l.customer_id IS NULL AND l.anonymized_at IS NULL;
UPDATE leads l SET is_returning = true
FROM customers c
WHERE c.id = l.customer_id AND c.created_at < l.created_at - interval '1 day'
  AND (l.converted_customer_id IS NULL OR l.converted_customer_id = l.customer_id);

-- Ogni lead inserito o modificato da qualunque percorso trova la sua persona.
CREATE OR REPLACE FUNCTION leads_attach_person() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.anonymized_at IS NOT NULL THEN
    IF TG_OP = 'UPDATE' AND OLD.anonymized_at IS NULL THEN
      -- La persona perde i dati se non è legata ad altro (cliente o altra trattativa attiva).
      UPDATE people p SET full_name = 'Anonimizzato', email = NULL, phone = NULL, notes = NULL, anonymized_at = now()
      WHERE p.id = NEW.person_id AND p.anonymized_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM customer_people cp JOIN customers c ON c.id = cp.customer_id
                        WHERE cp.person_id = p.id AND c.anonymized_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM leads l2 WHERE l2.person_id = p.id AND l2.id <> NEW.id AND l2.anonymized_at IS NULL);
    ELSIF NEW.person_id IS NULL THEN
      INSERT INTO people (full_name, source, anonymized_at) VALUES ('Anonimizzato', 'lead', now()) RETURNING id INTO NEW.person_id;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.person_id IS NULL
     OR (TG_OP = 'UPDATE' AND (norm_email(NEW.email) IS DISTINCT FROM norm_email(OLD.email)
                               OR norm_phone(NEW.phone) IS DISTINCT FROM norm_phone(OLD.phone))
         AND (norm_email(NEW.email) IS NOT NULL OR norm_phone(NEW.phone) IS NOT NULL)) THEN
    NEW.person_id := upsert_person(NEW.name, NEW.email, NEW.phone, 'lead:' || COALESCE(NEW.source, 'manual'));
  END IF;
  IF NEW.customer_id IS NULL THEN
    IF NEW.converted_customer_id IS NOT NULL THEN
      NEW.customer_id := NEW.converted_customer_id;
    ELSE
      NEW.customer_id := (
        SELECT cp.customer_id FROM customer_people cp JOIN customers c ON c.id = cp.customer_id
        WHERE cp.person_id = NEW.person_id AND c.anonymized_at IS NULL
        ORDER BY cp.is_primary DESC, cp.created_at LIMIT 1);
      -- Trovato dalla persona all'arrivo: è un cliente che torna.
      IF TG_OP = 'INSERT' AND NEW.customer_id IS NOT NULL THEN NEW.is_returning := true; END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER leads_attach_person
  BEFORE INSERT OR UPDATE OF name, email, phone, person_id, customer_id, converted_customer_id, anonymized_at ON leads
  FOR EACH ROW EXECUTE FUNCTION leads_attach_person();

-- Il messaggio del form sa in quale trattativa è finito (nuova o aperta riusata).
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS lead_id uuid REFERENCES leads(id) ON DELETE SET NULL;
UPDATE contacts ct SET lead_id = l.id FROM leads l
WHERE ct.lead_id IS NULL AND l.source = 'website_form' AND l.source_id = ct.id::text;

-- ─── WhatsApp, collaboratori, marketing ───────────────────────────────

ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS person_id uuid REFERENCES people(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS whatsapp_conversations_person_idx ON whatsapp_conversations (person_id);
UPDATE whatsapp_conversations w SET person_id = COALESCE(
  (SELECT cp.person_id FROM customer_people cp WHERE cp.customer_id = w.customer_id AND cp.is_primary
     AND EXISTS (SELECT 1 FROM people p WHERE p.id = cp.person_id AND p.phone_e164 = norm_phone(w.phone))),
  (SELECT l.person_id FROM leads l WHERE l.id = w.lead_id),
  (SELECT p.id FROM people p WHERE p.phone_e164 = norm_phone(w.phone) AND p.anonymized_at IS NULL ORDER BY p.created_at LIMIT 1))
WHERE w.person_id IS NULL AND COALESCE(w.is_group, false) = false;

ALTER TABLE collaborators ADD COLUMN IF NOT EXISTS person_id uuid REFERENCES people(id) ON DELETE SET NULL;
UPDATE collaborators SET person_id = upsert_person(COALESCE(name, contact_name), email, phone, 'collaborator')
WHERE person_id IS NULL AND (norm_email(email) IS NOT NULL OR norm_phone(phone) IS NOT NULL);

-- Colonne della v1 dei collaboratori (anagrafica copiata dai clienti, Stripe):
-- la v2 usa name/company, la rotta v1 non è più montata.
UPDATE collaborators SET name = COALESCE(NULLIF(name, ''), contact_name), company = COALESCE(NULLIF(company, ''), company_name)
WHERE (name IS NULL OR name = '') OR (company IS NULL AND company_name IS NOT NULL);
-- client_projects_view leggeva le colonne v1: ora name/company della v2.
CREATE OR REPLACE VIEW client_projects_view AS
SELECT cp.id,
    cp.customer_id,
    cp.assigned_to,
    cp.subscription_id,
    cp.name,
    cp.description,
    cp.project_type,
    cp.status,
    cp.priority,
    cp.start_date,
    cp.target_end_date,
    cp.actual_end_date,
    cp.budget_amount,
    cp.estimated_hours,
    cp.actual_hours,
    cp.hourly_rate,
    cp.currency,
    cp.staging_url,
    cp.production_url,
    cp.repo_url,
    cp.figma_url,
    cp.progress_percentage,
    cp.visible_to_client,
    cp.client_notes,
    cp.tags,
    cp.metadata,
    cp.created_at,
    cp.updated_at,
    cp.deleted_at,
    cp.collaborator_id,
    cp.project_category,
    cp.referred_by,
    cp.pipeline_steps,
    cp.current_step,
    cp.internal_notes,
    cu.contact_name AS customer_name,
    cu.company_name AS customer_company,
    cu.email AS customer_email,
    p.email AS assignee_email,
    co.name AS collaborator_name,
    co.company AS collaborator_company,
    co.email AS collaborator_email,
    COALESCE(ts.total_tasks, 0) AS total_tasks,
    COALESCE(ts.completed_tasks, 0) AS completed_tasks,
    COALESCE(ms.total_milestones, 0) AS total_milestones,
    COALESCE(ms.completed_milestones, 0) AS completed_milestones,
        CASE
            WHEN cp.target_end_date IS NOT NULL AND cp.target_end_date < CURRENT_DATE AND (cp.status <> ALL (ARRAY['completed'::project_status, 'cancelled'::project_status])) THEN true
            ELSE false
        END AS is_overdue
   FROM client_projects cp
     LEFT JOIN customers cu ON cu.id = cp.customer_id
     LEFT JOIN profiles p ON p.id = cp.assigned_to
     LEFT JOIN collaborators co ON co.id = cp.collaborator_id
     LEFT JOIN LATERAL ( SELECT count(*)::integer AS total_tasks,
            count(*) FILTER (WHERE project_tasks.status = 'done'::task_status)::integer AS completed_tasks
           FROM project_tasks
          WHERE project_tasks.project_id = cp.id) ts ON true
     LEFT JOIN LATERAL ( SELECT count(*)::integer AS total_milestones,
            count(*) FILTER (WHERE project_milestones.status = 'completed'::text)::integer AS completed_milestones
           FROM project_milestones
          WHERE project_milestones.project_id = cp.id) ms ON true;

ALTER TABLE collaborators
  DROP COLUMN IF EXISTS contact_name,
  DROP COLUMN IF EXISTS company_name,
  DROP COLUMN IF EXISTS stripe_customer_id,
  DROP COLUMN IF EXISTS billing_address,
  DROP COLUMN IF EXISTS tags,
  DROP COLUMN IF EXISTS total_revenue,
  DROP COLUMN IF EXISTS lifetime_value;

-- Marketing: si collega a una persona nota, non ne crea (il consenso resta qui).
ALTER TABLE mkt_contacts ADD COLUMN IF NOT EXISTS person_id uuid REFERENCES people(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS mkt_contacts_person_idx ON mkt_contacts (person_id);
UPDATE mkt_contacts m SET person_id = COALESCE(
  (SELECT id FROM people p WHERE p.email_norm = norm_email(m.email)),
  (SELECT id FROM people p WHERE m.email IS NULL AND p.phone_e164 = norm_phone(m.phone) ORDER BY p.created_at LIMIT 1))
WHERE m.person_id IS NULL;

CREATE OR REPLACE FUNCTION mkt_contacts_attach_person() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.person_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.email IS DISTINCT FROM OLD.email) THEN
    NEW.person_id := COALESCE(
      (SELECT id FROM people p WHERE p.email_norm = norm_email(NEW.email)),
      CASE WHEN norm_email(NEW.email) IS NULL THEN
        (SELECT id FROM people p WHERE p.phone_e164 = norm_phone(NEW.phone) ORDER BY p.created_at LIMIT 1) END,
      CASE WHEN TG_OP = 'UPDATE' AND NEW.email IS NOT DISTINCT FROM OLD.email THEN OLD.person_id END);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mkt_contacts_attach_person
  BEFORE INSERT OR UPDATE OF email, phone, person_id ON mkt_contacts
  FOR EACH ROW EXECUTE FUNCTION mkt_contacts_attach_person();

-- ─── Note del cliente → note ───────────────────────────────

-- Le note della scheda cliente diventano note collegate al cliente (stessa
-- tabella delle note del Second Brain): una sola lista, ricercabile.
INSERT INTO notes (title, raw_markdown, source, tags, linked_type, linked_id, created_at, updated_at)
SELECT COALESCE(NULLIF(left(btrim(regexp_replace(split_part(btrim(content), E'\n', 1), '^#+\s*', '')), 80), ''), 'Nota'),
       content, 'customer_note', ARRAY[COALESCE(type, 'note')], 'customer', customer_id,
       COALESCE(created_at, now()), COALESCE(created_at, now())
FROM customer_notes;
DROP TABLE customer_notes;
