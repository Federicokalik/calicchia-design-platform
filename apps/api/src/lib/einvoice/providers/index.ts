/**
 * Scelta del provider SDI dall'ambiente:
 *   EINVOICE_PROVIDER              invoicetronic | manual (default: invoicetronic
 *                                  se c'è la chiave, altrimenti manual)
 *   INVOICETRONIC_API_KEY          ik_test_… (sandbox) o ik_live_…
 *   INVOICETRONIC_WEBHOOK_SECRET   wh_sec_… (firma dei webhook)
 *   INVOICETRONIC_BASE_URL         default https://api.invoicetronic.com/v1
 *   INVOICETRONIC_SIGNATURE        None (default) | Apply | Force | Auto
 */

import { InvoicetronicProvider } from './invoicetronic';
import { ProviderError, type EInvoicingProvider } from './types';

export class ManualProvider implements EInvoicingProvider {
  readonly name = 'manual' as const;
  readonly transmits = false;
  async send(): Promise<never> {
    throw new ProviderError('Nessun provider SDI configurato: scarica l\'XML, caricalo sul portale e segna l\'esito a mano', 409);
  }
  async updates() { return []; }
  async listReceived() { return []; }
  async fetchReceived(): Promise<never> {
    throw new ProviderError('Nessun provider SDI configurato', 409);
  }
  verifyWebhook() { return false; }
}

let override: EInvoicingProvider | null = null;

/** Solo test: sostituisce il provider (null ripristina quello dell'ambiente). */
export function setProviderForTests(p: EInvoicingProvider | null): void {
  override = p;
}

export function getProvider(): EInvoicingProvider {
  if (override) return override;
  const key = process.env.INVOICETRONIC_API_KEY?.trim();
  const wanted = process.env.EINVOICE_PROVIDER?.trim() || (key ? 'invoicetronic' : 'manual');
  if (wanted === 'invoicetronic' && key) {
    const signature = process.env.INVOICETRONIC_SIGNATURE?.trim();
    return new InvoicetronicProvider({
      apiKey: key,
      webhookSecret: process.env.INVOICETRONIC_WEBHOOK_SECRET?.trim() || null,
      baseUrl: process.env.INVOICETRONIC_BASE_URL?.trim() || undefined,
      signature: signature === 'Apply' || signature === 'Force' || signature === 'Auto' ? signature : 'None',
    });
  }
  return new ManualProvider();
}

export { ProviderError } from './types';
export type { EInvoicingProvider } from './types';
