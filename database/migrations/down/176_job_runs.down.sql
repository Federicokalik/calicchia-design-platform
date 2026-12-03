-- Rollback di 176_job_runs.sql: elimina il registro delle esecuzioni dei job.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f database/migrations/down/176_job_runs.down.sql
--
-- L'API che registra i run (lib/jobs/report.ts) non si blocca senza la
-- tabella: le scritture falliscono, finiscono nel log e i job girano comunque.

DROP TABLE IF EXISTS job_runs;

DELETE FROM schema_migrations WHERE version = '176_job_runs.sql';
