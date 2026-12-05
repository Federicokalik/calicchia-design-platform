-- Down di 185: i nodi "q" dei digest di default tornano alla query di prima
-- (payments.status/amount, che sul registro della 179 fallisce). Solo se il
-- testo è ancora quello scritto dalla 185.

WITH fix(name, old_q, new_q) AS (VALUES
  ('[default] Daily digest',
   $q$SELECT (SELECT COUNT(*) FROM leads WHERE created_at > NOW() - INTERVAL '24 hours') AS leads_24h, (SELECT COUNT(*) FROM calendar_bookings WHERE created_at > NOW() - INTERVAL '24 hours') AS bookings_24h, (SELECT COUNT(*)::int FROM payments WHERE voided_at IS NULL AND received_on = (NOW() AT TIME ZONE 'Europe/Rome')::date - 1) AS payments_yesterday, (SELECT ROUND(COALESCE(SUM(amount_cents - COALESCE(refunded_cents, 0)), 0) / 100.0, 2) FROM payments WHERE voided_at IS NULL AND received_on = (NOW() AT TIME ZONE 'Europe/Rome')::date - 1) AS revenue_yesterday_eur$q$,
   $q$SELECT (SELECT COUNT(*) FROM leads WHERE created_at > NOW() - INTERVAL '24 hours') AS leads_24h, (SELECT COUNT(*) FROM calendar_bookings WHERE created_at > NOW() - INTERVAL '24 hours') AS bookings_24h, (SELECT COUNT(*) FROM payments WHERE created_at > NOW() - INTERVAL '24 hours' AND status = 'completed') AS payments_24h, (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE created_at > NOW() - INTERVAL '24 hours' AND status = 'completed') AS revenue_24h$q$),
  ('[default] Weekly digest',
   $q$SELECT (SELECT COUNT(*) FROM leads WHERE created_at > NOW() - INTERVAL '7 days') AS leads_7d, (SELECT COUNT(*) FROM calendar_bookings WHERE created_at > NOW() - INTERVAL '7 days') AS bookings_7d, (SELECT COUNT(*)::int FROM payments WHERE voided_at IS NULL AND received_on BETWEEN (NOW() AT TIME ZONE 'Europe/Rome')::date - 7 AND (NOW() AT TIME ZONE 'Europe/Rome')::date - 1) AS payments_7d, (SELECT ROUND(COALESCE(SUM(amount_cents - COALESCE(refunded_cents, 0)), 0) / 100.0, 2) FROM payments WHERE voided_at IS NULL AND received_on BETWEEN (NOW() AT TIME ZONE 'Europe/Rome')::date - 7 AND (NOW() AT TIME ZONE 'Europe/Rome')::date - 1) AS revenue_7d_eur, (SELECT COUNT(*) FROM client_projects WHERE created_at > NOW() - INTERVAL '7 days' AND deleted_at IS NULL) AS new_projects_7d$q$,
   $q$SELECT (SELECT COUNT(*) FROM leads WHERE created_at > NOW() - INTERVAL '7 days') AS leads_7d, (SELECT COUNT(*) FROM calendar_bookings WHERE created_at > NOW() - INTERVAL '7 days') AS bookings_7d, (SELECT COUNT(*) FROM payments WHERE created_at > NOW() - INTERVAL '7 days' AND status = 'completed') AS payments_7d, (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE created_at > NOW() - INTERVAL '7 days' AND status = 'completed') AS revenue_7d, (SELECT COUNT(*) FROM client_projects WHERE created_at > NOW() - INTERVAL '7 days') AS new_projects_7d$q$)
)
UPDATE workflows w SET
  nodes = (
    SELECT jsonb_agg(
             CASE WHEN n->>'id' = 'q' AND n->>'type' = 'tool_db_query' AND n->'data'->>'query' = fix.old_q
                  THEN jsonb_set(n, '{data,query}', to_jsonb(fix.new_q))
                  ELSE n END
             ORDER BY i)
    FROM jsonb_array_elements(w.nodes) WITH ORDINALITY AS e(n, i)
  ),
  updated_at = now()
FROM fix
WHERE w.name = fix.name
  AND jsonb_typeof(w.nodes) = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(w.nodes) n
    WHERE n->>'id' = 'q' AND n->>'type' = 'tool_db_query' AND n->'data'->>'query' = fix.old_q
  );

DELETE FROM schema_migrations WHERE version = '185_workflow_digest_ledger.sql';
