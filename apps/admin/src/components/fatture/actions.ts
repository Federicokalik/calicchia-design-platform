import type { EInvoice, ProviderInfo } from '@/lib/einvoices';

/** Azioni su una fattura: le stesse nel dettaglio e nel menu della riga. */
export type InvoiceAction = 'issue' | 'edit' | 'delete' | 'send' | 'sync' | 'manual' | 'correct' | 'credit-note' | 'courtesy';

export interface ActionSpec {
  key: InvoiceAction;
  label: string;
  tone: 'primary' | 'default' | 'danger';
}

export const INVOICE_ACTIONS: readonly InvoiceAction[] = [
  'issue', 'edit', 'delete', 'send', 'sync', 'manual', 'correct', 'credit-note', 'courtesy',
];

export function isInvoiceAction(value: string | null): value is InvoiceAction {
  return !!value && (INVOICE_ACTIONS as readonly string[]).includes(value);
}

/**
 * Cosa si può fare in ogni stato. Con il provider manuale (nessun invio dal
 * gestionale) l'invio diventa "segna esito"; una scartata si corregge e si
 * rinvia; consegnate e non consegnate hanno copia di cortesia e storno.
 */
export function invoiceActions(inv: EInvoice, provider: ProviderInfo | undefined): ActionSpec[] {
  const transmits = !!provider?.transmits;
  const td01 = inv.document_type === 'TD01';
  const doc = td01 ? 'fattura' : 'nota di credito';
  switch (inv.status) {
    case 'draft':
      return [
        { key: 'issue', label: 'Emetti…', tone: 'primary' },
        { key: 'edit', label: 'Modifica', tone: 'default' },
        { key: 'delete', label: 'Elimina la bozza', tone: 'danger' },
      ];
    case 'issued':
      return transmits
        ? [
            { key: 'send', label: inv.sdi_errors?.length ? 'Riprova l\'invio allo SDI' : 'Invia allo SDI', tone: 'primary' },
            { key: 'manual', label: 'Inviata fuori dal gestionale: segna esito', tone: 'default' },
          ]
        : [{ key: 'manual', label: 'Segna esito', tone: 'primary' }];
    case 'sent':
      if (inv.provider === 'manual' || !transmits) return [{ key: 'manual', label: 'Segna esito', tone: 'primary' }];
      return [{ key: 'sync', label: 'Aggiorna esito', tone: 'primary' }];
    case 'rejected':
      return [
        { key: 'correct', label: `Correggi la ${doc}`, tone: 'primary' },
        transmits
          ? { key: 'send', label: 'Rinvia allo SDI', tone: 'default' }
          : { key: 'manual', label: 'Segna esito del rinvio', tone: 'default' },
      ];
    case 'delivered':
    case 'not_delivered': {
      const out: ActionSpec[] = [
        { key: 'courtesy', label: 'Copia di cortesia', tone: inv.status === 'not_delivered' && !inv.courtesy_sent_at ? 'primary' : 'default' },
      ];
      if (td01) out.push({ key: 'credit-note', label: 'Nota di credito', tone: 'default' });
      return out;
    }
    case 'imported':
      // Cartacea: solo consultazione, lo storno non passa dal gestionale.
      return td01 && inv.format !== 'paper' ? [{ key: 'credit-note', label: 'Nota di credito', tone: 'default' }] : [];
    default:
      return [];
  }
}
