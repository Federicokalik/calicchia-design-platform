-- Rollback di 181_people.sql: persone, ruoli, accessi al portale per
-- persona, persona e cliente sulle trattative; le note del cliente tornano
-- in customer_notes.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f database/migrations/down/181_people.down.sql
--
-- ATTENZIONE: gli accessi al portale creati dopo la 181 per persone diverse
-- dal referente si perdono (resta il codice del cliente, se c'era); i
-- collegamenti persona → WhatsApp/collaboratori/marketing si perdono.

CREATE TABLE IF NOT EXISTS customer_notes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  content     text NOT NULL,
  type        text DEFAULT 'note',
  created_at  timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_customer_notes_customer ON customer_notes(customer_id);
INSERT INTO customer_notes (customer_id, content, type, created_at)
SELECT n.linked_id, COALESCE(n.raw_markdown, n.title), COALESCE(n.tags[1], 'note'), n.created_at
FROM notes n JOIN customers c ON c.id = n.linked_id
WHERE n.source = 'customer_note' AND n.linked_type = 'customer' AND n.deleted_at IS NULL;
DELETE FROM notes WHERE source = 'customer_note';

DROP TRIGGER IF EXISTS mkt_contacts_attach_person ON mkt_contacts;
DROP FUNCTION IF EXISTS mkt_contacts_attach_person();
ALTER TABLE mkt_contacts DROP COLUMN IF EXISTS person_id;
ALTER TABLE collaborators DROP COLUMN IF EXISTS person_id;
-- Colonne v1 dei collaboratori (i valori Stripe e i totali non tornano).
ALTER TABLE collaborators
  ADD COLUMN IF NOT EXISTS contact_name text,
  ADD COLUMN IF NOT EXISTS company_name text,
  ADD COLUMN IF NOT EXISTS stripe_customer_id text UNIQUE,
  ADD COLUMN IF NOT EXISTS billing_address jsonb,
  ADD COLUMN IF NOT EXISTS tags jsonb DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS total_revenue numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS lifetime_value numeric DEFAULT 0;
UPDATE collaborators SET contact_name = name, company_name = company;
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
    co.contact_name AS collaborator_name,
    co.company_name AS collaborator_company,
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
ALTER TABLE whatsapp_conversations DROP COLUMN IF EXISTS person_id;

DROP TRIGGER IF EXISTS leads_attach_person ON leads;
DROP FUNCTION IF EXISTS leads_attach_person();
ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_status_check;
ALTER TABLE leads ALTER COLUMN status DROP NOT NULL;
ALTER TABLE leads DROP COLUMN IF EXISTS customer_id;
ALTER TABLE leads DROP COLUMN IF EXISTS is_returning;
ALTER TABLE contacts DROP COLUMN IF EXISTS lead_id;
ALTER TABLE leads DROP COLUMN IF EXISTS person_id;

-- Il codice del referente torna sul cliente (se nel frattempo è stato ruotato).
UPDATE customers c SET
  portal_access_code_hash = pi.access_code_hash,
  portal_access_code_prefix = pi.access_code_prefix,
  portal_access_code_rotated_at = pi.access_code_rotated_at,
  session_version = GREATEST(c.session_version, pi.session_version)
FROM portal_identities pi
JOIN customer_people cp ON cp.customer_id = pi.customer_id AND cp.person_id = pi.person_id AND cp.is_primary
WHERE pi.customer_id = c.id AND pi.access_code_hash IS NOT NULL AND pi.revoked_at IS NULL;

DROP TRIGGER IF EXISTS customers_people_sync ON customers;
DROP FUNCTION IF EXISTS customers_people_sync();
DROP FUNCTION IF EXISTS customer_people_sync_billing(uuid, text[]);

ALTER TABLE portal_login_events DROP COLUMN IF EXISTS person_id;
ALTER TABLE portal_login_tokens DROP COLUMN IF EXISTS identity_id;
DROP TABLE IF EXISTS portal_identities;
DROP TABLE IF EXISTS customer_people;
ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_kind_check;
ALTER TABLE customers DROP COLUMN IF EXISTS kind;

DROP FUNCTION IF EXISTS upsert_person(text, text, text, text);
DROP TABLE IF EXISTS people;
DROP FUNCTION IF EXISTS norm_phone(text);
DROP FUNCTION IF EXISTS norm_email(text);

DELETE FROM schema_migrations WHERE version = '181_people.sql';
