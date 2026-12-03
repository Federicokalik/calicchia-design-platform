-- 179_money_ledger.sql — registro unico dei soldi (fase 3).
--
-- Prima "quanto ho incassato" si calcolava in almeno cinque modi, da tabelle
-- scollegate (payment_tracker, payment_schedules, payment_links, proformas,
-- payments di Stripe, invoices per data di emissione): una proforma pagata con
-- bonifico non compariva in nessun KPI degli incassi, le tasse contavano bozze
-- e fatture aperte. Qui tre domande, una tabella ciascuna:
--
--   - cosa mi devono e quando?   receivables (crediti)
--   - cosa ho incassato davvero?  payments (registro incassi, in centesimi)
--   - quale incasso paga cosa?    payment_allocations
--
-- Lo stato di un credito (aperto, parziale, pagato, scaduto, annullato) è
-- calcolato (vista receivable_balances), mai scritto a mano. I KPI e le tasse
-- (forfettario, per cassa) leggono solo il registro.
--
-- Rate (payment_schedules) e proforma emesse generano il loro credito con un
-- trigger: qualunque percorso le scriva, il credito c'è. Gli incassi storici
-- (tracker, rate pagate, link pagati, proforma convertite) NON si copiano qui:
-- li importa l'admin da Incassi → Importa storico, con anteprima e conferma
-- riga per riga (lib/money/migration.ts).
--
-- La tabella `payments` di Stripe (payment intent, mai letta dai KPI) diventa
-- payments_stripe_legacy, in sola lettura; il trigger che aggiornava
-- customers.total_revenue (solo Stripe, mai ridotto dai rimborsi) sparisce:
-- il fatturato del cliente si calcola dal registro.

-- ─── Stripe payment intent di prima → legacy ───────────────────────────────

DROP TRIGGER IF EXISTS payment_update_revenue ON payments;
DROP FUNCTION IF EXISTS update_customer_revenue();

ALTER TABLE payments RENAME TO payments_stripe_legacy;

-- I nomi degli indici sono globali allo schema: liberano "payments_*" per il
-- registro nuovo.
DO $$
DECLARE
  idx record;
BEGIN
  FOR idx IN
    SELECT indexname FROM pg_indexes
    WHERE schemaname = current_schema() AND tablename = 'payments_stripe_legacy'
  LOOP
    EXECUTE format('ALTER INDEX %I RENAME TO %I', idx.indexname, 'legacy_' || idx.indexname);
  END LOOP;
END $$;

COMMENT ON TABLE payments_stripe_legacy IS 'Payment intent Stripe registrati fino alla fase 3. Sola lettura: gli incassi Stripe vanno nel registro payments.';

-- ─── Registro incassi ───────────────────────────────

CREATE TABLE payments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NULL = "da abbinare": l'incasso c'è, il cliente va scelto.
  customer_id     uuid REFERENCES customers(id) ON DELETE RESTRICT,
  project_id      uuid REFERENCES client_projects(id) ON DELETE SET NULL,
  subscription_id uuid REFERENCES subscriptions(id) ON DELETE SET NULL,
  amount_cents    bigint NOT NULL CHECK (amount_cents > 0),
  refunded_cents  bigint NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0),
  currency        text NOT NULL DEFAULT 'EUR' CHECK (currency = 'EUR'),
  -- Data dell'incasso (accredito): è la data che conta per cassa.
  received_on     date NOT NULL,
  method          text NOT NULL
                  CHECK (method IN ('bank_transfer', 'stripe', 'paypal', 'revolut', 'cash', 'other')),
  -- Da dove arriva la riga (chi l'ha scritta).
  source          text NOT NULL
                  CHECK (source IN ('manual', 'payment_link', 'stripe', 'paypal', 'proforma', 'schedule', 'agent', 'import')),
  -- Idempotenza: lo stesso evento del provider (o la stessa riga importata)
  -- non produce mai due incassi.
  provider        text,
  provider_ref    text,
  payer_name      text,
  payer_email     text,
  description     text NOT NULL DEFAULT '',
  notes           text,
  -- Annullato per errore di registrazione: resta visibile, fuori dai KPI.
  voided_at       timestamptz,
  void_reason     text,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payments_refund_le_amount CHECK (refunded_cents <= amount_cents),
  CONSTRAINT payments_provider_ref_pair CHECK ((provider IS NULL) = (provider_ref IS NULL))
);
CREATE UNIQUE INDEX payments_provider_ref_key ON payments (provider, provider_ref) WHERE provider_ref IS NOT NULL;
CREATE INDEX payments_received_on_idx ON payments (received_on);
CREATE INDEX payments_customer_id_idx ON payments (customer_id);
CREATE INDEX payments_project_id_idx ON payments (project_id);
CREATE INDEX payments_unmatched_idx ON payments (created_at) WHERE customer_id IS NULL AND voided_at IS NULL;

