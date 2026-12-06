import { STATUS, STATUS_TONE, type StatusVariant } from '@/lib/status';

export type CustomerStatus = 'active' | 'inactive' | 'suspended';

export interface Customer {
  id: string;
  contact_name: string;
  company_name: string | null;
  email: string | null;
  phone: string | null;
  billing_address: Record<string, unknown>;
  /** Destinatari delle comunicazioni amministrative (fatture, rinnovi). Vuoto = email. */
  billing_emails: string[];
  /** Dati fiscali (colonne dalla migrazione 169; anche in billing_address per compatibilità). */
  vat_number: string | null;
  fiscal_code: string | null;
  sdi_code: string | null;
  pec: string | null;
  /** Fase 4: una fattura per ogni incasso (default) o una sola a fine lavoro. */
  invoice_timing?: 'per_payment' | 'final';
  notes: string | null;
  tags: string[];
  status: CustomerStatus;
  /** Logo mostrato nel portale del cliente. */
  portal_logo?: string | null;
  /** Fase 5: almeno una persona del cliente ha un codice attivo per il portale. */
  has_portal_access?: boolean;
  total_revenue: number;
  lifetime_value: number;
  lead_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface CustomerNote {
  id: string;
  customer_id: string;
  content: string;
  type: 'note' | 'email' | 'call' | 'meeting';
  created_at: string;
}

/** Stati del cliente dalla mappa unica (lib/status.ts), con le classi dei token. */
export const CUSTOMER_STATUS_CONFIG = Object.fromEntries(
  (Object.keys(STATUS.customer) as CustomerStatus[]).map((s) => {
    const { label, variant } = STATUS.customer[s];
    return [s, { label, variant, color: STATUS_TONE[variant].text, bgColor: STATUS_TONE[variant].soft }];
  }),
) as Record<CustomerStatus, { label: string; variant: StatusVariant; color: string; bgColor: string }>;

export const NOTE_TYPE_CONFIG: Record<string, { label: string; icon: string }> = {
  note: { label: 'Nota', icon: 'FileText' },
  email: { label: 'Email', icon: 'Mail' },
  call: { label: 'Chiamata', icon: 'Phone' },
  meeting: { label: 'Meeting', icon: 'Video' },
};
