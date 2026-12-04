-- 182_sales.sql — vendita: preventivi con piano rate strutturato (fase 6).
--
-- Prima c'erano due tabelle di preventivi: `quotes` (v1, vuota in produzione,
-- con le sue rotte, viste, funzioni e 6 foreign key) e `quotes_v2`, quella
-- vera. Il piano dei pagamenti esisteva solo come testo dentro
-- project_template (sezione "pagamento"): il cliente non sceglieva nessuna
-- modalità, la firma non creava crediti e lo stesso preventivo poteva essere
-- firmato in bozza.
--
--   quotes                    l'ex quotes_v2 (la v1 è eliminata); stato con
--                             CHECK, token di firma unico, contenuto e firma
--                             immutabili dopo la firma
--   quote_payment_options     le modalità proposte (anticipato con sconto,
--                             30/70, …): sconto o importo fisso, metodo, nota
--   quote_installments        le rate di ogni modalità in percentuale, con la
--                             regola di scadenza (alla firma, N giorni dopo,
--                             data fissa, a una fase del lavoro)
--   quotes.chosen_payment_option_id   la modalità scelta dal cliente alla firma
--   payment_schedules.quote_installment_id   la rata del preventivo da cui
--                             nasce la rata del progetto (e quindi il credito)
--
-- Il piano si ricava dalla sezione "pagamento" già scritta nei preventivi
-- esistenti. `quotes_v2` resta come vista di compatibilità (workflow salvati,
-- immagine precedente durante il deploy): si elimina in F8.

-- ─── 1. Preventivi v1: via ───────────────────────────────

DO $$
DECLARE
  n int;
BEGIN
  IF to_regclass('public.quotes') IS NULL OR to_regclass('public.quotes_v2') IS NULL THEN
    RETURN;
  END IF;
  SELECT count(*) INTO n FROM quotes;
  IF n > 0 THEN
    -- In produzione è vuota; se non lo fosse le righe restano consultabili.
    CREATE TABLE quotes_legacy_archive AS
      SELECT q.id, to_jsonb(q) AS data, now() AS archived_at FROM quotes q;
    RAISE NOTICE 'quotes v1: % righe archiviate in quotes_legacy_archive', n;
  END IF;
END $$;

-- Le foreign key verso i preventivi (v1, o v2 dopo un down) si ricreano sotto.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.conrelid::regclass AS tbl, c.conname
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND a.attname = 'quote_id' AND array_length(c.conkey, 1) = 1
      AND c.conrelid::regclass::text IN ('invoices', 'payment_schedules', 'payment_links',
                                        'project_deliverables', 'website_projects', 'marketing_campaigns')
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END $$;

DO $$
DECLARE
  t text;
  n int;
  target text := CASE WHEN to_regclass('public.quotes_v2') IS NOT NULL
                        AND (SELECT relkind FROM pg_class WHERE oid = to_regclass('public.quotes_v2')) = 'r'
                      THEN 'quotes_v2' ELSE 'quotes' END;
BEGIN
  FOREACH t IN ARRAY ARRAY['invoices', 'payment_schedules', 'payment_links',
                           'project_deliverables', 'website_projects', 'marketing_campaigns']
  LOOP
    EXECUTE format('UPDATE %I SET quote_id = NULL WHERE quote_id IS NOT NULL AND quote_id NOT IN (SELECT id FROM %I)', t, target);
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN RAISE NOTICE '%.quote_id: % riferimenti ai preventivi v1 azzerati', t, n; END IF;
  END LOOP;
END $$;

DROP VIEW IF EXISTS quotes_view;
DROP VIEW IF EXISTS portal_quotes;
DROP VIEW IF EXISTS quote_revisions;

-- Cestino senza i preventivi v1 (stesse colonne della 015).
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

DO $$
BEGIN
  IF to_regclass('public.quotes') IS NOT NULL
     AND (SELECT relkind FROM pg_class WHERE oid = to_regclass('public.quotes')) = 'r'
     AND to_regclass('public.quotes_v2') IS NOT NULL THEN
    DROP TABLE quotes;
  END IF;
