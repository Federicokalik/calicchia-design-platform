-- 177_timeline_campaign_event_types.sql — approvazione dei materiali di campagna.
--
-- routes/portal/campaigns.ts scrive in timeline 'campaign_asset_approved' e
-- 'campaign_asset_rejected' quando la campagna è collegata a un progetto, ma
-- il CHECK di timeline_events (009) non li prevedeva: l'INSERT falliva e con
-- lui l'intera transazione, quindi il cliente non riusciva ad approvare né a
-- chiedere modifiche a un materiale dal portale.
--
-- Reversibile: database/migrations/down/177_timeline_campaign_event_types.down.sql

ALTER TABLE timeline_events DROP CONSTRAINT IF EXISTS timeline_events_type_check;
ALTER TABLE timeline_events ADD CONSTRAINT timeline_events_type_check CHECK (type IN (
  'status_change', 'deliverable_added', 'deliverable_approved', 'deliverable_rejected',
  'file_uploaded', 'file_requested', 'message', 'invoice_sent', 'invoice_paid', 'note',
  'campaign_asset_approved', 'campaign_asset_rejected'
));
