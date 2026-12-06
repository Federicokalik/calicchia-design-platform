/**
 * Cron: proietta lead e clienti in mkt_contacts e ricalcola la base del
 * consenso (consent_basis). Giornaliero e idempotente (vedi audience-sync.ts).
 */
import { syncAudience } from '../lib/marketing/audience-sync';

export async function runMarketingAudienceSync(): Promise<void> {
  await syncAudience();
}
