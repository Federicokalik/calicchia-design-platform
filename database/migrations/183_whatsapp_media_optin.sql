-- 183_whatsapp_media_optin.sql — i media WhatsApp non si scaricano da soli.
--
-- Prima il job whatsapp-media-fetch scaricava ogni 30 secondi foto, vocali,
-- video e documenti di TUTTE le chat in arrivo (anche personali) nello store
-- del server. Ora il media di un messaggio si scarica solo se:
--   - la conversazione ha media_download = true (scelta esplicita nell'admin), o
--   - l'admin chiede quel media (POST /messages/:id/media).
-- I media già scaricati restano dove sono.

ALTER TABLE whatsapp_conversations
  ADD COLUMN IF NOT EXISTS media_download boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN whatsapp_conversations.media_download IS
  'Scarica automaticamente i media in arrivo (default no: solo su richiesta per singolo messaggio).';

-- La coda dei media non ancora scaricati delle chat senza consenso si svuota.
UPDATE whatsapp_messages m
SET meta = (COALESCE(m.meta, '{}'::jsonb) - 'media_pending') || '{"media_skipped": true}'::jsonb
FROM whatsapp_conversations c
WHERE c.id = m.conversation_id
  AND NOT c.media_download
  AND m.media_path IS NULL
  AND m.type IN ('image', 'document', 'audio', 'video', 'sticker');