END $$;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('convert_quote_to_invoice', 'create_quote_revision', 'check_quote_expiration',
                        'webhook_quote_status_change', 'calculate_quote_totals', 'auto_quote_number')
  LOOP
    EXECUTE format('DROP FUNCTION %s', r.sig);
  END LOOP;
END $$;

-- ─── 2. quotes_v2 → quotes ───────────────────────────────

ALTER TABLE quotes_v2 RENAME TO quotes;
ALTER TABLE quotes RENAME CONSTRAINT quotes_v2_pkey TO quotes_pkey;
ALTER TABLE quotes RENAME CONSTRAINT quotes_v2_customer_id_fkey TO quotes_customer_id_fkey;
ALTER TABLE quotes RENAME CONSTRAINT quotes_v2_project_id_fkey TO quotes_project_id_fkey;
-- Una trattativa eliminata non blocca più il preventivo (prima NO ACTION).
ALTER TABLE quotes DROP CONSTRAINT quotes_v2_lead_id_fkey;
ALTER TABLE quotes ADD CONSTRAINT quotes_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE SET NULL;
ALTER INDEX idx_quotes_v2_customer RENAME TO idx_quotes_customer;
ALTER INDEX idx_quotes_v2_status RENAME TO idx_quotes_status;
ALTER INDEX idx_quotes_v2_lead_id RENAME TO idx_quotes_lead_id;
ALTER INDEX idx_quotes_v2_project_id RENAME TO idx_quotes_project_id;

-- Token di firma: unico e sempre presente (il link pubblico è il token).
WITH dup AS (
  SELECT id, row_number() OVER (PARTITION BY signature_token ORDER BY created_at, id) AS rn
  FROM quotes WHERE signature_token IS NOT NULL
)
UPDATE quotes q SET signature_token = gen_random_uuid()
FROM dup WHERE dup.id = q.id AND dup.rn > 1;
UPDATE quotes SET signature_token = gen_random_uuid() WHERE signature_token IS NULL;
ALTER TABLE quotes ALTER COLUMN signature_token SET NOT NULL;
DROP INDEX idx_quotes_v2_token;
ALTER TABLE quotes ADD CONSTRAINT quotes_signature_token_key UNIQUE (signature_token);

-- Stato: solo i valori che il codice conosce.
UPDATE quotes SET status = CASE
    WHEN signed_at IS NOT NULL THEN 'signed'
    WHEN sent_at IS NOT NULL THEN 'sent'
    ELSE 'draft' END
WHERE status IS NULL OR status NOT IN ('draft', 'sent', 'viewed', 'signed', 'expired', 'rejected', 'cancelled');
ALTER TABLE quotes ALTER COLUMN status SET NOT NULL;
ALTER TABLE quotes ADD CONSTRAINT quotes_status_check
  CHECK (status IN ('draft', 'sent', 'viewed', 'signed', 'expired', 'rejected', 'cancelled'));

ALTER TABLE quotes
  ADD COLUMN chosen_payment_option_id uuid,
  ADD COLUMN signed_pdf_sha256 text,
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancel_reason text,
  ADD COLUMN reactivated_at timestamptz;

COMMENT ON COLUMN quotes.pdf_hash_sha256 IS
  'Firmato: hash probatorio del contenuto approvato (JSON). Non firmato: hash del PDF corrente.';
COMMENT ON COLUMN quotes.signed_pdf_sha256 IS 'SHA-256 del file PDF firmato (signed_pdf_path).';

-- ─── 3. Piano dei pagamenti ───────────────────────────────

CREATE TABLE quote_payment_options (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id         uuid NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  position         int NOT NULL CHECK (position >= 0),
  label            text NOT NULL CHECK (btrim(label) <> ''),
  -- Sconto sul totale (il bollo resta pieno) oppure importo complessivo fisso.
  discount_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_percent >= 0 AND discount_percent < 100),
  amount_cents     bigint CHECK (amount_cents > 0),
  method           text,
  note             text,
  is_recommended   boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (quote_id, position),
  UNIQUE (id, quote_id)
);

