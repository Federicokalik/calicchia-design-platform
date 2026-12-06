-- 188_case_studies.sql — portfolio: projects → case_studies; via quotes_v2 (fase 8).
--
-- Il portfolio del sito si chiamava `projects`, come i progetti dei clienti
-- (`client_projects`) e il resto del modello "progetto": l'unica collisione di
-- nomi rimasta (piano §1, principio 5). Dopo:
--   case_studies             (ex projects) con un solo trigger di ricerca: prima
--                            due trigger scrivevano search_vector con pesi
--                            diversi e campi diversi (content da uno, excerpt
--                            dall'altro); indici doppi su search_vector e slug via
--   case_study_translations  (ex projects_translations, project_id → case_study_id)
--   case_study_revisions     (ex project_revisions, idem), con il trigger di
--                            versionamento riscritto sui nomi nuovi
--   case_study_ai_logs       (ex project_ai_logs, idem)
--   capture_sessions.project_id resta: lo legge il worker di cattura, che
--                            può essere aggiornato dopo l'API
--   viste compatibili `projects`, `projects_translations`, `project_revisions`,
--                            `project_ai_logs` (una tabella, colonne semplici:
--                            aggiornabili) per l'immagine precedente durante il
--                            deploy e per il worker: da eliminare nella fase
--                            successiva
--   trash_bin                l'etichetta del portfolio diventa 'case_studies'
-- Eliminati (nessun lettore nel codice): le funzioni search_projects,
-- search_global, search_suggestions e restore_project_revision, la vista
-- project_revision_history.
--
-- Workflow salvati: nelle query dei nodi (data.query) `projects` come parola
-- intera (non client_projects) diventa `case_studies`; il conteggio va in
-- audit_logs (metadata.migration = '188_case_studies').
--
-- quotes_v2: la vista di compatibilità della fase 6 non ha più lettori (la
-- rotta /api/quotes-v2 resta: è un nome di rotta, legge quotes).

-- ─── 1. quotes_v2 ───────────────────────────────
DROP VIEW quotes_v2;

-- ─── 2. Oggetti senza lettori o legati ai nomi vecchi ───────────────────
DROP VIEW project_revision_history;
DROP FUNCTION search_projects(text, integer, boolean);
DROP FUNCTION search_global(text, integer);
DROP FUNCTION search_suggestions(text, integer);
DROP FUNCTION restore_project_revision(uuid, uuid);

DROP TRIGGER projects_search_update ON projects;
DROP TRIGGER projects_search_vector_trigger ON projects;
DROP FUNCTION update_project_search_vector();
DROP FUNCTION projects_search_vector_update();
-- Doppioni: idx_projects_search_vector (gin) e projects_slug_key (unique) restano.
DROP INDEX projects_search_idx;
DROP INDEX idx_projects_slug;

-- ─── 3. Rinomine ───────────────────────────────
ALTER TABLE projects RENAME TO case_studies;
ALTER TABLE case_studies RENAME CONSTRAINT projects_pkey TO case_studies_pkey;
ALTER TABLE case_studies RENAME CONSTRAINT projects_slug_key TO case_studies_slug_key;
ALTER INDEX idx_projects_published RENAME TO idx_case_studies_published;
ALTER INDEX idx_projects_search_vector RENAME TO idx_case_studies_search_vector;
ALTER INDEX idx_projects_deleted RENAME TO idx_case_studies_deleted;
ALTER TRIGGER update_projects_updated_at ON case_studies RENAME TO update_case_studies_updated_at;
ALTER TRIGGER soft_delete_audit_projects ON case_studies RENAME TO soft_delete_audit_case_studies;

ALTER TABLE projects_translations RENAME TO case_study_translations;
ALTER TABLE case_study_translations RENAME COLUMN project_id TO case_study_id;
ALTER TABLE case_study_translations RENAME CONSTRAINT projects_translations_pkey TO case_study_translations_pkey;
ALTER TABLE case_study_translations RENAME CONSTRAINT projects_translations_project_id_fkey TO case_study_translations_case_study_id_fkey;
ALTER INDEX idx_projects_translations_locale RENAME TO idx_case_study_translations_locale;
ALTER INDEX idx_projects_translations_project RENAME TO idx_case_study_translations_case_study;
ALTER TRIGGER trg_projects_translations_updated_at ON case_study_translations RENAME TO trg_case_study_translations_updated_at;
COMMENT ON TABLE case_study_translations IS
  'Traduzioni dei case study (EAV): locale=it è il canonical di ripiego, una riga per locale=en per tradurre. Ex projects_translations (188).';

ALTER TABLE project_revisions RENAME TO case_study_revisions;
ALTER TABLE case_study_revisions RENAME COLUMN project_id TO case_study_id;
ALTER TABLE case_study_revisions RENAME CONSTRAINT project_revisions_pkey TO case_study_revisions_pkey;
ALTER TABLE case_study_revisions RENAME CONSTRAINT project_revisions_project_id_fkey TO case_study_revisions_case_study_id_fkey;
ALTER TABLE case_study_revisions RENAME CONSTRAINT project_revisions_created_by_fkey TO case_study_revisions_created_by_fkey;
ALTER INDEX idx_project_revisions_project RENAME TO idx_case_study_revisions_case_study;
ALTER INDEX idx_project_revisions_current RENAME TO idx_case_study_revisions_current;
ALTER INDEX idx_project_revisions_number RENAME TO idx_case_study_revisions_number;
ALTER INDEX idx_project_revisions_created_by RENAME TO idx_case_study_revisions_created_by;
ALTER POLICY "Admin full access project_revisions" ON case_study_revisions RENAME TO "Admin full access case_study_revisions";

ALTER TABLE project_ai_logs RENAME TO case_study_ai_logs;
ALTER TABLE case_study_ai_logs RENAME COLUMN project_id TO case_study_id;
ALTER TABLE case_study_ai_logs RENAME CONSTRAINT project_ai_logs_pkey TO case_study_ai_logs_pkey;
ALTER TABLE case_study_ai_logs RENAME CONSTRAINT project_ai_logs_project_id_fkey TO case_study_ai_logs_case_study_id_fkey;
ALTER TABLE case_study_ai_logs RENAME CONSTRAINT project_ai_logs_kind_check TO case_study_ai_logs_kind_check;
ALTER TABLE case_study_ai_logs RENAME CONSTRAINT project_ai_logs_status_check TO case_study_ai_logs_status_check;
ALTER INDEX idx_project_ai_logs_project RENAME TO idx_case_study_ai_logs_case_study;
ALTER INDEX idx_project_ai_logs_kind RENAME TO idx_case_study_ai_logs_kind;
ALTER SEQUENCE project_ai_logs_id_seq RENAME TO case_study_ai_logs_id_seq;
COMMENT ON TABLE case_study_ai_logs IS
  'Registro delle funzioni AI sui case study (traduzione, SEO). Solo inserimenti. Ex project_ai_logs (188).';

-- ─── 4. Versionamento sui nomi nuovi ───────────────────────────────
CREATE FUNCTION create_case_study_revision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_revision_number integer;
  v_changed_fields text[];
  v_revision_id uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_changed_fields := ARRAY[]::text[];
    IF OLD.title IS DISTINCT FROM NEW.title THEN v_changed_fields := array_append(v_changed_fields, 'title'); END IF;
    IF OLD.description IS DISTINCT FROM NEW.description THEN v_changed_fields := array_append(v_changed_fields, 'description'); END IF;
    IF OLD.content IS DISTINCT FROM NEW.content THEN v_changed_fields := array_append(v_changed_fields, 'content'); END IF;
    IF OLD.technologies IS DISTINCT FROM NEW.technologies THEN v_changed_fields := array_append(v_changed_fields, 'technologies'); END IF;
    IF OLD.cover_image IS DISTINCT FROM NEW.cover_image THEN v_changed_fields := array_append(v_changed_fields, 'cover_image'); END IF;
    IF OLD.gallery IS DISTINCT FROM NEW.gallery THEN v_changed_fields := array_append(v_changed_fields, 'gallery'); END IF;
    IF array_length(v_changed_fields, 1) IS NULL THEN
      RETURN NEW;
    END IF;
  ELSE
    v_changed_fields := ARRAY['title', 'description'];
  END IF;

  SELECT COALESCE(MAX(revision_number), 0) + 1 INTO v_revision_number
  FROM case_study_revisions WHERE case_study_id = NEW.id;

  UPDATE case_study_revisions SET is_current = false
  WHERE case_study_id = NEW.id AND is_current = true;

  INSERT INTO case_study_revisions (
    case_study_id, revision_number, is_current, title, slug, description, content, excerpt,
    cover_image, gallery, technologies, live_url, repo_url, is_featured, is_published,
    display_order, changed_fields, created_by
  ) VALUES (
    NEW.id, v_revision_number, true, NEW.title, NEW.slug, NEW.description, NEW.content, NEW.excerpt,
    NEW.cover_image, NEW.gallery, NEW.technologies, NEW.live_url, NEW.repo_url, NEW.is_featured, NEW.is_published,
    NEW.display_order, v_changed_fields, auth.uid()
  )
  RETURNING id INTO v_revision_id;

  NEW.current_revision_id := v_revision_id;
  NEW.revision_count := v_revision_number;
  RETURN NEW;
END $$;

DROP TRIGGER project_versioning_trigger ON case_studies;
DROP FUNCTION create_project_revision();
CREATE TRIGGER case_study_versioning_trigger BEFORE INSERT OR UPDATE ON case_studies
  FOR EACH ROW EXECUTE FUNCTION create_case_study_revision();

-- ─── 5. Ricerca: un solo trigger ───────────────────────────────
CREATE FUNCTION case_studies_search_vector_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.search_vector :=
    setweight(to_tsvector('italian', COALESCE(NEW.title, '')), 'A') ||
    setweight(to_tsvector('italian', COALESCE(NEW.description, '')), 'B') ||
    setweight(to_tsvector('italian', COALESCE(array_to_string(NEW.technologies, ' '), '')), 'B') ||
    setweight(to_tsvector('italian', COALESCE(NEW.excerpt, '')), 'C') ||
    setweight(to_tsvector('italian', COALESCE(regexp_replace(NEW.content, '<[^>]*>', '', 'g'), '')), 'C');
  RETURN NEW;
END $$;

CREATE TRIGGER case_studies_search_vector
  BEFORE INSERT OR UPDATE OF title, description, excerpt, content, technologies ON case_studies
  FOR EACH ROW EXECUTE FUNCTION case_studies_search_vector_update();

-- Vettori ricalcolati con la formula unica, senza toccare updated_at (il sito
-- lo usa per sitemap e cache).
ALTER TABLE case_studies DISABLE TRIGGER update_case_studies_updated_at;
UPDATE case_studies SET search_vector =
  setweight(to_tsvector('italian', COALESCE(title, '')), 'A') ||
  setweight(to_tsvector('italian', COALESCE(description, '')), 'B') ||
  setweight(to_tsvector('italian', COALESCE(array_to_string(technologies, ' '), '')), 'B') ||
  setweight(to_tsvector('italian', COALESCE(excerpt, '')), 'C') ||
  setweight(to_tsvector('italian', COALESCE(regexp_replace(content, '<[^>]*>', '', 'g'), '')), 'C');
ALTER TABLE case_studies ENABLE TRIGGER update_case_studies_updated_at;

-- ─── 6. Cestino ───────────────────────────────
CREATE OR REPLACE VIEW trash_bin AS
SELECT 'customers'::text AS table_name, customers.id,
       COALESCE(customers.company_name, customers.contact_name) AS title, customers.deleted_at
FROM customers WHERE customers.deleted_at IS NOT NULL
UNION ALL
SELECT 'blog_posts'::text, blog_posts.id, blog_posts.title, blog_posts.deleted_at
FROM blog_posts WHERE blog_posts.deleted_at IS NOT NULL
UNION ALL
SELECT 'case_studies'::text, case_studies.id, case_studies.title, case_studies.deleted_at
FROM case_studies WHERE case_studies.deleted_at IS NOT NULL
UNION ALL
SELECT 'invoices'::text, invoices.id,
       COALESCE(invoices.invoice_number, invoices.stripe_invoice_id, invoices.id::text), invoices.deleted_at
FROM invoices WHERE invoices.deleted_at IS NOT NULL
UNION ALL
SELECT 'client_projects'::text, client_projects.id, client_projects.name, client_projects.deleted_at
FROM client_projects WHERE client_projects.deleted_at IS NOT NULL
UNION ALL
SELECT 'domains'::text, domains.id, domains.domain_name, domains.deleted_at
FROM domains WHERE domains.deleted_at IS NOT NULL
ORDER BY 4 DESC;

-- ─── 7. Viste compatibili (una tabella, colonne semplici: aggiornabili) ───
CREATE VIEW projects AS SELECT * FROM case_studies;
COMMENT ON VIEW projects IS 'Compatibilità fase 8 (immagine precedente durante il deploy, worker di cattura): da eliminare nella fase successiva. Usare case_studies.';

CREATE VIEW projects_translations AS
SELECT case_study_id AS project_id, locale, field_name, field_value, updated_at
FROM case_study_translations;
COMMENT ON VIEW projects_translations IS 'Compatibilità fase 8: da eliminare nella fase successiva. Usare case_study_translations.';

CREATE VIEW project_revisions AS
SELECT id, case_study_id AS project_id, revision_number, is_current, title, slug, description, content, excerpt,
       cover_image, gallery, technologies, live_url, repo_url, is_featured, is_published, display_order,
       changed_fields, change_summary, created_by, created_at
FROM case_study_revisions;
COMMENT ON VIEW project_revisions IS 'Compatibilità fase 8: da eliminare nella fase successiva. Usare case_study_revisions.';

CREATE VIEW project_ai_logs AS
SELECT id, case_study_id AS project_id, kind, model, status, error_message, duration_ms, input_chars, output_chars, created_at
FROM case_study_ai_logs;
COMMENT ON VIEW project_ai_logs IS 'Compatibilità fase 8: da eliminare nella fase successiva. Usare case_study_ai_logs.';

-- ─── 8. Workflow salvati ───────────────────────────────
DO $$
DECLARE
  r record;
  rewritten jsonb;
  n int;
  n_queries int := 0;
  n_workflows int := 0;
BEGIN
  FOR r IN SELECT id, nodes FROM workflows WHERE jsonb_typeof(nodes) = 'array' AND nodes::text ~ '\mprojects\M' LOOP
    SELECT
      jsonb_agg(CASE
        WHEN jsonb_typeof(node->'data'->'query') = 'string' AND node->'data'->>'query' ~ '\mprojects\M'
        THEN jsonb_set(node, '{data,query}', to_jsonb(regexp_replace(node->'data'->>'query', '\mprojects\M', 'case_studies', 'g')))
        ELSE node END ORDER BY ord),
      count(*) FILTER (WHERE jsonb_typeof(node->'data'->'query') = 'string' AND node->'data'->>'query' ~ '\mprojects\M')
    INTO rewritten, n
    FROM jsonb_array_elements(r.nodes) WITH ORDINALITY AS e(node, ord);
    IF n > 0 THEN
      UPDATE workflows SET nodes = rewritten WHERE id = r.id;
      n_queries := n_queries + n;
      n_workflows := n_workflows + 1;
    END IF;
  END LOOP;
  INSERT INTO audit_logs (action, table_name, record_id, changed_fields, metadata)
  VALUES ('UPDATE', 'workflows', NULL, ARRAY['nodes'],
          jsonb_build_object('migration', '188_case_studies', 'replace', 'projects → case_studies',
                             'queries', n_queries, 'workflows', n_workflows));
  RAISE NOTICE 'workflow: % query riscritte in % workflow (projects → case_studies)', n_queries, n_workflows;
END $$;
