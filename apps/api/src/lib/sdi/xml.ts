import { fileURLToPath } from 'node:url';
import { logger } from '../logger';

const log = logger.child({ scope: 'sdi-xml' });

export interface FatturaPAInvoice {
  id: string;
  invoice_number: string;
  issue_date: string;
  currency?: string;
  total: number;
  line_items: FatturaPALineItem[];
  notes?: string | null;
  /** TD01 fattura (default), TD04 nota di credito. */
  document_type?: 'TD01' | 'TD04';
  /** Nota di credito: la fattura stornata (DatiFattureCollegate). */
  related_invoice?: { number: string; date: string } | null;
  /** DatiPagamento: modalità (MP05 bonifico, MP08 carta...), scadenza, IBAN. */
  payment?: {
    method: string;
    amount: number;
    due_date?: string | null;
    iban?: string | null;
    bank?: string | null;
    /** TP02 pagamento completo (default), TP01 a rate. */
    terms?: 'TP01' | 'TP02';
  } | null;
  /** ProgressivoInvio esplicito (univoco per ogni file inviato); default dall'id. */
  progressivo?: string;
}

export interface FatturaPALineItem {
  description: string;
  quantity: number;
  unit_price: number;
  amount: number;
  /**
   * 'stamp_duty' = rivalsa dell'imposta di bollo addebitata al cliente:
   * esclusa dalla base IVA (Natura N1, art. 15 DPR 633/72) e dalla soglia
   * del bollo. Default 'service' (Natura N2.2, forfettario).
   */
  kind?: 'service' | 'stamp_duty';
}

export interface FatturaPACustomer {
  name: string;
  fiscal_code?: string;
  vat_number?: string;
  sdi_code?: string;
  pec_email?: string;
  address: {
    street: string;
    postal_code: string;
    city: string;
    province: string;
    country?: string;
  };
  is_company?: boolean;
}

export interface FatturaPAConfig {
  vat_number: string;
  fiscal_code: string;
  company_name?: string;
  first_name?: string;
  last_name?: string;
  address: {
    street: string;
    postal_code: string;
    city: string;
    province: string;
    country?: string;
  };
  regime_fiscale?: string;
  rea?: { ufficio: string; nrea: string };
  forfettario_reference?: string;
  /**
   * Imposta di bollo sulle operazioni senza IVA (DPR 642/72): sopra la
   * soglia (77,47 €, strettamente maggiore) il documento riporta DatiBollo
   * con BolloVirtuale=SI. Default 77,47 / 2,00 (quote.settings).
   */
  stamp_duty?: { threshold: number; amount: number };
}

const DEFAULT_CURRENCY = 'EUR';
const DEFAULT_COUNTRY = 'IT';
const DEFAULT_REGIME_FISCALE = 'RF19';
const DEFAULT_FORFETTARIO_REFERENCE =
  "Operazione in franchigia da IVA ai sensi dell'art.1, commi 54-89, L. 190/2014";
const RIFERIMENTO_NORMATIVO = 'Art.1 commi 54-89 L. 190/2014 - Regime Forfettario';
const RIFERIMENTO_NORMATIVO_BOLLO = 'Escluso art. 15 DPR 633/72 - Rivalsa imposta di bollo';
const DEFAULT_STAMP_DUTY = { threshold: 77.47, amount: 2 };

