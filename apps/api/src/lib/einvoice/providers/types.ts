/**
 * Contratto dei provider SDI (fase 4). Il gestionale prepara l'XML
 * FatturaPA, numera e conserva; il provider lo trasmette allo SDI, riporta
 * gli esiti e consegna le fatture passive.
 *
 *   invoicetronic  API REST (api.invoicetronic.com/v1), webhook firmato
 *   manual         nessun intermediario: l'XML si scarica e si carica a mano
 *                  (portale Fatture e Corrispettivi o altro), gli esiti si
 *                  segnano a mano
 */

/** Esiti SDI come li riporta il provider (nomenclatura SDI). */
export type SdiState =
  | 'Inviato'
  | 'Consegnato'
  | 'NonConsegnato'
  | 'Scartato'
  | 'AccettatoDalDestinatario'
  | 'RifiutatoDalDestinatario'
  | 'ImpossibilitaDiRecapito'
  | 'DecorrenzaTermini'
  | 'AttestazioneTrasmissioneFattura';

export const SDI_STATES: readonly SdiState[] = [
  'Inviato', 'Consegnato', 'NonConsegnato', 'Scartato', 'AccettatoDalDestinatario',
  'RifiutatoDalDestinatario', 'ImpossibilitaDiRecapito', 'DecorrenzaTermini', 'AttestazioneTrasmissioneFattura',
];

export interface SdiError {
  code: string;
  description: string;
  hint?: string | null;
}

export interface SendInput {
  invoiceId: string;
  fileName: string;
  xml: string;
}

export interface SendResult {
  providerRef: string;
  sdiIdentifier?: string | null;
  raw?: unknown;
}

export interface ProviderUpdate {
  /** Id dell'aggiornamento presso il provider (dedup). */
  id: string;
  providerRef: string;
  state: SdiState;
  at: string;
  description?: string | null;
  sdiIdentifier?: string | null;
  messageId?: string | null;
  errors: SdiError[];
}

export interface ReceivedMeta {
  providerRef: string;
  fileName: string | null;
  sdiIdentifier: string | null;
  supplierVat: string | null;
  receivedAt: string | null;
  documents: Array<{ number: string | null; date: string | null }>;
}

export interface ReceivedDocument extends ReceivedMeta {
  /** Contenuto del file: XML in chiaro o busta .p7m (in base64 se encoding = Base64). */
  payload: string;
  encoding: 'Xml' | 'Base64';
}

export class ProviderError extends Error {
  constructor(
    message: string,
    public status: number,
    public errors: SdiError[] = [],
    /** true se l'invio è stato rifiutato prima dello SDI (validazione): si corregge e si riprova. */
    public validation = false,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface EInvoicingProvider {
  readonly name: 'invoicetronic' | 'manual';
  /** true se trasmette davvero allo SDI (false: provider manuale). */
  readonly transmits: boolean;
  send(input: SendInput): Promise<SendResult>;
  /** Aggiornamenti di stato di un invio (tutti, in ordine qualsiasi). */
  updates(providerRef: string): Promise<ProviderUpdate[]>;
  /** Fatture passive arrivate dopo `since` (solo metadati, nessuna operazione a pagamento). */
  listReceived(since: Date | null): Promise<ReceivedMeta[]>;
  /** Contenuto di una fattura passiva. */
  fetchReceived(providerRef: string): Promise<ReceivedDocument>;
  /** Verifica la firma di un webhook (corpo grezzo, intestazioni). */
  verifyWebhook(rawBody: string, headers: Headers | Record<string, string | undefined>, now?: Date): boolean;
}
