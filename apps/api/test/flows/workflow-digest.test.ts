/**
 * Digest di default (migrazione 185) e fallimento del nodo tool_db_query.
 *
 * Prima i nodi "q" di "[default] Daily digest" e "[default] Weekly digest"
 * contavano gli incassi con payments.status/amount, colonne che il registro
 * della 179 non ha: la query falliva, il nodo restituiva { rows: [], error } e
 * il workflow risultava riuscito con un riassunto costruito sul vuoto.
 *
 * Qui:
 *  - il database ha le query di lib/workflow/default-queries.ts;
 *  - eseguite dal nodo, danno gli stessi numeri di collectedSummary() (netto
 *    dei rimborsi, annullati esclusi, per received_on) sul periodo del digest;
 *  - il settimanale non conta i progetti nel cestino;
 *  - una query in errore o rifiutata fa fallire il workflow e scrive last_error.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { onBeforeDatabaseClose, sql, useTestDatabase } from '../helpers/db';
import { useCrmFixtures } from '../helpers/crm';
import { purgeEInvoices } from '../helpers/einvoices';
import { recordPayment, refundPayment, voidPayment } from '../../src/lib/money/ledger';
import { collectedSummary, type Period } from '../../src/lib/money/kpi';
import { NODE_TYPES } from '../../src/lib/workflow/nodes';
import { executeWorkflow } from '../../src/lib/workflow/engine';
import { DAILY_DIGEST_QUERY, WEEKLY_DIGEST_QUERY } from '../../src/lib/workflow/default-queries';

useTestDatabase();
const crm = useCrmFixtures('workflow-digest');
const marker = `wfdigest-${randomUUID().slice(0, 8)}`;

// Registrato dopo le fixture CRM: i task di chiusura girano in ordine inverso,
// quindi incassi, progetti e workflow spariscono prima del cliente.
onBeforeDatabaseClose(async () => {
  const ids = (await sql<Array<{ id: string }>>`SELECT id FROM payments WHERE description LIKE ${marker + '%'}`).map((r) => r.id);
  await purgeEInvoices({ paymentIds: ids });
  await sql`DELETE FROM payments WHERE description LIKE ${marker + '%'}`;
  await sql`DELETE FROM client_projects WHERE name LIKE ${marker + '%'}`;
  await sql`DELETE FROM workflows WHERE name LIKE ${marker + '%'}`;
});

// Il nodo e il registro ragionano per giorni di Roma: le date le dà il database.
async function romeDays(): Promise<{ today: string; daily: Period; weekly: Period; dayOffset: (n: number) => string }> {
  const [r] = await sql<Array<{ today: string }>>`SELECT ((NOW() AT TIME ZONE 'Europe/Rome')::date)::text AS today`;
  const dayOffset = (n: number) => {
    const d = new Date(`${r.today}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  return {
    today: r.today,
    daily: { from: dayOffset(-1), to: dayOffset(-1) },
    weekly: { from: dayOffset(-7), to: dayOffset(-1) },
    dayOffset,
  };
}

async function storedQuery(name: string): Promise<string> {
  const [row] = await sql<Array<{ query: string }>>`
    SELECT n->'data'->>'query' AS query
    FROM workflows w, jsonb_array_elements(w.nodes) n
    WHERE w.name = ${name} AND n->>'id' = 'q' AND n->>'type' = 'tool_db_query'
  `;
  assert.ok(row, `nodo q di ${name} non trovato`);
  return row.query;
}

async function runQueryNode(query: string): Promise<Record<string, unknown>> {
  const out = await NODE_TYPES.tool_db_query.execute({ query, params: [] }, {}) as { rows: Array<Record<string, unknown>> };
  assert.equal(out.rows.length, 1);
  return out.rows[0];
}

const cents = (eur: unknown) => Math.round(Number(eur) * 100);

async function pay(amountCents: number, receivedOn: string, tag: string): Promise<string> {
  const res = await recordPayment({
    amountCents,
    receivedOn,
    method: 'bank_transfer',
    source: 'manual',
    description: `${marker} ${tag}`,
  });
  return res.payment.id;
}

async function workflow(nodes: unknown[], edges: unknown[]): Promise<string> {
  const [row] = await sql<Array<{ id: string }>>`
    INSERT INTO workflows (name, status, trigger_type, nodes, edges)
    VALUES (${`${marker} ${randomUUID().slice(0, 6)}`}, 'paused', 'manual', ${sql.json(nodes as never)}, ${sql.json(edges as never)})
    RETURNING id
  `;
  return row.id;
}

describe('digest di default sul registro incassi', () => {
  test('la 185 ha scritto nel database le query di default-queries.ts', async () => {
    assert.equal(await storedQuery('[default] Daily digest'), DAILY_DIGEST_QUERY);
    assert.equal(await storedQuery('[default] Weekly digest'), WEEKLY_DIGEST_QUERY);
    for (const q of [DAILY_DIGEST_QUERY, WEEKLY_DIGEST_QUERY]) {
      assert.doesNotMatch(q, /\bstatus\s*=\s*'completed'|SUM\(amount\)/);
    }
  });

  test('incassi del digest = collectedSummary sul periodo (netto, annullati esclusi)', async () => {
    const days = await romeDays();
    const dailyQuery = await storedQuery('[default] Daily digest');
    const weeklyQuery = await storedQuery('[default] Weekly digest');

    const before = {
      daily: await collectedSummary(days.daily),
      weekly: await collectedSummary(days.weekly),
    };

    // Ieri: 100,00 € con 25,50 € rimborsati + 12,34 €; 500 € annullato.
    const refunded = await pay(10_000, days.dayOffset(-1), 'ieri rimborsato');
    await refundPayment({ paymentId: refunded }, 2_550, { reason: marker });
    await pay(1_234, days.dayOffset(-1), 'ieri');
    const voided = await pay(50_000, days.dayOffset(-1), 'ieri annullato');
    await voidPayment(voided, marker);
    // Oggi: fuori da entrambi i digest (giornata non chiusa).
    await pay(99_900, days.today, 'oggi');
    // 7 giorni fa: solo nel settimanale. 8 giorni fa: in nessuno.
    await pay(30_000, days.dayOffset(-7), '7 giorni fa');
    await pay(77_700, days.dayOffset(-8), '8 giorni fa');

    const daily = await collectedSummary(days.daily);
    const weekly = await collectedSummary(days.weekly);
    assert.equal(daily.total_cents - before.daily.total_cents, 10_000 - 2_550 + 1_234);
    assert.equal(daily.count - before.daily.count, 2);
    assert.equal(weekly.total_cents - before.weekly.total_cents, 10_000 - 2_550 + 1_234 + 30_000);
    assert.equal(weekly.count - before.weekly.count, 3);

    const d = await runQueryNode(dailyQuery);
    assert.equal(Number(d.payments_yesterday), daily.count);
    assert.equal(cents(d.revenue_yesterday_eur), daily.total_cents);
    assert.equal(String(d.revenue_yesterday_eur), (daily.total_cents / 100).toFixed(2));

    const w = await runQueryNode(weeklyQuery);
    assert.equal(Number(w.payments_7d), weekly.count);
    assert.equal(cents(w.revenue_7d_eur), weekly.total_cents);
  });

  test('il settimanale non conta i progetti nel cestino', async () => {
    const weeklyQuery = await storedQuery('[default] Weekly digest');
    const customer = await crm.customer();
    const base = Number((await runQueryNode(weeklyQuery)).new_projects_7d);

    await sql`INSERT INTO client_projects ${sql({ customer_id: customer.id, name: `${marker} attivo` })}`;
    await sql`INSERT INTO client_projects ${sql({ customer_id: customer.id, name: `${marker} cestino` })}`;
    await sql`UPDATE client_projects SET deleted_at = now() WHERE name = ${`${marker} cestino`}`;

    assert.equal(Number((await runQueryNode(weeklyQuery)).new_projects_7d), base + 1);
  });
});

describe('tool_db_query in errore fa fallire il workflow', () => {
  const chain = (query: string) => ({
    nodes: [
      { id: 'trg', type: 'trigger_manual', position: { x: 0, y: 0 }, data: {} },
      { id: 'q', type: 'tool_db_query', position: { x: 300, y: 0 }, data: { query, params: [] } },
      { id: 'log', type: 'output_log', position: { x: 600, y: 0 }, data: { message: 'dopo la query' } },
    ],
    edges: [
      { id: 'e1', source: 'trg', target: 'q' },
      { id: 'e2', source: 'q', target: 'log' },
    ],
  });

  async function assertFailed(query: string, expected: RegExp) {
    const { nodes, edges } = chain(query);
    const id = await workflow(nodes, edges);
    const res = await executeWorkflow(id, {});
    assert.equal(res.status, 'failed');
    assert.match(String(res.result.error), expected);

    const [wf] = await sql<Array<{ last_error: string | null; last_executed_at: Date | null; execution_count: number }>>`
      SELECT last_error, last_executed_at, execution_count FROM workflows WHERE id = ${id}
    `;
    assert.match(wf.last_error ?? '', expected);
    assert.ok(wf.last_executed_at, 'last_executed_at impostato anche sul fallimento (scheduler)');
    assert.equal(wf.execution_count, 0);

    const [exec] = await sql<Array<{ status: string; error: string }>>`SELECT status, error FROM workflow_executions WHERE id = ${res.executionId}`;
    assert.equal(exec.status, 'failed');
    const steps = await sql<Array<{ node_id: string; status: string }>>`
      SELECT node_id, status FROM workflow_step_logs WHERE execution_id = ${res.executionId} ORDER BY started_at
    `;
    assert.deepEqual(steps.map((s) => [s.node_id, s.status]), [['trg', 'completed'], ['q', 'failed']]);
  }

  test('query che sbaglia colonna (la vecchia query del daily)', async () => {
    await assertFailed(
      "SELECT (SELECT COUNT(*) FROM payments WHERE created_at > NOW() - INTERVAL '24 hours' AND status = 'completed') AS payments_24h",
      /Query DB fallita: .*status/,
    );
  });

  test('query rifiutata dalla validazione', async () => {
    await assertFailed('SELECT password_hash FROM profiles', /tabella non consentita "profiles"/);
  });

  test('query valida: il workflow va avanti e last_error resta vuoto', async () => {
    const { nodes, edges } = chain(DAILY_DIGEST_QUERY);
    const id = await workflow(nodes, edges);
    const res = await executeWorkflow(id, {});
    assert.equal(res.status, 'completed');
    assert.equal(res.result.logged, true);
    const [wf] = await sql<Array<{ last_error: string | null; execution_count: number }>>`
      SELECT last_error, execution_count FROM workflows WHERE id = ${id}
    `;
    assert.equal(wf.last_error, null);
    assert.equal(wf.execution_count, 1);
  });
});