CREATE TABLE quote_installments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  option_id   uuid NOT NULL REFERENCES quote_payment_options(id) ON DELETE CASCADE,
  position    int NOT NULL CHECK (position >= 0),
  label       text NOT NULL CHECK (btrim(label) <> ''),
  percent     numeric(7,4) NOT NULL CHECK (percent > 0 AND percent <= 100),
  due_rule    text NOT NULL CHECK (due_rule IN ('on_sign', 'days_after_sign', 'date', 'milestone')),
  due_days    int CHECK (due_days BETWEEN 0 AND 3650),
  due_date    date,
  milestone   text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (option_id, position),
  CHECK ((due_rule = 'days_after_sign') = (due_days IS NOT NULL)),
  CHECK ((due_rule = 'date') = (due_date IS NOT NULL)),
  CHECK (due_rule <> 'milestone' OR btrim(coalesce(milestone, '')) <> '')
);

-- La modalità scelta appartiene allo stesso preventivo.
ALTER TABLE quotes ADD CONSTRAINT quotes_chosen_payment_option_fkey
  FOREIGN KEY (chosen_payment_option_id, id) REFERENCES quote_payment_options(id, quote_id)
  ON DELETE SET NULL (chosen_payment_option_id);

ALTER TABLE payment_schedules
  ADD COLUMN quote_installment_id uuid REFERENCES quote_installments(id) ON DELETE SET NULL;
ALTER TABLE payment_schedules
  ADD CONSTRAINT payment_schedules_quote_installment_key UNIQUE (quote_installment_id);

-- Foreign key verso i preventivi (ora la tabella vera).
ALTER TABLE invoices ADD CONSTRAINT invoices_quote_id_fkey
  FOREIGN KEY (quote_id) REFERENCES quotes(id) ON DELETE SET NULL;
ALTER TABLE payment_schedules ADD CONSTRAINT payment_schedules_quote_id_fkey
  FOREIGN KEY (quote_id) REFERENCES quotes(id) ON DELETE SET NULL;
ALTER TABLE payment_links ADD CONSTRAINT payment_links_quote_id_fkey
  FOREIGN KEY (quote_id) REFERENCES quotes(id) ON DELETE SET NULL;
ALTER TABLE project_deliverables ADD CONSTRAINT project_deliverables_quote_id_fkey
  FOREIGN KEY (quote_id) REFERENCES quotes(id) ON DELETE SET NULL;
ALTER TABLE website_projects ADD CONSTRAINT website_projects_quote_id_fkey
  FOREIGN KEY (quote_id) REFERENCES quotes(id) ON DELETE SET NULL;
