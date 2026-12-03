-- 176_job_runs.sql — registro delle esecuzioni dei job in background.
--
-- Lo scheduler interno (apps/api/src/cron/index.ts) teneva l'ultimo avvio solo
-- in memoria e segnalava a Bugsink solo i job che lanciano un'eccezione: la
-- maggior parte dei job intercetta gli errori e li scrive nel log, quindi i
-- fallimenti erano invisibili. Qui ogni esecuzione diventa una riga:
--
--   - inserita all'avvio (finished_at e ok NULL = in corso) e chiusa alla
--     fine con esito, errore e durata (lib/jobs/report.ts);
--   - ok = false anche quando il job non lancia ma segnala un problema con
--     reportJobProblem() (email non partita, account IMAP in errore...);
--   - details: trigger ('schedule', 'catch-up', 'event'), problemi e avvisi
--     segnalati durante il run.
--
-- Le righe senza run (problema segnalato fuori da un job) hanno
-- started_at = finished_at e details.standalone = true.
--
-- Retention (lib/jobs/report.ts, pruneJobRuns, al più una volta l'ora):
-- per job le ultime 200 righe più gli ultimi 50 fallimenti, mai oltre 30
-- giorni salvo l'ultima riga di ogni job.
--
-- È stato operativo, non un dato: il ripristino del backup JSON non la tocca
-- (gruppo S in routes/backup.ts).
--
-- Reversibile: database/migrations/down/176_job_runs.down.sql

CREATE TABLE IF NOT EXISTS job_runs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_name TEXT NOT NULL CHECK (length(job_name) BETWEEN 1 AND 100),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  ok BOOLEAN,
  error TEXT,
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- Un run chiuso ha sempre un esito; uno in corso non ne ha.
  CONSTRAINT job_runs_outcome CHECK ((finished_at IS NULL) = (ok IS NULL))
);

-- Ultimo run di un job e storico (GET /api/system/jobs/:name/runs).
CREATE INDEX IF NOT EXISTS job_runs_job_started
  ON job_runs (job_name, started_at DESC);

-- Ultimo successo di un job e "nessun successo oggi" del recupero all'avvio.
CREATE INDEX IF NOT EXISTS job_runs_job_success
  ON job_runs (job_name, started_at DESC)
  WHERE ok = true;

-- Ultimo fallimento e fallimenti consecutivi.
CREATE INDEX IF NOT EXISTS job_runs_job_failure
  ON job_runs (job_name, started_at DESC)
  WHERE ok = false;

-- Run rimasti aperti (processo terminato durante l'esecuzione): chiusi al boot.
CREATE INDEX IF NOT EXISTS job_runs_open
  ON job_runs (started_at)
  WHERE finished_at IS NULL;
