-- 175_notifications_events.sql — notifiche in-app per eventi.
--
-- La tabella notifications (011) esiste da sempre ma era quasi inutilizzata:
-- l'unico writer era il cron domini e l'admin non la leggeva. Il CHECK su
-- `type` accettava solo 22 tipi fissi, quindi nessun evento nuovo (upload del
-- cliente, messaggio dal portale, pagamento, firma) poteva essere registrato.
--
-- Ora ogni evento passa da lib/notify (fase 1 del refactoring):
--  - event_key: chiave del catalogo (es. 'portal.upload', 'payment.received');
--  - severity: info | success | warning | critical;
--  - dedupe_key: stesso evento una volta sola per utente (es. preventivo
--    visto la prima volta), con indice unico parziale;
--  - channels: esito per canale (in-app, telegram, email) per diagnosi.
-- `type` resta per compatibilità e riceve la event_key.
--
-- Reversibile: database/migrations/down/175_notifications_events.down.sql

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS event_key TEXT,
  ADD COLUMN IF NOT EXISTS severity TEXT NOT NULL DEFAULT 'info',
  ADD COLUMN IF NOT EXISTS dedupe_key TEXT,
  ADD COLUMN IF NOT EXISTS channels JSONB NOT NULL DEFAULT '{}'::jsonb;

UPDATE notifications SET event_key = type WHERE event_key IS NULL;

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_severity_check;
ALTER TABLE notifications
  ADD CONSTRAINT notifications_severity_check CHECK (severity IN ('info', 'success', 'warning', 'critical'));

CREATE UNIQUE INDEX IF NOT EXISTS notifications_user_dedupe_idx
  ON notifications (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS notifications_user_inbox_idx
  ON notifications (user_id, created_at DESC) WHERE archived_at IS NULL;
