-- 185_drop_calcom.sql — via l'integrazione Cal.com (fase 8, consolidamento).
--
-- Le prenotazioni passano dal motore interno dal 2025 (calendar_bookings, migr.
-- 069): le tre tabelle di Cal.com (migr. 023) erano uno storico in sola
-- lettura, mostrato nel calendario dell'admin con il prefisso "[Cal.com]".
-- Decisione dell'utente: lo storico si cancella senza esportarlo.
--
-- Migrazione DISTRUTTIVA (vedi docs/database-migrations.md): le righe di
-- cal_bookings, cal_sync_log e cal_webhook_logs non tornano con il down, che
-- ricrea solo le tabelle vuote.
--
-- DROP espliciti, mai per pattern: il prefisso cal_ è anche quello dell'indice
-- e dei job del calendario su Radicale (cal_objects, cal_jobs, cal_booking_conflicts…).
--
-- Restano, perché non sono di Cal.com: contacts.cal_booking_uid (uid delle
-- prenotazioni del motore interno), il valore 'calcom' ammesso in
-- calendar_events.source (righe storiche del backend Postgres) e leads.source
-- = 'calcom' (lead storici, l'admin li mostra come "Prenotazione (Cal.com)").

DROP TABLE IF EXISTS cal_webhook_logs;
DROP TABLE IF EXISTS cal_sync_log;
DROP TABLE IF EXISTS cal_bookings;

-- Workflow salvati: una query su cal_bookings fallirebbe (la tabella non c'è
-- più ed è uscita dall'allowlist di lib/workflow/nodes.ts). Il seed "Brain
-- Daily Digest" contava gli appuntamenti del giorno lì: ora li conta sulle
-- prenotazioni vere, come il digest di cron/daily-digest.ts. Il down non
-- riporta indietro questa riscrittura: calendar_bookings esiste in entrambe le
-- versioni dello schema.
UPDATE workflows
SET nodes = regexp_replace(nodes::text, '\mcal_bookings\M', 'calendar_bookings', 'g')::jsonb
WHERE nodes::text ~ '\mcal_bookings\M';
