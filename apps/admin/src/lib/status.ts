/**
 * Mappa unica degli stati dell'admin (piano §9.4 e §9.5, F8).
 *
 * Per ogni dominio: etichetta italiana e variante del badge. Le varianti sono
 * quelle di `components/ui/badge` e leggono i token --status-* del brand
 * (index.css): nessuna pagina scrive più colori Tailwind per uno stato, né
 * mostra un valore grezzo come `in_progress`, `on_hold` o `file_uploaded`.
 *
 * Le mappe di dominio (PROJECT_STATUS_CONFIG, QUOTE_STATUS_META, STATUS_INFO
 * delle fatture…) restano dove i chiamanti le importano, ma leggono da qui.
 */

export type StatusVariant = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

export interface StatusMeta {
  label: string;
  variant: StatusVariant;
  /** Spiegazione breve (tooltip, testo d'aiuto). */
  hint?: string;
}

/** Tiene i tipi letterali delle chiavi e controlla la forma di ogni voce. */
function defineStatuses<K extends string>(map: Record<K, StatusMeta>): Record<K, StatusMeta> {
  return map;
}

// ─── Lavoro ───────────────────────────────

const project = defineStatuses({
  draft: { label: 'Bozza', variant: 'neutral', hint: 'Non ancora avviato: il cliente non lo vede nel portale.' },
  active: { label: 'In corso', variant: 'info', hint: 'Si lavora: il cliente lo segue nel portale.' },
  review: { label: 'In revisione', variant: 'warning', hint: 'Lavoro consegnato, in attesa del riscontro del cliente.' },
  completed: { label: 'Concluso', variant: 'success', hint: 'Chiuso: resta visibile al cliente nel portale.' },
  on_hold: { label: 'In pausa', variant: 'neutral', hint: 'Fermo: sparisce dal portale finché non riparte.' },
  cancelled: { label: 'Annullato', variant: 'danger', hint: 'Non si fa più: si può riaprire come bozza.' },
});

const phase = defineStatuses({
  pending: { label: 'Da iniziare', variant: 'neutral' },
  active: { label: 'In corso', variant: 'info' },
  completed: { label: 'Conclusa', variant: 'success' },
});

const task = defineStatuses({
  todo: { label: 'Da fare', variant: 'neutral' },
  in_progress: { label: 'In corso', variant: 'info' },
  review: { label: 'In revisione', variant: 'warning' },
  done: { label: 'Completato', variant: 'success' },
  blocked: { label: 'Bloccato', variant: 'danger' },
});

const preview = defineStatuses({
  draft: { label: 'Bozza', variant: 'neutral' },
  review: { label: 'Da rivedere', variant: 'warning' },
  approved: { label: 'Approvata', variant: 'success' },
  archived: { label: 'Archiviata', variant: 'neutral' },
});

const deliverable = defineStatuses({
  pending: { label: 'In attesa', variant: 'neutral' },
  in_progress: { label: 'In lavorazione', variant: 'info' },
  client_review: { label: 'Dal cliente per revisione', variant: 'warning' },
  revision_requested: { label: 'Modifiche richieste', variant: 'danger' },
  approved: { label: 'Approvata', variant: 'success' },
  delivered: { label: 'Consegnata', variant: 'success' },
});

const clientUpload = defineStatuses({
  uploading: { label: 'Incompleto', variant: 'warning', hint: 'Caricamento iniziato ma mai concluso (connessione persa o pagina chiusa).' },
  completed: { label: 'Caricato', variant: 'success' },
  failed: { label: 'Interrotto', variant: 'neutral', hint: 'Caricamento annullato o non riuscito.' },
  rejected: { label: 'Rifiutato', variant: 'danger', hint: 'Il contenuto non corrispondeva al tipo dichiarato: il file è stato scartato.' },
});

// ─── Clienti e vendita ───────────────────────────────

const customer = defineStatuses({
  active: { label: 'Attivo', variant: 'success' },
  inactive: { label: 'Inattivo', variant: 'neutral' },
  suspended: { label: 'Sospeso', variant: 'danger' },
});

