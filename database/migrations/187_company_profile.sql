-- 187_company_profile.sql — profilo aziendale: una sola fonte (fase 8).
--
-- Prima i dati del fornitore stavano in quattro posti che non si vedevano:
--   - quote.settings (ragione sociale, indirizzo in una stringa, P.IVA,
--     rappresentante, contatti, banca, IBAN, logo, colore): letto grezzo dal
--     PDF del preventivo, dall'email della copia firmata (unica fonte
--     dell'IBAN) e prima fonte dei PDF di proforma e fatture;
--   - business.profile: schema annidato senza provincia, ma il form admin
--     scriveva chiavi piatte (address_*, tax_code, pec, bank_*); letto da XML
--     FatturaPA, import Desksite, sito, ripiego dei PDF e dei link a bonifico;
--   - billing.bank_accounts (nessuna UI): prima scelta per i link a bonifico;
--   - invoice_settings (tabella del 2024): terzo ripiego per l'IBAN.
-- Risultato: tre IBAN diversi possibili su PDF, link ed email; indirizzo in 4
-- forme; denominazione diversa tra XML e PDF.
--
-- Dopo:
--   business.profile         unico schema annidato (lib/settings-schema.ts):
--                            forma giuridica, titolare (Nome/Cognome dell'XML
--                            per la ditta individuale), denominazione (società),
--                            nome commerciale, P.IVA, CF, regime fiscale (RF19),
--                            indirizzo con provincia, PEC, codice destinatario,
--                            email, telefono, sito, logo, colore
--   billing.bank_accounts    unica fonte dei conti (uno predefinito)
--   quote.settings           solo le impostazioni del preventivo (diciture,
--                            bollo, contratto, materiali)
--   quotes.supplier_snapshot fornitore congelato alla firma: i preventivi già
--                            firmati ricevono qui i valori che i loro PDF
--                            mostrano oggi (quote.settings), prima della fusione
--   company_profile_migration_report   un rigo per campo: valori trovati per
--                            fonte, valore scelto, esito (concordi, conflitto,
--                            unica fonte, vuoto, da verificare, non valido)
--   company_profile_migration_backup   le righe di prima (per il down)
--
-- Precedenze (valori non vuoti battono i vuoti):
--   ragione sociale, P.IVA, IBAN, logo, colore  quote.settings (i PDF), poi
--                            business.profile, billing.bank_accounts, invoice_settings
--   indirizzo strutturato    business.profile annidato, poi chiavi piatte,
--                            poi invoice_settings
--   email, telefono, sito    business.profile (sito e contatti), poi
--                            quote.settings, poi invoice_settings
--   codice fiscale           business.profile.fiscal_code (l'XML), poi
--                            tax_code (form), poi invoice_settings
--
-- Eliminati: le chiavi senza lettori (automation.rules, design.defaults,
-- website.defaults, delivery.templates, quotes.templates, portal.settings), i
-- campi morti di billing.defaults, business.profile e quote.settings, le
-- tabelle invoice_settings e invoice_numbering e generate_document_number()
-- (nessun codice le usa dopo la fase 4).

-- ─── 0. Funzioni di appoggio (solo per questa sessione) ───────────────────

CREATE OR REPLACE FUNCTION pg_temp.cp_txt(v jsonb) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN jsonb_typeof(v) IN ('string', 'number') THEN NULLIF(btrim(v #>> '{}'), '') END
$$;

CREATE OR REPLACE FUNCTION pg_temp.cp_vat(v text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN x ~ '^IT[0-9]{11}$' THEN substr(x, 3) ELSE NULLIF(x, '') END
  FROM (SELECT upper(regexp_replace(coalesce(v, ''), '[\s./-]', '', 'g')) AS x) s
$$;

CREATE OR REPLACE FUNCTION pg_temp.cp_compact(v text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT NULLIF(upper(regexp_replace(coalesce(v, ''), '[\s./-]', '', 'g')), '')
$$;

CREATE OR REPLACE FUNCTION pg_temp.cp_vat_ok(v text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  s int := 0;
  n int;
BEGIN
  IF v IS NULL OR v !~ '^[0-9]{11}$' OR v = '00000000000' THEN RETURN false; END IF;
  FOR i IN 0..10 LOOP
    n := substr(v, i + 1, 1)::int;
    IF i % 2 = 1 THEN
      n := n * 2;
      IF n > 9 THEN n := n - 9; END IF;
    END IF;
    s := s + n;
  END LOOP;
  RETURN s % 10 = 0;
END $$;

-- Codice fiscale: 16 caratteri con carattere di controllo (omocodie
-- comprese) o 11 cifre (persone giuridiche), come lib/customers/fiscal.ts.
CREATE OR REPLACE FUNCTION pg_temp.cp_cf_ok(v text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  odd int[] := ARRAY[1,0,5,7,9,13,15,17,19,21,2,4,18,20,11,3,6,8,12,14,16,10,22,25,24,23];
  s int := 0;
  ch text;
  val int;
BEGIN
  IF v ~ '^[0-9]{11}$' THEN RETURN pg_temp.cp_vat_ok(v); END IF;
  IF v IS NULL OR v !~ '^[A-Z]{6}[0-9LMNPQRSTUV]{2}[ABCDEHLMPRST][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z]$' THEN
    RETURN false;
  END IF;
  FOR i IN 1..15 LOOP
    ch := substr(v, i, 1);
    val := CASE WHEN ch ~ '[0-9]' THEN ch::int ELSE ascii(ch) - 65 END;
    s := s + CASE WHEN i % 2 = 1 THEN odd[val + 1] ELSE val END;
  END LOOP;
  RETURN chr(65 + s % 26) = substr(v, 16, 1);
END $$;

-- IBAN: struttura e controllo modulo 97 (ISO 13616).
CREATE OR REPLACE FUNCTION pg_temp.cp_iban_ok(v text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  r text;
  d text;
  rem int := 0;
BEGIN
  IF v IS NULL OR v !~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$' THEN RETURN false; END IF;
  IF left(v, 2) = 'IT' AND length(v) <> 27 THEN RETURN false; END IF;
  r := substr(v, 5) || left(v, 4);
  FOR i IN 1..length(r) LOOP
    d := CASE WHEN substr(r, i, 1) ~ '[A-Z]' THEN (ascii(substr(r, i, 1)) - 55)::text ELSE substr(r, i, 1) END;
    FOR j IN 1..length(d) LOOP
      rem := (rem * 10 + substr(d, j, 1)::int) % 97;
    END LOOP;
  END LOOP;
  RETURN rem = 1;
END $$;

-- ─── 1. Report e copia di sicurezza ───────────────────────────────

CREATE TABLE company_profile_migration_report (
  id          serial PRIMARY KEY,
  field       text NOT NULL UNIQUE,
  chosen      text,
  source      text,
  candidates  jsonb NOT NULL DEFAULT '[]'::jsonb,
  outcome     text NOT NULL CHECK (outcome IN ('concordi', 'conflitto', 'unica_fonte', 'vuoto', 'da_verificare', 'non_valido')),
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE company_profile_migration_report IS
  'Migrazione 187: per ogni campo del profilo aziendale i valori trovati (quote.settings, business.profile, billing.bank_accounts, invoice_settings), quello scelto e l''esito. Da consultare dopo il deploy: i "non_valido" bloccano i documenti finché non si correggono in Impostazioni.';

CREATE TABLE company_profile_migration_backup (
  key         text PRIMARY KEY,
  value       jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE company_profile_migration_backup IS
  'Migrazione 187: righe di site_settings e tabelle invoice_settings/invoice_numbering com''erano prima della fusione (value NULL = la riga non c''era). Le usa il down.';

INSERT INTO company_profile_migration_backup (key, value)
SELECT k, (SELECT value FROM site_settings WHERE key = k)
FROM unnest(ARRAY[
  'business.profile', 'quote.settings', 'billing.bank_accounts', 'billing.defaults',
  'automation.rules', 'design.defaults', 'website.defaults', 'delivery.templates',
  'quotes.templates', 'portal.settings'
]) AS k;

INSERT INTO company_profile_migration_backup (key, value)
SELECT 'table:invoice_settings', coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.created_at), '[]'::jsonb) FROM invoice_settings i;
INSERT INTO company_profile_migration_backup (key, value)
SELECT 'table:invoice_numbering', coalesce(jsonb_agg(to_jsonb(n) ORDER BY n.type, n.year), '[]'::jsonb) FROM invoice_numbering n;

-- Sceglie il primo valore non vuoto (candidati già normalizzati, in ordine di
-- precedenza) e scrive il rigo del report.
CREATE OR REPLACE FUNCTION pg_temp.cp_pick(p_field text, p_candidates jsonb, p_note text DEFAULT NULL) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  found jsonb;
  n int;
  n_distinct int;
  result text;
BEGIN
  SELECT coalesce(jsonb_agg(jsonb_build_object('source', c->>'source', 'value', btrim(c->>'value')) ORDER BY ord), '[]'::jsonb)
  INTO found
  FROM jsonb_array_elements(p_candidates) WITH ORDINALITY AS e(c, ord)
  WHERE NULLIF(btrim(coalesce(c->>'value', '')), '') IS NOT NULL;

  n := jsonb_array_length(found);
  SELECT count(DISTINCT lower(regexp_replace(c->>'value', '\s+', ' ', 'g'))) INTO n_distinct
  FROM jsonb_array_elements(found) AS c;
  result := found->0->>'value';

  INSERT INTO company_profile_migration_report (field, chosen, source, candidates, outcome, note)
  VALUES (
    p_field, result, found->0->>'source', found,
    CASE WHEN n = 0 THEN 'vuoto' WHEN n = 1 THEN 'unica_fonte' WHEN n_distinct = 1 THEN 'concordi' ELSE 'conflitto' END,
    p_note
  );
  RETURN coalesce(result, '');
END $$;

CREATE OR REPLACE FUNCTION pg_temp.cp_flag(p_field text, p_outcome text, p_note text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE company_profile_migration_report
  SET outcome = CASE WHEN outcome = 'non_valido' THEN outcome ELSE p_outcome END,
      note = concat_ws(' ', NULLIF(note, ''), p_note)
  WHERE field = p_field;
  IF NOT FOUND THEN
    INSERT INTO company_profile_migration_report (field, outcome, note) VALUES (p_field, p_outcome, p_note);
  END IF;
END $$;

-- ─── 2. Preventivi firmati: snapshot del fornitore ───────────────────────
-- Prima della fusione: i valori che i PDF dei firmati mostrano oggi
-- (quote.settings letto grezzo da lib/quotes/pdf.ts). Da ora lo snapshot si
-- scrive alla firma e la copia firmata rigenerata usa quello.

ALTER TABLE quotes ADD COLUMN supplier_snapshot jsonb;
COMMENT ON COLUMN quotes.supplier_snapshot IS
  'Fornitore alla firma (DocumentSupplier di @calicchia/shared: nome, denominazione, P.IVA, indirizzo, contatti, logo, colore, conto). Scritto una volta, poi immutabile (quotes_signed_guard).';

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
    -- Lo snapshot del fornitore si scrive una volta sola (alla firma, o alla
    -- prima rigenerazione per un firmato che non lo ha) e poi non cambia.
    IF OLD.supplier_snapshot IS NOT NULL AND NEW.supplier_snapshot IS DISTINCT FROM OLD.supplier_snapshot THEN
      RAISE EXCEPTION 'Preventivo firmato: il fornitore della firma non è modificabile' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

UPDATE quotes q
SET supplier_snapshot = jsonb_build_object(
  'name', coalesce(pg_temp.cp_txt(s.qs->'ragione_sociale'), ''),
  'legal_name', coalesce(pg_temp.cp_txt(s.qs->'ragione_sociale'), ''),
  'representative', coalesce(pg_temp.cp_txt(s.qs->'legale_rappresentante'), pg_temp.cp_txt(s.qs->'ragione_sociale'), ''),
  'vat_number', coalesce(pg_temp.cp_txt(s.qs->'piva'), ''),
  'fiscal_code', '',
  'address', coalesce(pg_temp.cp_txt(s.qs->'indirizzo'), ''),
  'email', coalesce(pg_temp.cp_txt(s.qs->'email_fornitore'), ''),
  'phone', coalesce(pg_temp.cp_txt(s.qs->'telefono'), ''),
  'website', coalesce(pg_temp.cp_txt(s.qs->'sito_web'), ''),
  'logo_url', coalesce(pg_temp.cp_txt(s.qs->'logo_url'), ''),
  'color', coalesce(pg_temp.cp_txt(s.qs->'colore_primario'), '#f57f44'),
  'iban', coalesce(pg_temp.cp_txt(s.qs->'iban'), ''),
  'bic', coalesce(pg_temp.cp_txt(s.qs->'bic'), ''),
  'bank', coalesce(pg_temp.cp_txt(s.qs->'banca'), ''),
  'holder', coalesce(pg_temp.cp_txt(s.qs->'legale_rappresentante'), pg_temp.cp_txt(s.qs->'ragione_sociale'), '')
)
FROM (SELECT value AS qs FROM site_settings WHERE key = 'quote.settings' AND jsonb_typeof(value) = 'object') s
WHERE q.status = 'signed' AND q.supplier_snapshot IS NULL;

-- ─── 3. Fusione nel profilo e nei conti ───────────────────────────────

DO $$
DECLARE
  qs   jsonb := coalesce((SELECT value FROM site_settings WHERE key = 'quote.settings' AND jsonb_typeof(value) = 'object'), '{}'::jsonb);
  bp   jsonb := coalesce((SELECT value FROM site_settings WHERE key = 'business.profile' AND jsonb_typeof(value) = 'object'), '{}'::jsonb);
  fs   jsonb := coalesce((SELECT value FROM site_settings WHERE key = 'freelancer.studio' AND jsonb_typeof(value) = 'object'), '{}'::jsonb);
  ba   jsonb := coalesce((SELECT value->'accounts' FROM site_settings WHERE key = 'billing.bank_accounts' AND jsonb_typeof(value->'accounts') = 'array'), '[]'::jsonb);
  inv  jsonb := coalesce((SELECT to_jsonb(i) FROM invoice_settings i ORDER BY i.updated_at DESC NULLS LAST LIMIT 1), '{}'::jsonb);
  bpa  jsonb;
  vat_regime text := coalesce(pg_temp.cp_txt(fs->'vat_regime'), 'forfettario');

  v_owner text; v_first text; v_last text; v_owner_src text;
  v_form text; v_company text; v_trade text; v_legal text;
  v_vat text; v_cf text; v_regime text;
  v_street text; v_zip text; v_city text; v_prov text; v_country text;
  v_pec text; v_sdi text; v_email text; v_phone text; v_site text; v_logo text; v_color text;
  v_iban text; v_iban_src text; v_bic text; v_bank text; v_holder text;
  v_line text;
  accounts jsonb := '[]'::jsonb;
  acc jsonb;
  kept jsonb;
  matched boolean := false;
  person_re constant text := '^[^\s\d@&]+(\s+[^\s\d@&]+){1,3}$';
  company_re constant text := '(\m(s\.?r\.?l|s\.?p\.?a|s\.?n\.?c|s\.?a\.?s|design|studio|agenzia|group|srls)\M)';
BEGIN
  bpa := CASE WHEN jsonb_typeof(bp->'address') = 'object' THEN bp->'address' ELSE '{}'::jsonb END;

  -- Titolare (Nome e Cognome dell'XML per la ditta individuale).
  v_owner := pg_temp.cp_pick('owner', jsonb_build_array(
    jsonb_build_object('source', 'quote.settings.legale_rappresentante', 'value', pg_temp.cp_txt(qs->'legale_rappresentante')),
    jsonb_build_object('source', 'business.profile.first_name+last_name',
      'value', NULLIF(concat_ws(' ', pg_temp.cp_txt(bp->'first_name'), pg_temp.cp_txt(bp->'last_name')), '')),
    jsonb_build_object('source', 'business.profile.legal_name (nome di persona)',
      'value', CASE WHEN pg_temp.cp_txt(bp->'legal_name') ~* person_re AND pg_temp.cp_txt(bp->'legal_name') !~* company_re
                    THEN pg_temp.cp_txt(bp->'legal_name') END)
  ));
  v_owner := regexp_replace(v_owner, '\s+', ' ', 'g');
  SELECT source INTO v_owner_src FROM company_profile_migration_report WHERE field = 'owner';
  IF v_owner_src = 'business.profile.first_name+last_name' THEN
    v_first := coalesce(pg_temp.cp_txt(bp->'first_name'), '');
    v_last := coalesce(pg_temp.cp_txt(bp->'last_name'), '');
  ELSE
    v_first := coalesce(substring(v_owner FROM '^\S+'), '');
    v_last := coalesce(btrim(substring(v_owner FROM '^\S+\s+(.*)$')), '');
    IF v_owner <> '' THEN
      PERFORM pg_temp.cp_flag('owner', 'da_verificare',
        format('Diviso in nome "%s" e cognome "%s" alla prima parola: verifica in Impostazioni → Profilo aziendale (vanno nell''XML).', v_first, v_last));
    END IF;
  END IF;
  IF v_first = '' OR v_last = '' THEN
    PERFORM pg_temp.cp_flag('owner', 'da_verificare', 'Nome e cognome del titolare sono obbligatori per la fattura elettronica.');
  END IF;

  -- Codice fiscale (serve anche a dedurre la forma giuridica).
  v_cf := pg_temp.cp_pick('fiscal_code', jsonb_build_array(
    jsonb_build_object('source', 'business.profile.fiscal_code', 'value', pg_temp.cp_compact(pg_temp.cp_txt(bp->'fiscal_code'))),
    jsonb_build_object('source', 'business.profile.tax_code', 'value', pg_temp.cp_compact(pg_temp.cp_txt(bp->'tax_code'))),
    jsonb_build_object('source', 'invoice_settings.fiscal_code', 'value', pg_temp.cp_compact(pg_temp.cp_txt(inv->'fiscal_code')))
  ));

  -- Forma giuridica: il forfettario è solo delle persone fisiche; altrimenti
  -- un codice fiscale numerico indica una società.
  v_form := CASE WHEN vat_regime <> 'forfettario' AND v_cf ~ '^[0-9]{11}$' THEN 'company' ELSE 'individual' END;
  INSERT INTO company_profile_migration_report (field, chosen, source, outcome, note)
  VALUES ('legal_form', v_form, 'dedotta', 'da_verificare',
    CASE WHEN v_form = 'individual'
      THEN format('Ditta individuale (regime %s, codice fiscale di persona): nell''XML Nome e Cognome del titolare.', vat_regime)
      ELSE 'Società (codice fiscale numerico, regime non forfettario): nell''XML la Denominazione.' END);

  v_legal := CASE WHEN v_form = 'individual' THEN v_owner ELSE '' END;

  -- Denominazione sociale (solo società): quella dei PDF prima.
  IF v_form = 'company' THEN
    v_company := pg_temp.cp_pick('company_name', jsonb_build_array(
      jsonb_build_object('source', 'quote.settings.ragione_sociale', 'value', pg_temp.cp_txt(qs->'ragione_sociale')),
      jsonb_build_object('source', 'business.profile.legal_name', 'value', pg_temp.cp_txt(bp->'legal_name')),
      jsonb_build_object('source', 'business.profile.company_name', 'value', pg_temp.cp_txt(bp->'company_name')),
      jsonb_build_object('source', 'invoice_settings.company_name', 'value', pg_temp.cp_txt(inv->'company_name'))
    ));
    v_legal := v_company;
  ELSE
    v_company := '';
  END IF;

  -- Nome commerciale: la ragione sociale dei PDF se non è il nome del
  -- titolare (o la denominazione), poi il "Nome azienda" del profilo.
  v_trade := pg_temp.cp_pick('trade_name', (
    SELECT coalesce(jsonb_agg(c ORDER BY ord), '[]'::jsonb)
    FROM jsonb_array_elements(jsonb_build_array(
      jsonb_build_object('source', 'quote.settings.ragione_sociale', 'value', pg_temp.cp_txt(qs->'ragione_sociale')),
      jsonb_build_object('source', 'business.profile.company_name', 'value', pg_temp.cp_txt(bp->'company_name')),
      jsonb_build_object('source', 'business.profile.legal_name', 'value', pg_temp.cp_txt(bp->'legal_name')),
      jsonb_build_object('source', 'invoice_settings.company_name', 'value', pg_temp.cp_txt(inv->'company_name'))
    )) WITH ORDINALITY AS e(c, ord)
    WHERE lower(regexp_replace(coalesce(c->>'value', ''), '\s+', ' ', 'g')) <> lower(v_legal)
  ), 'Escluse le fonti uguali alla denominazione legale.');

  -- P.IVA: quella dei PDF prima.
  v_vat := pg_temp.cp_pick('vat_number', jsonb_build_array(
    jsonb_build_object('source', 'quote.settings.piva', 'value', pg_temp.cp_vat(pg_temp.cp_txt(qs->'piva'))),
    jsonb_build_object('source', 'business.profile.vat_number', 'value', pg_temp.cp_vat(pg_temp.cp_txt(bp->'vat_number'))),
    jsonb_build_object('source', 'invoice_settings.vat_number', 'value', pg_temp.cp_vat(pg_temp.cp_txt(inv->'vat_number')))
  ));

  v_regime := CASE WHEN vat_regime = 'ordinario' THEN 'RF01' ELSE 'RF19' END;
  INSERT INTO company_profile_migration_report (field, chosen, source, outcome, note)
  VALUES ('tax_regime', v_regime, 'freelancer.studio.vat_regime', 'unica_fonte',
    'Prima l''XML scriveva sempre RF19: ora il regime fiscale è un campo del profilo.');

  -- Indirizzo strutturato: annidato, poi chiavi piatte, poi invoice_settings.
  v_street := pg_temp.cp_pick('address.street', jsonb_build_array(
    jsonb_build_object('source', 'business.profile.address.street', 'value', pg_temp.cp_txt(bpa->'street')),
    jsonb_build_object('source', 'business.profile.address_street', 'value', pg_temp.cp_txt(bp->'address_street')),
    jsonb_build_object('source', 'invoice_settings.company_address', 'value', pg_temp.cp_txt(inv->'company_address'))
  ));
  v_zip := pg_temp.cp_pick('address.postal_code', jsonb_build_array(
    jsonb_build_object('source', 'business.profile.address.postal_code', 'value', pg_temp.cp_txt(bpa->'postal_code')),
    jsonb_build_object('source', 'business.profile.address_zip', 'value', pg_temp.cp_txt(bp->'address_zip')),
    jsonb_build_object('source', 'invoice_settings.company_postal_code', 'value', pg_temp.cp_txt(inv->'company_postal_code'))
  ));
  v_city := pg_temp.cp_pick('address.city', jsonb_build_array(
    jsonb_build_object('source', 'business.profile.address.city', 'value', pg_temp.cp_txt(bpa->'city')),
    jsonb_build_object('source', 'business.profile.address_city', 'value', pg_temp.cp_txt(bp->'address_city')),
    jsonb_build_object('source', 'invoice_settings.company_city', 'value', pg_temp.cp_txt(inv->'company_city'))
  ));
  v_prov := upper(pg_temp.cp_pick('address.province', jsonb_build_array(
    jsonb_build_object('source', 'business.profile.address.province', 'value', upper(pg_temp.cp_txt(bpa->'province'))),
    jsonb_build_object('source', 'business.profile.address_province', 'value', upper(pg_temp.cp_txt(bp->'address_province')))
  )));
  v_country := upper(pg_temp.cp_pick('address.country', jsonb_build_array(
    jsonb_build_object('source', 'business.profile.address.country', 'value', upper(pg_temp.cp_txt(bpa->'country'))),
    jsonb_build_object('source', 'business.profile.address_country', 'value', upper(pg_temp.cp_txt(bp->'address_country')))
  )));
  IF v_country IN ('', 'ITALIA', 'ITALY', 'ITA') THEN v_country := 'IT'; END IF;

  v_line := concat_ws(', ', NULLIF(v_street, ''),
    NULLIF(concat_ws(' ', NULLIF(v_zip, ''), NULLIF(v_city, ''), CASE WHEN v_prov <> '' THEN '(' || v_prov || ')' END), ''));
  INSERT INTO company_profile_migration_report (field, chosen, source, candidates, outcome, note)
  VALUES ('address (riga dei PDF)', v_line, 'indirizzo strutturato',
    jsonb_build_array(jsonb_build_object('source', 'quote.settings.indirizzo', 'value', pg_temp.cp_txt(qs->'indirizzo'))),
    CASE WHEN pg_temp.cp_txt(qs->'indirizzo') IS NULL THEN 'unica_fonte'
         WHEN lower(regexp_replace(pg_temp.cp_txt(qs->'indirizzo'), '[\s,()]+', '', 'g')) = lower(regexp_replace(v_line, '[\s,()]+', '', 'g')) THEN 'concordi'
         ELSE 'da_verificare' END,
    'I PDF ora compongono la riga dall''indirizzo strutturato invece di quote.settings.indirizzo.');

  v_pec := lower(pg_temp.cp_pick('pec_email', jsonb_build_array(
    jsonb_build_object('source', 'business.profile.pec_email', 'value', lower(pg_temp.cp_txt(bp->'pec_email'))),
    jsonb_build_object('source', 'business.profile.pec', 'value', lower(pg_temp.cp_txt(bp->'pec')))
  )));
  v_sdi := upper(pg_temp.cp_pick('sdi_code', jsonb_build_array(
    jsonb_build_object('source', 'business.profile.sdi_code', 'value', pg_temp.cp_compact(pg_temp.cp_txt(bp->'sdi_code')))
  )));

  -- Contatti: quelli del sito (business.profile) prima.
  v_email := lower(pg_temp.cp_pick('email', jsonb_build_array(
    jsonb_build_object('source', 'business.profile.email', 'value', lower(pg_temp.cp_txt(bp->'email'))),
    jsonb_build_object('source', 'quote.settings.email_fornitore', 'value', lower(pg_temp.cp_txt(qs->'email_fornitore'))),
    jsonb_build_object('source', 'invoice_settings.company_email', 'value', lower(pg_temp.cp_txt(inv->'company_email')))
  )));
  v_phone := pg_temp.cp_pick('phone', jsonb_build_array(
    jsonb_build_object('source', 'business.profile.phone', 'value', pg_temp.cp_txt(bp->'phone')),
    jsonb_build_object('source', 'quote.settings.telefono', 'value', pg_temp.cp_txt(qs->'telefono')),
    jsonb_build_object('source', 'invoice_settings.company_phone', 'value', pg_temp.cp_txt(inv->'company_phone'))
  ));
  v_site := pg_temp.cp_pick('website', jsonb_build_array(
    jsonb_build_object('source', 'business.profile.website', 'value', pg_temp.cp_txt(bp->'website')),
    jsonb_build_object('source', 'quote.settings.sito_web', 'value', pg_temp.cp_txt(qs->'sito_web')),
    jsonb_build_object('source', 'invoice_settings.company_website', 'value', pg_temp.cp_txt(inv->'company_website'))
  ));

  -- Logo e colore: quelli dei PDF prima.
  v_logo := pg_temp.cp_pick('logo_url', jsonb_build_array(
    jsonb_build_object('source', 'quote.settings.logo_url', 'value', pg_temp.cp_txt(qs->'logo_url')),
    jsonb_build_object('source', 'business.profile.logo_url', 'value', pg_temp.cp_txt(bp->'logo_url')),
    jsonb_build_object('source', 'invoice_settings.logo_url', 'value', pg_temp.cp_txt(inv->'logo_url'))
  ));
  v_color := pg_temp.cp_pick('brand_color', jsonb_build_array(
    jsonb_build_object('source', 'quote.settings.colore_primario', 'value', pg_temp.cp_txt(qs->'colore_primario'))
  ), 'business.profile.document_primary_color e invoice_settings.primary_color non avevano lettori.');
  IF v_color = '' THEN v_color := '#f57f44'; END IF;

  -- ── Conti ──
  -- IBAN: quello dei PDF (quote.settings) prima, poi il conto predefinito di
  -- billing.bank_accounts, poi le chiavi del form e invoice_settings.
  v_iban := pg_temp.cp_pick('iban', jsonb_build_array(
    jsonb_build_object('source', 'quote.settings.iban', 'value', pg_temp.cp_compact(pg_temp.cp_txt(qs->'iban'))),
    jsonb_build_object('source', 'billing.bank_accounts (predefinito)', 'value',
      (SELECT pg_temp.cp_compact(pg_temp.cp_txt(a->'iban')) FROM jsonb_array_elements(ba) a
       WHERE pg_temp.cp_txt(a->'iban') IS NOT NULL ORDER BY (a->>'is_default' = 'true') DESC NULLS LAST LIMIT 1)),
    jsonb_build_object('source', 'business.profile.bank_iban', 'value', pg_temp.cp_compact(pg_temp.cp_txt(bp->'bank_iban'))),
    jsonb_build_object('source', 'invoice_settings.bank_iban', 'value', pg_temp.cp_compact(pg_temp.cp_txt(inv->'bank_iban')))
  ));
  SELECT source INTO v_iban_src FROM company_profile_migration_report WHERE field = 'iban';

  v_bic := coalesce(CASE v_iban_src
    WHEN 'quote.settings.iban' THEN pg_temp.cp_compact(pg_temp.cp_txt(qs->'bic'))
    WHEN 'business.profile.bank_iban' THEN pg_temp.cp_compact(pg_temp.cp_txt(bp->'bank_bic'))
    WHEN 'invoice_settings.bank_iban' THEN pg_temp.cp_compact(pg_temp.cp_txt(inv->'bank_bic'))
  END, '');
  v_bank := coalesce(CASE v_iban_src
    WHEN 'quote.settings.iban' THEN pg_temp.cp_txt(qs->'banca')
    WHEN 'business.profile.bank_iban' THEN pg_temp.cp_txt(bp->'bank_name')
    WHEN 'invoice_settings.bank_iban' THEN pg_temp.cp_txt(inv->'bank_name')
  END, '');
  -- Intestatario come lo stampavano PDF ed email della firma.
  v_holder := coalesce(CASE WHEN v_iban_src = 'quote.settings.iban'
    THEN coalesce(pg_temp.cp_txt(qs->'legale_rappresentante'), pg_temp.cp_txt(qs->'ragione_sociale')) END, '');

  -- I conti già definiti restano (normalizzati); quello scelto diventa il
  -- predefinito. Un conto senza IBAN o con un IBAN ripetuto si scarta (nel report).
  FOR acc IN SELECT a FROM jsonb_array_elements(ba) a LOOP
    IF jsonb_typeof(acc) <> 'object' OR pg_temp.cp_compact(pg_temp.cp_txt(acc->'iban')) IS NULL
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(accounts) k WHERE k->>'iban' = pg_temp.cp_compact(pg_temp.cp_txt(acc->'iban'))) THEN
      PERFORM pg_temp.cp_flag('iban', 'da_verificare', format('Conto scartato da billing.bank_accounts: %s.', acc::text));
      CONTINUE;
    END IF;
    kept := jsonb_build_object(
      'id', coalesce(pg_temp.cp_txt(acc->'id'), gen_random_uuid()::text),
      'label', coalesce(pg_temp.cp_txt(acc->'label'), ''),
      'bank_name', coalesce(pg_temp.cp_txt(acc->'bank_name'), pg_temp.cp_txt(acc->'label'), ''),
      'holder_name', coalesce(pg_temp.cp_txt(acc->'holder_name'), ''),
      'iban', pg_temp.cp_compact(pg_temp.cp_txt(acc->'iban')),
      'bic', coalesce(pg_temp.cp_compact(pg_temp.cp_txt(acc->'bic')), ''),
      'is_default', false,
      'default_causal', coalesce(pg_temp.cp_txt(acc->'default_causal'), '')
    );
    IF kept->>'iban' = v_iban THEN
      matched := true;
      kept := kept || jsonb_build_object(
        'is_default', true,
        'bank_name', CASE WHEN kept->>'bank_name' = '' THEN v_bank ELSE kept->>'bank_name' END,
        'bic', CASE WHEN kept->>'bic' = '' THEN v_bic ELSE kept->>'bic' END,
        'holder_name', CASE WHEN kept->>'holder_name' = '' THEN v_holder ELSE kept->>'holder_name' END
      );
    END IF;
    accounts := accounts || jsonb_build_array(kept);
  END LOOP;
  IF v_iban <> '' AND NOT matched THEN
    accounts := jsonb_build_array(jsonb_build_object(
      'id', gen_random_uuid()::text, 'label', 'Conto principale', 'bank_name', v_bank,
      'holder_name', v_holder, 'iban', v_iban, 'bic', v_bic, 'is_default', true, 'default_causal', ''
    )) || accounts;
  END IF;
  IF jsonb_array_length(accounts) > 0 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(accounts) k WHERE (k->>'is_default')::boolean) THEN
    accounts := jsonb_set(accounts, '{0,is_default}', 'true'::jsonb);
  END IF;
  -- Al più 10 conti (limite dello schema).
  IF jsonb_array_length(accounts) > 10 THEN
    PERFORM pg_temp.cp_flag('iban', 'da_verificare', format('Conti oltre il decimo scartati: %s.', (SELECT jsonb_agg(a) FROM jsonb_array_elements(accounts) WITH ORDINALITY e(a, o) WHERE o > 10)::text));
    accounts := (SELECT jsonb_agg(a ORDER BY o) FROM jsonb_array_elements(accounts) WITH ORDINALITY e(a, o) WHERE o <= 10);
  END IF;

  -- ── Validità (le stesse regole di lib/settings-schema.ts) ──
  -- Un valore non valido resta com'è: loadCompanyProfile() lo rifiuta con un
  -- errore esplicito finché non si corregge in Impostazioni.
  IF v_vat <> '' AND NOT pg_temp.cp_vat_ok(v_vat) THEN
    PERFORM pg_temp.cp_flag('vat_number', 'non_valido', 'P.IVA non valida (11 cifre con cifra di controllo).');
  END IF;
  IF v_cf <> '' AND NOT pg_temp.cp_cf_ok(v_cf) THEN
    PERFORM pg_temp.cp_flag('fiscal_code', 'non_valido', 'Codice fiscale non valido (formato o carattere di controllo).');
  END IF;
  IF v_prov !~ '^([A-Z]{2})?$' THEN
    PERFORM pg_temp.cp_flag('address.province', 'non_valido', 'Provincia: serve la sigla di 2 lettere.');
  END IF;
  IF v_country !~ '^[A-Z]{2}$' THEN
    PERFORM pg_temp.cp_flag('address.country', 'non_valido', 'Paese: serve il codice ISO di 2 lettere.');
  END IF;
  IF v_pec <> '' AND v_pec !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    PERFORM pg_temp.cp_flag('pec_email', 'non_valido', 'PEC non valida.');
  END IF;
  IF v_email <> '' AND v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    PERFORM pg_temp.cp_flag('email', 'non_valido', 'Email non valida.');
  END IF;
  IF v_sdi !~ '^([A-Z0-9]{7})?$' THEN
    PERFORM pg_temp.cp_flag('sdi_code', 'non_valido', 'Codice destinatario: 7 caratteri.');
  END IF;
  IF v_color !~ '^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$' THEN
    PERFORM pg_temp.cp_flag('brand_color', 'non_valido', 'Colore: esadecimale #rrggbb.');
  END IF;
  IF length(v_trade) > 120 OR length(v_company) > 160 OR length(v_first) > 80 OR length(v_last) > 80
     OR length(v_street) > 200 OR length(v_zip) > 10 OR length(v_city) > 100 OR length(v_phone) > 40
     OR length(v_site) > 200 OR length(v_logo) > 500 THEN
    PERFORM pg_temp.cp_flag('lunghezze', 'non_valido', 'Un campo supera la lunghezza massima dello schema: controlla nome, indirizzo, telefono, sito e logo.');
  END IF;
  FOR acc IN SELECT a FROM jsonb_array_elements(accounts) a LOOP
    IF NOT pg_temp.cp_iban_ok(acc->>'iban') THEN
      PERFORM pg_temp.cp_flag('iban', 'non_valido', format('IBAN %s non valido (controllo modulo 97): correggilo in Impostazioni → Conti bancari.', acc->>'iban'));
    END IF;
    IF acc->>'bic' <> '' AND acc->>'bic' !~ '^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$' THEN
      PERFORM pg_temp.cp_flag('iban', 'non_valido', format('BIC %s non valido (8 o 11 caratteri).', acc->>'bic'));
    END IF;
  END LOOP;

  INSERT INTO site_settings (key, value, updated_at)
  VALUES ('business.profile', jsonb_build_object(
    'legal_form', v_form,
    'owner', jsonb_build_object('first_name', v_first, 'last_name', v_last),
    'company_name', v_company,
    'trade_name', v_trade,
    'vat_number', v_vat,
    'fiscal_code', v_cf,
    'tax_regime', v_regime,
    'address', jsonb_build_object('street', v_street, 'postal_code', v_zip, 'city', v_city, 'province', v_prov, 'country', v_country),
    'pec_email', v_pec,
    'sdi_code', v_sdi,
    'email', v_email,
    'phone', v_phone,
    'website', v_site,
    'logo_url', v_logo,
    'brand_color', v_color
  ), now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();

  INSERT INTO site_settings (key, value, updated_at)
  VALUES ('billing.bank_accounts', jsonb_build_object('accounts', accounts), now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
END $$;

-- ─── 4. Impostazioni del preventivo e chiavi senza lettori ───────────────

UPDATE site_settings
SET value = value - ARRAY[
      'logo_url', 'colore_primario', 'colore_successo', 'colore_errore', 'colore_info', 'font',
      'ragione_sociale', 'indirizzo', 'piva', 'legale_rappresentante', 'telefono', 'email_fornitore',
      'banca', 'iban', 'bic', 'sito_web', 'regime_tipo', 'durata_standard_mesi', 'note_default',
      'termini_condizioni'
    ],
    updated_at = now()
WHERE key = 'quote.settings' AND jsonb_typeof(value) = 'object';

-- billing.defaults: resta solo l'aliquota di default (lib/tax/default-rate.ts).
UPDATE site_settings
SET value = value - ARRAY['default_payment_terms', 'default_currency', 'default_notes'], updated_at = now()
WHERE key = 'billing.defaults' AND jsonb_typeof(value) = 'object';

DELETE FROM site_settings
WHERE key IN ('automation.rules', 'design.defaults', 'website.defaults', 'delivery.templates', 'quotes.templates', 'portal.settings');

-- ─── 5. Tabelle e funzioni della fatturazione del 2024 ───────────────────

DROP TABLE invoice_settings;
DROP FUNCTION generate_document_number(text);
DROP TABLE invoice_numbering;

DROP FUNCTION pg_temp.cp_pick(text, jsonb, text);
DROP FUNCTION pg_temp.cp_flag(text, text, text);
DROP FUNCTION pg_temp.cp_iban_ok(text);
DROP FUNCTION pg_temp.cp_cf_ok(text);
DROP FUNCTION pg_temp.cp_vat_ok(text);
DROP FUNCTION pg_temp.cp_compact(text);
DROP FUNCTION pg_temp.cp_vat(text);
DROP FUNCTION pg_temp.cp_txt(jsonb);
