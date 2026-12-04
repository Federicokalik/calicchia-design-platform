/**
 * Fase 7 — progetti (migrazione 184, lib/projects/*, routes/client-projects).
 *
 *  - stati espliciti: solo i passaggi ammessi, date di inizio e fine reali,
 *    proposte del sistema mai applicate da sole;
 *  - fasi: CRUD, ordine, una fase conclusa attiva la successiva, task con
 *    fase dello stesso progetto;
 *  - proposta di fasi per i progetti di prima (passi e prefissi "M1:"):
 *    anteprima, conferma, prefissi tolti, una volta sola;
 *  - canali dei messaggi: il portale legge solo il canale client, niente
 *    copia nella timeline, l'admin non scrive al cliente da project-comments;
 *  - portale: solo in corso / in revisione / concluso, mai il cestino;
 *  - cestino: sparisce ovunque, si ripristina; eliminazione definitiva solo
 *    dal cestino, cancella lavoro e file su S4, NON tocca incassi, crediti,
 *    fatture, spese, preventivi (restano col progetto azzerato);
 *  - soft delete: il trigger di audit scriveva un'azione rifiutata da
 *    audit_logs e ogni "UPDATE … SET deleted_at" falliva.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import bcrypt from 'bcrypt';
import { onBeforeDatabaseClose, onDatabaseClosing, onDatabaseReady, sql, useTestDatabase } from '../helpers/db';
import { useCrmFixtures } from '../helpers/crm';
import { api, ensureTestAdmin, TEST_ADMIN } from '../helpers/http';
import { startFakeS3, type FakeS3 } from '../helpers/fake-s3';
import { purgeEInvoices } from '../helpers/einvoices';
import { allowedTransitions, canTransition, PROJECT_STATUSES } from '../../src/lib/projects/status';
import { purgeExpiredProjects, TRASH_DAYS } from '../../src/lib/projects/trash';

useTestDatabase();
const crm = useCrmFixtures('crm-projects-f7');

let s3: FakeS3;
onDatabaseReady(async () => {
  s3 = await startFakeS3();
  Object.assign(process.env, {
    S4_ENDPOINT: s3.endpoint,
    S4_ACCESS_KEY_ID: 'test-key',
    S4_SECRET_ACCESS_KEY: 'test-secret',
    S4_REGION: 'eu-central-1',
  });
  await ensureTestAdmin();
});
onDatabaseClosing(async () => {
  await s3?.close();
});

const customerIds: string[] = [];
const einvoiceIds: string[] = [];
onBeforeDatabaseClose(async () => {
  if (einvoiceIds.length) await purgeEInvoices({ invoiceIds: einvoiceIds });
  if (!customerIds.length) return;
  await sql`DELETE FROM payments WHERE customer_id = ANY(${customerIds}::uuid[])`;
  await sql`DELETE FROM receivables WHERE customer_id = ANY(${customerIds}::uuid[])`;
  await sql`DELETE FROM expenses WHERE customer_id = ANY(${customerIds}::uuid[])`;
  await sql`DELETE FROM quotes WHERE customer_id = ANY(${customerIds}::uuid[])`;
  await sql`DELETE FROM notes WHERE title LIKE 'crm-projects-f7%'`;
  await sql`DELETE FROM notifications WHERE metadata->>'project_id' IN (SELECT id::text FROM client_projects WHERE customer_id = ANY(${customerIds}::uuid[]))`;
  await sql`DELETE FROM client_uploads WHERE customer_id = ANY(${customerIds}::uuid[])`;
  await sql`DELETE FROM timeline_events WHERE customer_id = ANY(${customerIds}::uuid[])`;
  await sql`DELETE FROM client_projects WHERE customer_id = ANY(${customerIds}::uuid[])`;
});

async function customer(label = 'Progetti Srl') {
  const c = await crm.customer({ company_name: label });
  customerIds.push(c.id);
  return c;
}

async function project(customerId: string, fields: Record<string, unknown> = {}): Promise<string> {
  const [row] = await sql<Array<{ id: string }>>`
    INSERT INTO client_projects ${sql({ customer_id: customerId, name: crm.name('progetto'), visible_to_client: true, ...fields })}
    RETURNING id
  `;
  return row.id;
}

async function task(projectId: string, fields: Record<string, unknown> = {}): Promise<string> {
  const [row] = await sql<Array<{ id: string }>>`
    INSERT INTO project_tasks ${sql({ project_id: projectId, title: crm.name('task'), status: 'todo', priority: 3, ...fields })}
    RETURNING id
  `;
  return row.id;
}

let codeCounter = 0;
async function portalSession(customerId: string): Promise<string> {
  const code = `f7code${Date.now().toString(36)}${++codeCounter}`;
  await sql`UPDATE customers SET portal_access_code_hash = ${await bcrypt.hash(code, 4)} WHERE id = ${customerId}`;
  const res = await api.post('/api/portal/login-by-code', { body: { access_code: code } });
  assert.equal(res.status, 200, res.text);
  const match = (res.headers.get('set-cookie') ?? '').match(/portal_token=([^;]+)/);
  assert.ok(match, 'cookie del portale');
  return `portal_token=${match[1]}`;
}

describe('stati del progetto', () => {
  test('tabella dei passaggi: ogni stato ha un’uscita, nessun ritorno in bozza da un lavoro avviato', () => {
    for (const s of PROJECT_STATUSES) assert.ok(allowedTransitions(s).length > 0, `${s} senza uscite`);
    assert.ok(canTransition('draft', 'active'));
    assert.ok(canTransition('active', 'review'));
    assert.ok(canTransition('review', 'completed'));
    assert.ok(canTransition('completed', 'active'), 'riapertura');
    assert.ok(!canTransition('active', 'draft'));
    assert.ok(!canTransition('draft', 'completed'));
    assert.ok(!canTransition('completed', 'cancelled'));
    assert.ok(!canTransition('on_hold', 'review'));
  });

  test('POST /:id/status: passaggi ammessi, date reali, 409 sugli altri', async () => {
    const c = await customer();
    const id = await project(c.id);

    const bad = await api.post(`/api/client-projects/${id}/status`, { auth: 'admin', body: { status: 'completed' } });
    assert.equal(bad.status, 409, bad.text);
    assert.match(bad.json.error, /Bozza/);

    const start = await api.post(`/api/client-projects/${id}/status`, { auth: 'admin', body: { status: 'active' } });
    assert.equal(start.status, 200, start.text);
    assert.deepEqual(start.json.change, { from: 'draft', to: 'active' });
    assert.equal(start.json.project.status, 'active');
    assert.ok(start.json.project.start_date, 'data di inizio impostata all’avvio');
    assert.ok(start.json.project.status_changed_at);
    assert.deepEqual([...start.json.project.allowed_transitions].sort(), ['cancelled', 'completed', 'on_hold', 'review']);

    const done = await api.post(`/api/client-projects/${id}/status`, { auth: 'admin', body: { status: 'completed' } });
    assert.equal(done.status, 200, done.text);
    assert.ok(done.json.project.actual_end_date, 'data di fine reale alla conclusione');

    const reopen = await api.post(`/api/client-projects/${id}/status`, { auth: 'admin', body: { status: 'active' } });
    assert.equal(reopen.status, 200, reopen.text);
    assert.equal(reopen.json.project.actual_end_date, null, 'riaperto: niente data di fine');

    const invalid = await api.post(`/api/client-projects/${id}/status`, { auth: 'admin', body: { status: 'in_progress' } });
    assert.equal(invalid.status, 400, 'i vecchi stati non esistono più');
  });

  test('PUT passa dalle stesse regole; POST crea solo in bozza o in corso', async () => {
    const c = await customer();
    const created = await api.post('/api/client-projects', { auth: 'admin', body: { name: crm.name('nuovo'), customer_id: c.id } });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.json.project.status, 'draft');
    const id = created.json.project.id as string;

    const skip = await api.put(`/api/client-projects/${id}`, { auth: 'admin', body: { status: 'review', name: 'Rinominato' } });
    assert.equal(skip.status, 409, skip.text);
    const [row] = await sql`SELECT name, status FROM client_projects WHERE id = ${id}`;
    assert.deepEqual({ ...row }, { name: created.json.project.name, status: 'draft' }, 'nessuna scrittura a metà');

    const ok = await api.put(`/api/client-projects/${id}`, { auth: 'admin', body: { status: 'active', name: 'Rinominato' } });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.project.status, 'active');
    assert.equal(ok.json.project.name, 'Rinominato');

    const direct = await api.post('/api/client-projects', { auth: 'admin', body: { name: crm.name('x'), customer_id: c.id, status: 'completed' } });
    assert.equal(direct.status, 400, direct.text);
  });

  test('il sistema propone il passaggio e non lo applica', async () => {
    const c = await customer();
    const id = await project(c.id);
    await sql`
      INSERT INTO quotes (customer_id, title, items, subtotal, total, status, signed_at, project_id)
      VALUES (${c.id}, ${crm.name('preventivo')}, '[]'::jsonb, 1000, 1000, 'signed', now(), ${id})
    `;
    const draft = await api.get(`/api/client-projects/${id}`, { auth: 'admin' });
    assert.equal(draft.status, 200, draft.text);
    assert.equal(draft.json.project.status, 'draft', 'nessun cambio automatico');
    assert.equal(draft.json.project.status_suggestion?.to, 'active');

    await sql`UPDATE client_projects SET status = 'active' WHERE id = ${id}`;
    const ph = await api.post(`/api/client-projects/${id}/phases`, { auth: 'admin', body: { name: 'Unica', status: 'completed' } });
    assert.equal(ph.status, 201, ph.text);
    const active = await api.get(`/api/client-projects/${id}`, { auth: 'admin' });
    assert.equal(active.json.project.status, 'active');
    assert.equal(active.json.project.status_suggestion?.to, 'review');
  });
});

describe('fasi', () => {
  test('CRUD, ordine, la conclusa attiva la successiva; i task restano se la fase sparisce', async () => {
    const c = await customer();
    const id = await project(c.id, { status: 'active' });

    const a = await api.post(`/api/client-projects/${id}/phases`, { auth: 'admin', body: { name: 'Design', status: 'active', starts_on: '2026-12-01', due_on: '2026-12-15' } });
    const b = await api.post(`/api/client-projects/${id}/phases`, { auth: 'admin', body: { name: 'Sviluppo' } });
    const d = await api.post(`/api/client-projects/${id}/phases`, { auth: 'admin', body: { name: 'Consegna' } });
    assert.equal(a.status, 201, a.text);
    assert.deepEqual(d.json.phases.map((p: { name: string; position: number }) => [p.position, p.name]), [[0, 'Design'], [1, 'Sviluppo'], [2, 'Consegna']]);

    const badDates = await api.post(`/api/client-projects/${id}/phases`, { auth: 'admin', body: { name: 'X', starts_on: '2026-12-10', due_on: '2026-12-01' } });
    assert.equal(badDates.status, 400, badDates.text);
    const unknown = await api.post(`/api/client-projects/${id}/phases`, { auth: 'admin', body: { name: 'X', sort_order: 3 } });
    assert.equal(unknown.status, 400, 'campi sconosciuti rifiutati');

    const t1 = await task(id);
    const assign = await api.put(`/api/project-tasks/${t1}`, { auth: 'admin', body: { phase_id: b.json.phase.id } });
    assert.equal(assign.status, 200, assign.text);

    const done = await api.patch(`/api/client-projects/${id}/phases/${a.json.phase.id}`, { auth: 'admin', body: { status: 'completed' } });
    assert.equal(done.status, 200, done.text);
    const byName = Object.fromEntries(done.json.phases.map((p: { name: string; status: string }) => [p.name, p.status]));
    assert.deepEqual(byName, { Design: 'completed', Sviluppo: 'active', Consegna: 'pending' });
    assert.ok(done.json.phases[0].completed_at);

    const order = await api.put(`/api/client-projects/${id}/phases/order`, {
      auth: 'admin', body: { ids: [d.json.phase.id, a.json.phase.id, b.json.phase.id] },
    });
    assert.equal(order.status, 200, order.text);
    assert.deepEqual(order.json.phases.map((p: { name: string }) => p.name), ['Consegna', 'Design', 'Sviluppo']);
    const partial = await api.put(`/api/client-projects/${id}/phases/order`, { auth: 'admin', body: { ids: [d.json.phase.id] } });
    assert.equal(partial.status, 400, 'l’ordine contiene tutte le fasi');

    const del = await api.delete(`/api/client-projects/${id}/phases/${b.json.phase.id}`, { auth: 'admin' });
    assert.equal(del.status, 200, del.text);
    assert.deepEqual(del.json.phases.map((p: { position: number }) => p.position), [0, 1], 'posizioni contigue');
    const [t] = await sql`SELECT phase_id FROM project_tasks WHERE id = ${t1}`;
    assert.equal(t.phase_id, null, 'il task resta, senza fase');

    const detail = await api.get(`/api/client-projects/${id}`, { auth: 'admin' });
    assert.equal(detail.json.phases.length, 2);
    assert.equal(detail.json.milestones, undefined);
  });

  test('un task non prende la fase di un altro progetto', async () => {
    const c = await customer();
    const p1 = await project(c.id);
    const p2 = await project(c.id);
    const other = await api.post(`/api/client-projects/${p2}/phases`, { auth: 'admin', body: { name: 'Altrove' } });
    const res = await api.post('/api/project-tasks', { auth: 'admin', body: { project_id: p1, title: 'Task', phase_id: other.json.phase.id } });
    assert.equal(res.status, 400, res.text);
    const t = await task(p1);
    const put = await api.put(`/api/project-tasks/${t}`, { auth: 'admin', body: { phase_id: other.json.phase.id } });
    assert.equal(put.status, 400, put.text);
  });

  test('/api/milestones non esiste più (410)', async () => {
    const res = await api.get('/api/milestones', { auth: 'admin' });
    assert.equal(res.status, 410);
  });
});

describe('proposta di fasi (progetti di prima)', () => {
  test('dai prefissi con i nomi dei passi: anteprima, conferma, prefissi tolti, una volta sola', async () => {
    const c = await customer();
    const id = await project(c.id, { status: 'active' });
    await sql`INSERT INTO project_phase_import ${sql({ project_id: id, pipeline_steps: sql.json(['Brief', 'Design']) as unknown as string, current_step: 1 })}`;
    const a1 = await task(id, { title: 'M1: Raccolta contenuti', status: 'done' });
    const a2 = await task(id, { title: 'M1 - Moodboard', status: 'done' });
    const b1 = await task(id, { title: 'M2: Homepage', status: 'in_progress' });
    await task(id, { title: 'Senza prefisso' });

    const detail = await api.get(`/api/client-projects/${id}`, { auth: 'admin' });
    assert.equal(detail.json.project.has_phase_proposal, true);

    const res = await api.get(`/api/client-projects/${id}/phases/proposal`, { auth: 'admin' });
    assert.equal(res.status, 200, res.text);
    const proposal = res.json.proposal;
    assert.equal(proposal.source, 'prefixes');
    assert.equal(proposal.unassigned_tasks, 1);
    assert.deepEqual(proposal.phases.map((p: { name: string; status: string; prefix: string }) => [p.name, p.status, p.prefix]), [
      ['Brief', 'completed', 'M1'], ['Design', 'active', 'M2'],
    ]);
    assert.deepEqual(new Set(proposal.phases[0].task_ids), new Set([a1, a2]));

    // Nessuna scrittura finché l'admin non conferma.
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM project_phases WHERE project_id = ${id}`;
    assert.equal(n, 0);

    const apply = await api.post(`/api/client-projects/${id}/phases/proposal/apply`, {
      auth: 'admin',
      body: { phases: [{ name: 'Brief e contenuti', status: 'completed', task_ids: [a1, a2] }, { name: 'Design', status: 'active', task_ids: [b1] }] },
    });
    assert.equal(apply.status, 200, apply.text);
    assert.deepEqual(apply.json.phases.map((p: { name: string; total_tasks: number }) => [p.name, p.total_tasks]), [['Brief e contenuti', 2], ['Design', 1]]);
    const titles = await sql<Array<{ id: string; title: string }>>`SELECT id, title FROM project_tasks WHERE id IN ${sql([a1, a2, b1])}`;
    assert.deepEqual(Object.fromEntries(titles.map((t) => [t.id, t.title])), { [a1]: 'Raccolta contenuti', [a2]: 'Moodboard', [b1]: 'Homepage' });

    const again = await api.post(`/api/client-projects/${id}/phases/proposal/apply`, { auth: 'admin', body: { phases: [{ name: 'X', status: 'pending' }] } });
    assert.equal(again.status, 409, again.text);
    const after = await api.get(`/api/client-projects/${id}/phases/proposal`, { auth: 'admin' });
    assert.equal(after.json.proposal, null);
  });

  test('passi e prefissi che non combaciano: nomi dai prefissi; un task di un altro progetto è rifiutato; si può ignorare', async () => {
    const c = await customer();
    const id = await project(c.id);
    const other = await project(c.id);
    await sql`INSERT INTO project_phase_import ${sql({ project_id: id, pipeline_steps: sql.json(['Uno']) as unknown as string, current_step: 0 })}`;
    await task(id, { title: 'M0: Kickoff' });
    await task(id, { title: 'M3: Lancio' });
    const foreign = await task(other, { title: 'M1: altro' });

    const res = await api.get(`/api/client-projects/${id}/phases/proposal`, { auth: 'admin' });
    assert.deepEqual(res.json.proposal.phases.map((p: { name: string }) => p.name), ['M0', 'M3']);

    const bad = await api.post(`/api/client-projects/${id}/phases/proposal/apply`, {
      auth: 'admin', body: { phases: [{ name: 'X', status: 'pending', task_ids: [foreign] }] },
    });
    assert.equal(bad.status, 400, bad.text);

    const dismiss = await api.post(`/api/client-projects/${id}/phases/proposal/dismiss`, { auth: 'admin' });
    assert.equal(dismiss.status, 200, dismiss.text);
    const after = await api.get(`/api/client-projects/${id}`, { auth: 'admin' });
    assert.equal(after.json.project.has_phase_proposal, false);
  });

  test('solo passi (nessun prefisso): fasi dai passi, stato da current_step', async () => {
    const c = await customer();
    const id = await project(c.id);
    await sql`INSERT INTO project_phase_import ${sql({ project_id: id, pipeline_steps: sql.json(['Analisi', 'Sviluppo', 'Collaudo']) as unknown as string, current_step: 1 })}`;
    const res = await api.get(`/api/client-projects/${id}/phases/proposal`, { auth: 'admin' });
    assert.equal(res.json.proposal.source, 'pipeline_steps');
    assert.deepEqual(res.json.proposal.phases.map((p: { name: string; status: string }) => [p.name, p.status]), [
      ['Analisi', 'completed'], ['Sviluppo', 'active'], ['Collaudo', 'pending'],
    ]);
  });
});

describe('canali dei messaggi', () => {
  test('il portale legge solo il canale client; niente copia nella timeline', async () => {
    const c = await customer();
    const id = await project(c.id, { status: 'active' });
    const cookie = await portalSession(c.id);

    const internal = await api.post('/api/project-comments', { auth: 'admin', body: { project_id: id, user_id: TEST_ADMIN.id, content: 'Nota interna: margine basso' } });
    assert.equal(internal.status, 201, internal.text);
    assert.equal(internal.json.comment.channel, 'internal');

    const toClient = await api.post('/api/project-comments', { auth: 'admin', body: { project_id: id, user_id: TEST_ADMIN.id, content: 'Ciao', channel: 'client' } });
    assert.equal(toClient.status, 400, 'al cliente si scrive dal portale-admin');

    const admin = await api.post(`/api/portal-admin/projects/${id}/messages`, { auth: 'admin', body: { content: 'Bozza pronta' } });
    assert.equal(admin.status, 201, admin.text);
    assert.equal(admin.json.message.channel, 'client');

    const fromClient = await api.post(`/api/portal/projects/${id}/messages`, { headers: { cookie }, body: { content: 'Grazie!' } });
    assert.equal(fromClient.status, 201, fromClient.text);

    const thread = await api.get(`/api/portal/projects/${id}/messages`, { headers: { cookie } });
    assert.equal(thread.status, 200, thread.text);
    assert.deepEqual(thread.json.messages.map((m: { content: string }) => m.content), ['Bozza pronta', 'Grazie!']);

    const [{ n }] = await sql`SELECT count(*)::int AS n FROM timeline_events WHERE project_id = ${id} AND type = 'message'`;
    assert.equal(n, 0, 'nessun evento "message" duplicato');

    const adminThread = await api.get(`/api/portal-admin/projects/${id}/messages`, { auth: 'admin' });
    assert.equal(adminThread.json.messages.length, 2);
    const notes = await api.get(`/api/project-comments?project_id=${id}&channel=internal`, { auth: 'admin' });
    assert.deepEqual(notes.json.comments.map((m: { content: string }) => m.content), ['Nota interna: margine basso']);

    // Un messaggio già arrivato al cliente non si riscrive né si cancella da project-comments.
    const clientMsgId = admin.json.message.id as string;
    assert.equal((await api.put(`/api/project-comments/${clientMsgId}`, { auth: 'admin', body: { content: 'riscritto' } })).status, 404);
    assert.equal((await api.delete(`/api/project-comments/${clientMsgId}`, { auth: 'admin' })).status, 404);
    const edit = await api.put(`/api/project-comments/${internal.json.comment.id}`, { auth: 'admin', body: { content: 'Nota interna: margine basso (rivisto)' } });
    assert.equal(edit.status, 200, edit.text);

    // La timeline non accetta più eventi "message", né un cliente diverso da quello del progetto.
    const legacyMsg = await api.post('/api/portal-admin/timeline-event', { auth: 'admin', body: { project_id: id, customer_id: c.id, type: 'message', title: 'x' } });
    assert.equal(legacyMsg.status, 400, legacyMsg.text);
    const other = await customer('Altro Srl');
    const wrongCustomer = await api.post('/api/portal-admin/timeline-event', { auth: 'admin', body: { project_id: id, customer_id: other.id, type: 'note', title: 'x' } });
    assert.equal(wrongCustomer.status, 422, wrongCustomer.text);

    const dash = await api.get('/api/portal/dashboard', { headers: { cookie } });
    assert.equal(dash.status, 200, dash.text);
    const messages = dash.json.recent_activity.filter((a: { type: string }) => a.type === 'message');
    assert.equal(messages.length, 2, 'l’attività recente prende i messaggi dai commenti');
    assert.ok(!dash.json.recent_activity.some((a: { description: string }) => a.description?.includes('margine')), 'mai le note interne');
  });
});

describe('portale: quali progetti vede il cliente', () => {
  test('in corso, in revisione, conclusi; mai bozze, pause, annullati, nascosti o nel cestino', async () => {
    const c = await customer();
    const ids: Record<string, string> = {};
    for (const s of ['draft', 'active', 'review', 'completed', 'on_hold', 'cancelled']) ids[s] = await project(c.id, { status: s, name: crm.name(s) });
    ids.hidden = await project(c.id, { status: 'active', visible_to_client: false });
    ids.trashed = await project(c.id, { status: 'active' });
    await sql`UPDATE client_projects SET deleted_at = now() WHERE id = ${ids.trashed}`;
    const cookie = await portalSession(c.id);

    const list = await api.get('/api/portal/projects', { headers: { cookie } });
    assert.equal(list.status, 200, list.text);
    assert.deepEqual(new Set(list.json.projects.map((p: { id: string }) => p.id)), new Set([ids.active, ids.review, ids.completed]));

    for (const hidden of ['draft', 'on_hold', 'cancelled', 'hidden', 'trashed']) {
      const res = await api.get(`/api/portal/projects/${ids[hidden]}`, { headers: { cookie } });
      assert.equal(res.status, 404, `${hidden} non visibile`);
      const msg = await api.get(`/api/portal/projects/${ids[hidden]}/messages`, { headers: { cookie } });
      assert.equal(msg.status, 404, `${hidden}: messaggi non visibili`);
    }

    const dash = await api.get('/api/portal/dashboard', { headers: { cookie } });
    assert.equal(dash.json.stats.active_projects, 2, 'in corso + in revisione');
  });

  test('dettaglio: fasi visibili con avanzamento, niente passi né milestone', async () => {
    const c = await customer();
    const id = await project(c.id, { status: 'active' });
    const a = await api.post(`/api/client-projects/${id}/phases`, { auth: 'admin', body: { name: 'Design', status: 'active' } });
    await api.post(`/api/client-projects/${id}/phases`, { auth: 'admin', body: { name: 'Interna', visible_to_client: false } });
    await task(id, { phase_id: a.json.phase.id, status: 'done', visible_to_client: true });
    await task(id, { phase_id: a.json.phase.id, visible_to_client: true });
    await task(id, { phase_id: a.json.phase.id, visible_to_client: false });
    const cookie = await portalSession(c.id);

    const res = await api.get(`/api/portal/projects/${id}`, { headers: { cookie } });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.json.phases.map((p: { name: string; status: string; total_tasks: number; done_tasks: number }) => [p.name, p.status, p.total_tasks, p.done_tasks]), [
      ['Design', 'active', 2, 1],
    ]);
    assert.equal(res.json.milestones, undefined);
    assert.equal('pipeline_steps' in res.json.project, false);

    const list = await api.get('/api/portal/projects', { headers: { cookie } });
    const row = list.json.projects.find((p: { id: string }) => p.id === id);
    assert.equal(row.current_phase, 'Design');
    assert.equal(row.total_phases, 1, 'solo le fasi visibili');
  });
});

describe('cestino', () => {
  test('Elimina → cestino: sparisce ovunque, si ripristina', async () => {
    const c = await customer();
    const id = await project(c.id, { status: 'active' });
    const trashedTask = await task(id);
    await sql`INSERT INTO timeline_events ${sql({ project_id: id, customer_id: c.id, type: 'note', title: 'evento', actor_type: 'admin' })}`;

    const del = await api.delete(`/api/client-projects/${id}`, { auth: 'admin' });
    assert.equal(del.status, 200, del.text);
    const [{ status }] = await sql`SELECT status FROM client_projects WHERE id = ${id}`;
    assert.equal(status, 'active', 'lo stato non cambia: il cestino è a parte');

    assert.equal((await api.get(`/api/client-projects/${id}`, { auth: 'admin' })).status, 404);
    const list = await api.get(`/api/client-projects?customer_id=${c.id}`, { auth: 'admin' });
    assert.ok(!list.json.projects.some((p: { id: string }) => p.id === id));
    const trash = await api.get('/api/client-projects/trash', { auth: 'admin' });
    const entry = trash.json.projects.find((p: { id: string }) => p.id === id);
    assert.ok(entry, 'nel cestino');
    const days = (Date.parse(entry.purge_on) - Date.parse(entry.deleted_at)) / 86_400_000;
    assert.equal(Math.round(days), TRASH_DAYS);
    assert.equal((await api.delete(`/api/client-projects/${id}`, { auth: 'admin' })).status, 409, 'già nel cestino');
    assert.equal((await api.put(`/api/project-tasks/${trashedTask}`, { auth: 'admin', body: { title: 'x' } })).status, 404, 'task di un progetto nel cestino');
    assert.equal((await api.delete(`/api/project-tasks/${trashedTask}`, { auth: 'admin' })).status, 404);
    assert.equal((await api.get(`/api/portal-admin/timeline/${id}`, { auth: 'admin' })).json.events.length, 0);
    assert.equal((await api.post(`/api/client-projects/${id}/status`, { auth: 'admin', body: { status: 'review' } })).status, 404);

    const [audit] = await sql`
      SELECT action, metadata->>'soft_delete' AS kind FROM audit_logs
      WHERE table_name = 'client_projects' AND record_id = ${id} AND metadata ? 'soft_delete'
      ORDER BY created_at DESC LIMIT 1
    `;
    assert.deepEqual({ ...audit }, { action: 'UPDATE', kind: 'trash' });

    const restore = await api.post(`/api/client-projects/${id}/restore`, { auth: 'admin' });
    assert.equal(restore.status, 200, restore.text);
    assert.equal(restore.json.project.id, id);
    assert.equal((await api.get(`/api/client-projects/${id}`, { auth: 'admin' })).status, 200);
  });

  test('eliminazione definitiva: solo dal cestino; lavoro e file via, soldi e documenti fiscali restano', async () => {
    const c = await customer();
    const id = await project(c.id, { status: 'completed' });
    assert.equal((await api.delete(`/api/client-projects/${id}/purge`, { auth: 'admin' })).status, 409, 'prima il cestino');

    const phase = await api.post(`/api/client-projects/${id}/phases`, { auth: 'admin', body: { name: 'Fase' } });
    const t = await task(id, { phase_id: phase.json.phase.id });
    await sql`INSERT INTO project_comments ${sql({ project_id: id, task_id: t, user_id: TEST_ADMIN.id, content: 'commento task', channel: 'internal' })}`;
    await sql`INSERT INTO project_comments ${sql({ project_id: id, customer_id: c.id, content: 'messaggio', sender_name: 'Cliente', channel: 'client' })}`;
    await sql`INSERT INTO timeline_events ${sql({ project_id: id, customer_id: c.id, type: 'note', title: 'evento', actor_type: 'admin' })}`;
    await sql`INSERT INTO project_previews ${sql({ project_id: id, title: 'Staging', url: 'https://example.com', provider: 'custom' })}`;

    const key = `clients/${c.id}/f7-purge.pdf`;
    s3.objects.set(`client-uploads/${key}`, Buffer.from('%PDF-1.4 test'));
    await sql`INSERT INTO client_uploads ${sql({ customer_id: c.id, project_id: id, bucket: 'client-uploads', key, original_name: 'f7.pdf', content_type: 'application/pdf', size: 13, status: 'completed' })}`;
    const [note] = await sql<Array<{ id: string }>>`INSERT INTO notes ${sql({ title: crm.name('nota'), linked_type: 'project', linked_id: id })} RETURNING id`;

    const [receivable] = await sql<Array<{ id: string }>>`INSERT INTO receivables ${sql({ customer_id: c.id, project_id: id, description: crm.name('saldo'), amount_cents: 50_000 })} RETURNING id`;
    const [payment] = await sql<Array<{ id: string }>>`INSERT INTO payments ${sql({ customer_id: c.id, project_id: id, amount_cents: 50_000, received_on: '2026-11-30', method: 'bank_transfer', source: 'manual' })} RETURNING id`;
    const [expense] = await sql<Array<{ id: string }>>`INSERT INTO expenses ${sql({ customer_id: c.id, project_id: id, occurred_on: '2026-11-20', amount: 30, category: 'software' })} RETURNING id`;
    const [quote] = await sql<Array<{ id: string }>>`
      INSERT INTO quotes (customer_id, title, items, subtotal, total, status, signed_at, project_id)
      VALUES (${c.id}, ${crm.name('preventivo')}, '[]'::jsonb, 500, 500, 'signed', now(), ${id}) RETURNING id
    `;
    const seq = 900_000 + Math.floor(Math.random() * 99_000);
    const [einvoice] = await sql<Array<{ id: string }>>`
      INSERT INTO e_invoices ${sql({
        document_type: 'TD01', status: 'imported', year: 2099, seq, number: `${seq}/2099`, issue_date: '2099-01-10',
        customer_id: c.id, customer_snapshot: sql.json({ name: 'Progetti Srl' }) as unknown as string, project_id: id,
        line_items: sql.json([]) as unknown as string, subtotal_cents: 50_000, stamp_duty_cents: 0, total_cents: 50_000,
      })}
      RETURNING id
    `;
    einvoiceIds.push(einvoice.id);

    const money = await api.get(`/api/client-projects/${id}/money`, { auth: 'admin' });
    assert.equal(money.status, 200, money.text);
    assert.equal(money.json.summary.collected_cents, 50_000);
    assert.equal(money.json.summary.expenses_cents, 3_000);
    assert.equal(money.json.invoices.length, 1);
    const files = await api.get(`/api/client-projects/${id}/files`, { auth: 'admin' });
    assert.equal(files.json.uploads.length, 1);
    assert.equal(files.json.previews.length, 1);

    assert.equal((await api.delete(`/api/client-projects/${id}`, { auth: 'admin' })).status, 200);
    const purge = await api.delete(`/api/client-projects/${id}/purge`, { auth: 'admin' });
    assert.equal(purge.status, 200, purge.text);
    assert.deepEqual({ files_deleted: purge.json.purged.files_deleted, files_failed: purge.json.purged.files_failed }, { files_deleted: 1, files_failed: 0 });

    assert.equal(s3.objects.has(`client-uploads/${key}`), false, 'file cancellato dallo storage');
    const gone = await sql`
      SELECT
        (SELECT count(*)::int FROM client_projects WHERE id = ${id}) AS project,
        (SELECT count(*)::int FROM project_tasks WHERE project_id = ${id}) AS tasks,
        (SELECT count(*)::int FROM project_phases WHERE project_id = ${id}) AS phases,
        (SELECT count(*)::int FROM project_comments WHERE project_id = ${id}) AS comments,
        (SELECT count(*)::int FROM timeline_events WHERE project_id = ${id}) AS events,
        (SELECT count(*)::int FROM project_previews WHERE project_id = ${id}) AS previews,
        (SELECT count(*)::int FROM client_uploads WHERE key = ${key}) AS uploads
    `;
    assert.deepEqual({ ...gone[0] }, { project: 0, tasks: 0, phases: 0, comments: 0, events: 0, previews: 0, uploads: 0 });

    const kept = await sql`
      SELECT
        (SELECT project_id FROM receivables WHERE id = ${receivable.id}) AS receivable,
        (SELECT project_id FROM payments WHERE id = ${payment.id}) AS payment,
        (SELECT project_id FROM expenses WHERE id = ${expense.id}) AS expense,
        (SELECT project_id FROM quotes WHERE id = ${quote.id}) AS quote,
        (SELECT project_id FROM e_invoices WHERE id = ${einvoice.id}) AS einvoice,
        (SELECT count(*)::int FROM receivables WHERE id = ${receivable.id}) AS n_receivable,
        (SELECT count(*)::int FROM payments WHERE id = ${payment.id}) AS n_payment,
        (SELECT count(*)::int FROM e_invoices WHERE id = ${einvoice.id}) AS n_einvoice,
        (SELECT status FROM quotes WHERE id = ${quote.id}) AS quote_status,
        (SELECT linked_id FROM notes WHERE id = ${note.id}) AS note_link
    `;
    assert.deepEqual({ ...kept[0] }, {
      receivable: null, payment: null, expense: null, quote: null, einvoice: null,
      n_receivable: 1, n_payment: 1, n_einvoice: 1, quote_status: 'signed', note_link: null,
    });
  });

  test('job project-trash: definitivi solo quelli nel cestino da oltre 30 giorni', async () => {
    const c = await customer();
    const old = await project(c.id);
    const recent = await project(c.id);
    const live = await project(c.id);
    await sql`UPDATE client_projects SET deleted_at = now() - make_interval(days => ${TRASH_DAYS + 1}) WHERE id = ${old}`;
    await sql`UPDATE client_projects SET deleted_at = now() - interval '2 days' WHERE id = ${recent}`;

    const purged = await purgeExpiredProjects();
    assert.ok(purged.some((p) => p.id === old));
    const left = await sql<Array<{ id: string }>>`SELECT id FROM client_projects WHERE id IN ${sql([old, recent, live])}`;
    assert.deepEqual(new Set(left.map((r) => r.id)), new Set([recent, live]));
  });
});

describe('soft delete (trigger di audit)', () => {
  test('UPDATE … SET deleted_at funziona su clienti e progetti e lascia traccia', async () => {
    const c = await customer();
    await sql`UPDATE customers SET deleted_at = now() WHERE id = ${c.id}`;
    const [row] = await sql`
      SELECT action, changed_fields, metadata->>'soft_delete' AS kind FROM audit_logs
      WHERE table_name = 'customers' AND record_id = ${c.id} AND metadata ? 'soft_delete'
      ORDER BY created_at DESC LIMIT 1
    `;
    assert.deepEqual({ ...row }, { action: 'UPDATE', changed_fields: ['deleted_at'], kind: 'trash' });
    await sql`UPDATE customers SET deleted_at = NULL WHERE id = ${c.id}`;
  });
});
