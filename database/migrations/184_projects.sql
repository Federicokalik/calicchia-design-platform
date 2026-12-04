-- 184_projects.sql — progetti: stati espliciti, fasi, canali dei messaggi, cestino (fase 7).
--
-- Prima:
--   - stato libero su 8 valori (proposal/approved/in_progress quasi uguali),
--     il portale mostrava anche bozze, annullati e progetti in pausa;
--   - tre modi di dire "fase": pipeline_steps/current_step (array di nomi +
--     indice), project_milestones (mai usate a mano) e i prefissi "M1:" nei
--     titoli dei task;
--   - project_comments.is_internal + un evento di timeline 'message' scritto
--     a mano per ogni messaggio (doppia scrittura, senza transazione);
--   - nessun cestino: deleted_at c'era ma il trigger di audit del soft delete
--     scriveva azioni che audit_logs rifiuta, quindi ogni soft delete falliva.
--
-- Dopo:
--   client_projects.status   draft → active → review → completed, più
--                            on_hold e cancelled (CHECK; le transizioni le
--                            valida lib/projects/status.ts)
--   project_phases           le fasi del progetto; i task hanno phase_id
--   project_phase_import     pipeline_steps e current_step di prima, per la
--                            proposta di fasi che l'admin conferma progetto per
--                            progetto (con i prefissi "M1:" dei task)
--   project_comments.channel 'client' (portale) o 'internal'
--   cestino                  deleted_at + eliminazione definitiva (purge)

-- ─── 1. Audit del soft delete ───────────────────────────────
-- audit_logs_action_check ammette solo INSERT/UPDATE/DELETE/EXPORT/IMPORT:
-- l'evento è un UPDATE, cestino e ripristino vanno nei metadata (come il
-- dunning). Prima ogni UPDATE di deleted_at falliva su customers, blog_posts,
-- projects, invoices, client_projects e domains.
CREATE OR REPLACE FUNCTION audit_soft_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    INSERT INTO audit_logs (action, table_name, record_id, old_data, new_data, changed_fields, metadata)
    VALUES ('UPDATE', TG_TABLE_NAME, NEW.id::text, to_jsonb(OLD), to_jsonb(NEW), ARRAY['deleted_at'],
            jsonb_build_object('soft_delete', 'trash'));
  ELSIF NEW.deleted_at IS NULL AND OLD.deleted_at IS NOT NULL THEN
    INSERT INTO audit_logs (action, table_name, record_id, old_data, new_data, changed_fields, metadata)
    VALUES ('UPDATE', TG_TABLE_NAME, NEW.id::text, to_jsonb(OLD), to_jsonb(NEW), ARRAY['deleted_at'],
            jsonb_build_object('soft_delete', 'restore'));
  END IF;
  RETURN NEW;
END $$;

-- ─── 2. Viste che dipendono da status, pipeline_steps e milestone ───────────────────────────────
DROP VIEW IF EXISTS portal_projects;      -- mai usata
DROP VIEW IF EXISTS client_projects_view; -- ricreata in fondo

-- ─── 3. Stati espliciti ───────────────────────────────
ALTER TABLE client_projects ALTER COLUMN status DROP DEFAULT;
ALTER TABLE client_projects ALTER COLUMN status TYPE text USING (
  CASE status::text
    WHEN 'proposal' THEN 'draft'
    WHEN 'approved' THEN 'active'
    WHEN 'in_progress' THEN 'active'
    ELSE status::text
  END
);
UPDATE client_projects SET status = 'draft' WHERE status IS NULL;
ALTER TABLE client_projects ALTER COLUMN status SET DEFAULT 'draft';
ALTER TABLE client_projects ALTER COLUMN status SET NOT NULL;
ALTER TABLE client_projects ADD CONSTRAINT client_projects_status_check
  CHECK (status IN ('draft', 'active', 'review', 'completed', 'on_hold', 'cancelled'));
ALTER TABLE client_projects ADD COLUMN IF NOT EXISTS status_changed_at timestamptz;
DROP TYPE IF EXISTS project_status;

