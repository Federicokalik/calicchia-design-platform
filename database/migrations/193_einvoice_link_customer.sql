-- Clienti sulle fatture già importate.
--
-- Lo storico importato prima della creazione dei clienti ha customer_id
-- vuoto. L'immutabilità della fattura emessa (migrazione 180) impediva di
-- collegarlo: ora il cliente in anagrafica si può impostare quando manca,
-- una volta sola. I dati stampati (customer_snapshot), il numero e gli importi
-- restano immutabili; un cliente già collegato non cambia (salvo lo scarto
-- SDI, come prima).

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
  -- Cliente in anagrafica: si collega una volta a una fattura che non lo ha
  -- (storico importato), senza toccare i dati stampati (customer_snapshot).
  -- Una volta collegato non cambia più.
  IF OLD.customer_id IS NOT NULL AND NEW.customer_id IS DISTINCT FROM OLD.customer_id AND OLD.status <> 'rejected' THEN
    RAISE EXCEPTION 'fattura % emessa: il cliente collegato non cambia', OLD.number USING ERRCODE = 'check_violation';
  END IF;
  -- Contenuto: solo per correggere uno scarto dello SDI.
  IF OLD.status <> 'rejected' AND (
       NEW.customer_snapshot IS DISTINCT FROM OLD.customer_snapshot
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
