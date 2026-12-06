-- Peperoni (nell'interfaccia): lavori che non fatturi tu, ognuno con il suo
-- accordo.
--   free         gratuito o favore (pro bono, amici, parenti);
--   barter       permuta: pagato con beni o servizi;
--   third_party  fatturato da terzi: fattura un'agenzia o un partner;
--   deferred     compenso a percentuale, sui risultati o rinviato;
--   pepperoni    "Pepperoni": accordo libero, condizioni scritte a mano.
-- È un promemoria degli accordi, non un registro di soldi: gli incassi
-- restano nel registro (payments) e quando c'è un incasso si fattura.

CREATE TABLE special_agreements (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title        text NOT NULL CHECK (btrim(title) <> '' AND length(title) <= 200),
  kind         text NOT NULL CHECK (kind IN ('free', 'barter', 'third_party', 'deferred', 'pepperoni')),
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  customer_id  uuid REFERENCES customers(id) ON DELETE SET NULL,
  project_id   uuid REFERENCES client_projects(id) ON DELETE SET NULL,
  work_date    date,
  -- Valore stimato del lavoro (a listino), per sapere quanto vale ciò che fai fuori fattura.
  value_cents  integer CHECK (value_cents IS NULL OR value_cents >= 0),
  -- Cosa ricevi in cambio, chi fattura, condizioni del compenso.
  counterpart  text CHECK (counterpart IS NULL OR length(counterpart) <= 2000),
  reminder_on  date,
  notes        text CHECK (notes IS NULL OR length(notes) <= 10000),
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX special_agreements_customer_idx ON special_agreements (customer_id);
CREATE INDEX special_agreements_project_idx ON special_agreements (project_id);
CREATE INDEX special_agreements_reminder_idx ON special_agreements (reminder_on) WHERE status = 'open' AND reminder_on IS NOT NULL;

COMMENT ON TABLE special_agreements IS
  'Peperoni: lavori non fatturati da te con accordi diversi (gratuito, permuta, fatturato da terzi, compenso rinviato, Pepperoni). Promemoria, non registro di incassi.';