function isStampDuty(item: FatturaPALineItem): boolean {
  return item.kind === 'stamp_duty';
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function cleanOptional(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}

function sanitizeVatNumber(value: string): string {
  return value.replace(/\s+/g, '');
}

function sanitizePostalCode(value: string): string {
  const digits = value.trim().replace(/\D/g, '');

  if (digits.length > 0) {
    return digits.length < 5 ? digits.padStart(5, '0') : digits;
  }

  return value.trim();
}

function sanitizeProvince(value: string): string {
  return value.trim().toUpperCase().slice(0, 2);
}

function country(value: string | undefined): string {
  return cleanOptional(value)?.toUpperCase() ?? DEFAULT_COUNTRY;
}

function deriveProgressivoInvio(id: string): string {
  const normalized = id.replace(/-/g, '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return normalized.slice(0, 8) || '00001';
}

function formatAmount(value: number): string {
  return value.toFixed(2);
}

function shouldUseDenominazione(customer: FatturaPACustomer): boolean {
  if (customer.is_company === true || cleanOptional(customer.vat_number) !== undefined) {
    return true;
  }

  return /\b(s\.?\s*r\.?\s*l\.?|srl|s\.?\s*p\.?\s*a\.?|spa|s\.?\s*n\.?\s*c\.?|snc|s\.?\s*a\.?\s*s\.?|sas)\b|&\s*c\.?/i.test(
    customer.name,
  );
}

function splitName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);

  if (parts.length === 0) {
    return { firstName: '', lastName: '' };
  }

  if (parts.length === 1) {
    return { firstName: parts[0] ?? '', lastName: parts[0] ?? '' };
  }

  const [firstName, ...lastNameParts] = parts;
  return { firstName: firstName ?? '', lastName: lastNameParts.join(' ') };
}

function tag(name: string, value: string, indent: number): string {
  const spaces = ' '.repeat(indent);
  return `${spaces}<${name}>${escapeXml(value)}</${name}>`;
}

function optionalTag(name: string, value: string | undefined, indent: number): string[] {
  return value === undefined ? [] : [tag(name, value, indent)];
}

function cedenteAnagrafica(config: FatturaPAConfig): string[] {
  const companyName = cleanOptional(config.company_name);

  if (companyName !== undefined) {
    return [tag('Denominazione', companyName, 10)];
  }

  return [
    tag('Nome', cleanOptional(config.first_name) ?? '', 10),
    tag('Cognome', cleanOptional(config.last_name) ?? '', 10),
  ];
}

function cessionarioAnagrafica(customer: FatturaPACustomer): string[] {
  if (shouldUseDenominazione(customer)) {
    return [tag('Denominazione', customer.name.trim(), 10)];
  }

  const { firstName, lastName } = splitName(customer.name);
  return [tag('Nome', firstName, 10), tag('Cognome', lastName, 10)];
}

function lineItemXml(item: FatturaPALineItem, index: number): string[] {
  const amount = item.quantity * item.unit_price;

  return [
    '      <DettaglioLinee>',
    tag('NumeroLinea', String(index + 1), 8),
    tag('Descrizione', item.description, 8),
    tag('Quantita', formatAmount(item.quantity), 8),
    tag('PrezzoUnitario', formatAmount(item.unit_price), 8),
    tag('PrezzoTotale', formatAmount(amount), 8),
    tag('AliquotaIVA', '0.00', 8),
    tag('Natura', isStampDuty(item) ? 'N1' : 'N2.2', 8),
    '      </DettaglioLinee>',
  ];
}

function riepilogoXml(natura: 'N2.2' | 'N1', amount: number, riferimento: string): string[] {
  return [
    '      <DatiRiepilogo>',
    tag('AliquotaIVA', '0.00', 8),
    tag('Natura', natura, 8),
    tag('ImponibileImporto', formatAmount(amount), 8),
    tag('Imposta', '0.00', 8),
    tag('EsigibilitaIVA', 'I', 8),
    tag('RiferimentoNormativo', riferimento, 8),
    '      </DatiRiepilogo>',
  ];
}

/**
 * Genera XML FatturaPA 1.2.2 per regime forfettario (esente IVA, Natura N2.2).
 *
 * Output: stringa XML completa con prolog '<?xml version="1.0" encoding="UTF-8"?>'.
 * Conforme allo schema FatturaElettronicaHeader/FatturaElettronicaBody.
 *
 * Riferimento normativo: L. 190/2014 art.1 commi 54-89 (regime forfettario).
 */
