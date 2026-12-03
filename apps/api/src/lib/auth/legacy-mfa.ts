/**
 * Migrazione del TOTP dell'accesso precedente a Better Auth (fase 2).
 *
 * Prima il segreto TOTP stava in users.mfa_secret, cifrato con
 * WEBHOOK_ENCRYPTION_KEY (lib/crypto.ts). Better Auth lo vuole in
 * auth_two_factors, cifrato con il proprio segreto. Il formato del codice è
 * lo stesso (SHA-1, 6 cifre, 30 secondi) e Better Auth accetta segreti
 * importati in base32 con il prefisso `base32:`: l'app di autenticazione già
 * configurata continua a funzionare, senza scansionare un nuovo QR.
 *
 * I codici di recupero di prima sono hash bcrypt e non si possono convertire:
 * dopo la migrazione l'elenco è vuoto e la pagina Impostazioni → Sicurezza
 * chiede di generarne di nuovi.
 *
 * Idempotente: gira a ogni avvio dell'API e tocca solo gli utenti con TOTP
 * attivo e senza riga in auth_two_factors. users.mfa_enabled è il flag
 * twoFactorEnabled di Better Auth, quindi resta com'è.
 */

import { sql } from '../../db';
import { decryptSecret, isEncryptedSecret } from '../crypto';
import { logger } from '../logger';
import { encryptForBetterAuth } from './better-auth';

const log = logger.child({ scope: 'legacy-mfa' });

export interface LegacyMfaMigrationResult {
  migrated: number;
  failed: number;
}

export async function migrateLegacyMfa(): Promise<LegacyMfaMigrationResult> {
  const rows = await sql<Array<{ id: string; mfa_secret: string }>>`
    SELECT u.id, u.mfa_secret
    FROM users u
    WHERE u.mfa_enabled = true
      AND u.mfa_secret IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM auth_two_factors t WHERE t.user_id = u.id)
  `;
  const result: LegacyMfaMigrationResult = { migrated: 0, failed: 0 };
  for (const row of rows) {
    try {
      const plain = isEncryptedSecret(row.mfa_secret) ? decryptSecret(row.mfa_secret) : row.mfa_secret;
      const base32 = plain.replace(/[\s=]/g, '').toUpperCase();
      if (!/^[A-Z2-7]+$/.test(base32)) throw new Error('segreto TOTP non in base32');
      const secret = await encryptForBetterAuth(`base32:${base32}`);
      const backupCodes = await encryptForBetterAuth(JSON.stringify([]));
      await sql`
        INSERT INTO auth_two_factors (id, user_id, secret, backup_codes, verified)
        VALUES (gen_random_uuid(), ${row.id}, ${secret}, ${backupCodes}, true)
        ON CONFLICT (user_id) DO NOTHING
      `;
      result.migrated++;
    } catch (err) {
      result.failed++;
      // Senza riga il login con password si ferma al TOTP: resta la passkey.
      log.error({ err, userId: row.id }, 'migrazione del TOTP non riuscita: controlla WEBHOOK_ENCRYPTION_KEY');
    }
  }
  if (result.migrated > 0) log.info(result, 'TOTP migrato a Better Auth');
  return result;
}