const lead = defineStatuses({
  new: { label: 'Nuovo', variant: 'info' },
  contacted: { label: 'Contattato', variant: 'neutral' },
  proposal: { label: 'Proposta', variant: 'warning' },
  negotiation: { label: 'Negoziazione', variant: 'warning' },
  won: { label: 'Vinto', variant: 'success' },
  lost: { label: 'Perso', variant: 'danger' },
});

const quote = defineStatuses({
  draft: { label: 'Bozza', variant: 'neutral' },
  sent: { label: 'Inviato', variant: 'info' },
  viewed: { label: 'Visto', variant: 'info' },
  signed: { label: 'Firmato', variant: 'success' },
  expired: { label: 'Scaduto', variant: 'warning' },
  rejected: { label: 'Rifiutato', variant: 'danger' },
  cancelled: { label: 'Annullato', variant: 'neutral' },
});

/** Documenti da firmare (NDA, contratti): stesso ciclo dei preventivi. */
const signature = defineStatuses({
  draft: quote.draft,
  sent: quote.sent,
  viewed: quote.viewed,
  signed: quote.signed,
  expired: quote.expired,
  cancelled: quote.cancelled,
});

const conversation = defineStatuses({
  open: { label: 'Aperta', variant: 'info' },
  waiting: { label: 'In attesa', variant: 'warning' },
  resolved: { label: 'Risolta', variant: 'success' },
});

// ─── Soldi ───────────────────────────────

const proforma = defineStatuses({
  draft: { label: 'Bozza', variant: 'neutral' },
  issued: { label: 'Emessa', variant: 'warning' },
  sent: { label: 'Inviata', variant: 'info' },
  converted: { label: 'Pagata', variant: 'success' },
  cancelled: { label: 'Annullata', variant: 'neutral' },
});

const einvoice = defineStatuses({
  draft: { label: 'Bozza', variant: 'neutral', hint: 'Si modifica liberamente: il numero arriva quando la emetti.' },
  issued: { label: 'Da inviare', variant: 'warning', hint: 'Emessa con numero definitivo, non ancora inviata allo SDI.' },
  sent: { label: 'In viaggio', variant: 'info', hint: "Inviata: lo SDI non ha ancora dato l'esito." },
  delivered: { label: 'Consegnata', variant: 'success', hint: "Lo SDI l'ha consegnata al cliente." },
  not_delivered: {
    label: 'Nel cassetto fiscale',
    variant: 'warning',
    hint: 'Lo SDI non è riuscito a recapitarla: è comunque emessa e il cliente la trova nel suo cassetto fiscale. Mandagli la copia di cortesia.',
  },
  rejected: {
    label: 'Scartata dallo SDI',
    variant: 'danger',
    hint: 'Non è valida finché non la correggi e la rinvii: stesso numero e stessa data, entro 5 giorni dallo scarto.',
  },
  imported: { label: 'Importata', variant: 'neutral', hint: 'Dallo storico (Desksite): solo consultazione.' },
});

const einvoiceReceived = defineStatuses({
  to_review: { label: 'Da controllare', variant: 'warning' },
  confirmed: { label: 'Registrata come spesa', variant: 'success' },
  ignored: { label: 'Ignorata', variant: 'neutral' },
});

/** Crediti del registro (quanto un cliente deve). */
const receivable = defineStatuses({
  open: { label: 'Aperto', variant: 'info' },
  partial: { label: 'Parziale', variant: 'warning' },
  paid: { label: 'Pagato', variant: 'success' },
  overdue: { label: 'Scaduto', variant: 'danger' },
  cancelled: { label: 'Annullato', variant: 'neutral' },
});

