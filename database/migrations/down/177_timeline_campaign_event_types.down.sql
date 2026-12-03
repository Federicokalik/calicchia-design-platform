-- Rollback di 177_timeline_campaign_event_types.sql. Gli eventi di campagna già
-- scritti diventano 'note' per rientrare nel vincolo originale.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f database/migrations/down/177_timeline_campaign_event_types.down.sql

UPDATE timeline_events SET type = 'note' WHERE type IN ('campaign_asset_approved', 'campaign_asset_rejected');
ALTER TABLE timeline_events DROP CONSTRAINT IF EXISTS timeline_events_type_check;
ALTER TABLE timeline_events ADD CONSTRAINT timeline_events_type_check CHECK (type IN (
  'status_change', 'deliverable_added', 'deliverable_approved', 'deliverable_rejected',
  'file_uploaded', 'file_requested', 'message', 'invoice_sent', 'invoice_paid', 'note'
));
