-- 178_admin_auth.sql — accesso all'admin con Better Auth (fase 2).
--
-- Il login dell'admin passa da JWT fatti a mano (12 ore, 30 minuti di
-- inattività, refresh "ricordami" di 30 giorni) a Better Auth
-- (apps/api/src/lib/auth/better-auth.ts), con:
--   - sessioni nel database, scorrevoli: 90 giorni, rinnovate a ogni uso;
--   - passkey (WebAuthn) come accesso principale;
--   - password + TOTP come alternativa, con codici di recupero.
--
-- Better Auth usa la tabella `users` esistente (gli UUID restano, le foreign
-- key verso l'utente restano valide) e cinque tabelle nuove con prefisso
-- auth_. I nomi delle colonne sono mappati nel config di Better Auth.
--
-- La password resta quella di oggi: l'hash bcrypt viene copiato nell'account
-- "credential" e Better Auth lo verifica con bcrypt. Il segreto TOTP lo
-- migra l'API all'avvio (lib/auth/legacy-mfa.ts), perché serve la chiave di
-- cifratura che il database non ha: l'app di autenticazione resta valida.
-- `users.mfa_enabled` diventa il flag twoFactorEnabled di Better Auth.
--
-- Le colonne e la tabella dell'accesso precedente (mfa_secret,
-- mfa_backup_codes, admin_sessions) restano per il rollback: si eliminano
-- in una migrazione successiva, quando il nuovo accesso è collaudato.

ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS image text;
-- La password vive in auth_accounts; la colonna resta per il rollback.
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;

CREATE TABLE IF NOT EXISTS auth_sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token       text NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  ip_address  text,
  user_agent  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_sessions_user_id_idx ON auth_sessions (user_id);
CREATE INDEX IF NOT EXISTS auth_sessions_expires_at_idx ON auth_sessions (expires_at);

CREATE TABLE IF NOT EXISTS auth_accounts (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id                text NOT NULL,
  provider_id               text NOT NULL,
  access_token              text,
  refresh_token             text,
  id_token                  text,
  access_token_expires_at   timestamptz,
  refresh_token_expires_at  timestamptz,
  scope                     text,
  password                  text,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_id, account_id)
);
CREATE INDEX IF NOT EXISTS auth_accounts_user_id_idx ON auth_accounts (user_id);

-- Sfide WebAuthn e altri valori temporanei.
CREATE TABLE IF NOT EXISTS auth_verifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier  text NOT NULL,
  value       text NOT NULL,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_verifications_identifier_idx ON auth_verifications (identifier);

CREATE TABLE IF NOT EXISTS auth_passkeys (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name           text,
  public_key     text NOT NULL,
  credential_id  text NOT NULL UNIQUE,
  counter        integer NOT NULL DEFAULT 0,
  device_type    text NOT NULL,
  backed_up      boolean NOT NULL DEFAULT false,
  transports     text,
  aaguid         text,
  created_at     timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_passkeys_user_id_idx ON auth_passkeys (user_id);

-- Segreto TOTP e codici di recupero, cifrati con il segreto di Better Auth.
CREATE TABLE IF NOT EXISTS auth_two_factors (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                    uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  secret                     text NOT NULL,
  backup_codes               text NOT NULL,
  verified                   boolean NOT NULL DEFAULT true,
  failed_verification_count  integer NOT NULL DEFAULT 0,
  locked_until               timestamptz
);

-- Password di oggi → account "credential" (account_id = id utente, come lo
-- crea Better Auth).
INSERT INTO auth_accounts (id, user_id, account_id, provider_id, password)
SELECT gen_random_uuid(), u.id, u.id::text, 'credential', u.password_hash
FROM users u
WHERE u.password_hash IS NOT NULL
ON CONFLICT (provider_id, account_id) DO NOTHING;