export function generateFatturaPAXml(
  invoice: FatturaPAInvoice,
  customer: FatturaPACustomer,
  config: FatturaPAConfig,
): string {
  const configVatNumber = sanitizeVatNumber(config.vat_number);
  const customerVatNumber = cleanOptional(customer.vat_number);
  const sanitizedCustomerVatNumber =
    customerVatNumber === undefined ? undefined : sanitizeVatNumber(customerVatNumber);
  const destinationCode = cleanOptional(customer.sdi_code) ?? '0000000';
  const pecEmail = cleanOptional(customer.pec_email);
  const progressivo = (invoice.progressivo ?? deriveProgressivoInvio(invoice.id)).replace(/[^A-Za-z0-9]/g, '').slice(0, 10) || '00001';
  const forfettarioReference =
    cleanOptional(config.forfettario_reference) ?? DEFAULT_FORFETTARIO_REFERENCE;
  const notes = cleanOptional(invoice.notes);
  const lineTotal = (items: FatturaPALineItem[]) => round2(items.reduce((total, item) => total + item.quantity * item.unit_price, 0));
  const serviceLines = invoice.line_items.filter((item) => !isStampDuty(item));
  const stampLines = invoice.line_items.filter(isStampDuty);
  const riepilogoAmount = lineTotal(serviceLines);
  const stampRivalsaAmount = lineTotal(stampLines);
  // Bollo virtuale: dovuto quando le operazioni senza IVA superano la soglia
  // (la rivalsa del bollo non conta). Prima l'XML non riportava mai DatiBollo.
  const stampDuty = config.stamp_duty ?? DEFAULT_STAMP_DUTY;
  const bolloDue = riepilogoAmount > stampDuty.threshold;

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<p:FatturaElettronica',
    '  xmlns:p="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2"',
    '  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"',
    '  xsi:schemaLocation="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2 http://www.fatturapa.gov.it/export/fatturazione/sdi/fatturapa/v1.2/Schema_del_file_xml_FatturaPA_versione_1.2.2.xsd"',
    '  versione="FPR12">',
    '',
    '  <FatturaElettronicaHeader>',
    '    <DatiTrasmissione>',
    '      <IdTrasmittente>',
    tag('IdPaese', DEFAULT_COUNTRY, 8),
    tag('IdCodice', configVatNumber, 8),
    '      </IdTrasmittente>',
    tag('ProgressivoInvio', progressivo, 6),
    tag('FormatoTrasmissione', 'FPR12', 6),
    tag('CodiceDestinatario', destinationCode, 6),
    ...(destinationCode === '0000000' ? optionalTag('PECDestinatario', pecEmail, 6) : []),
    '    </DatiTrasmissione>',
    '',
    '    <CedentePrestatore>',
    '      <DatiAnagrafici>',
    '        <IdFiscaleIVA>',
    tag('IdPaese', DEFAULT_COUNTRY, 10),
    tag('IdCodice', configVatNumber, 10),
    '        </IdFiscaleIVA>',
    tag('CodiceFiscale', config.fiscal_code.trim(), 8),
    '        <Anagrafica>',
    ...cedenteAnagrafica(config),
    '        </Anagrafica>',
    tag('RegimeFiscale', cleanOptional(config.regime_fiscale) ?? DEFAULT_REGIME_FISCALE, 8),
    '      </DatiAnagrafici>',
    '      <Sede>',
    tag('Indirizzo', config.address.street, 8),
    tag('CAP', sanitizePostalCode(config.address.postal_code), 8),
    tag('Comune', config.address.city, 8),
    tag('Provincia', sanitizeProvince(config.address.province), 8),
    tag('Nazione', country(config.address.country), 8),
    '      </Sede>',
    ...(config.rea === undefined
      ? []
      : [
          '      <IscrizioneREA>',
          tag('Ufficio', config.rea.ufficio, 8),
          tag('NumeroREA', config.rea.nrea, 8),
          '      </IscrizioneREA>',
        ]),
    '    </CedentePrestatore>',
    '',
    '    <CessionarioCommittente>',
    '      <DatiAnagrafici>',
    ...(sanitizedCustomerVatNumber === undefined
      ? []
      : [
          '        <IdFiscaleIVA>',
          tag('IdPaese', DEFAULT_COUNTRY, 10),
          tag('IdCodice', sanitizedCustomerVatNumber, 10),
          '        </IdFiscaleIVA>',
        ]),
    ...optionalTag('CodiceFiscale', cleanOptional(customer.fiscal_code), 8),
    '        <Anagrafica>',
    ...cessionarioAnagrafica(customer),
    '        </Anagrafica>',
    '      </DatiAnagrafici>',
    '      <Sede>',
    tag('Indirizzo', customer.address.street, 8),
    tag('CAP', sanitizePostalCode(customer.address.postal_code), 8),
    tag('Comune', customer.address.city, 8),
    tag('Provincia', sanitizeProvince(customer.address.province), 8),
    tag('Nazione', country(customer.address.country), 8),
    '      </Sede>',
    '    </CessionarioCommittente>',
    '  </FatturaElettronicaHeader>',
    '',
    '  <FatturaElettronicaBody>',
    '    <DatiGenerali>',
    '      <DatiGeneraliDocumento>',
    tag('TipoDocumento', invoice.document_type ?? 'TD01', 8),
    tag('Divisa', cleanOptional(invoice.currency) ?? DEFAULT_CURRENCY, 8),
    tag('Data', invoice.issue_date, 8),
    tag('Numero', invoice.invoice_number, 8),
    ...(bolloDue
      ? [
          '        <DatiBollo>',
          tag('BolloVirtuale', 'SI', 10),
          tag('ImportoBollo', formatAmount(stampDuty.amount), 10),
          '        </DatiBollo>',
        ]
      : []),
    tag('ImportoTotaleDocumento', formatAmount(invoice.total), 8),
    tag('Causale', forfettarioReference, 8),
    ...optionalTag('Causale', notes, 8),
    '      </DatiGeneraliDocumento>',
    ...(invoice.related_invoice
      ? [
          '      <DatiFattureCollegate>',
          tag('IdDocumento', invoice.related_invoice.number, 8),
          tag('Data', invoice.related_invoice.date, 8),
          '      </DatiFattureCollegate>',
        ]
      : []),
    '    </DatiGenerali>',
    '',
    '    <DatiBeniServizi>',
    ...invoice.line_items.flatMap(lineItemXml),
    '',
    ...riepilogoXml('N2.2', riepilogoAmount, RIFERIMENTO_NORMATIVO),
    ...(stampLines.length ? riepilogoXml('N1', stampRivalsaAmount, RIFERIMENTO_NORMATIVO_BOLLO) : []),
    '    </DatiBeniServizi>',
    ...(invoice.payment
      ? [
          '',
          '    <DatiPagamento>',
          tag('CondizioniPagamento', invoice.payment.terms ?? 'TP02', 6),
          '      <DettaglioPagamento>',
          tag('ModalitaPagamento', invoice.payment.method, 8),
          ...optionalTag('DataScadenzaPagamento', cleanOptional(invoice.payment.due_date ?? undefined), 8),
          tag('ImportoPagamento', formatAmount(invoice.payment.amount), 8),
          ...optionalTag('IstitutoFinanziario', cleanOptional(invoice.payment.bank ?? undefined)?.slice(0, 80), 8),
          ...optionalTag('IBAN', cleanOptional(invoice.payment.iban ?? undefined)?.replace(/\s/g, '').toUpperCase(), 8),
          '      </DettaglioPagamento>',
          '    </DatiPagamento>',
        ]
      : []),
    '  </FatturaElettronicaBody>',
    '</p:FatturaElettronica>',
  ];

  return `${lines.join('\n')}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const xml = generateFatturaPAXml(
    {
      id: '550e8400-e29b-41d4-a716-446655440000',
      invoice_number: 'FT-2026-0042',
      issue_date: '2026-05-13',
      total: 1500,
      line_items: [
        { description: 'Sviluppo sito web', quantity: 1, unit_price: 1500, amount: 1500 },
      ],
    },
    {
      name: 'Anna Bianchi',
      fiscal_code: 'BNCNNA85T41F205M',
      address: { street: 'Via Roma 1', postal_code: '00100', city: 'Roma', province: 'RM' },
      sdi_code: '0000000',
      pec_email: 'anna.bianchi@pec.example.test',
      is_company: false,
    },
    // Fornitore palesemente fittizio (il repo è pubblico): P.IVA di esempio
    // con la cifra di controllo valida, codice fiscale di esempio.
    {
      vat_number: '12345678903',
      fiscal_code: 'RSSMRA80A01H501U',
      first_name: 'Mario',
      last_name: 'Rossi',
      regime_fiscale: 'RF19',
      address: { street: 'Via Esempio 1', postal_code: '00100', city: 'Roma', province: 'RM' },
    },
  );
  log.info(xml);
}
