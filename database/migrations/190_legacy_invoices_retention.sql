-- Fase 8 — fatture di prima in sola lettura, retention sui documenti veri.
--
-- 1. invoices (la tabella di prima delle fatture) diventa storico: nessun
--    codice ci scrive più righe nuove. Gli eventi invoice.* di Stripe la
--    riempivano solo per ricordare a quale abbonamento appartiene una fattura
--    Stripe, così che il payment_intent successivo collegasse l'incasso
--    all'abbonamento: quel legame passa in stripe_invoice_subscriptions.
-- 2. anonymize_customers_post_retention guardava solo invoices: un cliente
--    con le sole fatture elettroniche (e_invoices, fase 4) e la scheda creata
--    da più di N anni veniva anonimizzato anche se aveva fatturato ieri. Ora
--    l'ultima attività fiscale è la più recente tra fatture elettroniche
--    (non bozze), fatture di prima, incassi e proforma emesse.

CREATE TABLE stripe_invoice_subscriptions (
  stripe_invoice_id  text PRIMARY KEY,
  subscription_id    uuid REFERENCES subscriptions(id) ON DELETE SET NULL,
  customer_id        uuid REFERENCES customers(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);

INSERT INTO stripe_invoice_subscriptions (stripe_invoice_id, subscription_id, customer_id, created_at)
SELECT i.stripe_invoice_id, i.subscription_id, i.customer_id, COALESCE(i.created_at, now())
FROM invoices i
WHERE i.stripe_invoice_id IS NOT NULL
ON CONFLICT (stripe_invoice_id) DO NOTHING;

COMMENT ON TABLE invoices IS
  'Fatture di prima della fatturazione elettronica (fase 4): storico in sola lettura dalla fase 8. Le fatture vere sono in e_invoices.';

CREATE OR REPLACE FUNCTION anonymize_customers_post_retention(years_threshold INT DEFAULT 10)
RETURNS INTEGER AS $$
DECLARE
  affected INTEGER;
  cutoff   TIMESTAMPTZ := NOW() - (years_threshold || ' years')::INTERVAL;
BEGIN
  WITH activity AS (
    SELECT c.id,
           GREATEST(
             (SELECT MAX(COALESCE(i.paid_at, i.issue_date::timestamptz, i.created_at)) FROM invoices i WHERE i.customer_id = c.id),
             (SELECT MAX(ei.issue_date)::timestamptz FROM e_invoices ei WHERE ei.customer_id = c.id AND ei.status <> 'draft'),
             (SELECT MAX(p.received_on)::timestamptz FROM payments p WHERE p.customer_id = c.id),
             (SELECT MAX(pf.issue_date)::timestamptz FROM proformas pf WHERE pf.customer_id = c.id AND pf.status <> 'draft')
           ) AS last_fiscal
    FROM customers c
    WHERE c.anonymized_at IS NULL
  )
  UPDATE customers c SET
    contact_name            = 'Dato cancellato (GDPR - retention ' || years_threshold || 'y)',
    company_name            = NULL,
    email                   = 'erased-' || c.id::text || '@deleted.invalid',
    phone                   = NULL,
    billing_address         = '{}'::jsonb,
    billing_emails          = '{}'::text[],
    vat_number              = NULL,
    fiscal_code             = NULL,
    sdi_code                = NULL,
    pec                     = NULL,
    notes                   = NULL,
    tags                    = '[]'::jsonb,
    portal_access_code_hash = NULL,
    anonymized_at           = NOW(),
    updated_at              = NOW()
  FROM activity a
  WHERE a.id = c.id
    AND c.email NOT LIKE 'erased-%@deleted.invalid'
    AND (
      -- Nessun documento fiscale né incasso: conta l'età della scheda.
      (a.last_fiscal IS NULL AND c.created_at < cutoff)
      -- Ultima attività fiscale oltre il limite di conservazione.
      OR a.last_fiscal < cutoff
    );
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$ LANGUAGE plpgsql;