-- ─── 4. Fasi ───────────────────────────────
CREATE TABLE project_phases (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id         uuid NOT NULL REFERENCES client_projects(id) ON DELETE CASCADE,
  position           int NOT NULL CHECK (position >= 0),
  name               text NOT NULL CHECK (btrim(name) <> ''),
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'completed')),
  starts_on          date,
  due_on             date,
  completed_at       timestamptz,
  visible_to_client  boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, position) DEFERRABLE INITIALLY DEFERRED,
  CHECK (due_on IS NULL OR starts_on IS NULL OR due_on >= starts_on)
);
CREATE INDEX idx_project_phases_project ON project_phases (project_id, position);

ALTER TABLE project_tasks ADD COLUMN phase_id uuid REFERENCES project_phases(id) ON DELETE SET NULL;
CREATE INDEX idx_project_tasks_phase ON project_tasks (phase_id) WHERE phase_id IS NOT NULL;

-- Le milestone (create dai preventivi firmati in F6) sono già fasi: stessi id.
INSERT INTO project_phases (id, project_id, position, name, status, due_on, completed_at, visible_to_client, created_at)
SELECT m.id, m.project_id,
       (row_number() OVER (PARTITION BY m.project_id ORDER BY m.sort_order NULLS LAST, m.created_at) - 1)::int,
       m.name,
       CASE m.status WHEN 'completed' THEN 'completed' WHEN 'skipped' THEN 'completed' WHEN 'in_progress' THEN 'active' ELSE 'pending' END,
       m.due_date, m.completed_at, COALESCE(m.visible_to_client, true), COALESCE(m.created_at, now())
FROM project_milestones m;
UPDATE project_tasks SET phase_id = milestone_id WHERE milestone_id IS NOT NULL;

-- Traduzioni del portale (stesso schema campo/valore della 078): il nome
-- delle milestone passa alle fasi (la descrizione non esiste più).
CREATE TABLE project_phases_translations (
  phase_id     uuid NOT NULL REFERENCES project_phases(id) ON DELETE CASCADE,
  locale       varchar(5) NOT NULL,
  field_name   varchar(64) NOT NULL,
  field_value  text NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (phase_id, locale, field_name)
);
CREATE INDEX idx_project_phases_translations_locale ON project_phases_translations (locale);
INSERT INTO project_phases_translations (phase_id, locale, field_name, field_value, updated_at)
SELECT milestone_id, locale, field_name, field_value, updated_at
FROM project_milestones_translations
WHERE field_name = 'name';

-- pipeline_steps e i prefissi dei task non diventano fasi da soli: i nomi non
-- combaciano (es. 6 passi e prefissi M0…M8). Restano qui per la proposta di
-- fasi che l'admin conferma progetto per progetto (lib/projects/phases.ts).
CREATE TABLE project_phase_import (
  project_id      uuid PRIMARY KEY REFERENCES client_projects(id) ON DELETE CASCADE,
  pipeline_steps  jsonb NOT NULL DEFAULT '[]'::jsonb,
  current_step    int NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  applied_at      timestamptz,
  dismissed_at    timestamptz
);

