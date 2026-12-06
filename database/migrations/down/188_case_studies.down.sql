-- Down di 188_case_studies.sql. Il portfolio torna `projects` con le tabelle
-- figlie, i due trigger di ricerca, gli indici doppi, le funzioni e la vista
-- eliminate e la vista quotes_v2. I vettori di ricerca restano quelli della
-- formula unica: si ricalcolano alla prossima modifica.

-- ─── Viste compatibili e workflow ───────────────────────────────
DROP VIEW project_ai_logs;
DROP VIEW project_revisions;
DROP VIEW projects_translations;
DROP VIEW projects;

DO $$
DECLARE
  r record;
  rewritten jsonb;
  n int;
  n_queries int := 0;
  n_workflows int := 0;
BEGIN
  FOR r IN SELECT id, nodes FROM workflows WHERE jsonb_typeof(nodes) = 'array' AND nodes::text ~ '\mcase_studies\M' LOOP
    SELECT
      jsonb_agg(CASE
        WHEN jsonb_typeof(node->'data'->'query') = 'string' AND node->'data'->>'query' ~ '\mcase_studies\M'
        THEN jsonb_set(node, '{data,query}', to_jsonb(regexp_replace(node->'data'->>'query', '\mcase_studies\M', 'projects', 'g')))
        ELSE node END ORDER BY ord),
      count(*) FILTER (WHERE jsonb_typeof(node->'data'->'query') = 'string' AND node->'data'->>'query' ~ '\mcase_studies\M')
    INTO rewritten, n
    FROM jsonb_array_elements(r.nodes) WITH ORDINALITY AS e(node, ord);
    IF n > 0 THEN
      UPDATE workflows SET nodes = rewritten WHERE id = r.id;
      n_queries := n_queries + n;
      n_workflows := n_workflows + 1;
    END IF;
  END LOOP;
  RAISE NOTICE 'workflow: % query riscritte in % workflow (case_studies → projects)', n_queries, n_workflows;
END $$;

-- ─── Ricerca e versionamento di prima ───────────────────────────────
DROP TRIGGER case_studies_search_vector ON case_studies;
DROP FUNCTION case_studies_search_vector_update();
DROP TRIGGER case_study_versioning_trigger ON case_studies;
DROP FUNCTION create_case_study_revision();

-- ─── Rinomine all'indietro ───────────────────────────────
ALTER SEQUENCE case_study_ai_logs_id_seq RENAME TO project_ai_logs_id_seq;
ALTER INDEX idx_case_study_ai_logs_kind RENAME TO idx_project_ai_logs_kind;
ALTER INDEX idx_case_study_ai_logs_case_study RENAME TO idx_project_ai_logs_project;
ALTER TABLE case_study_ai_logs RENAME CONSTRAINT case_study_ai_logs_status_check TO project_ai_logs_status_check;
ALTER TABLE case_study_ai_logs RENAME CONSTRAINT case_study_ai_logs_kind_check TO project_ai_logs_kind_check;
ALTER TABLE case_study_ai_logs RENAME CONSTRAINT case_study_ai_logs_case_study_id_fkey TO project_ai_logs_project_id_fkey;
ALTER TABLE case_study_ai_logs RENAME CONSTRAINT case_study_ai_logs_pkey TO project_ai_logs_pkey;
ALTER TABLE case_study_ai_logs RENAME COLUMN case_study_id TO project_id;
ALTER TABLE case_study_ai_logs RENAME TO project_ai_logs;
COMMENT ON TABLE project_ai_logs IS 'Audit log of AI feature invocations on portfolio projects. Insert-only; pruned manually if needed.';

ALTER POLICY "Admin full access case_study_revisions" ON case_study_revisions RENAME TO "Admin full access project_revisions";
ALTER INDEX idx_case_study_revisions_created_by RENAME TO idx_project_revisions_created_by;
ALTER INDEX idx_case_study_revisions_number RENAME TO idx_project_revisions_number;
ALTER INDEX idx_case_study_revisions_current RENAME TO idx_project_revisions_current;
ALTER INDEX idx_case_study_revisions_case_study RENAME TO idx_project_revisions_project;
ALTER TABLE case_study_revisions RENAME CONSTRAINT case_study_revisions_created_by_fkey TO project_revisions_created_by_fkey;
ALTER TABLE case_study_revisions RENAME CONSTRAINT case_study_revisions_case_study_id_fkey TO project_revisions_project_id_fkey;
ALTER TABLE case_study_revisions RENAME CONSTRAINT case_study_revisions_pkey TO project_revisions_pkey;
ALTER TABLE case_study_revisions RENAME COLUMN case_study_id TO project_id;
ALTER TABLE case_study_revisions RENAME TO project_revisions;

