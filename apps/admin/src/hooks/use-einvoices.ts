import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api';
import { currentYear } from '@/lib/money';
import {
  DEFAULT_EINVOICE_SETTINGS,
  einvoiceApi,
  einvoiceKeys,
  type EInvoiceSettings,
} from '@/lib/einvoices';

/** Numeri in testa a Fatture (conteggi, totali dell'anno, provider). */
export function useEInvoiceSummary(year: number = currentYear()) {
  return useQuery({ queryKey: einvoiceKeys.summary(year), queryFn: () => einvoiceApi.summary(year) });
}

/** Impostazioni `billing.einvoice` (stessa query di Impostazioni), con i default dell'API. */
export function useEInvoiceSettings(): EInvoiceSettings {
  const { data } = useQuery<{ settings?: Record<string, unknown> }>({
    queryKey: ['settings'],
    queryFn: () => apiFetch('/api/settings'),
    staleTime: 60_000,
  });
  const raw = (data?.settings?.['billing.einvoice'] ?? {}) as Partial<EInvoiceSettings>;
  return { ...DEFAULT_EINVOICE_SETTINGS, ...raw };
}
