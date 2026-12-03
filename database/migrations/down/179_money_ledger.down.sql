-- Rollback di 179_money_ledger.sql: elimina registro, crediti, abbinamenti e
-- versamenti F24, e riporta la tabella dei payment intent Stripe al nome
-- `payments` con il trigger sul fatturato del cliente.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f database/migrations/down/179_money_ledger.down.sql
--
-- ATTENZIONE: gli incassi registrati o importati nel registro e i versamenti
-- F24 si perdono. Prima del rollback esportali da Incassi (CSV).
-- customers.total_revenue resta col valore calcolato dal registro (non torna
-- quello di prima, solo Stripe).
-- Le viste eliminate (monthly_invoices_report e le altre mai lette) non
-- vengono ricreate.

DROP TRIGGER IF EXISTS proformas_receivable ON proformas;
DROP FUNCTION IF EXISTS proformas_receivable_trg();
DROP FUNCTION IF EXISTS receivable_sync_proforma(proformas);
DROP TRIGGER IF EXISTS payment_schedules_receivable ON payment_schedules;
DROP TRIGGER IF EXISTS payment_schedules_receivable_delete ON payment_schedules;
DROP FUNCTION IF EXISTS payment_schedules_receivable_trg();
DROP FUNCTION IF EXISTS receivable_sync_schedule(payment_schedules);

DROP TABLE IF EXISTS tax_payments;
DROP TRIGGER IF EXISTS payments_customer_revenue ON payments;
DROP FUNCTION IF EXISTS payments_customer_revenue_trg();
DROP FUNCTION IF EXISTS customer_revenue_refresh(uuid);
DROP VIEW IF EXISTS receivable_balances;
DROP TABLE IF EXISTS payment_allocations;
DROP TABLE IF EXISTS receivables;
DROP TABLE IF EXISTS payments;
DROP FUNCTION IF EXISTS payment_allocations_check();

DO $$
DECLARE
  idx record;
BEGIN
  FOR idx IN
    SELECT indexname FROM pg_indexes
    WHERE schemaname = current_schema() AND tablename = 'payments_stripe_legacy' AND indexname LIKE 'legacy\_%'
  LOOP
    EXECUTE format('ALTER INDEX %I RENAME TO %I', idx.indexname, substr(idx.indexname, 8));
  END LOOP;
END $$;
ALTER TABLE payments_stripe_legacy RENAME TO payments;

CREATE OR REPLACE FUNCTION update_customer_revenue()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.status = 'succeeded' AND (OLD IS NULL OR OLD.status != 'succeeded') THEN
    UPDATE customers
    SET total_revenue = total_revenue + NEW.amount,
        lifetime_value = lifetime_value + NEW.amount
    WHERE id = NEW.customer_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER payment_update_revenue
  AFTER INSERT OR UPDATE ON payments
  FOR EACH ROW
  EXECUTE FUNCTION update_customer_revenue();

DELETE FROM schema_migrations WHERE version = '179_money_ledger.sql';