ALTER TRIGGER trg_case_study_translations_updated_at ON case_study_translations RENAME TO trg_projects_translations_updated_at;
ALTER INDEX idx_case_study_translations_case_study RENAME TO idx_projects_translations_project;
ALTER INDEX idx_case_study_translations_locale RENAME TO idx_projects_translations_locale;
ALTER TABLE case_study_translations RENAME CONSTRAINT case_study_translations_case_study_id_fkey TO projects_translations_project_id_fkey;
ALTER TABLE case_study_translations RENAME CONSTRAINT case_study_translations_pkey TO projects_translations_pkey;
ALTER TABLE case_study_translations RENAME COLUMN case_study_id TO project_id;
ALTER TABLE case_study_translations RENAME TO projects_translations;
COMMENT ON TABLE projects_translations IS 'i18n translations per projects (EAV-style). locale=it è il canonical fallback. Aggiungere row per locale=en per traduzioni EN.';

ALTER TRIGGER soft_delete_audit_case_studies ON case_studies RENAME TO soft_delete_audit_projects;
ALTER TRIGGER update_case_studies_updated_at ON case_studies RENAME TO update_projects_updated_at;
ALTER INDEX idx_case_studies_deleted RENAME TO idx_projects_deleted;
ALTER INDEX idx_case_studies_search_vector RENAME TO idx_projects_search_vector;
ALTER INDEX idx_case_studies_published RENAME TO idx_projects_published;
ALTER TABLE case_studies RENAME CONSTRAINT case_studies_slug_key TO projects_slug_key;
ALTER TABLE case_studies RENAME CONSTRAINT case_studies_pkey TO projects_pkey;
ALTER TABLE case_studies RENAME TO projects;

CREATE INDEX idx_projects_slug ON projects USING btree (slug);
CREATE INDEX projects_search_idx ON projects USING gin (search_vector);

-- ─── Funzioni e trigger di prima (004, 013, 014) ───────────────────────────────
CREATE OR REPLACE FUNCTION public.create_project_revision()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_revision_number INTEGER;
  v_changed_fields TEXT[];
  v_revision_id UUID;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_changed_fields := ARRAY[]::TEXT[];

    IF OLD.title IS DISTINCT FROM NEW.title THEN
      v_changed_fields := array_append(v_changed_fields, 'title');
    END IF;
    IF OLD.description IS DISTINCT FROM NEW.description THEN
      v_changed_fields := array_append(v_changed_fields, 'description');
    END IF;
    IF OLD.content IS DISTINCT FROM NEW.content THEN
      v_changed_fields := array_append(v_changed_fields, 'content');
    END IF;
    IF OLD.technologies IS DISTINCT FROM NEW.technologies THEN
      v_changed_fields := array_append(v_changed_fields, 'technologies');
    END IF;
    IF OLD.cover_image IS DISTINCT FROM NEW.cover_image THEN
      v_changed_fields := array_append(v_changed_fields, 'cover_image');
    END IF;
    IF OLD.gallery IS DISTINCT FROM NEW.gallery THEN
      v_changed_fields := array_append(v_changed_fields, 'gallery');
    END IF;

    IF array_length(v_changed_fields, 1) IS NULL THEN
      RETURN NEW;
    END IF;
  ELSE
    v_changed_fields := ARRAY['title', 'description'];
  END IF;

  SELECT COALESCE(MAX(revision_number), 0) + 1
  INTO v_revision_number
  FROM project_revisions
  WHERE project_id = NEW.id;

  UPDATE project_revisions
  SET is_current = false
  WHERE project_id = NEW.id AND is_current = true;

  INSERT INTO project_revisions (
    project_id,
    revision_number,
    is_current,
    title,
    slug,
    description,
    content,
    excerpt,
    cover_image,
    gallery,
    technologies,
    live_url,
    repo_url,
    is_featured,
    is_published,
    display_order,
    changed_fields,
    created_by
  )
  VALUES (
    NEW.id,
    v_revision_number,
    true,
    NEW.title,
    NEW.slug,
    NEW.description,
    NEW.content,
    NEW.excerpt,
    NEW.cover_image,
    NEW.gallery,
    NEW.technologies,
    NEW.live_url,
    NEW.repo_url,
    NEW.is_featured,
    NEW.is_published,
    NEW.display_order,
    v_changed_fields,
    auth.uid()
  )
  RETURNING id INTO v_revision_id;

  NEW.current_revision_id := v_revision_id;
  NEW.revision_count := v_revision_number;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER project_versioning_trigger BEFORE INSERT OR UPDATE ON projects
  FOR EACH ROW EXECUTE FUNCTION create_project_revision();

