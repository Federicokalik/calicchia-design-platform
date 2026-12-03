-- Rollback di 174_fiscal_fk_restrict.sql: ripristina le regole di 005/010/047/048.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f database/migrations/down/174_fiscal_fk_restrict.down.sql

ALTER TABLE invoices
  DROP CONSTRAINT IF EXISTS invoices_customer_id_fkey,
  ADD CONSTRAINT invoices_customer_id_fkey
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE;

ALTER TABLE payments
  DROP CONSTRAINT IF EXISTS payments_customer_id_fkey,
  ADD CONSTRAINT payments_customer_id_fkey
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE;

ALTER TABLE invoices
  DROP CONSTRAINT IF EXISTS invoices_project_id_fkey,
  ADD CONSTRAINT invoices_project_id_fkey
    FOREIGN KEY (project_id) REFERENCES client_projects(id);

ALTER TABLE payment_tracker
  DROP CONSTRAINT IF EXISTS payment_tracker_project_id_fkey,
  ADD CONSTRAINT payment_tracker_project_id_fkey
    FOREIGN KEY (project_id) REFERENCES client_projects(id);

ALTER TABLE quotes_v2
  DROP CONSTRAINT IF EXISTS quotes_v2_project_id_fkey,
  ADD CONSTRAINT quotes_v2_project_id_fkey
    FOREIGN KEY (project_id) REFERENCES client_projects(id);
