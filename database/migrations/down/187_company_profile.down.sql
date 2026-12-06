-- Down di 187_company_profile.sql. Rimette le righe di site_settings com'erano
-- prima della fusione (company_profile_migration_backup: le modifiche fatte
-- al profilo dopo la 187 si perdono), ricrea invoice_settings,
-- invoice_numbering e generate_document_number() con i loro dati e toglie lo
-- snapshot del fornitore dai preventivi.

-- ─── site_settings ───────────────────────────────
INSERT INTO site_settings (key, value, updated_at)
SELECT key, value, now() FROM company_profile_migration_backup
WHERE key NOT LIKE 'table:%' AND value IS NOT NULL
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();

DELETE FROM site_settings s
USING company_profile_migration_backup b
WHERE b.key = s.key AND b.key NOT LIKE 'table:%' AND b.value IS NULL;

-- ─── invoice_numbering e generate_document_number() (010) ───────────────
CREATE TABLE invoice_numbering (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  type text NOT NULL,
  year integer NOT NULL,
  last_number integer DEFAULT 0,
  prefix text DEFAULT ''::text,
  CONSTRAINT invoice_numbering_pkey PRIMARY KEY (id),
  CONSTRAINT invoice_numbering_type_year_key UNIQUE (type, year),
  CONSTRAINT invoice_numbering_type_check CHECK (type = ANY (ARRAY['invoice'::text, 'quote'::text]))
);

INSERT INTO invoice_numbering
SELECT r.* FROM company_profile_migration_backup b,
  jsonb_populate_recordset(NULL::invoice_numbering, b.value) r
WHERE b.key = 'table:invoice_numbering';

CREATE OR REPLACE FUNCTION generate_document_number(p_type text)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_year INTEGER := EXTRACT(YEAR FROM CURRENT_DATE);
  v_number INTEGER;
  v_prefix TEXT;
BEGIN
  -- Inserisci riga se non esiste
  INSERT INTO invoice_numbering (type, year, prefix)
  VALUES (p_type, v_year, CASE WHEN p_type = 'invoice' THEN 'FT-' ELSE 'PV-' END)
  ON CONFLICT (type, year) DO NOTHING;

  -- Incrementa e recupera
  UPDATE invoice_numbering
  SET last_number = last_number + 1
  WHERE type = p_type AND year = v_year
  RETURNING last_number, prefix INTO v_number, v_prefix;

  RETURN v_prefix || v_year || '-' || LPAD(v_number::TEXT, 4, '0');
END;
$function$;

-- ─── invoice_settings (010, trigger di 010 e 012) ───────────────
CREATE TABLE invoice_settings (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  company_name text,
  company_address text,
  company_city text,
  company_postal_code text,
  company_country text DEFAULT 'Italia'::text,
  vat_number text,
  fiscal_code text,
  rea_number text,
  share_capital text,
  company_email text,
  company_phone text,
  company_website text,
  bank_name text,
  bank_iban text,
  bank_bic text,
  default_payment_terms text DEFAULT 'Pagamento a 30 giorni dalla data fattura'::text,
  default_notes text,
  default_tax_rate numeric(5,2) DEFAULT 22.00,
  default_currency text DEFAULT 'EUR'::text,
  invoice_prefix text DEFAULT 'FT-'::text,
  quote_prefix text DEFAULT 'PV-'::text,
  logo_url text,
  primary_color text DEFAULT '#2563eb'::text,
  footer_text text,
  created_at timestamp with time zone DEFAULT now(),
  updated_at timestamp with time zone DEFAULT now(),
  CONSTRAINT invoice_settings_pkey PRIMARY KEY (id)
);

INSERT INTO invoice_settings
SELECT r.* FROM company_profile_migration_backup b,
  jsonb_populate_recordset(NULL::invoice_settings, b.value) r
WHERE b.key = 'table:invoice_settings';

CREATE TRIGGER update_invoice_settings_updated_at BEFORE UPDATE ON invoice_settings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER audit_invoice_settings AFTER INSERT OR DELETE OR UPDATE ON invoice_settings
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_function();

-- Policy di 010 (RLS resta disattivata dal runner; le policy si ricreano
-- dove esistono ruolo e funzione, come prima della 187).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') AND to_regprocedure('is_admin()') IS NOT NULL THEN
    CREATE POLICY "Admin full access settings" ON invoice_settings TO authenticated
      USING (is_admin()) WITH CHECK (is_admin());
    CREATE POLICY "Admin full access numbering" ON invoice_numbering TO authenticated
      USING (is_admin()) WITH CHECK (is_admin());
  END IF;
END $$;

-- ─── Preventivi: guardia di 182 e niente snapshot ───────────────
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

ALTER TABLE quotes DROP COLUMN supplier_snapshot;

DROP TABLE company_profile_migration_report;
DROP TABLE company_profile_migration_backup;
