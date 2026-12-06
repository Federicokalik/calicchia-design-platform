-- Down di 191. Fallisce (di proposito) se ci sono fatture cartacee o due
-- serie con lo stesso progressivo nello stesso anno: vanno tolte prima.
DELETE FROM document_sequences d
WHERE d.kind = 'invoice' AND d.series <> e_invoice_template_series(
  (SELECT value->>'number_template' FROM site_settings WHERE key = 'billing.einvoice'));
ALTER TABLE document_sequences DROP CONSTRAINT document_sequences_pkey;
ALTER TABLE document_sequences DROP COLUMN series;
ALTER TABLE document_sequences ADD CONSTRAINT document_sequences_pkey PRIMARY KEY (kind, year);

DROP TRIGGER IF EXISTS e_invoices_default_series ON e_invoices;
DROP FUNCTION IF EXISTS e_invoices_default_series();
ALTER TABLE e_invoices
  DROP CONSTRAINT e_invoices_paper_imported,
  DROP CONSTRAINT e_invoices_format_check,
  DROP CONSTRAINT e_invoices_series_with_seq,
  DROP CONSTRAINT e_invoices_number_unique;
ALTER TABLE e_invoices DROP COLUMN format, DROP COLUMN series;
ALTER TABLE e_invoices ADD CONSTRAINT e_invoices_number_unique UNIQUE (year, seq);

DROP FUNCTION IF EXISTS e_invoice_template_series(text);
DROP FUNCTION IF EXISTS e_invoice_series(text, int);
