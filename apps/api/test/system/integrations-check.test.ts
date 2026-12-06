/**
 * Impostazioni → Stato servizi (GET /api/settings/integrations-check): per un
 * servizio non configurato il testo resta per chi usa il gestionale, mentre
 * `missing_env` elenca i nomi (mai i valori) delle variabili d'ambiente
 * mancanti, che l'admin mostra in un dettaglio tecnico comprimibile.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { useTestDatabase } from '../helpers/db';
import { withEnv } from '../helpers/env';
import { api } from '../helpers/http';

useTestDatabase();

describe('integrations-check: variabili mancanti', () => {
  test('richiede l\'admin', async () => {
    assert.equal((await api.get('/api/settings/integrations-check')).status, 401);
  });

  test('servizio non configurato: testo leggibile e solo le variabili che mancano', async () => {
    const res = await withEnv(
      { SMTP_HOST: 'smtp.example.test', SMTP_USER: undefined, SMTP_PASS: undefined, RESEND_API_KEY: undefined, OPENAI_API_KEY: undefined },
      () => api.get('/api/settings/integrations-check', { auth: 'admin' }),
    );
    assert.equal(res.status, 200);
    const { smtp, resend, dalle } = res.json;
    assert.equal(smtp.connected, false);
    assert.match(smtp.action, /^Non configurato sul server/);
    assert.deepEqual(smtp.missing_env, ['SMTP_USER', 'SMTP_PASS']);
    assert.ok(!smtp.action.includes('SMTP_'), 'il nome delle variabili non va nel testo');
    assert.deepEqual(resend.missing_env, ['RESEND_API_KEY']);
    assert.deepEqual(dalle.missing_env, ['OPENAI_API_KEY']);
  });

  test('servizio configurato: nessun dettaglio tecnico e nessun valore esposto', async () => {
    const secret = 're_test_secret_value_123';
    const res = await withEnv(
      { RESEND_API_KEY: secret },
      () => api.get('/api/settings/integrations-check', { auth: 'admin' }),
    );
    assert.equal(res.status, 200);
    assert.equal(res.json.resend.connected, true);
    assert.equal(res.json.resend.missing_env, undefined);
    assert.ok(!JSON.stringify(res.json).includes(secret));
  });
});
