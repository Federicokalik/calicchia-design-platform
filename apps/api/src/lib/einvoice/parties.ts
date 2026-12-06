/**
 * Dati di cedente (il fornitore, dal profilo aziendale: Impostazioni →
 * Profilo aziendale) e cessionario (il cliente) per la FatturaPA. Condivisi
 * dalla fatturazione elettronica (lib/einvoice) e dall'XML delle fatture di
 * prima (routes/invoices.ts).
 */

import { effectiveFiscal } from '../customers/fiscal';
import { fatturaPAMissing } from '../company-profile';
import { validateSettingValue } from '../settings-schema';
import type { FatturaPAConfig, FatturaPACustomer } from '../sdi/xml';

type AnyRecord = Record<string, unknown>;

function isRecord(value: unknown): value is AnyRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Cedente/prestatore dal profilo aziendale (valore di business.profile, anche
 * con i campi derivati di loadCompanyProfile). Ditta individuale:
 * Anagrafica/Nome + Cognome del titolare; società: Denominazione.
 * RegimeFiscale dal profilo (RF19 forfettario di default). `missing` elenca i
 * campi da completare (`business.profile.owner.first_name`…).
 */
export function buildCedenteConfig(profile: object): {
  config?: FatturaPAConfig;
  missing: string[];
} {
  const parsed = validateSettingValue('business.profile', profile);
  if (!parsed.success) {
    return { missing: parsed.error.issues.map((i) => `business.profile.${i.path.join('.')} (${i.message})`) };
  }
  const p = parsed.data;
  const missing = fatturaPAMissing(p);
  if (missing.length > 0) return { missing };

  return {
    missing: [],
    config: {
      vat_number: p.vat_number,
      fiscal_code: p.fiscal_code,
      ...(p.legal_form === 'company'
        ? { company_name: p.company_name }
        : { first_name: p.owner.first_name, last_name: p.owner.last_name }),
      regime_fiscale: p.tax_regime,
      address: {
        street: p.address.street,
        postal_code: p.address.postal_code,
        city: p.address.city,
        province: p.address.province,
        country: p.address.country,
      },
    },
  };
}

export function buildCessionarioCustomer(customer: AnyRecord): {
  customer?: FatturaPACustomer;
  missing: string[];
} {
  const billing = isRecord(customer.billing_address) ? customer.billing_address : {};
  const name = str(customer.company_name) ?? str(customer.contact_name);
  // Colonne fiscali (169) con fallback sui valori legacy rimasti nel jsonb.
  const fiscalData = effectiveFiscal(customer as Parameters<typeof effectiveFiscal>[0]);
  const vat = str(fiscalData.vat_number);
  const fiscal = str(fiscalData.fiscal_code);
  const street = str(billing.street);
  const postalCode = str(billing.postal_code);
  const city = str(billing.city);
  const province = str(billing.province);
  const country = str(billing.country) ?? 'IT';
  const sdiCode = str(fiscalData.sdi_code);
  const pec = str(fiscalData.pec) ?? str(customer.pec_email);
  const isCompany = Boolean(str(customer.company_name));

  const missing: string[] = [];
  if (!name) missing.push('customer.contact_name (o company_name)');
  if (!vat && !fiscal) missing.push('customer.vat_number (o fiscal_code)');
  if (!street) missing.push('customer.billing_address.street');
  if (!postalCode) missing.push('customer.billing_address.postal_code');
  if (!city) missing.push('customer.billing_address.city');
  if (!province) missing.push('customer.billing_address.province');

  if (missing.length > 0 || !name || !street || !postalCode || !city || !province) {
    return { missing };
  }

  return {
    missing: [],
    customer: {
      name,
      vat_number: vat,
      fiscal_code: fiscal,
      sdi_code: sdiCode,
      pec_email: pec,
      is_company: isCompany,
      address: { street, postal_code: postalCode, city, province, country },
    },
  };
}
