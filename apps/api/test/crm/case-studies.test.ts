/**
 * Portfolio: projects → case_studies (fase 8, migrazione 188) e via quotes_v2.
 *
 *  - /api/case-studies (CRUD, traduzioni, pubblicazione) e l'alias
 *    /api/projects con le stesse risposte;
 *  - /api/public/projects resta identica (forma, chiave `projects`, traduzioni);
 *  - un solo trigger di ricerca: titolo, descrizione, estratto e contenuto;
 *    /api/search/fulltext con table=case_studies e l'alias projects;
 *  - versionamento su case_study_revisions;
 *  - viste compatibili aggiornabili (projects, projects_translations) per
 *    l'immagine precedente e il worker;
 *  - workflow salvati: `projects` → `case_studies` nelle query (non
 *    client_projects né gli URL), con conteggio in audit_logs; allowlist;
 *  - eliminati quotes_v2, le funzioni di ricerca e restore senza chiamanti.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import { onBeforeDatabaseClose, sql, useTestDatabase } from '../helpers/db';
import { api } from '../helpers/http';
import { jsonb } from '../../src/db';
import { validateReadOnlyQuery } from '../../src/lib/workflow/nodes';

useTestDatabase();
const marker = `tst-cs-${randomUUID().slice(0, 8)}`;

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../database/migrations');
const UP = readFileSync(resolve(MIGRATIONS, '188_case_studies.sql'), 'utf8');
const DOWN = readFileSync(resolve(MIGRATIONS, 'down/188_case_studies.down.sql'), 'utf8');

onBeforeDatabaseClose(async () => {
  await sql`DELETE FROM case_studies WHERE slug LIKE ${`${marker}%`}`;
  const wf = await sql<Array<{ id: string }>>`DELETE FROM workflows WHERE name LIKE ${`${marker}%`} RETURNING id`;
  await sql`DELETE FROM audit_logs WHERE table_name = 'workflows' AND record_id = ANY(${wf.map((w) => w.id)})`;
});

async function createCaseStudy(suffix: string, extra: Record<string, unknown> = {}) {
  const res = await api.post('/api/case-studies', {
    auth: 'admin',
    body: { slug: `${marker}-${suffix}`, title: `Lavoro ${suffix}`, description: 'Sito vetrina per una cantina', is_published: true, ...extra },
  });
  assert.equal(res.status, 201, res.text);
  return res.json.project as { id: string; slug: string; revision_count: number };
}

describe('API dei case study', () => {
  test('CRUD su /api/case-studies, alias /api/projects con le stesse risposte', async () => {
    const created = await createCaseStudy('crud');
    const viaNew = await api.get(`/api/case-studies/${created.id}`, { auth: 'admin' });
    const viaAlias = await api.get(`/api/projects/${created.id}`, { auth: 'admin' });
    assert.equal(viaNew.status, 200);
    assert.deepEqual(viaAlias.json, viaNew.json);
    assert.equal('search_vector' in viaNew.json.project, false);

    const list = await api.get('/api/case-studies', { auth: 'admin' });
    assert.ok((list.json.projects as Array<{ id: string }>).some((p) => p.id === created.id));

    const upd = await api.put(`/api/projects/${created.id}`, { auth: 'admin', body: { title: 'Lavoro aggiornato' } });
    assert.equal(upd.status, 200, upd.text);
    const revisions = await sql<Array<{ revision_number: number; is_current: boolean }>>`
      SELECT revision_number, is_current FROM case_study_revisions WHERE case_study_id = ${created.id} ORDER BY revision_number
    `;
    assert.deepEqual(revisions.map((r) => [r.revision_number, r.is_current]), [[1, false], [2, true]], 'versionamento sui nomi nuovi');

    const tr = await api.patch(`/api/case-studies/${created.id}/translations/en`, { auth: 'admin', body: { title: 'Updated work' } });
    assert.equal(tr.status, 200, tr.text);
    const got = await api.get(`/api/projects/${created.id}/translations`, { auth: 'admin' });
    assert.equal(got.json.translations.en.title, 'Updated work');

    const del = await api.delete(`/api/case-studies/${created.id}`, { auth: 'admin' });
    assert.equal(del.status, 200, del.text);
    const [{ n }] = await sql<Array<{ n: number }>>`SELECT count(*)::int AS n FROM case_study_translations WHERE case_study_id = ${created.id}`;
    assert.equal(n, 0, 'traduzioni eliminate a cascata');
  });

  test('/api/public/projects invariata: chiave projects, forma e traduzioni', async () => {
    const cs = await createCaseStudy('public', { tags: ['vino'], year: 2025, client: 'Cantina' });
    await api.patch(`/api/case-studies/${cs.id}/translations/en`, { auth: 'admin', body: { title: 'Winery site' } });
    const list = await api.get('/api/public/projects?limit=50&locale=en');
    assert.equal(list.status, 200);
    assert.deepEqual(Object.keys(list.json).sort(), ['locale', 'projects']);
    const item = (list.json.projects as Array<Record<string, unknown>>).find((p) => p.slug === cs.slug);
    assert.ok(item);
    assert.deepEqual(Object.keys(item!).sort(), ['client', 'cover_alt', 'cover_image', 'description', 'industries', 'slug', 'tags', 'title', 'year']);
    assert.equal(item!.title, 'Winery site');
    const detail = await api.get(`/api/public/projects/${cs.slug}?locale=it`);
    assert.equal(detail.status, 200);
    assert.equal(detail.json.project.title, 'Lavoro public');
    assert.ok('prev' in detail.json && 'next' in detail.json);
  });

  test('ricerca: un solo trigger con contenuto ed estratto; table=case_studies e alias projects', async () => {
    // excerpt e content non passano dall'API (il corpo è `brief`): si scrivono come i dati storici.
    const [cs] = await sql<Array<{ id: string }>>`
      INSERT INTO case_studies (slug, title, excerpt, content)
      VALUES (${`${marker}-search`}, 'Lavoro ricerca', 'Parola zirconio nell''estratto', '<p>Testo con <b>ossidiana</b></p>')
      RETURNING id
    `;
    const triggers = await sql<Array<{ tgname: string }>>`
      SELECT tgname FROM pg_trigger WHERE tgrelid = 'case_studies'::regclass AND NOT tgisinternal ORDER BY tgname
    `;
    assert.deepEqual(triggers.map((t) => t.tgname), [
      'case_studies_search_vector', 'case_study_versioning_trigger', 'soft_delete_audit_case_studies', 'update_case_studies_updated_at',
    ]);
    for (const [table, q] of [['case_studies', 'zirconio'], ['projects', 'ossidiana']] as const) {
      const res = await api.get(`/api/search/fulltext?table=${table}&q=${q}`, { auth: 'admin' });
      assert.equal(res.status, 200, res.text);
      assert.ok((res.json.results as Array<{ id: string }>).some((r) => r.id === cs.id), `${table}: ${q}`);
    }
  });
});

describe('viste compatibili e oggetti eliminati', () => {
  test('projects e projects_translations: lettura e scrittura sulle tabelle nuove', async () => {
    const [row] = await sql<Array<{ id: string; display_order: number }>>`
      INSERT INTO projects (slug, title) VALUES (${`${marker}-vista`}, 'Dalla vista') RETURNING id, display_order
    `;
    assert.equal(row.display_order, 0, 'default della tabella');
    await sql`
      INSERT INTO projects_translations (project_id, locale, field_name, field_value) VALUES (${row.id}, 'en', 'title', 'From the view')
      ON CONFLICT (project_id, locale, field_name) DO UPDATE SET field_value = EXCLUDED.field_value
    `;
    const [t] = await sql<Array<{ field_value: string }>>`SELECT field_value FROM case_study_translations WHERE case_study_id = ${row.id}`;
    assert.equal(t.field_value, 'From the view');
    const [cs] = await sql<Array<{ title: string }>>`SELECT title FROM case_studies WHERE id = ${row.id}`;
    assert.equal(cs.title, 'Dalla vista');
  });

  test('quotes_v2, funzioni di ricerca e restore senza chiamanti non ci sono più', async () => {
    const [r] = await sql<Array<Record<string, string | null>>>`
      SELECT to_regclass('quotes_v2')::text AS quotes_v2,
             to_regclass('project_revision_history')::text AS history,
             to_regprocedure('search_global(text, integer)')::text AS search_global,
             to_regprocedure('search_projects(text, integer, boolean)')::text AS search_projects,
             to_regprocedure('search_suggestions(text, integer)')::text AS search_suggestions,
             to_regprocedure('restore_project_revision(uuid, uuid)')::text AS restore
    `;
    assert.deepEqual(Object.values(r), [null, null, null, null, null, null]);
  });

  test('allowlist dei workflow: case_studies sì, il nome vecchio no', () => {
    assert.equal(validateReadOnlyQuery('SELECT title FROM case_studies WHERE is_published'), null);
    assert.equal(validateReadOnlyQuery('SELECT * FROM case_study_translations'), null);
    assert.match(validateReadOnlyQuery('SELECT * FROM projects') ?? '', /non consentita/);
    assert.match(validateReadOnlyQuery('SELECT * FROM invoice_settings') ?? '', /non consentita/);
  });
});

describe('migrazione 188: workflow salvati', () => {
  test('projects → case_studies nelle query (non client_projects né gli URL), con conteggio; il down torna indietro', async () => {
    const nodes = [
      { id: 'q1', type: 'tool_db_query', data: { label: 'Lavori', query: 'SELECT p.title FROM case_studies p JOIN client_projects cp ON true' } },
      { id: 'q2', type: 'tool_db_query', data: { label: 'Clienti', query: 'SELECT name FROM client_projects' } },
      { id: 'h1', type: 'tool_http_request', data: { url: 'https://example.test/api/projects' } },
    ];
    const [wf] = await sql<Array<{ id: string }>>`
      INSERT INTO workflows (name, nodes, edges) VALUES (${`${marker} wf`}, ${jsonb(nodes)}, '[]'::jsonb) RETURNING id
    `;
    await sql.unsafe(DOWN);
    try {
      const [down] = await sql<Array<{ nodes: typeof nodes }>>`SELECT nodes FROM workflows WHERE id = ${wf.id}`;
      assert.equal(down.nodes[0].data.query, 'SELECT p.title FROM projects p JOIN client_projects cp ON true');
    } finally {
      await sql.unsafe(UP);
    }
    const [up] = await sql<Array<{ nodes: typeof nodes }>>`SELECT nodes FROM workflows WHERE id = ${wf.id}`;
    assert.equal(up.nodes[0].data.query, 'SELECT p.title FROM case_studies p JOIN client_projects cp ON true');
    assert.equal(up.nodes[1].data.query, 'SELECT name FROM client_projects');
    assert.equal(up.nodes[2].data.url, 'https://example.test/api/projects');
    const [audit] = await sql<Array<{ metadata: { queries: number; workflows: number } }>>`
      SELECT metadata FROM audit_logs WHERE metadata->>'migration' = '188_case_studies' ORDER BY created_at DESC LIMIT 1
    `;
    assert.ok(audit.metadata.queries >= 1 && audit.metadata.workflows >= 1);
    await sql`DELETE FROM audit_logs WHERE id IN (
      SELECT id FROM audit_logs WHERE metadata->>'migration' = '188_case_studies' ORDER BY created_at DESC LIMIT 1
    )`;
  });
});
