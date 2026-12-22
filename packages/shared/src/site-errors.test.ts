import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHUNK_RELOAD_WINDOW_MS,
  claimChunkReload,
  isChunkLoadError,
  isTranslatedPage,
  isTranslationNoise,
  withPublicOrigin,
} from './site-errors';

const PUB = 'https://calicchia.design';
const redirect = (location: string) => new Response(null, { status: 307, headers: { location } });

test('withPublicOrigin: toglie la porta interna dai redirect dello stesso host', () => {
  assert.equal(withPublicOrigin(redirect('https://calicchia.design:3000/'), PUB).headers.get('location'), 'https://calicchia.design/');
  assert.equal(
    withPublicOrigin(redirect('http://calicchia.design:3000/contatti?x=1#a'), PUB).headers.get('location'),
    'https://calicchia.design/contatti?x=1#a',
  );
  assert.equal(withPublicOrigin(redirect('http://0.0.0.0:3000/en'), PUB).headers.get('location'), 'https://calicchia.design/en');
});

test('withPublicOrigin: lascia intatti host esterni, URL già pubblici e dev senza URL', () => {
  assert.equal(withPublicOrigin(redirect('https://www.paypal.com/checkout'), PUB).headers.get('location'), 'https://www.paypal.com/checkout');
  assert.equal(withPublicOrigin(redirect('https://calicchia.design/blog'), PUB).headers.get('location'), 'https://calicchia.design/blog');
  assert.equal(withPublicOrigin(redirect('/relativo'), PUB).headers.get('location'), '/relativo');
  assert.equal(withPublicOrigin(redirect('http://localhost:3001/x'), undefined).headers.get('location'), 'http://localhost:3001/x');
  assert.equal(withPublicOrigin(new Response('ok'), PUB).headers.get('location'), null);
});

test('isChunkLoadError riconosce le varianti dei bundler', () => {
  const e = new Error('Failed to load chunk /_next/static/chunks/00h1obg3pllyz.js from module 629542');
  e.name = 'ChunkLoadError';
  assert.ok(isChunkLoadError(e));
  assert.ok(isChunkLoadError(new Error('Loading chunk 123 failed.')));
  assert.ok(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://x/a.js')));
  assert.ok(!isChunkLoadError(new Error('Cannot read properties of undefined')));
  assert.ok(!isChunkLoadError(null));
  assert.ok(!isChunkLoadError('Failed to load chunk'));
});

function memoryStore(): Map<string, string> & { getItem(k: string): string | null; setItem(k: string, v: string): void } {
  const m = new Map<string, string>() as Map<string, string> & { getItem(k: string): string | null; setItem(k: string, v: string): void };
  m.getItem = (k) => m.get(k) ?? null;
  m.setItem = (k, v) => { m.set(k, v); };
  return m;
}

test('claimChunkReload: una ricarica per percorso nella finestra, poi si segnala', () => {
  const store = memoryStore();
  assert.equal(claimChunkReload(store, '/servizi', 1_000), true);
  assert.equal(claimChunkReload(store, '/servizi', 1_000 + 5_000), false, 'si ripete subito dopo la ricarica');
  assert.equal(claimChunkReload(store, '/contatti', 1_000 + 5_000), true, 'altro percorso');
  assert.equal(claimChunkReload(store, '/servizi', 1_000 + CHUNK_RELOAD_WINDOW_MS + 1), true, 'finestra scaduta');
});

test('claimChunkReload: senza store scrivibile non ricarica (niente cicli)', () => {
  assert.equal(claimChunkReload(null, '/', 1), false);
  const broken = { getItem: () => null, setItem: () => { throw new Error('QuotaExceeded'); } };
  assert.equal(claimChunkReload(broken, '/', 1), false);
  const ignoring = { getItem: () => null, setItem: () => {} };
  assert.equal(claimChunkReload(ignoring, '/', 1), false);
});

const root = (className: string, lang: string | null) => ({ className, getAttribute: (n: string) => (n === 'lang' ? lang : null) });

test('isTranslatedPage: classe di Google Translate o lingua cambiata', () => {
  assert.ok(isTranslatedPage(root('translated-ltr', 'it'), 'it'));
  assert.ok(isTranslatedPage(root('dark translated-rtl', 'ar'), 'it'));
  assert.ok(isTranslatedPage(root('', 'en'), 'it'));
  assert.ok(!isTranslatedPage(root('', 'it-IT'), 'it'));
  assert.ok(!isTranslatedPage(root('', null), 'it'));
  assert.ok(!isTranslatedPage(null, 'it'));
});

test('isTranslationNoise: idratazione e DOM spostato', () => {
  assert.ok(isTranslationNoise('Minified React error #418; visit https://react.dev/errors/418?args[]=text'));
  assert.ok(isTranslationNoise("Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node."));
  assert.ok(isTranslationNoise("Failed to execute 'insertBefore' on 'Node': x"));
  assert.ok(!isTranslationNoise('Minified React error #310'));
  assert.ok(!isTranslationNoise(undefined));
});
