import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenizeMessage, type MessageToken } from './linkify';

const links = (text: string) =>
  tokenizeMessage(text).filter((t): t is Exclude<MessageToken, { kind: 'text' }> => t.kind !== 'text').map((t) => [t.kind, t.text, t.href]);

const roundtrip = (text: string) => tokenizeMessage(text).map((t) => t.text).join('');

test('URL con schema, www e domini noti; punteggiatura fuori dal link', () => {
  assert.deepEqual(links('Guarda https://esempio.it/a?b=1. Poi www.sito.com, e anche calicchia.design/lavori!'), [
    ['url', 'https://esempio.it/a?b=1', 'https://esempio.it/a?b=1'],
    ['url', 'www.sito.com', 'https://www.sito.com/'],
    ['url', 'calicchia.design/lavori', 'https://calicchia.design/lavori'],
  ]);
});

test('parentesi: la chiusa della frase resta fuori, quella dell\'URL dentro', () => {
  assert.deepEqual(links('(vedi https://x.it/pagina)'), [['url', 'https://x.it/pagina', 'https://x.it/pagina']]);
  assert.deepEqual(links('https://it.wikipedia.org/wiki/Roma_(città)'), [
    ['url', 'https://it.wikipedia.org/wiki/Roma_(città)', 'https://it.wikipedia.org/wiki/Roma_(citt%C3%A0)'],
  ]);
});

test('email e telefoni', () => {
  assert.deepEqual(links('Scrivi a info@esempio.it o chiama +39 333 123 4567 oppure 3331234567.'), [
    ['email', 'info@esempio.it', 'mailto:info@esempio.it'],
    ['phone', '+39 333 123 4567', 'tel:+393331234567'],
    ['phone', '3331234567', 'tel:+393331234567'],
  ]);
});

test('niente falsi positivi: file, versioni, importi, date, IBAN', () => {
  assert.deepEqual(links('Allego logo.pdf e foto.jpg, versione 1.2.3, totale 1.250,00 € il 12/03/2026'), []);
  assert.deepEqual(links('IBAN IT60 X054 2811 1010 0000 0123 456'), []);
  assert.deepEqual(links('ordine n. 2026000123'), []);
});

test('il testo resta identico (a capo compresi) e non nasce HTML', () => {
  const text = 'Ciao,\n\necco il link: https://esempio.it/x\n<script>alert(1)</script>\nA presto';
  assert.equal(roundtrip(text), text);
  assert.ok(tokenizeMessage(text).every((t) => t.kind === 'text' || /^https?:|^mailto:|^tel:/.test(t.href)));
  assert.deepEqual(tokenizeMessage(''), []);
  assert.deepEqual(tokenizeMessage(null), []);
});

test('javascript: e altri schemi non diventano link', () => {
  assert.deepEqual(links('javascript:alert(1) data:text/html,x'), []);
});
