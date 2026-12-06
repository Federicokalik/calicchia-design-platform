-- Down di 185: le tabelle di Cal.com tornano VUOTE, con colonne, vincoli,
-- indici e trigger della migrazione 023. Lo storico cancellato dalla 185 non
-- torna (si recupera solo dal backup fatto prima della migrazione).
-- Le policy RLS di Supabase della 023 non si ricreano: RLS è disattivato su
-- tutte le tabelle di public (DB-07, docs/database-rls.md).
-- I workflow riscritti dalla 185 (cal_bookings → calendar_bookings) restano
-- come sono: calendar_bookings esiste anche nello schema precedente.

CREATE TABLE IF NOT EXISTS cal_bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_uid TEXT UNIQUE NOT NULL,
  cal_event_type_id INTEGER,
  cal_event_type_slug TEXT,
  status TEXT NOT NULL DEFAULT 'upcoming' CHECK (status IN (
    'upcoming', 'past', 'cancelled', 'unconfirmed', 'recurring'
  )),
  attendee_name TEXT,
  attendee_email TEXT,
  attendee_timezone TEXT,
  attendee_locale TEXT,
  title TEXT NOT NULL,
  description TEXT,
  start_time TIMESTAMPTZ NOT NULL,
  end_time TIMESTAMPTZ NOT NULL,
  duration_minutes INTEGER,
  meeting_url TEXT,
  location TEXT,
  organizer_name TEXT,
  organizer_email TEXT,
  responses JSONB DEFAULT '{}',
  metadata JSONB DEFAULT '{}',
  cancelled_at TIMESTAMPTZ,
  cancellation_reason TEXT,
  last_synced_at TIMESTAMPTZ DEFAULT NOW(),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS cal_bookings_status_idx ON cal_bookings(status);
CREATE INDEX IF NOT EXISTS cal_bookings_attendee_email_idx ON cal_bookings(attendee_email);
CREATE INDEX IF NOT EXISTS cal_bookings_start_time_idx ON cal_bookings(start_time DESC);
CREATE INDEX IF NOT EXISTS cal_bookings_booking_uid_idx ON cal_bookings(booking_uid);

CREATE TABLE IF NOT EXISTS cal_sync_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sync_type TEXT NOT NULL CHECK (sync_type IN ('manual', 'webhook')),
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
  bookings_synced INTEGER DEFAULT 0,
  bookings_errors INTEGER DEFAULT 0,
  error_message TEXT,
  started_at TIMESTAMPTZ DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS cal_sync_log_started_idx ON cal_sync_log(started_at DESC);

CREATE TABLE IF NOT EXISTS cal_webhook_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type TEXT NOT NULL,
  booking_uid TEXT,
  payload JSONB NOT NULL,
  processed BOOLEAN DEFAULT false,
  error_message TEXT,
  received_at TIMESTAMPTZ DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS cal_webhook_logs_event_idx ON cal_webhook_logs(event_type);
CREATE INDEX IF NOT EXISTS cal_webhook_logs_received_idx ON cal_webhook_logs(received_at DESC);

DROP TRIGGER IF EXISTS cal_bookings_updated ON cal_bookings;
CREATE TRIGGER cal_bookings_updated
  BEFORE UPDATE ON cal_bookings
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at();

DELETE FROM schema_migrations WHERE version = '185_drop_calcom.sql';