/** Rate del piano dei pagamenti di un progetto. */
const installment = defineStatuses({
  pending: { label: 'Da pagare', variant: 'info' },
  due: { label: 'In scadenza', variant: 'warning' },
  partial: { label: 'Parziale', variant: 'warning' },
  paid: { label: 'Pagata', variant: 'success' },
  overdue: { label: 'Scaduta', variant: 'danger' },
  cancelled: { label: 'Annullata', variant: 'neutral' },
});

const paymentLink = defineStatuses({
  pending: { label: 'In attesa', variant: 'warning' },
  active: { label: 'Attivo', variant: 'info' },
  paid: { label: 'Pagato', variant: 'success' },
  partially_refunded: { label: 'Rimborso parziale', variant: 'warning' },
  refunded: { label: 'Rimborsato', variant: 'neutral' },
  expired: { label: 'Scaduto', variant: 'neutral' },
  cancelled: { label: 'Annullato', variant: 'neutral' },
});

/** Abbonamenti: stati di Stripe (minuscoli) e di PayPal (maiuscoli, normalizzati). */
const subscription = defineStatuses({
  active: { label: 'Attivo', variant: 'success' },
  trialing: { label: 'In prova', variant: 'info' },
  past_due: { label: 'In ritardo', variant: 'warning' },
  unpaid: { label: 'Non pagato', variant: 'danger' },
  canceled: { label: 'Annullato', variant: 'neutral' },
  cancelled: { label: 'Annullato', variant: 'neutral' },
  incomplete: { label: 'Incompleto', variant: 'warning' },
  incomplete_expired: { label: 'Scaduto', variant: 'neutral' },
  approval_pending: { label: 'In attesa di approvazione', variant: 'warning' },
  suspended: { label: 'Sospeso', variant: 'warning' },
  paused: { label: 'In pausa', variant: 'neutral' },
});

/** Solleciti di un abbonamento non pagato. */
const dunning = defineStatuses({
  none: { label: 'In regola', variant: 'success' },
  grace: { label: 'Nei giorni di tolleranza', variant: 'warning' },
  reminded: { label: 'Sollecito inviato', variant: 'warning' },
  suspended: { label: 'Sospeso', variant: 'danger' },
});

/** Fatture come le vede il cliente nel portale (anteprima dalla scheda cliente). */
const portalInvoice = defineStatuses({
  open: { label: 'Da pagare', variant: 'warning' },
  paid: { label: 'Pagata', variant: 'success' },
  overdue: { label: 'Scaduta', variant: 'danger' },
  credit_note: { label: 'Nota di credito', variant: 'neutral' },
  void: { label: 'Annullata', variant: 'neutral' },
});

const taxDeadline = defineStatuses({
  paid: { label: 'Versato', variant: 'success' },
  overdue: { label: 'Scaduto', variant: 'danger' },
  upcoming: { label: 'Da versare', variant: 'warning' },
  nothing_due: { label: 'Niente da versare', variant: 'neutral' },
});

// ─── Marketing ───────────────────────────────

const campaign = defineStatuses({
  brief: { label: 'Brief', variant: 'neutral' },
  planning: { label: 'Pianificazione', variant: 'neutral' },
  creative: { label: 'Creatività', variant: 'info' },
  review: { label: 'Revisione', variant: 'warning' },
  approved: { label: 'Approvata', variant: 'info' },
  active: { label: 'Attiva', variant: 'success' },
  paused: { label: 'In pausa', variant: 'warning' },
  completed: { label: 'Completata', variant: 'success' },
  cancelled: { label: 'Annullata', variant: 'neutral' },
});

const campaignAsset = defineStatuses({
  draft: { label: 'Bozza', variant: 'neutral' },
  in_progress: { label: 'In lavorazione', variant: 'info' },
  review: { label: 'In revisione', variant: 'warning' },
  approved: { label: 'Approvato', variant: 'success' },
  rejected: { label: 'Rifiutato', variant: 'danger' },
  published: { label: 'Pubblicato', variant: 'success' },
});

const approval = defineStatuses({
  pending: { label: 'In attesa', variant: 'warning' },
  approved: { label: 'Approvato', variant: 'success' },
  rejected: { label: 'Rifiutato', variant: 'danger' },
  revision_requested: { label: 'Modifiche richieste', variant: 'warning' },
});