CREATE OR REPLACE FUNCTION public.update_project_search_vector()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  NEW.search_vector :=
    setweight(to_tsvector('italian', COALESCE(NEW.title, '')), 'A') ||
    setweight(to_tsvector('italian', COALESCE(NEW.description, '')), 'B') ||
    setweight(to_tsvector('italian', COALESCE(
      regexp_replace(NEW.content, '<[^>]*>', '', 'g'), ''
    )), 'C') ||
    setweight(to_tsvector('italian', COALESCE(array_to_string(NEW.technologies, ' '), '')), 'B');
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.projects_search_vector_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  NEW.search_vector :=
    setweight(to_tsvector('italian', COALESCE(NEW.title, '')), 'A') ||
    setweight(to_tsvector('italian', COALESCE(NEW.description, '')), 'B') ||
    setweight(to_tsvector('italian', COALESCE(NEW.excerpt, '')), 'C') ||
    setweight(to_tsvector('italian', COALESCE(array_to_string(NEW.technologies, ' '), '')), 'D');

  RETURN NEW;
END;
$function$;

CREATE TRIGGER projects_search_update BEFORE INSERT OR UPDATE OF title, description, content, technologies ON projects
  FOR EACH ROW EXECUTE FUNCTION update_project_search_vector();
CREATE TRIGGER projects_search_vector_trigger BEFORE INSERT OR UPDATE OF title, description, excerpt, technologies ON projects
  FOR EACH ROW EXECUTE FUNCTION projects_search_vector_update();

CREATE OR REPLACE FUNCTION public.search_projects(p_query text, p_limit integer DEFAULT 20, p_featured_only boolean DEFAULT false)
 RETURNS TABLE(id uuid, title text, slug text, description text, excerpt text, cover_image text, technologies text[], rank real)
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v_tsquery tsquery;
BEGIN
  BEGIN
    v_tsquery := websearch_to_tsquery('italian', p_query);
  EXCEPTION WHEN OTHERS THEN
    v_tsquery := plainto_tsquery('italian', p_query);
  END;

  RETURN QUERY
  SELECT
    pr.id,
    pr.title,
    pr.slug,
    pr.description,
    pr.excerpt,
    pr.cover_image,
    pr.technologies,
    ts_rank_cd(pr.search_vector, v_tsquery) AS rank
  FROM projects pr
  WHERE pr.search_vector @@ v_tsquery
    AND (NOT p_featured_only OR pr.is_featured = true)
  ORDER BY rank DESC
  LIMIT p_limit;
