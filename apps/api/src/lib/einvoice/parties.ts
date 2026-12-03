/**
 * Dati di cedente (il fornitore, da Impostazioni → Profilo) e cessionario
 * (il cliente) per la FatturaPA. Condivisi dalla fatturazione elettronica
 * (lib/einvoice) e dall'XML delle fatture di prima (routes/invoices.ts).
 */

import { effectiveFiscal } from '../customers/fiscal';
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

export function buildCedenteConfig(profile: AnyRecord): {
  config?: FatturaPAConfig;
  missing: string[];
} {
  const nested = isRecord(profile.address) ? profile.address : {};
  const vat = str(profile.vat_number);
  const fiscal = str(profile.fiscal_code) ?? str(profile.tax_code);
  const street = str(profile.address_street) ?? str(nested.street);
  const postalCode = str(profile.address_zip) ?? str(nested.postal_code);
  const city = str(profile.address_city) ?? str(nested.city);
  const province = str(profile.address_province) ?? str(nested.province);
  const country = str(profile.address_country) ?? str(nested.country) ?? 'IT';
  const companyName = str(profile.company_name) ?? str(profile.legal_name);

  const missing: string[] = [];
  if (!vat) missing.push('business.profile.vat_number');
  if (!fiscal) missing.push('business.profile.fiscal_code (o tax_code)');
  if (!street) missing.push('business.profile.address_street');
  if (!postalCode) missing.push('business.profile.address_zip');
  if (!city) missing.push('business.profile.address_city');
  if (!province) missing.push('business.profile.address_province');
  if (!companyName) missing.push('business.profile.company_name (o legal_name)');

  if (missing.length > 0 || !vat || !fiscal || !street || !postalCode || !city || !province) {
    return { missing };
  }

  return {
    missing: [],
    config: {
      vat_number: vat,
      fiscal_code: fiscal,
      company_name: companyName,
      address: { street, postal_code: postalCode, city, province, country },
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
