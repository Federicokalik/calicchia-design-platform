/**
 * Query dei nodi `q` (tool_db_query) dei workflow "[default] Daily digest" e
 * "[default] Weekly digest".
 *
 * Gli incassi leggono il registro (fase 3, migrazione 179) con la stessa
 * definizione di lib/money/kpi.ts: netto = amount_cents − refunded_cents, per
 * data di incasso (received_on, giorno di Roma), esclusi gli annullati. Prima
 * contavano payments.status/amount, colonne che dalla 179 non esistono più:
 * la query falliva e il riassunto partiva da un risultato vuoto.
 *
 * Periodi (giorni di Roma, oggi escluso: il digest parla di giornate chiuse):
 *   - daily:  ieri;
 *   - weekly: i 7 giorni prima di oggi.
 * Lead, prenotazioni e progetti restano sulle ultime 24 ore / 7 giorni di
 * created_at, come prima.
 *
 * Le stesse stringhe sono nella migrazione 185 (che aggiorna i workflow già
 * salvati) e nello script seed-default-workflows.ts; il test
 * test/flows/workflow-digest.test.ts verifica che il database abbia queste e
 * che i numeri coincidano con collectedSummary().
 */

const ROME_TODAY = "(NOW() AT TIME ZONE 'Europe/Rome')::date";
const NET_EUR = 'ROUND(COALESCE(SUM(amount_cents - COALESCE(refunded_cents, 0)), 0) / 100.0, 2)';

const DAILY_PAYMENTS = `FROM payments WHERE voided_at IS NULL AND received_on = ${ROME_TODAY} - 1`;
const WEEKLY_PAYMENTS = `FROM payments WHERE voided_at IS NULL AND received_on BETWEEN ${ROME_TODAY} - 7 AND ${ROME_TODAY} - 1`;

export const DAILY_DIGEST_QUERY =
  'SELECT ' +
  "(SELECT COUNT(*) FROM leads WHERE created_at > NOW() - INTERVAL '24 hours') AS leads_24h, " +
  "(SELECT COUNT(*) FROM calendar_bookings WHERE created_at > NOW() - INTERVAL '24 hours') AS bookings_24h, " +
  `(SELECT COUNT(*)::int ${DAILY_PAYMENTS}) AS payments_yesterday, ` +
  `(SELECT ${NET_EUR} ${DAILY_PAYMENTS}) AS revenue_yesterday_eur`;

export const WEEKLY_DIGEST_QUERY =
  'SELECT ' +
  "(SELECT COUNT(*) FROM leads WHERE created_at > NOW() - INTERVAL '7 days') AS leads_7d, " +
  "(SELECT COUNT(*) FROM calendar_bookings WHERE created_at > NOW() - INTERVAL '7 days') AS bookings_7d, " +
  `(SELECT COUNT(*)::int ${WEEKLY_PAYMENTS}) AS payments_7d, ` +
  `(SELECT ${NET_EUR} ${WEEKLY_PAYMENTS}) AS revenue_7d_eur, ` +
  "(SELECT COUNT(*) FROM client_projects WHERE created_at > NOW() - INTERVAL '7 days' AND deleted_at IS NULL) AS new_projects_7d";