const emailCampaign = defineStatuses({
  draft: { label: 'Bozza', variant: 'neutral' },
  scheduled: { label: 'Pianificata', variant: 'info' },
  queued: { label: 'In coda', variant: 'info' },
  sending: { label: 'In invio', variant: 'info' },
  sent: { label: 'Inviata', variant: 'success' },
  paused: { label: 'In pausa', variant: 'warning' },
  failed: { label: 'Errore', variant: 'danger' },
  cancelled: { label: 'Annullata', variant: 'neutral' },
});

/** Articoli del blog e lavori del portfolio: online o no. */
const publication = defineStatuses({
  published: { label: 'Pubblicato', variant: 'success' },
  draft: { label: 'Bozza', variant: 'warning' },
});

/** Messaggi WhatsApp programmati. */
const scheduledMessage = defineStatuses({
  pending: { label: 'In attesa', variant: 'info' },
  sent: { label: 'Inviato', variant: 'success' },
  failed: { label: 'Errore', variant: 'danger' },
});

// ─── Agenda ───────────────────────────────

const booking = defineStatuses({
  pending: { label: 'In attesa', variant: 'warning' },
  confirmed: { label: 'Confermata', variant: 'success' },
  cancelled: { label: 'Annullata', variant: 'danger' },
  rescheduled: { label: 'Spostata', variant: 'info' },
  no_show: { label: 'Assente', variant: 'danger' },
  completed: { label: 'Completata', variant: 'neutral' },
});

// ─── Automazioni e sistema ───────────────────────────────

/** Automazioni: stato del flusso (bozza, attivo…) e delle sue esecuzioni. */
const workflow = defineStatuses({
  draft: { label: 'Bozza', variant: 'neutral' },
  active: { label: 'Attivo', variant: 'success' },
  paused: { label: 'In pausa', variant: 'warning' },
  archived: { label: 'Archiviato', variant: 'neutral' },
  pending: { label: 'In attesa', variant: 'neutral' },
  running: { label: 'In esecuzione', variant: 'info' },
  completed: { label: 'Completato', variant: 'success' },
  failed: { label: 'Errore', variant: 'danger' },
  skipped: { label: 'Saltato', variant: 'neutral' },
});

const systemJob = defineStatuses({
  error: { label: 'Errore', variant: 'danger' },
  late: { label: 'In ritardo', variant: 'warning' },
  running: { label: 'In corso', variant: 'info' },
  never: { label: 'Mai eseguito', variant: 'neutral' },
  ok: { label: 'Regolare', variant: 'success' },
});

/** Sessione di cattura degli screenshot nel browser remoto (portfolio). */
const captureSession = defineStatuses({
  pending: { label: 'In avvio', variant: 'neutral' },
  open: { label: 'Aperta', variant: 'info' },
  snap_requested: { label: 'Scatto in corso', variant: 'info' },
  snap_done: { label: 'Scatto fatto', variant: 'success' },
  close_requested: { label: 'In chiusura', variant: 'neutral' },
  closed: { label: 'Chiusa', variant: 'neutral' },
  error: { label: 'Errore', variant: 'danger' },
});

const gdpr = defineStatuses({
  pending: { label: 'In attesa', variant: 'warning' },
  in_progress: { label: 'In lavorazione', variant: 'info' },
  completed: { label: 'Completata', variant: 'success' },
  rejected: { label: 'Rifiutata', variant: 'danger' },
});

export const STATUS = {
  project,
  phase,
  task,
  preview,
  deliverable,
  clientUpload,
  customer,
  lead,
  quote,
  signature,
  conversation,
  proforma,
  einvoice,
  einvoiceReceived,
  receivable,
  installment,
  paymentLink,
  subscription,
  dunning,
  portalInvoice,
  taxDeadline,
  campaign,
  campaignAsset,
  approval,
  emailCampaign,
  publication,
  scheduledMessage,
  booking,
  workflow,
  systemJob,
  captureSession,
  gdpr,
} as const;

