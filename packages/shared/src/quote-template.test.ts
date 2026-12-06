import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderQuoteHtml } from './quote-template';

const QUOTE = {
  title: 'Sito vetrina',
  customer_name: 'Cliente',
  total: 1000,
  created_at: '2026-11-02T10:00:00Z',
  project_template: {
    sections: [
      { type: 'pagamento', data: { modalita: [{ nome: 'Bonifico', rate: [{ percentuale: 100, momento: 'Alla firma' }] }] } },
    ],
  },
};

test('il fornitore viene da settings.supplier: nome, P.IVA, firmatario, IBAN e colore', () => {
  const html = renderQuoteHtml(QUOTE, {
    supplier: {
      name: 'Studio Esempio',
      legal_name: 'Mario Rossi',
      representative: 'Mario Rossi',
      vat_number: '12345678903',
      address: 'Via Roma 1, 03023 Ceccano (FR)',
      email: 'studio@example.test',
      color: '#123456',
      iban: 'IT60X0542811101000000123456',
      bic: 'BPMOIT22XXX',
      holder: 'Mario Rossi',
    },
  });
  assert.match(html, /<span class="wm-text">Studio Esempio<\/span>/);
  assert.match(html, /Mario Rossi · P\.IVA 12345678903/);
  assert.match(html, /IT60 X054 2811 1010 0000 0123 456/);
  assert.match(html, /BPMOIT22XXX/);
  assert.match(html, /--accent: #123456/);
  assert.match(html, /Via Roma 1, 03023 Ceccano \(FR\)/);
});

test('senza fornitore: nessun IBAN, colore e wordmark di default, nessuna eccezione', () => {
  const html = renderQuoteHtml(QUOTE, {});
  assert.doesNotMatch(html, /class="iban"/);
  assert.match(html, /--accent: #F57F44/);
  assert.match(html, /<span class="wm-text">Preventivo<\/span>/);
});

test('un colore non valido nello snapshot non entra nel CSS', () => {
  const html = renderQuoteHtml(QUOTE, { supplier: { name: 'X', color: 'red;}body{display:none' } });
  assert.match(html, /--accent: #F57F44/);
});