COMMENT ON TABLE payments IS 'Registro incassi: ogni euro entrato è una riga (centesimi, data di incasso). Unica fonte dei KPI e delle tasse.';

-- Fatturato del cliente (customers.total_revenue e lifetime_value): diventa
-- una copia dell'incassato netto nel registro, ricalcolata a ogni incasso,
-- rimborso, annullamento o cambio di cliente. Le schermate e gli export che
-- leggono la colonna diventano giusti senza toccarli; prima contava solo i
-- payment intent Stripe e non scendeva mai con i rimborsi.
CREATE OR REPLACE FUNCTION customer_revenue_refresh(cid uuid) RETURNS void
LANGUAGE sql AS $$
  UPDATE customers SET
    total_revenue = COALESCE((
      SELECT SUM(amount_cents - refunded_cents) FROM payments
      WHERE customer_id = cid AND voided_at IS NULL
    ), 0) / 100.0,
    lifetime_value = COALESCE((
      SELECT SUM(amount_cents - refunded_cents) FROM payments
      WHERE customer_id = cid AND voided_at IS NULL
    ), 0) / 100.0
  WHERE id = cid;
$$;

CREATE OR REPLACE FUNCTION payments_customer_revenue_trg() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.customer_id IS NOT NULL THEN
    PERFORM customer_revenue_refresh(OLD.customer_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.customer_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
          OR NEW.amount_cents <> OLD.amount_cents OR NEW.refunded_cents <> OLD.refunded_cents
          OR NEW.voided_at IS DISTINCT FROM OLD.voided_at) THEN
    PERFORM customer_revenue_refresh(NEW.customer_id);
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER payments_customer_revenue
  AFTER INSERT OR UPDATE OR DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION payments_customer_revenue_trg();

-- Il registro parte vuoto: si azzera il valore di prima (solo Stripe); l'import
-- dello storico lo ricostruisce.
UPDATE customers SET total_revenue = 0, lifetime_value = 0
WHERE COALESCE(total_revenue, 0) <> 0 OR COALESCE(lifetime_value, 0) <> 0;

COMMENT ON COLUMN customers.total_revenue IS 'Incassato netto dal registro payments (trigger payments_customer_revenue). Non scrivere a mano.';

-- ─── Crediti ───────────────────────────────

CREATE TABLE receivables (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id     uuid REFERENCES customers(id) ON DELETE RESTRICT,
  project_id      uuid REFERENCES client_projects(id) ON DELETE SET NULL,
  quote_id        uuid REFERENCES quotes_v2(id) ON DELETE SET NULL,
  proforma_id     uuid UNIQUE REFERENCES proformas(id) ON DELETE SET NULL,
  schedule_id     uuid UNIQUE REFERENCES payment_schedules(id) ON DELETE SET NULL,
  subscription_id uuid REFERENCES subscriptions(id) ON DELETE SET NULL,
  domain_id       uuid REFERENCES domains(id) ON DELETE SET NULL,
  description     text NOT NULL,
  amount_cents    bigint NOT NULL CHECK (amount_cents > 0),
  due_on          date,
  kind            text NOT NULL DEFAULT 'one_off'
                  CHECK (kind IN ('installment', 'proforma', 'one_off', 'renewal', 'subscription', 'other')),
  source          text NOT NULL DEFAULT 'manual'
                  CHECK (source IN ('manual', 'schedule', 'proforma', 'import', 'subscription', 'domain')),
  cancelled_at    timestamptz,
  cancel_reason   text,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX receivables_customer_id_idx ON receivables (customer_id);
CREATE INDEX receivables_project_id_idx ON receivables (project_id);
CREATE INDEX receivables_due_on_idx ON receivables (due_on) WHERE cancelled_at IS NULL;

COMMENT ON TABLE receivables IS 'Crediti: cosa mi devono e quando. Stato calcolato in receivable_balances.';

-- ─── Abbinamenti ───────────────────────────────

CREATE TABLE payment_allocations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id     uuid NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  receivable_id  uuid NOT NULL REFERENCES receivables(id) ON DELETE RESTRICT,
  amount_cents   bigint NOT NULL CHECK (amount_cents > 0),
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (payment_id, receivable_id)
);
CREATE INDEX payment_allocations_receivable_id_idx ON payment_allocations (receivable_id);

