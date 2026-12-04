-- Down di 182_sales.sql. I preventivi v1 non tornano (tabella vuota in
-- produzione; le eventuali righe restano in quotes_legacy_archive): le
-- foreign key che puntavano a loro ora puntano a quotes_v2.

DROP VIEW IF EXISTS quotes_v2;

DROP TRIGGER IF EXISTS quotes_signed_guard ON quotes;
DROP TRIGGER IF EXISTS quote_payment_options_guard ON quote_payment_options;
DROP TRIGGER IF EXISTS quote_installments_guard ON quote_installments;
DROP FUNCTION IF EXISTS quotes_signed_guard();
DROP FUNCTION IF EXISTS quote_plan_guard();
DROP FUNCTION IF EXISTS quote_json_number(jsonb);
DROP FUNCTION IF EXISTS quote_json_value(jsonb);

ALTER TABLE payment_schedules DROP CONSTRAINT IF EXISTS payment_schedules_quote_installment_key;
ALTER TABLE payment_schedules DROP COLUMN IF EXISTS quote_installment_id;
ALTER TABLE quotes DROP CONSTRAINT IF EXISTS quotes_chosen_payment_option_fkey;
DROP TABLE IF EXISTS quote_installments;
DROP TABLE IF EXISTS quote_payment_options;

ALTER TABLE quotes
  DROP COLUMN IF EXISTS chosen_payment_option_id,
  DROP COLUMN IF EXISTS signed_pdf_sha256,
  DROP COLUMN IF EXISTS cancelled_at,
  DROP COLUMN IF EXISTS cancel_reason,
  DROP COLUMN IF EXISTS reactivated_at;

ALTER TABLE quotes DROP CONSTRAINT IF EXISTS quotes_status_check;
ALTER TABLE quotes ALTER COLUMN status DROP NOT NULL;
ALTER TABLE quotes DROP CONSTRAINT IF EXISTS quotes_signature_token_key;
ALTER TABLE quotes ALTER COLUMN signature_token DROP NOT NULL;
CREATE INDEX idx_quotes_v2_token ON quotes (signature_token);

ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_quote_id_fkey;
ALTER TABLE payment_schedules DROP CONSTRAINT IF EXISTS payment_schedules_quote_id_fkey;
ALTER TABLE payment_links DROP CONSTRAINT IF EXISTS payment_links_quote_id_fkey;
ALTER TABLE project_deliverables DROP CONSTRAINT IF EXISTS project_deliverables_quote_id_fkey;
ALTER TABLE website_projects DROP CONSTRAINT IF EXISTS website_projects_quote_id_fkey;
ALTER TABLE marketing_campaigns DROP CONSTRAINT IF EXISTS marketing_campaigns_quote_id_fkey;
DROP INDEX IF EXISTS idx_payment_schedules_quote;

ALTER TABLE quotes RENAME TO quotes_v2;
ALTER TABLE quotes_v2 RENAME CONSTRAINT quotes_pkey TO quotes_v2_pkey;
ALTER TABLE quotes_v2 RENAME CONSTRAINT quotes_customer_id_fkey TO quotes_v2_customer_id_fkey;
ALTER TABLE quotes_v2 RENAME CONSTRAINT quotes_project_id_fkey TO quotes_v2_project_id_fkey;
ALTER TABLE quotes_v2 DROP CONSTRAINT quotes_lead_id_fkey;
ALTER TABLE quotes_v2 ADD CONSTRAINT quotes_v2_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES leads(id);
ALTER INDEX idx_quotes_customer RENAME TO idx_quotes_v2_customer;
ALTER INDEX idx_quotes_status RENAME TO idx_quotes_v2_status;
ALTER INDEX idx_quotes_lead_id RENAME TO idx_quotes_v2_lead_id;
ALTER INDEX idx_quotes_project_id RENAME TO idx_quotes_v2_project_id;

ALTER TABLE invoices ADD CONSTRAINT invoices_quote_id_fkey
  FOREIGN KEY (quote_id) REFERENCES quotes_v2(id) ON DELETE SET NULL;
ALTER TABLE payment_schedules ADD CONSTRAINT payment_schedules_quote_id_fkey
  FOREIGN KEY (quote_id) REFERENCES quotes_v2(id) ON DELETE SET NULL;
ALTER TABLE payment_links ADD CONSTRAINT payment_links_quote_id_fkey
  FOREIGN KEY (quote_id) REFERENCES quotes_v2(id) ON DELETE SET NULL;
ALTER TABLE project_deliverables ADD CONSTRAINT project_deliverables_quote_id_fkey
  FOREIGN KEY (quote_id) REFERENCES quotes_v2(id) ON DELETE SET NULL;
ALTER TABLE website_projects ADD CONSTRAINT website_projects_quote_id_fkey
  FOREIGN KEY (quote_id) REFERENCES quotes_v2(id) ON DELETE SET NULL;
ALTER TABLE marketing_campaigns ADD CONSTRAINT marketing_campaigns_quote_id_fkey
  FOREIGN KEY (quote_id) REFERENCES quotes_v2(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION receivable_sync_schedule(ps payment_schedules) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  cust uuid;
  cents bigint := ROUND(ps.amount * 100)::bigint;
BEGIN
  SELECT COALESCE(
    (SELECT customer_id FROM client_projects WHERE id = ps.project_id),
    (SELECT customer_id FROM quotes_v2 WHERE id = ps.quote_id),
    (SELECT customer_id FROM invoices WHERE id = ps.invoice_id)
  ) INTO cust;

  IF cents <= 0 THEN
    UPDATE receivables SET cancelled_at = COALESCE(cancelled_at, now()), cancel_reason = 'rata a importo zero', updated_at = now()
    WHERE schedule_id = ps.id AND cancelled_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM payment_allocations a WHERE a.receivable_id = receivables.id);
    RETURN;
  END IF;

  INSERT INTO receivables (customer_id, project_id, schedule_id, description, amount_cents, due_on, kind, source,
                           cancelled_at, cancel_reason)
  VALUES (cust, ps.project_id, ps.id, COALESCE(NULLIF(ps.title, ''), 'Rata'), cents, ps.due_date, 'installment', 'schedule',
          CASE WHEN ps.status = 'cancelled' THEN now() END,
          CASE WHEN ps.status = 'cancelled' THEN 'rata annullata' END)
  ON CONFLICT (schedule_id) DO UPDATE SET
    customer_id = COALESCE(EXCLUDED.customer_id, receivables.customer_id),
    project_id = EXCLUDED.project_id,
    description = EXCLUDED.description,
    amount_cents = EXCLUDED.amount_cents,
    due_on = EXCLUDED.due_on,
    cancelled_at = CASE
      WHEN ps.status = 'cancelled' THEN COALESCE(receivables.cancelled_at, now())
      ELSE NULL END,
    cancel_reason = CASE WHEN ps.status = 'cancelled' THEN 'rata annullata' END,
    updated_at = now();
END $$;

-- Workflow salvati: i riferimenti a "quotes" scritti dalla 182 tornano a quotes_v2.
UPDATE workflows SET nodes = replace(replace(replace(nodes::text, 'FROM quotes ', 'FROM quotes_v2 '), 'JOIN quotes ', 'JOIN quotes_v2 '), 'FROM quotes"', 'FROM quotes_v2"')::jsonb
WHERE nodes::text ~ '(FROM|JOIN) quotes[ "]';