END;
$function$;
CREATE OR REPLACE FUNCTION public.restore_project_revision(p_project_id uuid, p_revision_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_revision project_revisions%ROWTYPE;
BEGIN
  SELECT * INTO v_revision
  FROM project_revisions
  WHERE id = p_revision_id AND project_id = p_project_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Revisione non trovata';
  END IF;

  UPDATE projects SET
    title = v_revision.title,
    description = v_revision.description,
    content = v_revision.content,
    excerpt = v_revision.excerpt,
    technologies = v_revision.technologies,
    cover_image = v_revision.cover_image,
    gallery = v_revision.gallery,
    live_url = v_revision.live_url,
    repo_url = v_revision.repo_url,
    is_featured = v_revision.is_featured,
    is_published = v_revision.is_published,
    display_order = v_revision.display_order,
    updated_at = NOW()
  WHERE id = p_project_id;

  UPDATE project_revisions
  SET change_summary = 'Ripristinato da revisione #' || v_revision.revision_number
  WHERE project_id = p_project_id AND is_current = true;

  RETURN p_project_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.search_global(p_query text, p_limit integer DEFAULT 20)
 RETURNS TABLE(type text, id uuid, title text, slug text, excerpt text, image text, rank real)
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v_tsquery tsquery;
BEGIN
  BEGIN
    v_tsquery := websearch_to_tsquery('italian', p_query);
  EXCEPTION WHEN OTHERS THEN
    v_tsquery := plainto_tsquery('italian', p_query);
  END;

  RETURN QUERY
  (
    SELECT
      'post'::TEXT AS type,
      p.id,
      p.title,
      p.slug,
      p.excerpt,
      p.cover_image AS image,
      ts_rank_cd(p.search_vector, v_tsquery) AS rank
    FROM blog_posts p
    WHERE p.search_vector @@ v_tsquery
      AND p.status = 'published'
    ORDER BY rank DESC
    LIMIT p_limit
  )
  UNION ALL
  (
    SELECT
      'project'::TEXT AS type,
      pr.id,
      pr.title,
      pr.slug,
      pr.description AS excerpt,
      pr.cover_image AS image,
      ts_rank_cd(pr.search_vector, v_tsquery) AS rank
    FROM projects pr
    WHERE pr.search_vector @@ v_tsquery
    ORDER BY rank DESC
    LIMIT p_limit
  )
  ORDER BY rank DESC
  LIMIT p_limit;
END;
$function$;

CREATE OR REPLACE FUNCTION public.search_suggestions(p_query text, p_limit integer DEFAULT 5)
 RETURNS TABLE(suggestion text, type text)
 LANGUAGE plpgsql
 STABLE
AS $function$
BEGIN
  RETURN QUERY
  (
    -- Titoli post che iniziano con query
    SELECT DISTINCT
      p.title AS suggestion,
      'post'::TEXT AS type
    FROM blog_posts p
    WHERE p.title ILIKE p_query || '%'
      AND p.status = 'published'
    LIMIT p_limit
  )
  UNION
  (
    -- Titoli progetti
    SELECT DISTINCT
      pr.title AS suggestion,
      'project'::TEXT AS type
    FROM projects pr
    WHERE pr.title ILIKE p_query || '%'
    LIMIT p_limit
  )
  UNION
  (
    -- Tags
    SELECT DISTINCT
      unnest(p.tags) AS suggestion,
      'tag'::TEXT AS type
    FROM blog_posts p
    WHERE EXISTS (
      SELECT 1 FROM unnest(p.tags) t WHERE t ILIKE p_query || '%'
    )
    LIMIT p_limit
  );
END;
$function$;

CREATE VIEW project_revision_history AS
 SELECT pr.id,
    pr.project_id,
    pr.revision_number,
    pr.is_current,
    pr.title,
    pr.changed_fields,
    pr.change_summary,
    pr.created_at,
    p.email AS created_by_email,
    p.full_name AS created_by_name
   FROM project_revisions pr
     LEFT JOIN profiles p ON p.id = pr.created_by
  ORDER BY pr.project_id, pr.revision_number DESC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT SELECT ON TABLE project_revision_history TO authenticated;
  END IF;
END $$;

-- ─── Cestino (182) ───────────────────────────────
CREATE OR REPLACE VIEW trash_bin AS
SELECT 'customers'::text AS table_name, customers.id,
       COALESCE(customers.company_name, customers.contact_name) AS title, customers.deleted_at
FROM customers WHERE customers.deleted_at IS NOT NULL
UNION ALL
SELECT 'blog_posts'::text, blog_posts.id, blog_posts.title, blog_posts.deleted_at
FROM blog_posts WHERE blog_posts.deleted_at IS NOT NULL
UNION ALL
SELECT 'projects'::text, projects.id, projects.title, projects.deleted_at
FROM projects WHERE projects.deleted_at IS NOT NULL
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

-- ─── quotes_v2 (182): colonne di allora, senza supplier_snapshot ───────────────
CREATE VIEW quotes_v2 AS
SELECT id, customer_id, lead_id, title, description, items, subtotal, tax_rate, tax_amount, total, currency,
       valid_until, notes, internal_notes, status, pdf_path, signed_pdf_path, signature_token, otp_code,
       otp_expires_at, signed_at, signer_name, signer_email, signature_image, signature_ip, signature_user_agent,
       pdf_hash_sha256, sent_via, sent_at, viewed_at, materials_checklist, materials_complete, project_id,
       auto_create_project, project_template, created_at, updated_at, otp_hash, otp_attempts,
       vessatorie_approved_at, vessatorie_snapshot, custom_html_path, scheduled_send_at, scheduled_send_channels,
       scheduled_send_attempts, chosen_payment_option_id, signed_pdf_sha256, cancelled_at, cancel_reason, reactivated_at
FROM quotes;
COMMENT ON VIEW quotes_v2 IS 'Compatibilità fase 6 (workflow salvati, immagine precedente): da eliminare in F8.';
