-- Rollback di 178_admin_auth.sql: torna all'accesso con JWT e admin_sessions.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f database/migrations/down/178_admin_auth.down.sql
--
-- Va fatto insieme al rollback dell'immagine API. La password torna quella di
-- users.password_hash: se è stata cambiata con Better Auth, l'hash nuovo
-- (bcrypt anche lui) viene riportato su users prima di eliminare gli account.
-- Il TOTP precedente è ancora in users.mfa_secret: la migrazione non lo tocca.
-- Passkey e sessioni Better Auth si perdono.

UPDATE users u
SET password_hash = a.password
FROM auth_accounts a
WHERE a.user_id = u.id AND a.provider_id = 'credential' AND a.password IS NOT NULL;

DROP TABLE IF EXISTS auth_two_factors;
DROP TABLE IF EXISTS auth_passkeys;
DROP TABLE IF EXISTS auth_verifications;
DROP TABLE IF EXISTS auth_accounts;
DROP TABLE IF EXISTS auth_sessions;

-- Un utente creato con Better Auth senza password non può tornare indietro:
-- il NOT NULL fallisce e il rollback si ferma qui, senza perdere dati.
ALTER TABLE users ALTER COLUMN password_hash SET NOT NULL;
ALTER TABLE users DROP COLUMN IF EXISTS image;
ALTER TABLE users DROP COLUMN IF EXISTS email_verified;

DELETE FROM schema_migrations WHERE version = '178_admin_auth.sql';