-- Invarianti, controllate a fine transazione (le scritture dell'API le
-- rispettano già; il trigger ferma qualunque altro percorso):
--   Σ abbinamenti di un incasso ≤ importo − rimborsi, e nessuno se annullato;
--   Σ abbinamenti di un credito ≤ importo del credito.
CREATE OR REPLACE FUNCTION payment_allocations_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  pid uuid;
  rid uuid;
  allocated bigint;
  p record;
  r record;
BEGIN
  IF TG_TABLE_NAME = 'payment_allocations' THEN
    pid := COALESCE(NEW.payment_id, OLD.payment_id);
    rid := COALESCE(NEW.receivable_id, OLD.receivable_id);
  ELSIF TG_TABLE_NAME = 'payments' THEN
    pid := NEW.id;
  ELSE
    rid := NEW.id;
  END IF;

  IF pid IS NOT NULL THEN
    SELECT amount_cents, refunded_cents, voided_at INTO p FROM payments WHERE id = pid;
    IF FOUND THEN
      SELECT COALESCE(SUM(amount_cents), 0) INTO allocated FROM payment_allocations WHERE payment_id = pid;
      IF p.voided_at IS NOT NULL AND allocated > 0 THEN
        RAISE EXCEPTION 'incasso % annullato con abbinamenti ancora attivi', pid USING ERRCODE = 'check_violation';
      END IF;
      IF allocated > p.amount_cents - p.refunded_cents THEN
        RAISE EXCEPTION 'abbinamenti dell''incasso % (% cent) oltre l''importo netto (% cent)', pid, allocated, p.amount_cents - p.refunded_cents
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;

  IF rid IS NOT NULL THEN
    SELECT amount_cents INTO r FROM receivables WHERE id = rid;
    IF FOUND THEN
      SELECT COALESCE(SUM(amount_cents), 0) INTO allocated FROM payment_allocations WHERE receivable_id = rid;
      IF allocated > r.amount_cents THEN
        RAISE EXCEPTION 'abbinamenti del credito % (% cent) oltre il suo importo (% cent)', rid, allocated, r.amount_cents
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER payment_allocations_check
  AFTER INSERT OR UPDATE OR DELETE ON payment_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_allocations_check();
CREATE CONSTRAINT TRIGGER payments_allocations_check
  AFTER UPDATE OF amount_cents, refunded_cents, voided_at ON payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_allocations_check();
CREATE CONSTRAINT TRIGGER receivables_allocations_check
  AFTER UPDATE OF amount_cents ON receivables
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_allocations_check();

-- ─── Stato calcolato dei crediti ───────────────────────────────

CREATE VIEW receivable_balances AS
SELECT
  r.id AS receivable_id,
  COALESCE(a.allocated, 0)::bigint AS allocated_cents,
  GREATEST(r.amount_cents - COALESCE(a.allocated, 0), 0)::bigint AS outstanding_cents,
  CASE
    WHEN r.cancelled_at IS NOT NULL THEN 'cancelled'
    WHEN COALESCE(a.allocated, 0) >= r.amount_cents THEN 'paid'
    WHEN r.due_on IS NOT NULL AND r.due_on < (now() AT TIME ZONE 'Europe/Rome')::date THEN 'overdue'
    WHEN COALESCE(a.allocated, 0) > 0 THEN 'partial'
    ELSE 'open'
  END AS status
FROM receivables r
LEFT JOIN (
  SELECT receivable_id, SUM(amount_cents) AS allocated
  FROM payment_allocations
  GROUP BY receivable_id
) a ON a.receivable_id = r.id;

-- ─── Versamenti di tasse e contributi (F24) ───────────────────────────────

CREATE TABLE tax_payments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            text NOT NULL
                  CHECK (kind IN ('imposta_sostitutiva', 'inps', 'inail', 'camera_commercio', 'altro')),
  installment     text
                  CHECK (installment IS NULL OR installment IN ('saldo', 'primo_acconto', 'secondo_acconto', 'unico', 'rata')),
  -- Anno d'imposta a cui si riferisce il versamento (un acconto di giugno 2027 è del 2027, il saldo del 2026).
  reference_year  integer NOT NULL CHECK (reference_year BETWEEN 2000 AND 2100),
  -- Data del versamento: per cassa, i contributi INPS si deducono nell'anno in cui si pagano.
  paid_on         date NOT NULL,
  amount_cents    bigint NOT NULL CHECK (amount_cents > 0),
  description     text,
  notes           text,
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tax_payments_paid_on_idx ON tax_payments (paid_on);

