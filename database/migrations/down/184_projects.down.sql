-- Down di 184_projects.sql. Le fasi tornano milestone, i passi tornano da
-- project_phase_import, il canale torna is_internal. Gli eventi 'message'
-- cancellati dalla timeline non tornano (erano copie dei messaggi).

DROP VIEW IF EXISTS client_projects_view;

ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_converted_project_id_fkey;
ALTER TABLE leads ADD CONSTRAINT leads_converted_project_id_fkey
  FOREIGN KEY (converted_project_id) REFERENCES client_projects(id);
DROP INDEX IF EXISTS idx_client_projects_trash;

ALTER TABLE project_comments ADD COLUMN is_internal boolean DEFAULT false;
UPDATE project_comments SET is_internal = (channel = 'internal');
DROP INDEX IF EXISTS idx_project_comments_channel;
ALTER TABLE project_comments DROP COLUMN channel;

CREATE TABLE project_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES client_projects(id) ON DELETE CASCADE,
  name text NOT NULL,
  file_url text NOT NULL,
  created_at timestamptz DEFAULT now()
);

ALTER TABLE client_projects ADD COLUMN pipeline_steps jsonb DEFAULT '[]'::jsonb, ADD COLUMN current_step int DEFAULT 0;
UPDATE client_projects cp SET pipeline_steps = i.pipeline_steps, current_step = i.current_step
FROM project_phase_import i WHERE i.project_id = cp.id;

CREATE TABLE project_milestones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES client_projects(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text,
  due_date date,
  completed_at timestamptz,
  status text DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'skipped')),
  sort_order int DEFAULT 0,
  visible_to_client boolean DEFAULT true,
  deliverables jsonb DEFAULT '[]',
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
CREATE INDEX idx_milestones_project ON project_milestones(project_id);
INSERT INTO project_milestones (id, project_id, name, due_date, completed_at, status, sort_order, visible_to_client, created_at)
SELECT id, project_id, name, due_on, completed_at,
       CASE status WHEN 'completed' THEN 'completed' WHEN 'active' THEN 'in_progress' ELSE 'pending' END,
       position, visible_to_client, created_at
FROM project_phases;
CREATE TABLE project_milestones_translations (
  milestone_id UUID NOT NULL REFERENCES project_milestones(id) ON DELETE CASCADE,
  locale VARCHAR(5) NOT NULL,
  field_name VARCHAR(64) NOT NULL,
  field_value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (milestone_id, locale, field_name)
);
CREATE INDEX idx_project_milestones_translations_locale ON project_milestones_translations(locale);
CREATE INDEX idx_project_milestones_translations_milestone ON project_milestones_translations(milestone_id);
INSERT INTO project_milestones_translations (milestone_id, locale, field_name, field_value, updated_at)
SELECT phase_id, locale, field_name, field_value, updated_at FROM project_phases_translations;
DROP TABLE project_phases_translations;
ALTER TABLE project_tasks ADD COLUMN milestone_id uuid REFERENCES project_milestones(id) ON DELETE SET NULL;
UPDATE project_tasks SET milestone_id = phase_id WHERE phase_id IS NOT NULL;

DROP TABLE project_phase_import;
ALTER TABLE project_tasks DROP COLUMN phase_id;
DROP TABLE project_phases;

CREATE TYPE project_status AS ENUM ('draft', 'proposal', 'approved', 'in_progress', 'review', 'completed', 'on_hold', 'cancelled');
ALTER TABLE client_projects DROP CONSTRAINT IF EXISTS client_projects_status_check;
ALTER TABLE client_projects ALTER COLUMN status DROP DEFAULT;
ALTER TABLE client_projects ALTER COLUMN status DROP NOT NULL;
ALTER TABLE client_projects ALTER COLUMN status TYPE project_status USING (
  CASE status WHEN 'active' THEN 'in_progress' ELSE status END
)::project_status;
ALTER TABLE client_projects ALTER COLUMN status SET DEFAULT 'draft';
ALTER TABLE client_projects DROP COLUMN IF EXISTS status_changed_at;

CREATE VIEW client_projects_view AS
SELECT cp.id, cp.customer_id, cp.assigned_to, cp.subscription_id, cp.name, cp.description,
       cp.project_type, cp.status, cp.priority, cp.start_date, cp.target_end_date, cp.actual_end_date,
       cp.budget_amount, cp.estimated_hours, cp.actual_hours, cp.hourly_rate, cp.currency,
       cp.staging_url, cp.production_url, cp.repo_url, cp.figma_url, cp.progress_percentage,
       cp.visible_to_client, cp.client_notes, cp.tags, cp.metadata, cp.created_at, cp.updated_at,
       cp.deleted_at, cp.collaborator_id, cp.project_category, cp.referred_by, cp.pipeline_steps,
       cp.current_step, cp.internal_notes,
       cu.contact_name AS customer_name, cu.company_name AS customer_company, cu.email AS customer_email,
       p.email AS assignee_email,
       co.name AS collaborator_name, co.company AS collaborator_company, co.email AS collaborator_email,
       COALESCE(ts.total_tasks, 0) AS total_tasks, COALESCE(ts.completed_tasks, 0) AS completed_tasks,
       COALESCE(ms.total_milestones, 0) AS total_milestones, COALESCE(ms.completed_milestones, 0) AS completed_milestones,
       CASE WHEN cp.target_end_date IS NOT NULL AND cp.target_end_date < CURRENT_DATE
                 AND cp.status <> ALL (ARRAY['completed'::project_status, 'cancelled'::project_status]) THEN true ELSE false END AS is_overdue
FROM client_projects cp
LEFT JOIN customers cu ON cu.id = cp.customer_id
LEFT JOIN profiles p ON p.id = cp.assigned_to
LEFT JOIN collaborators co ON co.id = cp.collaborator_id
LEFT JOIN LATERAL (SELECT count(*)::int AS total_tasks, count(*) FILTER (WHERE status = 'done')::int AS completed_tasks
                   FROM project_tasks WHERE project_id = cp.id) ts ON true
LEFT JOIN LATERAL (SELECT count(*)::int AS total_milestones, count(*) FILTER (WHERE status = 'completed')::int AS completed_milestones
                   FROM project_milestones WHERE project_id = cp.id) ms ON true;

-- audit_soft_delete torna com'era (azioni SOFT_DELETE/RESTORE, rifiutate da audit_logs).