export type StatusDomain = keyof typeof STATUS;
export type StatusOf<D extends StatusDomain> = keyof (typeof STATUS)[D] & string;

const UNKNOWN: StatusMeta = { label: 'Sconosciuto', variant: 'neutral' };
const EMPTY: StatusMeta = { label: '—', variant: 'neutral' };

/**
 * Etichetta e variante di uno stato. La chiave si cerca anche in minuscolo
 * (PayPal scrive `ACTIVE`); uno stato che la mappa non conosce non compare
 * grezzo: diventa "Sconosciuto".
 */
export function statusMeta(domain: StatusDomain, status: string | null | undefined): StatusMeta {
  if (!status) return EMPTY;
  const map = STATUS[domain] as Record<string, StatusMeta>;
  return map[status] ?? map[status.toLowerCase()] ?? UNKNOWN;
}

export function statusLabel(domain: StatusDomain, status: string | null | undefined): string {
  return statusMeta(domain, status).label;
}

/** Solo le etichette di un dominio: { stato: etichetta }. */
export function statusLabels<K extends string>(map: Record<K, StatusMeta>): Record<K, string> {
  return Object.fromEntries(Object.entries<StatusMeta>(map).map(([k, v]) => [k, v.label])) as Record<K, string>;
}

/** Voci per un filtro o una select: [{ value, label }] nell'ordine della mappa (o di `only`). */
export function statusOptions<D extends StatusDomain>(domain: D, only?: ReadonlyArray<StatusOf<D>>): Array<{ value: StatusOf<D>; label: string }> {
  const keys = (only ?? (Object.keys(STATUS[domain]) as Array<StatusOf<D>>));
  return keys.map((value) => ({ value, label: statusLabel(domain, value) }));
}

/**
 * Classi dei token per le superfici che non sono un Badge: colonne del
 * kanban, barre del Gantt, pallini, bordi. Stringhe intere, così Tailwind
 * le trova nel sorgente.
 */
export const STATUS_TONE: Record<StatusVariant, { soft: string; text: string; solid: string; border: string; badge: string }> = {
  success: {
    soft: 'bg-status-success-soft',
    text: 'text-status-success-foreground',
    solid: 'bg-status-success',
    border: 'border-status-success',
    badge: 'bg-status-success-soft text-status-success-foreground',
  },
  warning: {
    soft: 'bg-status-warning-soft',
    text: 'text-status-warning-foreground',
    solid: 'bg-status-warning',
    border: 'border-status-warning',
    badge: 'bg-status-warning-soft text-status-warning-foreground',
  },
  danger: {
    soft: 'bg-status-danger-soft',
    text: 'text-status-danger-foreground',
    solid: 'bg-status-danger',
    border: 'border-status-danger',
    badge: 'bg-status-danger-soft text-status-danger-foreground',
  },
  info: {
    soft: 'bg-status-info-soft',
    text: 'text-status-info-foreground',
    solid: 'bg-status-info',
    border: 'border-status-info',
    badge: 'bg-status-info-soft text-status-info-foreground',
  },
  neutral: {
    soft: 'bg-status-neutral-soft',
    text: 'text-status-neutral-foreground',
    solid: 'bg-status-neutral',
    border: 'border-status-neutral',
    badge: 'bg-status-neutral-soft text-status-neutral-foreground',
  },
};

/** Le classi di tono di uno stato. */
export function statusTone(domain: StatusDomain, status: string | null | undefined) {
  return STATUS_TONE[statusMeta(domain, status).variant];
}

/**
 * Colore pieno di una variante come valore CSS, per le librerie che non
 * accettano classi (FullCalendar, grafici).
 */
export function statusCssColor(variant: StatusVariant, part: '' | 'soft' | 'foreground' = ''): string {
  return `hsl(var(--status-${variant}${part ? `-${part}` : ''}))`;
}
