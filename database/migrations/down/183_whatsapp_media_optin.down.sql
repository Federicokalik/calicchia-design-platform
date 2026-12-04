-- Down di 183: torna il download automatico per tutte le chat.
UPDATE whatsapp_messages SET meta = meta - 'media_skipped' WHERE meta ? 'media_skipped';
ALTER TABLE whatsapp_conversations DROP COLUMN IF EXISTS media_download;