ALTER TABLE marketing_campaigns ADD CONSTRAINT marketing_campaigns_quote_id_fkey
  FOREIGN KEY (quote_id) REFERENCES quotes(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_payment_schedules_quote ON payment_schedules (quote_id) WHERE quote_id IS NOT NULL;

-- ─── 4. Piano ricavato dalla sezione "pagamento" ───────────────────────────────
--
-- Stessa lettura della pagina di firma: pagamento_custom per i documenti HTML
-- su misura, altrimenti sections[type=pagamento].data.modalita =
-- [{nome, importo?, sconto_percentuale?, metodo?, nota?, rate: [{percentuale, momento}]}].
-- "momento" è testo libero: "alla firma" → alla firma, "entro 30 giorni" →
-- 30 giorni dopo la firma, il resto ("a metà lavori", "alla consegna") → fase.

CREATE OR REPLACE FUNCTION quote_json_value(v jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  -- jsonb scritto con JSON.stringify: a volte contiene una stringa JSON.
  IF v IS NOT NULL AND jsonb_typeof(v) = 'string' THEN
    BEGIN
      RETURN (v #>> '{}')::jsonb;
    EXCEPTION WHEN others THEN
      RETURN NULL;
    END;
  END IF;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION quote_json_number(v jsonb) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN v IS NULL THEN NULL
    WHEN jsonb_typeof(v) = 'number' THEN (v #>> '{}')::numeric
    WHEN jsonb_typeof(v) = 'string' AND replace(btrim(v #>> '{}'), ',', '.') ~ '^-?[0-9]+(\.[0-9]+)?$'
      THEN replace(btrim(v #>> '{}'), ',', '.')::numeric
    ELSE NULL END
$$;

DO $$
DECLARE
  qr record;
  pt jsonb;
  secs jsonb;
  mods jsonb;
  m jsonb;
  r jsonb;
  rates jsonb;
  opt_id uuid;
  opt_pos int;
  inst_pos int;
  pct_sum numeric;
  momento text;
  low text;
  days int;
  n_options int := 0;
  n_skipped int := 0;
BEGIN
  FOR qr IN SELECT id, status, project_template FROM quotes WHERE project_template IS NOT NULL ORDER BY created_at LOOP
    pt := quote_json_value(qr.project_template);
    CONTINUE WHEN pt IS NULL OR jsonb_typeof(pt) <> 'object';
    mods := NULL;
    IF jsonb_typeof(pt->'pagamento_custom') = 'array' AND jsonb_array_length(pt->'pagamento_custom') > 0 THEN
      mods := pt->'pagamento_custom';
    ELSIF NOT (pt ? 'custom_html') OR pt->'custom_html' IN ('null'::jsonb, 'false'::jsonb, '""'::jsonb) THEN
      secs := quote_json_value(pt->'sections');
      IF jsonb_typeof(secs) = 'array' THEN
        SELECT s->'data'->'modalita' INTO mods
        FROM jsonb_array_elements(secs) s WHERE s->>'type' = 'pagamento' LIMIT 1;
      END IF;
    END IF;
    CONTINUE WHEN mods IS NULL OR jsonb_typeof(mods) <> 'array';

    opt_pos := 0;
    FOR m IN SELECT value FROM jsonb_array_elements(mods) LOOP
      CONTINUE WHEN jsonb_typeof(m) <> 'object' OR btrim(coalesce(m->>'nome', '')) = '';
      INSERT INTO quote_payment_options (quote_id, position, label, discount_percent, amount_cents, method, note)
      VALUES (
        qr.id, opt_pos, btrim(m->>'nome'),
        LEAST(GREATEST(coalesce(quote_json_number(m->'sconto_percentuale'), 0), 0), 99.99),
        CASE WHEN quote_json_number(m->'importo') > 0 THEN round(quote_json_number(m->'importo') * 100)::bigint END,
        nullif(btrim(coalesce(m->>'metodo', '')), ''),
        nullif(btrim(coalesce(m->>'nota', '')), '')
      )
      RETURNING id INTO opt_id;
      opt_pos := opt_pos + 1;
      n_options := n_options + 1;

      rates := CASE WHEN jsonb_typeof(m->'rate') = 'array' THEN m->'rate' ELSE '[]'::jsonb END;
      SELECT coalesce(sum(quote_json_number(x->'percentuale')), 0) INTO pct_sum
      FROM jsonb_array_elements(rates) x WHERE quote_json_number(x->'percentuale') > 0;

      IF jsonb_array_length(rates) = 0 THEN
        -- Nessuna rata: pagamento unico alla firma (es. "anticipato −5%").
        INSERT INTO quote_installments (option_id, position, label, percent, due_rule)
        VALUES (opt_id, 0, 'Pagamento unico', 100, 'on_sign');
        CONTINUE;
      END IF;
      IF abs(pct_sum - 100) > 0.01 THEN
        -- Percentuali che non fanno 100: la modalità resta senza rate e
        -- l'admin la sistema dall'editor prima di inviare.
        n_skipped := n_skipped + 1;
        CONTINUE;
      END IF;

      inst_pos := 0;
      FOR r IN SELECT value FROM jsonb_array_elements(rates) LOOP
        CONTINUE WHEN NOT (quote_json_number(r->'percentuale') > 0);
        momento := btrim(coalesce(r->>'momento', ''));
        low := lower(momento);
        days := NULL;
        -- "entro 30 giorni" sì, "60 giorni dalla consegna" no (è una fase).
        IF low ~ '([0-9]+)\s*(gg|giorni)' AND low !~ '(consegna|fine|termine|collaudo|lavori|pubblicaz)' THEN
          days := substring(low FROM '([0-9]+)\s*(?:gg|giorni)')::int;
        END IF;
        INSERT INTO quote_installments (option_id, position, label, percent, due_rule, due_days, milestone)
        VALUES (
          opt_id, inst_pos,
          CASE WHEN momento <> '' THEN momento ELSE 'Rata ' || (inst_pos + 1) END,
          quote_json_number(r->'percentuale'),
          CASE
            WHEN days IS NOT NULL AND days <= 3650 THEN 'days_after_sign'
            WHEN low = '' AND inst_pos = 0 THEN 'on_sign'
            WHEN low ~ '(firma|accettaz|anticip|conferma|ordine|avvio|inizio|subito)' THEN 'on_sign'
            ELSE 'milestone' END,
          CASE WHEN days IS NOT NULL AND days <= 3650 THEN days END,
          CASE
            WHEN days IS NOT NULL AND days <= 3650 THEN NULL
            WHEN low = '' AND inst_pos = 0 THEN NULL
            WHEN low ~ '(firma|accettaz|anticip|conferma|ordine|avvio|inizio|subito)' THEN NULL
            WHEN momento <> '' THEN momento
            ELSE 'Consegna' END
        );
        inst_pos := inst_pos + 1;
      END LOOP;
    END LOOP;
  END LOOP;

  -- Preventivi già firmati con una sola modalità: la scelta è quella.
  UPDATE quotes q SET chosen_payment_option_id = o.id
  FROM quote_payment_options o
  WHERE o.quote_id = q.id AND q.status = 'signed' AND q.chosen_payment_option_id IS NULL
    AND (SELECT count(*) FROM quote_payment_options o2 WHERE o2.quote_id = q.id) = 1;

  RAISE NOTICE 'piano pagamenti: % modalità ricavate, % senza rate (percentuali ≠ 100)', n_options, n_skipped;
END $$;

-- ─── 5. Firma: contenuto e piano non cambiano più ───────────────────────────────

CREATE OR REPLACE FUNCTION quotes_signed_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'signed' THEN
    IF NEW.status <> 'signed' THEN
      RAISE EXCEPTION 'Preventivo firmato: lo stato non torna indietro' USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW.title, NEW.description, NEW.items, NEW.subtotal, NEW.tax_rate, NEW.tax_amount, NEW.total,
        NEW.currency, NEW.notes, NEW.project_template, NEW.custom_html_path, NEW.valid_until,
        NEW.signed_at, NEW.signer_name, NEW.signer_email, NEW.signature_image, NEW.signature_ip,
        NEW.signature_user_agent, NEW.pdf_hash_sha256, NEW.vessatorie_approved_at,
        NEW.vessatorie_snapshot, NEW.chosen_payment_option_id, NEW.signature_token)
       IS DISTINCT FROM
       (OLD.title, OLD.description, OLD.items, OLD.subtotal, OLD.tax_rate, OLD.tax_amount, OLD.total,
        OLD.currency, OLD.notes, OLD.project_template, OLD.custom_html_path, OLD.valid_until,
        OLD.signed_at, OLD.signer_name, OLD.signer_email, OLD.signature_image, OLD.signature_ip,
        OLD.signature_user_agent, OLD.pdf_hash_sha256, OLD.vessatorie_approved_at,
        OLD.vessatorie_snapshot, OLD.chosen_payment_option_id, OLD.signature_token) THEN
      RAISE EXCEPTION 'Preventivo firmato: contenuto e firma non modificabili' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER quotes_signed_guard BEFORE UPDATE ON quotes
  FOR EACH ROW EXECUTE FUNCTION quotes_signed_guard();

CREATE OR REPLACE FUNCTION quote_plan_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  qid uuid;
  st text;
BEGIN
  IF TG_TABLE_NAME = 'quote_payment_options' THEN
    qid := CASE WHEN TG_OP = 'DELETE' THEN OLD.quote_id ELSE NEW.quote_id END;
  ELSE
    SELECT o.quote_id INTO qid FROM quote_payment_options o
    WHERE o.id = CASE WHEN TG_OP = 'DELETE' THEN OLD.option_id ELSE NEW.option_id END;
  END IF;
  -- Eliminazione a cascata del preventivo: la riga padre non c'è già più.
  SELECT status INTO st FROM quotes WHERE id = qid;
  IF st = 'signed' THEN
    RAISE EXCEPTION 'Preventivo firmato: il piano dei pagamenti non è modificabile' USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;

CREATE TRIGGER quote_payment_options_guard BEFORE INSERT OR UPDATE OR DELETE ON quote_payment_options
  FOR EACH ROW EXECUTE FUNCTION quote_plan_guard();
CREATE TRIGGER quote_installments_guard BEFORE INSERT OR UPDATE OR DELETE ON quote_installments
  FOR EACH ROW EXECUTE FUNCTION quote_plan_guard();

-- ─── 6. Crediti: il cliente e il preventivo della rata ───────────────────────────────

CREATE OR REPLACE FUNCTION receivable_sync_schedule(ps payment_schedules) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  cust uuid;
  cents bigint := ROUND(ps.amount * 100)::bigint;
BEGIN
  SELECT COALESCE(
    (SELECT customer_id FROM client_projects WHERE id = ps.project_id),
    (SELECT customer_id FROM quotes WHERE id = ps.quote_id),
    (SELECT customer_id FROM invoices WHERE id = ps.invoice_id)
  ) INTO cust;

  IF cents <= 0 THEN
    UPDATE receivables SET cancelled_at = COALESCE(cancelled_at, now()), cancel_reason = 'rata a importo zero', updated_at = now()
    WHERE schedule_id = ps.id AND cancelled_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM payment_allocations a WHERE a.receivable_id = receivables.id);
    RETURN;
  END IF;

  INSERT INTO receivables (customer_id, project_id, quote_id, schedule_id, description, amount_cents, due_on, kind, source,
                           cancelled_at, cancel_reason)
  VALUES (cust, ps.project_id, ps.quote_id, ps.id, COALESCE(NULLIF(ps.title, ''), 'Rata'), cents, ps.due_date, 'installment', 'schedule',
          CASE WHEN ps.status = 'cancelled' THEN now() END,
          CASE WHEN ps.status = 'cancelled' THEN 'rata annullata' END)
  ON CONFLICT (schedule_id) DO UPDATE SET
    customer_id = COALESCE(EXCLUDED.customer_id, receivables.customer_id),
    project_id = EXCLUDED.project_id,
    quote_id = COALESCE(EXCLUDED.quote_id, receivables.quote_id),
    description = EXCLUDED.description,
    amount_cents = EXCLUDED.amount_cents,
    due_on = EXCLUDED.due_on,
    cancelled_at = CASE
      WHEN ps.status = 'cancelled' THEN COALESCE(receivables.cancelled_at, now())
      ELSE NULL END,
    cancel_reason = CASE WHEN ps.status = 'cancelled' THEN 'rata annullata' END,
    updated_at = now();
END $$;

UPDATE receivables r SET quote_id = ps.quote_id, updated_at = now()
FROM payment_schedules ps
WHERE r.schedule_id = ps.id AND ps.quote_id IS NOT NULL AND r.quote_id IS DISTINCT FROM ps.quote_id;

-- ─── 7. Workflow salvati e compatibilità ───────────────────────────────

UPDATE workflows SET nodes = replace(nodes::text, 'quotes_v2', 'quotes')::jsonb
WHERE nodes::text LIKE '%quotes\_v2%';

-- Vista aggiornabile (una tabella, nessun join): INSERT/UPDATE/DELETE/RETURNING
-- funzionano come sulla tabella. Si elimina in F8.
CREATE VIEW quotes_v2 AS SELECT * FROM quotes;
COMMENT ON VIEW quotes_v2 IS 'Compatibilità fase 6 (workflow salvati, immagine precedente): da eliminare in F8.';
