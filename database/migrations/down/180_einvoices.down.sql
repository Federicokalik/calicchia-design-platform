-- Rollback di 180_einvoices.sql: elimina fatture elettroniche, collegamenti
-- agli incassi e fatture passive, e la scelta del momento della fattura sul
-- cliente.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f database/migrations/down/180_einvoices.down.sql
--
-- ATTENZIONE: le fatture emesse dal gestionale e lo storico importato si
-- perdono dal database (gli XML restano nei file privati e presso il provider
-- e l'Agenzia delle Entrate). Prima del rollback esporta l'elenco da Fatture.

ALTER TABLE proformas DROP COLUMN IF EXISTS converted_einvoice_id;
DROP SEQUENCE IF EXISTS e_invoice_file_seq;
DROP TABLE IF EXISTS received_invoices;
DROP TABLE IF EXISTS e_invoice_payments;
DROP TRIGGER IF EXISTS e_invoices_immutable ON e_invoices;
DROP TABLE IF EXISTS e_invoices;
DROP FUNCTION IF EXISTS e_invoices_immutable();

DELETE FROM document_sequences WHERE kind = 'invoice';
ALTER TABLE document_sequences DROP CONSTRAINT IF EXISTS document_sequences_kind_check;
ALTER TABLE document_sequences ADD CONSTRAINT document_sequences_kind_check CHECK (kind IN ('proforma'));

ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_invoice_timing_check;
ALTER TABLE customers DROP COLUMN IF EXISTS invoice_timing;

DELETE FROM schema_migrations WHERE version = '180_einvoices.sql';