-- ─── Crediti generati da rate e proforma ───────────────────────────────

-- Rata → credito (uno per rata). Cliente dal progetto, dal preventivo o dalla
-- fattura collegati. Una rata annullata annulla il credito; importo zero = nessun credito.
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

CREATE OR REPLACE FUNCTION payment_schedules_receivable_trg() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Rata eliminata: il credito si annulla se nessun incasso lo paga, altrimenti resta.
    UPDATE receivables SET cancelled_at = COALESCE(cancelled_at, now()), cancel_reason = 'rata eliminata', updated_at = now()
    WHERE schedule_id = OLD.id
      AND NOT EXISTS (SELECT 1 FROM payment_allocations a WHERE a.receivable_id = receivables.id);
    RETURN OLD;
  END IF;
  PERFORM receivable_sync_schedule(NEW);
  RETURN NEW;
END $$;

CREATE TRIGGER payment_schedules_receivable
  AFTER INSERT OR UPDATE OF amount, due_date, status, title, project_id, quote_id, invoice_id ON payment_schedules
  FOR EACH ROW EXECUTE FUNCTION payment_schedules_receivable_trg();
CREATE TRIGGER payment_schedules_receivable_delete
  BEFORE DELETE ON payment_schedules
  FOR EACH ROW EXECUTE FUNCTION payment_schedules_receivable_trg();

-- Proforma emessa → credito (totale con bollo, scadenza della proforma).
-- Bozza: nessun credito. Annullata: credito annullato.
CREATE OR REPLACE FUNCTION receivable_sync_proforma(p proformas) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p.status = 'draft' THEN
    RETURN;
  END IF;
  -- Totale zero (proforma senza importo): niente da incassare, nessun credito.
  IF p.status <> 'cancelled' AND COALESCE(p.total_cents, 0) <= 0 THEN
    UPDATE receivables SET cancelled_at = COALESCE(cancelled_at, now()), cancel_reason = 'proforma a importo zero', updated_at = now()
    WHERE proforma_id = p.id AND cancelled_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM payment_allocations a WHERE a.receivable_id = receivables.id);
    RETURN;
  END IF;
  IF p.status = 'cancelled' THEN
    UPDATE receivables SET cancelled_at = COALESCE(cancelled_at, now()),
      cancel_reason = COALESCE(p.cancel_reason, 'proforma annullata'), updated_at = now()
    WHERE proforma_id = p.id AND cancelled_at IS NULL;
    RETURN;
  END IF;
  INSERT INTO receivables (customer_id, proforma_id, domain_id, description, amount_cents, due_on, kind, source)
  VALUES (p.customer_id, p.id, p.domain_id, 'Proforma ' || COALESCE(p.number, 'senza numero'), p.total_cents, p.due_date,
          'proforma', 'proforma')
  ON CONFLICT (proforma_id) DO UPDATE SET
    customer_id = EXCLUDED.customer_id,
    domain_id = EXCLUDED.domain_id,
    description = EXCLUDED.description,
    amount_cents = EXCLUDED.amount_cents,
    due_on = EXCLUDED.due_on,
    cancelled_at = NULL,
    cancel_reason = NULL,
    updated_at = now();
END $$;

CREATE OR REPLACE FUNCTION proformas_receivable_trg() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM receivable_sync_proforma(NEW);
  RETURN NEW;
END $$;

CREATE TRIGGER proformas_receivable
  AFTER INSERT OR UPDATE OF status, total_cents, due_date, customer_id ON proformas
  FOR EACH ROW EXECUTE FUNCTION proformas_receivable_trg();

-- Crediti delle rate e delle proforma che esistono già.
SELECT receivable_sync_schedule(ps) FROM payment_schedules ps;
SELECT receivable_sync_proforma(p) FROM proformas p;

-- ─── Viste mai lette dal codice ───────────────────────────────
-- monthly_invoices_report filtrava source IN ('manual','quote') (nessun
-- writer produce quei valori) e usava amount_due come "fatturato".
DROP VIEW IF EXISTS monthly_invoices_report;
DROP VIEW IF EXISTS invoices_summary;
DROP VIEW IF EXISTS upcoming_renewals;
DROP VIEW IF EXISTS invoices_extended;
