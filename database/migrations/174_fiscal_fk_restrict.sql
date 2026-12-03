-- 174_fiscal_fk_restrict.sql — i documenti fiscali non spariscono con il cliente.
--
-- invoices.customer_id e payments.customer_id erano ON DELETE CASCADE (005):
-- un DELETE fisico di un cliente avrebbe cancellato anche le sue fatture e i
-- pagamenti registrati, che sono documenti da conservare. Oggi l'API non
-- cancella mai un cliente (DELETE /api/customers lo disattiva, l'erase GDPR lo
-- anonimizza), ma il vincolo deve impedirlo comunque: RESTRICT, come le
-- proforma (168).
--
-- Collegamenti al progetto: invoices.project_id, payment_tracker.project_id
-- e quotes_v2.project_id erano NO ACTION, quindi l'eliminazione di un
-- progetto (fase 7 del refactoring: cestino ed eliminazione definitiva)
-- sarebbe fallita o avrebbe richiesto di toccare documenti fiscali. Passano a
-- SET NULL: il documento resta, perde solo il collegamento al progetto.
--
-- Reversibile: database/migrations/down/174_fiscal_fk_restrict.down.sql

ALTER TABLE invoices
  DROP CONSTRAINT IF EXISTS invoices_customer_id_fkey,
  ADD CONSTRAINT invoices_customer_id_fkey
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT;

ALTER TABLE payments
  DROP CONSTRAINT IF EXISTS payments_customer_id_fkey,
  ADD CONSTRAINT payments_customer_id_fkey
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT;

ALTER TABLE invoices
  DROP CONSTRAINT IF EXISTS invoices_project_id_fkey,
  ADD CONSTRAINT invoices_project_id_fkey
    FOREIGN KEY (project_id) REFERENCES client_projects(id) ON DELETE SET NULL;

ALTER TABLE payment_tracker
  DROP CONSTRAINT IF EXISTS payment_tracker_project_id_fkey,
  ADD CONSTRAINT payment_tracker_project_id_fkey
    FOREIGN KEY (project_id) REFERENCES client_projects(id) ON DELETE SET NULL;

ALTER TABLE quotes_v2
  DROP CONSTRAINT IF EXISTS quotes_v2_project_id_fkey,
  ADD CONSTRAINT quotes_v2_project_id_fkey
    FOREIGN KEY (project_id) REFERENCES client_projects(id) ON DELETE SET NULL;
