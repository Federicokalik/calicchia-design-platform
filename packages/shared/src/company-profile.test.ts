import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  companyDisplayName,
  companyLegalName,
  defaultBankAccount,
  documentSupplier,
  formatCompanyAddress,
  formatIban,
  isValidBic,
  isValidIban,
} from './company-profile';

const INDIVIDUAL = {
  legal_form: 'individual' as const,
  owner: { first_name: 'Mario', last_name: 'Rossi' },
  company_name: '',
  trade_name: 'Studio Esempio',
  vat_number: '12345678903',
  fiscal_code: 'RSSMRA80A01H501U',
  address: { street: 'Via Roma 1', postal_code: '03023', city: 'Ceccano', province: 'fr', country: 'IT' },
  email: 'studio@example.test',
  website: 'example.test',
  brand_color: '#112233',
};

test('ditta individuale: denominazione legale = nome e cognome, nome mostrato = commerciale', () => {
  assert.equal(companyLegalName(INDIVIDUAL), 'Mario Rossi');
  assert.equal(companyDisplayName(INDIVIDUAL), 'Studio Esempio');
  assert.equal(companyDisplayName({ ...INDIVIDUAL, trade_name: '' }), 'Mario Rossi');
});

test('società: denominazione sociale, il titolare resta il rappresentante', () => {
  const company = { ...INDIVIDUAL, legal_form: 'company' as const, company_name: 'Esempio S.r.l.' };
  assert.equal(companyLegalName(company), 'Esempio S.r.l.');
  const sup = documentSupplier(company, []);
  assert.equal(sup.legal_name, 'Esempio S.r.l.');
  assert.equal(sup.representative, 'Mario Rossi');
});

test('indirizzo su una riga, provincia in maiuscolo e paese solo se estero', () => {
  assert.equal(formatCompanyAddress(INDIVIDUAL.address), 'Via Roma 1, 03023 Ceccano (FR)');
  assert.equal(formatCompanyAddress({ street: 'Rue 1', city: 'Paris', country: 'fr' }), 'Rue 1, Paris, FR');
  assert.equal(formatCompanyAddress(null), '');
});

test('conto predefinito: is_default, altrimenti il primo con IBAN; IBAN normalizzato', () => {
  const accounts = [
    { id: 'a', iban: '', is_default: false },
    { id: 'b', iban: 'it60 x054 2811 1010 0000 0123 456', bic: 'bpmoit22xxx', bank_name: 'Banca B' },
    { id: 'c', iban: 'IT02L1234512345123456789012', is_default: true, holder_name: 'Mario Rossi' },
  ];
  assert.equal(defaultBankAccount(accounts)?.id, 'c');
  assert.equal(defaultBankAccount(accounts.slice(0, 2))?.iban, 'IT60X0542811101000000123456');
  assert.equal(defaultBankAccount(accounts.slice(0, 2))?.bic, 'BPMOIT22XXX');
  assert.equal(defaultBankAccount([]), null);
  assert.equal(formatIban('IT60X0542811101000000123456'), 'IT60 X054 2811 1010 0000 0123 456');
});

test('documentSupplier: profilo + conto, accetta anche il valore intero di billing.bank_accounts', () => {
  const sup = documentSupplier(INDIVIDUAL, { accounts: [{ iban: 'IT60X0542811101000000123456', bank_name: 'Banca', is_default: true }] });
  assert.deepEqual(sup, {
    name: 'Studio Esempio',
    legal_name: 'Mario Rossi',
    representative: 'Mario Rossi',
    vat_number: '12345678903',
    fiscal_code: 'RSSMRA80A01H501U',
    address: 'Via Roma 1, 03023 Ceccano (FR)',
    email: 'studio@example.test',
    phone: '',
    website: 'example.test',
    logo_url: '',
    color: '#112233',
    iban: 'IT60X0542811101000000123456',
    bic: '',
    bank: 'Banca',
    // Senza intestatario esplicito: la denominazione legale.
    holder: 'Mario Rossi',
  });
  // Input vuoto o mancante: nessuna eccezione, colore di default.
  assert.equal(documentSupplier(undefined, undefined).color, '#f57f44');
});

test('IBAN: struttura e controllo modulo 97; BIC di 8 o 11 caratteri', () => {
  assert.equal(isValidIban('IT60X0542811101000000123456'), true);
  assert.equal(isValidIban('it60 x054 2811 1010 0000 0123 456'), true);
  assert.equal(isValidIban('IT61X0542811101000000123456'), false);
  assert.equal(isValidIban('IT60X054281110100000012345'), false);
  assert.equal(isValidIban('DE89370400440532013000'), true);
  assert.equal(isValidIban(''), false);
  assert.equal(isValidBic('BPMOIT22XXX'), true);
  assert.equal(isValidBic('bpmo it22'), true);
  assert.equal(isValidBic('BPMOIT2'), false);
});
