/**
 * Progetti (fase 7) contro lo stack reale: scheda a sei tab e link vecchi,
 * fasi e task per fase, stati con i soli passaggi ammessi e la proposta del
 * sistema, proposta di fasi per un progetto di prima, note interne separate
 * dalla conversazione col cliente, cestino con ripristino ed eliminazione
 * definitiva.
 *
 * I dati si preparano con l'API admin (stessa sessione del browser, via il
 * proxy di vite preview); ogni nome ha un suffisso casuale.
 */

import { randomBytes } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './support/test';
import { confirmDialog, control, toastWith } from './support/calendar';

const uniq = (label: string): string => `${label} ${randomBytes(3).toString('hex')}`;

async function json<T>(res: { ok(): boolean; status(): number; text(): Promise<string>; json(): Promise<unknown> }, what: string): Promise<T> {
  if (!res.ok()) throw new Error(`${what}: HTTP ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}

async function createCustomer(request: APIRequestContext): Promise<string> {
  const name = uniq('Cliente progetti');
  const body = await json<{ customer?: { id: string }; id?: string }>(
    await request.post('/api/customers', {
      data: { contact_name: name, company_name: name, email: `${name.replace(/\W+/g, '.').toLowerCase()}@example.test`, createOnStripe: false },
    }),
    'cliente',
  );
  return (body.customer?.id ?? body.id)!;
}

/** Progetti creati dallo scenario in corso: a fine scenario si eliminano definitivamente. */
let created: string[] = [];

async function createProject(request: APIRequestContext, status: 'draft' | 'active' = 'active'): Promise<{ id: string; name: string }> {
  const customerId = await createCustomer(request);
  const name = uniq('Progetto e2e');
  // Date lontane: un progetto in corso senza date partirebbe oggi e
  // affollerebbe la riga "tutto il giorno" degli scenari del calendario.
  const { project } = await json<{ project: { id: string; name: string } }>(
    await request.post('/api/client-projects', {
      data: { name, customer_id: customerId, status, project_type: 'website', start_date: '2020-01-06', target_end_date: '2020-02-28' },
    }),
    'progetto',
  );
  created.push(project.id);
  return project;
}

test.afterEach(async ({ request }) => {
  for (const id of created) {
    await request.delete(`/api/client-projects/${id}`); // 409 se già nel cestino, 404 se già eliminato
    await request.delete(`/api/client-projects/${id}/purge`);
  }
  created = [];
});

async function createTask(request: APIRequestContext, projectId: string, title: string, status = 'todo'): Promise<string> {
  const { task } = await json<{ task: { id: string } }>(
    await request.post('/api/project-tasks', { data: { project_id: projectId, title, status } }),
    'task',
  );
  return task.id;
}

const selectedTab = (page: Page) => page.getByRole('tab', { selected: true });

test.describe('scheda progetto', () => {
  test('sei tab e i link vecchi delle notifiche aprono la tab nuova', async ({ page, request }) => {
    const project = await createProject(request);

    await page.goto(`/progetti/${project.id}`);
    await expect(page.getByRole('main').getByRole('heading', { level: 1, name: project.name })).toBeVisible();
    for (const name of ['Lavoro', 'Messaggi', 'File', 'Soldi', 'Note', 'Portale']) {
      await expect(page.getByRole('tab', { name: new RegExp(`^${name}`) })).toBeVisible();
    }
    await expect(selectedTab(page)).toContainText('Lavoro');

    // ?tab=incassi (notifiche di prima) → Soldi, e l'URL diventa quello nuovo.
    await page.goto(`/progetti/${project.id}?tab=incassi`);
    await expect(selectedTab(page)).toContainText('Soldi');
    await expect(page).toHaveURL(/tab=soldi/);

    for (const [legacy, tab] of [['consegne', 'File'], ['notes', 'Note'], ['translations', 'Portale'], ['timeline', 'Portale']] as const) {
      await page.goto(`/progetti/${project.id}?tab=${legacy}`);
      await expect(selectedTab(page)).toContainText(tab);
    }

    // ?tab=milestones → Lavoro (la tab predefinita: niente parametro nell'URL).
    await page.goto(`/progetti/${project.id}?tab=milestones`);
    await expect(selectedTab(page)).toContainText('Lavoro');
    await expect(page).not.toHaveURL(/tab=/);
  });
});

test.describe('fasi', () => {
  test('crea le fasi, conclude la prima (parte la successiva) e assegna un task', async ({ page, request }) => {
    const project = await createProject(request);
    const taskTitle = uniq('Bozza homepage');
    const taskId = await createTask(request, project.id, taskTitle);

    await page.goto(`/progetti/${project.id}`);
    for (const name of ['Design', 'Sviluppo']) {
      await page.getByRole('button', { name: 'Nuova fase' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Nome').fill(name);
      await dialog.getByRole('button', { name: 'Crea fase' }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByTestId('phase-row').filter({ hasText: name })).toBeVisible();
    }

    // Design concluso: Sviluppo (la successiva da iniziare) passa in corso.
    await page.getByRole('combobox', { name: 'Stato della fase Design' }).click();
    await page.getByRole('option', { name: 'Conclusa' }).click();
    await expect(toastWith(page, 'ora è in corso "Sviluppo"')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Stato della fase Sviluppo' })).toContainText('In corso');

    // Il task va nella fase Sviluppo dalla sua scheda.
    await page.getByText(taskTitle).first().click();
    await page.getByLabel('Fase', { exact: true }).selectOption({ label: '2. Sviluppo' });
    await expect(toastWith(page, 'Task aggiornato')).toBeVisible();
    await page.keyboard.press('Escape');

    const { phases } = await json<{ phases: Array<{ id: string; name: string; status: string; total_tasks: number }> }>(
      await request.get(`/api/client-projects/${project.id}/phases`),
      'fasi',
    );
    expect(phases.map((p) => [p.name, p.status])).toEqual([['Design', 'completed'], ['Sviluppo', 'active']]);
    const { tasks } = await json<{ tasks: Array<{ id: string; phase_id: string | null }> }>(
      await request.get(`/api/project-tasks/by-project/${project.id}`),
      'task',
    );
    expect(tasks.find((t) => t.id === taskId)?.phase_id).toBe(phases[1].id);
    expect(phases[1].total_tasks).toBe(1);
  });

  test('proposta di fasi per un progetto di prima: rinomina e applica', async ({ page, request }) => {
    const project = await createProject(request);
    await createTask(request, project.id, 'M1: Alfa', 'done');
    await createTask(request, project.id, 'M1: Beta', 'in_progress');
    await createTask(request, project.id, 'M2: Gamma', 'todo');
    const loose = await createTask(request, project.id, 'Senza prefisso', 'todo');
    await control('/project-import', { project_id: project.id, pipeline_steps: ['Raccolta', 'Sviluppo'], current_step: 1 });

    await page.goto(`/progetti/${project.id}`);
    await page.getByRole('button', { name: 'Organizza in fasi' }).click();
    const dialog = page.getByRole('dialog');
    // Tanti passi quanti prefissi: i nomi vengono dai passi.
    await expect(dialog.getByLabel('Nome della fase 1')).toHaveValue('Raccolta');
    await expect(dialog.getByLabel('Nome della fase 2')).toHaveValue('Sviluppo');
    await expect(dialog).toContainText('1 task senza prefisso resta senza fase');
    await dialog.getByLabel('Nome della fase 1').fill('Raccolta materiali');
    await dialog.getByRole('button', { name: 'Applica 2 fasi' }).click();
    await expect(toastWith(page, 'Fasi create: 2')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Organizza in fasi' })).toBeHidden();

    const { phases } = await json<{ phases: Array<{ id: string; name: string; status: string }> }>(
      await request.get(`/api/client-projects/${project.id}/phases`),
      'fasi',
    );
    expect(phases.map((p) => [p.name, p.status])).toEqual([['Raccolta materiali', 'active'], ['Sviluppo', 'pending']]);
    const { tasks } = await json<{ tasks: Array<{ id: string; title: string; phase_id: string | null }> }>(
      await request.get(`/api/project-tasks/by-project/${project.id}`),
      'task',
    );
    const byTitle = Object.fromEntries(tasks.map((t) => [t.title, t.phase_id]));
    // Prefissi tolti (scelta predefinita) e task nelle fasi giuste.
    expect(byTitle).toMatchObject({ Alfa: phases[0].id, Beta: phases[0].id, Gamma: phases[1].id });
    expect(tasks.find((t) => t.id === loose)?.phase_id).toBeNull();
  });
});

test.describe('stati', () => {
  test('il sistema propone, l’admin conferma; il menu offre solo i passaggi ammessi', async ({ page, request }) => {
    const project = await createProject(request);
    await createTask(request, project.id, uniq('Chiuso'), 'done');

    await page.goto(`/progetti/${project.id}`);
    await expect(page.getByText('Tutti i task sono chiusi: mandare in revisione?')).toBeVisible();
    await page.getByRole('status').filter({ hasText: 'mandare in revisione' }).getByRole('button', { name: 'Manda in revisione' }).click();
    await expect(page.getByRole('button', { name: /^Stato del progetto: In revisione/ })).toBeVisible();

    await page.getByRole('button', { name: /^Stato del progetto: In revisione/ }).click();
    const menu = page.getByRole('menu');
    for (const item of ['Metti in corso', 'Concludi', 'Metti in pausa', 'Annulla il progetto']) {
      await expect(menu.getByRole('menuitem', { name: new RegExp(item) })).toBeVisible();
    }
    await expect(menu.getByRole('menuitem', { name: /Riporta in bozza/ })).toHaveCount(0);
    await menu.getByRole('menuitem', { name: /Metti in pausa/ }).click();
    await expect(page.getByRole('button', { name: /^Stato del progetto: In pausa/ })).toBeVisible();

    const detail = await json<{ project: { status: string; allowed_transitions: string[] } }>(
      await request.get(`/api/client-projects/${project.id}`),
      'progetto',
    );
    expect(detail.project.status).toBe('on_hold');
    expect(detail.project.allowed_transitions.sort()).toEqual(['active', 'cancelled']);
  });
});

test.describe('messaggi', () => {
  test('una nota interna non finisce nella conversazione col cliente', async ({ page, request }) => {
    const project = await createProject(request);
    const text = uniq('Nota interna e2e');

    await page.goto(`/progetti/${project.id}?tab=messaggi`);
    await page.getByRole('tab', { name: 'Note interne' }).click();
    await page.getByLabel('Nuova nota interna').fill(text);
    await page.getByRole('button', { name: 'Salva nota' }).click();
    await expect(page.getByText(text)).toBeVisible();

    const internal = await json<{ comments: Array<{ content: string; channel: string }> }>(
      await request.get(`/api/project-comments?project_id=${project.id}&channel=internal`),
      'note interne',
    );
    expect(internal.comments.map((c) => [c.content, c.channel])).toEqual([[text, 'internal']]);
    const client = await json<{ messages: Array<{ content: string }> }>(
      await request.get(`/api/portal-admin/projects/${project.id}/messages`),
      'messaggi del cliente',
    );
    expect(client.messages.map((m) => m.content)).not.toContain(text);
  });
});

test.describe('cestino', () => {
  test('sposta nel cestino, ripristina, poi elimina definitivamente', async ({ page, request }) => {
    const project = await createProject(request);

    await page.goto(`/progetti/${project.id}`);
    await page.getByRole('button', { name: 'Altre azioni sul progetto' }).click();
    await page.getByRole('menuitem', { name: 'Sposta nel cestino' }).click();
    await expect(page.getByRole('alertdialog')).toContainText('30 giorni');
    await confirmDialog(page);
    await expect(page).toHaveURL(/\/progetti$/);
    await expect(toastWith(page, 'è nel cestino')).toBeVisible();

    await page.goto('/progetti?vista=cestino');
    const row = page.getByRole('row').filter({ hasText: project.name });
    await expect(row).toBeVisible();
    await expect(row).toContainText(/tra \d+ giorni/);
    await row.getByRole('button', { name: 'Ripristina' }).click();
    await expect(toastWith(page, 'ripristinato')).toBeVisible();
    await expect(row).toHaveCount(0);
    expect((await request.get(`/api/client-projects/${project.id}`)).status()).toBe(200);

    await json(await request.delete(`/api/client-projects/${project.id}`), 'cestino');
    await page.reload();
    await row.getByRole('button', { name: 'Elimina definitivamente' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('Sparisce per sempre');
    await expect(dialog).toContainText('Resta, scollegato dal progetto');
    const purge = dialog.getByRole('button', { name: 'Elimina definitivamente' });
    await expect(purge).toBeDisabled();
    await dialog.getByLabel(/scrivi il nome del progetto/).fill(project.name);
    await purge.click();
    await expect(toastWith(page, 'eliminato definitivamente')).toBeVisible();
    await expect(row).toHaveCount(0);
    expect((await request.get(`/api/client-projects/${project.id}`)).status()).toBe(404);
  });
});