INSERT INTO project_phase_import (project_id, pipeline_steps, current_step)
SELECT cp.id,
       CASE
         WHEN jsonb_typeof(cp.pipeline_steps) = 'array' THEN cp.pipeline_steps
         WHEN jsonb_typeof(cp.pipeline_steps) = 'string' THEN COALESCE(
           (SELECT CASE WHEN jsonb_typeof(x) = 'array' THEN x END
            FROM (SELECT (cp.pipeline_steps #>> '{}')::jsonb AS x) s), '[]'::jsonb)
         ELSE '[]'::jsonb
       END,
       COALESCE(cp.current_step, 0)
FROM client_projects cp
WHERE NOT EXISTS (SELECT 1 FROM project_phases ph WHERE ph.project_id = cp.id)
  AND (
    (jsonb_typeof(cp.pipeline_steps) = 'array' AND jsonb_array_length(cp.pipeline_steps) > 0)
    OR jsonb_typeof(cp.pipeline_steps) = 'string'
    OR EXISTS (SELECT 1 FROM project_tasks t WHERE t.project_id = cp.id
               AND t.title ~ '^\s*[A-Za-z]{1,3}\s?\d{1,2}\s*[:.\-–—]')
  );

ALTER TABLE project_tasks DROP COLUMN milestone_id;
DROP TABLE IF EXISTS project_milestones_translations;
DROP TABLE project_milestones;
ALTER TABLE client_projects DROP COLUMN pipeline_steps, DROP COLUMN current_step;
DROP TABLE IF EXISTS project_files;  -- mai usata

-- ─── 5. Canali dei messaggi ───────────────────────────────
ALTER TABLE project_comments
  ADD COLUMN channel text NOT NULL DEFAULT 'internal' CHECK (channel IN ('client', 'internal'));
UPDATE project_comments SET channel = 'client' WHERE NOT COALESCE(is_internal, true) AND task_id IS NULL;
-- Policy RLS dell'era Supabase (RLS disattivata, DB-07) che leggono is_internal.
DROP POLICY IF EXISTS "Clients view non-internal comments" ON project_comments;
DROP POLICY IF EXISTS "Clients insert comments" ON project_comments;
ALTER TABLE project_comments DROP COLUMN is_internal;
CREATE INDEX IF NOT EXISTS idx_project_comments_channel ON project_comments (project_id, channel, created_at);

-- Gli eventi 'message' della timeline duplicavano i messaggi: ora la timeline
-- li legge da project_comments.
DELETE FROM timeline_events WHERE type = 'message';

-- ─── 6. Cestino ───────────────────────────────
-- Una trattativa convertita non blocca più l'eliminazione definitiva.
ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_converted_project_id_fkey;
ALTER TABLE leads ADD CONSTRAINT leads_converted_project_id_fkey
  FOREIGN KEY (converted_project_id) REFERENCES client_projects(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_client_projects_trash ON client_projects (deleted_at) WHERE deleted_at IS NOT NULL;

-- ─── 7. Vista dei progetti (senza cestino) ───────────────────────────────
CREATE VIEW client_projects_view AS
SELECT cp.id, cp.customer_id, cp.assigned_to, cp.subscription_id, cp.name, cp.description,
       cp.project_type, cp.status, cp.status_changed_at, cp.priority, cp.start_date, cp.target_end_date,
       cp.actual_end_date, cp.budget_amount, cp.estimated_hours, cp.actual_hours, cp.hourly_rate,
       cp.currency, cp.staging_url, cp.production_url, cp.repo_url, cp.figma_url,
       cp.progress_percentage, cp.visible_to_client, cp.client_notes, cp.tags, cp.metadata,
       cp.created_at, cp.updated_at, cp.deleted_at, cp.collaborator_id, cp.project_category,
       cp.referred_by, cp.internal_notes,
       cu.contact_name AS customer_name, cu.company_name AS customer_company, cu.email AS customer_email,
       p.email AS assignee_email,
       co.name AS collaborator_name, co.company AS collaborator_company, co.email AS collaborator_email,
       COALESCE(ts.total_tasks, 0) AS total_tasks,
       COALESCE(ts.completed_tasks, 0) AS completed_tasks,
       COALESCE(ps.total_phases, 0) AS total_phases,
       COALESCE(ps.completed_phases, 0) AS completed_phases,
       ps.current_phase,
       (cp.target_end_date IS NOT NULL AND cp.target_end_date < CURRENT_DATE
        AND cp.status NOT IN ('completed', 'cancelled')) AS is_overdue
FROM client_projects cp
LEFT JOIN customers cu ON cu.id = cp.customer_id
LEFT JOIN profiles p ON p.id = cp.assigned_to
LEFT JOIN collaborators co ON co.id = cp.collaborator_id
LEFT JOIN LATERAL (
  SELECT count(*)::int AS total_tasks,
         count(*) FILTER (WHERE status = 'done')::int AS completed_tasks
  FROM project_tasks WHERE project_id = cp.id
) ts ON true
LEFT JOIN LATERAL (
  SELECT count(*)::int AS total_phases,
         count(*) FILTER (WHERE status = 'completed')::int AS completed_phases,
         (SELECT name FROM project_phases a WHERE a.project_id = cp.id AND a.status = 'active' ORDER BY position LIMIT 1) AS current_phase
  FROM project_phases WHERE project_id = cp.id
) ps ON true
WHERE cp.deleted_at IS NULL;

COMMENT ON VIEW client_projects_view IS 'Progetti fuori dal cestino, con conteggi di task e fasi (184).';
