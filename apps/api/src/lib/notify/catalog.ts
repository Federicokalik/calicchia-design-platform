/**
 * Catalogo degli eventi che arrivano all'admin.
 *
 * Una voce per evento: etichetta (filtri e preferenze in admin), gravità di
 * default e canali di default. In-app è sempre attivo (è la campanella);
 * Telegram ed email si aggiungono per gli eventi su cui serve reagire in
 * fretta. Le preferenze per utente (notification_preferences.preferences)
 * possono spegnere o accendere i canali esterni evento per evento.
 */

export type NotifySeverity = 'info' | 'success' | 'warning' | 'critical';

export interface EventDefinition {
  label: string;
  /** Gruppo per i filtri della pagina notifiche. */
  group: 'clienti' | 'vendita' | 'portale' | 'soldi' | 'sistema';
  severity: NotifySeverity;
  telegram: boolean;
  email: boolean;
}

export const EVENT_CATALOG = {
  'lead.new': { label: 'Nuovo lead', group: 'clienti', severity: 'info', telegram: true, email: false },
  'lead.converted': { label: 'Lead convertito in cliente', group: 'clienti', severity: 'success', telegram: false, email: false },
  'gdpr.request': { label: 'Richiesta GDPR', group: 'clienti', severity: 'warning', telegram: true, email: true },
  'legal.accepted': { label: 'Condizioni accettate dal cliente', group: 'clienti', severity: 'info', telegram: false, email: false },

  'quote.viewed': { label: 'Preventivo aperto dal cliente', group: 'vendita', severity: 'info', telegram: true, email: false },
  'quote.signed': { label: 'Preventivo firmato', group: 'vendita', severity: 'success', telegram: true, email: true },
  'signable.signed': { label: 'Documento firmato', group: 'vendita', severity: 'success', telegram: true, email: false },

  'portal.upload': { label: 'File caricato dal cliente', group: 'portale', severity: 'info', telegram: true, email: false },
  'portal.message': { label: 'Messaggio dal cliente', group: 'portale', severity: 'info', telegram: true, email: false },
  'deliverable.reviewed': { label: 'Consegna valutata dal cliente', group: 'portale', severity: 'info', telegram: true, email: false },
  'campaign_asset.reviewed': { label: 'Materiale campagna valutato', group: 'portale', severity: 'info', telegram: true, email: false },

  'payment.received': { label: 'Pagamento ricevuto', group: 'soldi', severity: 'success', telegram: true, email: false },
  'payment.failed': { label: 'Pagamento non riuscito', group: 'soldi', severity: 'warning', telegram: true, email: true },
  'payment.orphan': { label: 'Pagamento da abbinare', group: 'soldi', severity: 'warning', telegram: true, email: false },
  'payment.refunded': { label: 'Rimborso', group: 'soldi', severity: 'info', telegram: false, email: false },
  'subscription.suspended': { label: 'Abbonamento sospeso', group: 'soldi', severity: 'warning', telegram: true, email: false },
  'domain.expiring': { label: 'Dominio in scadenza', group: 'soldi', severity: 'warning', telegram: false, email: false },
  'einvoice.rejected': { label: 'Fattura scartata dallo SDI', group: 'soldi', severity: 'critical', telegram: true, email: true },
  'einvoice.delivered': { label: 'Fattura consegnata', group: 'soldi', severity: 'success', telegram: false, email: false },
  'einvoice.not_delivered': { label: 'Fattura nel cassetto fiscale (non consegnata)', group: 'soldi', severity: 'info', telegram: false, email: false },
  'einvoice.received': { label: 'Fattura passiva ricevuta', group: 'soldi', severity: 'info', telegram: true, email: false },
  'einvoice.credit_note_needed': { label: 'Rimborso di un incasso fatturato', group: 'soldi', severity: 'warning', telegram: true, email: false },

  'job.failed': { label: 'Attività pianificata non riuscita', group: 'sistema', severity: 'critical', telegram: true, email: false },
  'workflow.failed': { label: 'Workflow non riuscito', group: 'sistema', severity: 'warning', telegram: true, email: false },
} as const satisfies Record<string, EventDefinition>;

export type EventKey = keyof typeof EVENT_CATALOG;

export function isEventKey(value: string): value is EventKey {
  return Object.prototype.hasOwnProperty.call(EVENT_CATALOG, value);
}
