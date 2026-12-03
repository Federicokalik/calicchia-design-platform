-- 180_einvoices.sql — fatturazione elettronica nel gestionale (fase 4).
--
-- Fino a dicembre 2026 le fatture elettroniche si emettevano su Desksite
-- (iframe nell'admin) e la tabella `invoices` era un misto di bozze, import
-- Stripe e documenti mai numerati. Qui il documento fiscale vero:
--
--   e_invoices      fattura (TD01) o nota di credito (TD04), numerata senza
--                   buchi per anno all'emissione, immutabile dopo l'emissione
--                   (trigger), con snapshot di cliente e fornitore, righe in
--                   centesimi, XML e PDF con hash, stato SDI dal provider.
--   e_invoice_payments  quali incassi del registro (179) la fattura documenta.
--   received_invoices   fatture passive ricevute dallo SDI: da confermare come
--                   spese.
--
-- La numerazione continua dall'ultimo numero emesso su Desksite: l'import
-- dello storico porta document_sequences('invoice', anno) al massimo
-- importato. Una fattura scartata dallo SDI tiene numero e data e si
-- rinvia corretta; una fattura emessa non si cancella: si storna con una
-- nota di credito.
--
-- `invoices` resta com'è (documenti Stripe e bozze di prima), in sola
-- lettura per la fatturazione: non è più il documento fiscale.

-- Momento della fattura per gli acconti: scelta per cliente (confermata dal
-- commercialista), nessun avviso.
--   per_payment  una fattura per ogni incasso (bozza creata all'incasso)
--   final        un'unica fattura a fine lavoro, collegata a tutti gli incassi
ALTER TABLE customers ADD COLUMN IF NOT EXISTS invoice_timing text NOT NULL DEFAULT 'per_payment';
ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_invoice_timing_check;
ALTER TABLE customers ADD CONSTRAINT customers_invoice_timing_check CHECK (invoice_timing IN ('per_payment', 'final'));

ALTER TABLE document_sequences DROP CONSTRAINT IF EXISTS document_sequences_kind_check;
ALTER TABLE document_sequences ADD CONSTRAINT document_sequences_kind_check CHECK (kind IN ('proforma', 'invoice'));

CREATE TABLE e_invoices (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_type       text NOT NULL DEFAULT 'TD01' CHECK (document_type IN ('TD01', 'TD04')),
  status              text NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft', 'issued', 'sent', 'delivered', 'not_delivered', 'rejected', 'imported')),
  -- Numerazione: anno e progressivo assegnati all'emissione, nella stessa
  -- transazione (nessun buco), `number` è il numero stampato (formato dalle
  -- impostazioni, o quello originale per lo storico importato).
  year                integer CHECK (year BETWEEN 2000 AND 2999),
  seq                 integer CHECK (seq > 0),
  number              text,
  issue_date          date,
  customer_id         uuid REFERENCES customers(id) ON DELETE RESTRICT,
  customer_snapshot   jsonb,
  supplier_snapshot   jsonb,
  project_id          uuid REFERENCES client_projects(id) ON DELETE SET NULL,
  proforma_id         uuid REFERENCES proformas(id) ON DELETE SET NULL,
  -- Nota di credito: la fattura che storna.
  related_invoice_id  uuid REFERENCES e_invoices(id) ON DELETE RESTRICT,
  -- [{ description, quantity, unit_price_cents, amount_cents, kind: 'service' | 'stamp_duty' }]
  line_items          jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal_cents      bigint NOT NULL DEFAULT 0 CHECK (subtotal_cents >= 0),
  stamp_duty_cents    bigint NOT NULL DEFAULT 0 CHECK (stamp_duty_cents >= 0),
  total_cents         bigint NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
  -- Bollo virtuale (DatiBollo) sopra 77,47 € di operazioni senza IVA.
  stamp_duty_virtual  boolean NOT NULL DEFAULT false,
  payment_method      text,           -- codice SDI (MP05 bonifico, MP08 carta...)
  payment_details     jsonb NOT NULL DEFAULT '{}'::jsonb, -- iban, scadenza
  causale             text,
  notes               text,
  -- SDI
  provider            text,           -- 'invoicetronic' | 'manual' | 'desksite'
  provider_ref        text,
  sdi_identifier      text,
  sdi_state           text,
  sdi_state_at        timestamptz,
  sdi_message         text,
  sdi_errors          jsonb NOT NULL DEFAULT '[]'::jsonb,
  sdi_history         jsonb NOT NULL DEFAULT '[]'::jsonb,
  xml_filename        text,
  xml_path            text,
  xml_sha256          text,
  pdf_path            text,
  pdf_sha256          text,
  issued_at           timestamptz,
  sent_at             timestamptz,
  delivered_at        timestamptz,
  imported_from       text,
  -- Copia di cortesia (PDF) mandata al cliente dopo l'esito SDI.
  courtesy_sent_at    timestamptz,
  courtesy_sent_to    text[],
  created_by          uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT e_invoices_number_unique UNIQUE (year, seq),
  CONSTRAINT e_invoices_year_seq_together CHECK ((year IS NULL) = (seq IS NULL)),
  CONSTRAINT e_invoices_numbered_unless_draft CHECK (status = 'draft' OR (number IS NOT NULL AND issue_date IS NOT NULL AND seq IS NOT NULL)),
  CONSTRAINT e_invoices_customer_unless_draft CHECK (status = 'draft' OR customer_snapshot IS NOT NULL),
  CONSTRAINT e_invoices_total_check CHECK (total_cents = subtotal_cents + stamp_duty_cents),
  CONSTRAINT e_invoices_credit_note_related CHECK (document_type <> 'TD04' OR related_invoice_id IS NOT NULL OR status IN ('draft', 'imported'))
);
CREATE UNIQUE INDEX e_invoices_provider_ref_key ON e_invoices (provider, provider_ref) WHERE provider_ref IS NOT NULL;
CREATE INDEX e_invoices_customer_id_idx ON e_invoices (customer_id);
CREATE INDEX e_invoices_status_idx ON e_invoices (status);
CREATE INDEX e_invoices_issue_date_idx ON e_invoices (issue_date DESC);

COMMENT ON TABLE e_invoices IS 'Fatture elettroniche (TD01) e note di credito (TD04): numerazione senza buchi, immutabili dopo l''emissione.';

-- Immutabilità: dopo l'emissione i dati fiscali non cambiano. Una fattura
-- scartata dallo SDI si corregge e si rinvia con lo stesso numero e la
-- stessa data; una emessa non si elimina (si storna con una nota di credito).
CREATE OR REPLACE FUNCTION e_invoices_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'fattura % emessa: non si elimina, si storna con una nota di credito', COALESCE(OLD.number, OLD.id::text)
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'draft' THEN
    RETURN NEW;
  END IF;

  -- Numero, data, tipo e anno: mai, dopo l'emissione.
  IF NEW.year IS DISTINCT FROM OLD.year OR NEW.seq IS DISTINCT FROM OLD.seq OR NEW.number IS DISTINCT FROM OLD.number
     OR NEW.issue_date IS DISTINCT FROM OLD.issue_date OR NEW.document_type IS DISTINCT FROM OLD.document_type THEN
    RAISE EXCEPTION 'fattura %: numero, data e tipo non cambiano dopo l''emissione', OLD.number USING ERRCODE = 'check_violation';
  END IF;
  -- Contenuto: solo per correggere uno scarto dello SDI.
  IF OLD.status <> 'rejected' AND (
       NEW.customer_id IS DISTINCT FROM OLD.customer_id
    OR NEW.customer_snapshot IS DISTINCT FROM OLD.customer_snapshot
    OR NEW.supplier_snapshot IS DISTINCT FROM OLD.supplier_snapshot
    OR NEW.line_items IS DISTINCT FROM OLD.line_items
    OR NEW.subtotal_cents IS DISTINCT FROM OLD.subtotal_cents
    OR NEW.stamp_duty_cents IS DISTINCT FROM OLD.stamp_duty_cents
    OR NEW.total_cents IS DISTINCT FROM OLD.total_cents
    OR NEW.stamp_duty_virtual IS DISTINCT FROM OLD.stamp_duty_virtual
    OR NEW.related_invoice_id IS DISTINCT FROM OLD.related_invoice_id
    OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
    OR NEW.causale IS DISTINCT FROM OLD.causale
  ) THEN
    RAISE EXCEPTION 'fattura % emessa: il contenuto non cambia (stornala con una nota di credito)', OLD.number
      USING ERRCODE = 'check_violation';
  END IF;
  -- Da emessa non si torna in bozza.
  IF NEW.status = 'draft' THEN
    RAISE EXCEPTION 'fattura % emessa: non torna in bozza', OLD.number USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER e_invoices_immutable
  BEFORE UPDATE OR DELETE ON e_invoices
  FOR EACH ROW EXECUTE FUNCTION e_invoices_immutable();

-- Incassi documentati dalla fattura (fase 3: registro payments).
CREATE TABLE e_invoice_payments (
  invoice_id    uuid NOT NULL REFERENCES e_invoices(id) ON DELETE CASCADE,
  payment_id    uuid NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
  amount_cents  bigint NOT NULL CHECK (amount_cents > 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (invoice_id, payment_id)
);
CREATE INDEX e_invoice_payments_payment_id_idx ON e_invoice_payments (payment_id);

-- Proforma pagata → bozza di fattura elettronica (prima: riga in `invoices`,
-- che resta per le conversioni già fatte).
ALTER TABLE proformas ADD COLUMN IF NOT EXISTS converted_einvoice_id uuid REFERENCES e_invoices(id) ON DELETE SET NULL;

-- Progressivo dei file inviati allo SDI (IT<P.IVA>_<5 caratteri>.xml): il
-- nome deve essere univoco per ogni invio, anche per il rinvio di una
-- fattura scartata (stesso numero, file nuovo).
CREATE SEQUENCE IF NOT EXISTS e_invoice_file_seq START 1;

-- Fatture passive (ricevute dallo SDI tramite il provider): da confermare come spese.
CREATE TABLE received_invoices (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider         text NOT NULL,
  provider_ref     text NOT NULL,
  sdi_identifier   text,
  document_type    text,
  supplier_vat     text,
  supplier_fiscal_code text,
  supplier_name    text,
  number           text,
  issue_date       date,
  total_cents      bigint,
  currency         text NOT NULL DEFAULT 'EUR',
  summary          jsonb NOT NULL DEFAULT '{}'::jsonb, -- righe e riepiloghi IVA letti dall'XML
  xml_filename     text,
  xml_path         text,
  xml_sha256       text,
  status           text NOT NULL DEFAULT 'to_review' CHECK (status IN ('to_review', 'confirmed', 'ignored')),
  expense_id       uuid REFERENCES expenses(id) ON DELETE SET NULL,
  received_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_ref)
);
CREATE INDEX received_invoices_status_idx ON received_invoices (status);
