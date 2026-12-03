-- Rollback di 175_notifications_events.sql.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f database/migrations/down/175_notifications_events.down.sql
-- Le righe con tipi non previsti dal vecchio CHECK diventano 'info'.

DROP INDEX IF EXISTS notifications_user_inbox_idx;
DROP INDEX IF EXISTS notifications_user_dedupe_idx;
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_severity_check;
ALTER TABLE notifications
  DROP COLUMN IF EXISTS channels,
  DROP COLUMN IF EXISTS dedupe_key,
  DROP COLUMN IF EXISTS severity,
  DROP COLUMN IF EXISTS event_key;

UPDATE notifications SET type = 'info' WHERE type NOT IN (
  'info', 'success', 'warning', 'error',
  'invoice_created', 'invoice_paid', 'invoice_overdue',
  'quote_sent', 'quote_accepted', 'quote_rejected',
  'project_created', 'project_updated', 'project_completed',
  'task_assigned', 'task_completed', 'task_comment',
  'domain_expiring', 'domain_expired',
  'subscription_created', 'subscription_cancelled',
  'portal_invite', 'system'
);
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (
  'info', 'success', 'warning', 'error',
  'invoice_created', 'invoice_paid', 'invoice_overdue',
  'quote_sent', 'quote_accepted', 'quote_rejected',
  'project_created', 'project_updated', 'project_completed',
  'task_assigned', 'task_completed', 'task_comment',
  'domain_expiring', 'domain_expired',
  'subscription_created', 'subscription_cancelled',
  'portal_invite', 'system'
));
