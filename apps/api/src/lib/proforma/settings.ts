/**
 * Impostazioni usate da una proforma (e dal PDF di cortesia delle fatture):
 * - fornitore, logo, colore e IBAN dal profilo aziendale
 *   (lib/company-profile.ts: business.profile + billing.bank_accounts);
 * - diciture (nota_iva, marca_bollo_nota), soglia e importo del bollo da
 *   quote.settings, le stesse dei preventivi;
 * - freelancer.studio.vat_regime per il regime.
 *
 * All'emissione fornitore e diciture vengono congelati nella proforma
 * (metadata.supplier, legal_notes): una modifica successiva delle
 * impostazioni non cambia una proforma già emessa.
 */
import type { DocumentSupplier } from '@calicchia/shared';
import { loadDocumentSupplier } from '../company-profile';
import { loadSetting } from '../settings-store';
import { currentVatRegime, type VatRegime } from '../tax/default-rate';
import type { StampDutyRule } from './totals';

export const NOT_FISCAL_NOTICE = 'Documento non valido ai fini fiscali. La fattura sarà emessa al ricevimento del pagamento.';

/**
 * Fornitore sul documento. Le proforma emesse prima della migrazione 187
 * hanno uno snapshot senza `legal_name` e `representative`.
 */
export type ProformaSupplier = DocumentSupplier;

export interface ProformaSettings {
  regime: VatRegime;
  supplier: ProformaSupplier;
  notaIva: string;
  bolloNota: string;
  stampDuty: StampDutyRule;
  defaultDueDays: number;
}

const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** `supplier`: fornitore già letto dal profilo (stessa lettura dell'XML). */
export async function loadProformaSettings(opts: { supplier?: DocumentSupplier } = {}): Promise<ProformaSettings> {
  const [quote, supplier, regime] = await Promise.all([
    loadSetting('quote.settings'),
    opts.supplier ?? loadDocumentSupplier(),
    currentVatRegime(),
  ]);
  return {
    regime,
    supplier,
    notaIva: s(quote.nota_iva),
    bolloNota: s(quote.marca_bollo_nota),
    stampDuty: {
      threshold_cents: Math.round(Number(quote.soglia_bollo ?? 77.47) * 100),
      amount_cents: Math.round(Number(quote.importo_bollo ?? 2) * 100),
    },
    defaultDueDays: 15,
  };
}

/** Diciture della proforma (snapshot in legal_notes). */
export function buildLegalNotes(settings: ProformaSettings, hasStampDuty: boolean): string {
  return [settings.notaIva, hasStampDuty ? settings.bolloNota : '', NOT_FISCAL_NOTICE].filter(Boolean).join('\n');
}
