-- Serie di numerazione e fatture cartacee.
--
-- 1. Serie: ogni fattura appartiene a una serie, il formato del suo numero
--    con progressivo e anno come segnaposto ("{n}-{yyyy}" per 1-2023,
--    "{n}-{yyyy}-FE" per 1-2023-FE). Serie diverse coesistono nello stesso
--    anno con progressivi indipendenti: il numero è univoco per
--    (anno, serie, progressivo), non più per (anno, progressivo). Prima un
--    suffisso dopo l'anno ("1-2023-FE") faceva leggere 2023 come progressivo
--    e l'import dava "progressivo già usato".
--    Le sequenze del gestionale (document_sequences) sono per serie: quella
--    del modello attuale continua da dove era.
-- 2. Fatture cartacee (format = 'paper'): lo storico dei forfettari non
--    obbligati alla fattura elettronica (fino al 2023), importato dai PDF.
--    Solo stato 'imported': niente XML, niente SDI, niente note di credito.

-- Serie dal numero: stessa regola di seriesFromNumber (lib/einvoice/numbering.ts).
CREATE OR REPLACE FUNCTION e_invoice_series(p_number text, p_year int)
RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  s    text := p_number;
  yyyy text := p_year::text;
  yy   text := right(p_year::text, 2);
BEGIN
  IF p_number IS NULL OR p_year IS NULL THEN
    RETURN NULL;
  END IF;
  IF s ~ ('(^|[^0-9])' || yyyy || '([^0-9]|$)') THEN
    s := regexp_replace(s, '(^|[^0-9])' || yyyy || '([^0-9]|$)', '\1' || chr(1) || '\2');
  ELSE
    s := regexp_replace(s, '([-/_.[:space:]])' || yy || '([[:space:]]*)$', '\1' || chr(2) || '\2');
  END IF;
  IF s !~ '[0-9]' THEN
    RETURN NULL;
  END IF;
  s := regexp_replace(s, '[0-9]+([^0-9]*)$', '{n}\1');
  RETURN replace(replace(s, chr(1), '{yyyy}'), chr(2), '{yy}');
END;
$$;

-- Serie di un modello di numerazione ("FPR {nnn}/{yy}" → "FPR {n}/{yy}").
CREATE OR REPLACE FUNCTION e_invoice_template_series(p_template text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(COALESCE(NULLIF(btrim(p_template), ''), '{n}'), '\{n+\}', '{n}', 'g')
$$;

ALTER TABLE e_invoices
  ADD COLUMN series text,
  ADD COLUMN format text NOT NULL DEFAULT 'xml';

UPDATE e_invoices SET series = COALESCE(e_invoice_series(number, year), '{n}')
WHERE year IS NOT NULL;

ALTER TABLE e_invoices
  DROP CONSTRAINT e_invoices_number_unique,
  ADD CONSTRAINT e_invoices_number_unique UNIQUE (year, series, seq),
  ADD CONSTRAINT e_invoices_series_with_seq CHECK ((seq IS NULL) = (series IS NULL)),
  ADD CONSTRAINT e_invoices_format_check CHECK (format IN ('xml', 'paper')),
  ADD CONSTRAINT e_invoices_paper_imported CHECK (format = 'xml' OR (status = 'imported' AND document_type = 'TD01'));

-- Chi scrive un progressivo senza serie (seed, script, codice di prima)
-- prende quella del numero: il vincolo sotto non si aggira e nulla si rompe.
CREATE OR REPLACE FUNCTION e_invoices_default_series() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.seq IS NOT NULL AND NEW.series IS NULL THEN
    NEW.series := COALESCE(e_invoice_series(NEW.number, NEW.year), '{n}');
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER e_invoices_default_series
  BEFORE INSERT OR UPDATE OF seq, number, year, series ON e_invoices
  FOR EACH ROW EXECUTE FUNCTION e_invoices_default_series();

COMMENT ON COLUMN e_invoices.series IS
  'Serie di numerazione: il formato del numero con {n} e {yyyy}/{yy}. Univoco (anno, serie, progressivo).';
COMMENT ON COLUMN e_invoices.format IS
  'xml: fattura elettronica (FatturaPA); paper: fattura cartacea importata dal PDF (storico, senza SDI).';

-- Sequenze per serie (le proforma hanno serie vuota).
ALTER TABLE document_sequences ADD COLUMN series text NOT NULL DEFAULT '';
UPDATE document_sequences SET series = e_invoice_template_series(
  (SELECT value->>'number_template' FROM site_settings WHERE key = 'billing.einvoice')
) WHERE kind = 'invoice';
ALTER TABLE document_sequences
  DROP CONSTRAINT document_sequences_pkey,
  ADD CONSTRAINT document_sequences_pkey PRIMARY KEY (kind, series, year);
