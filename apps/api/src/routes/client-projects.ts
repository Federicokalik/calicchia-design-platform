import { Hono, type Context } from 'hono';
import { sql } from '../db';
import { pickAllowedFields } from '../lib/http/allowed-fields';
import type { Tx } from '../lib/money/ledger';
import {
  ProjectStatusError,
  allowedTransitions,
  changeProjectStatus,
  isProjectStatus,
  suggestTransition,
  type ProjectStatus,
} from '../lib/projects/status';
import {
  PhaseError,
  applyPhaseProposal,
  applyProposalSchema,
  buildPhaseProposal,
  createPhase,
  deletePhase,
  dismissPhaseProposal,
  listPhases,
  phaseInputSchema,
  phasePatchSchema,
  reorderPhases,
  updatePhase,
} from '../lib/projects/phases';
import { TrashError, listTrash, purgeProject, restoreProject, trashProject } from '../lib/projects/trash';

export const clientProjects = new Hono();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function projectError(c: Context, err: unknown) {
  if (err instanceof ProjectStatusError || err instanceof PhaseError || err instanceof TrashError) {
    return c.json({ error: err.message }, err.status);
  }
  const e = err as { code?: string };
  if (e?.code === '22P02') return c.json({ error: 'Id non valido' }, 400);
  throw err;
}

function zodError(c: Context, err: { issues: Array<{ message: string; path: PropertyKey[] }> }) {
  const issue = err.issues[0];
  const where = issue?.path?.length ? ` (${issue.path.join('.')})` : '';
  return c.json({ error: `${issue?.message ?? 'Dati non validi'}${where}` }, 400);
}

/** Dettaglio "vivo" del progetto: vista + transizioni ammesse + proposta del sistema. */
async function projectState(id: string): Promise<Record<string, unknown> | null> {
  const [row] = await sql`SELECT * FROM client_projects_view WHERE id = ${id}`;
  if (!row) return null;
  const status = String(row.status);
  const [flags] = await sql`
    SELECT EXISTS (SELECT 1 FROM quotes WHERE project_id = ${id}) AS has_quote,
           EXISTS (
             SELECT 1 FROM project_phase_import i
             WHERE i.project_id = ${id} AND i.applied_at IS NULL AND i.dismissed_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM project_phases ph WHERE ph.project_id = ${id})
           ) AS has_phase_proposal
  `;
  return {
    ...(row as Record<string, unknown>),
    has_quote: Boolean(flags?.has_quote),
    has_phase_proposal: Boolean(flags?.has_phase_proposal),
    allowed_transitions: isProjectStatus(status) ? allowedTransitions(status) : [],
    status_suggestion: await suggestTransition(id),
  };
}

/** Progetto fuori dal cestino (404 altrimenti). */
async function liveProject(id: string): Promise<{ id: string; customer_id: string; status: string } | null> {
  if (!UUID_RE.test(id)) return null;
  const [row] = await sql`SELECT id, customer_id, status FROM client_projects WHERE id = ${id} AND deleted_at IS NULL`;
  return (row as { id: string; customer_id: string; status: string }) ?? null;
}

/** Data `YYYY-MM-DD` esistente nel calendario (2026-02-30 no): un valore non valido non filtra. */
function validDay(value: string | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

const PREVIEW_PROVIDERS = ['netlify', 'vercel', 'wordpress', 'custom'] as const;
const PREVIEW_STATUSES = ['draft', 'review', 'approved', 'archived'] as const;
type PreviewProvider = typeof PREVIEW_PROVIDERS[number];
type PreviewStatus = typeof PREVIEW_STATUSES[number];

interface ProjectPreviewRow {
  id: string;
  project_id: string;
  title: string;
  url: string;
  provider: PreviewProvider;
  status: PreviewStatus;
  visible_to_client: boolean;
  sort_order: number;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

function derivePreviewProvider(hostname: string): PreviewProvider {
  const host = hostname.toLowerCase();
  if (host.endsWith('.netlify.app') || host.includes('netlify')) return 'netlify';
  if (host.endsWith('.vercel.app') || host.includes('vercel')) return 'vercel';
  if (host.endsWith('.wordpress.com') || host.includes('wpengine') || host.includes('wordpress')) return 'wordpress';
  return 'custom';
}

function isPrivateIpv4(hostname: string): boolean {
  const match = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((n) => n < 0 || n > 255)) return true;
  const [a, b] = octets;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function normalizePreviewUrl(value: unknown): { url?: string; provider?: PreviewProvider; error?: string } {
  if (typeof value !== 'string' || !value.trim()) return { error: 'URL richiesto' };
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    return { error: 'URL non valido' };
  }

  if (parsed.protocol !== 'https:') return { error: 'Sono ammessi solo URL https' };
  if (parsed.username || parsed.password) return { error: 'URL con credenziali non ammessi' };

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const blockedHosts = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1']);
  if (
    blockedHosts.has(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.lan') ||
    host.endsWith('.internal') ||
    host.endsWith('.test') ||
    host.endsWith('.invalid') ||
    host.endsWith('.example') ||
    isPrivateIpv4(host) ||
    (host.includes(':') && (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')))
  ) {
    return { error: 'URL non pubblico non ammesso' };
  }
  if (!host.includes('.') && !host.includes(':')) return { error: 'Hostname pubblico richiesto' };

  parsed.hash = '';
  return { url: parsed.toString(), provider: derivePreviewProvider(host) };
}

function previewPayload(body: Record<string, unknown>, partial = false) {
  const out: Record<string, unknown> = {};

  if (!partial || body.title !== undefined) {
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 160) : '';
    if (!title) return { error: 'Titolo richiesto' };
    out.title = title;
  }

  let derivedProvider: PreviewProvider | undefined;
  if (!partial || body.url !== undefined) {
    const normalized = normalizePreviewUrl(body.url);
    if (normalized.error) return { error: normalized.error };
    out.url = normalized.url;
    derivedProvider = normalized.provider;
  }

  if (!partial || body.provider !== undefined || derivedProvider) {
    const provider = typeof body.provider === 'string' && PREVIEW_PROVIDERS.includes(body.provider as PreviewProvider)
      ? body.provider as PreviewProvider
      : derivedProvider || 'custom';
    out.provider = provider;
  }

  if (!partial || body.status !== undefined) {
    const status = typeof body.status === 'string' && PREVIEW_STATUSES.includes(body.status as PreviewStatus)
      ? body.status
      : 'draft';
    out.status = status;
  }

  if (!partial || body.visible_to_client !== undefined) {
    out.visible_to_client = body.visible_to_client !== false;
  }
  if (!partial || body.sort_order !== undefined) {
    const n = Number(body.sort_order);
    out.sort_order = Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
  }
  if (!partial || body.notes !== undefined) {
    out.notes = typeof body.notes === 'string' && body.notes.trim()
      ? body.notes.trim().slice(0, 1000)
      : null;
  }

  return { data: out };
}

clientProjects.get('/', async (c) => {
  const status = c.req.query('status');
  const customerId = c.req.query('customer_id');
  const projectType = c.req.query('type');
  const category = c.req.query('category');
  const search = c.req.query('search');
  const limit = Math.min(parseInt(c.req.query('limit') || '50'), 100);
  const offset = parseInt(c.req.query('offset') || '0');

  const statusFilter = status && status !== 'all' ? sql`AND status = ${status}` : sql``;
  const customerFilter = customerId ? sql`AND customer_id = ${customerId}` : sql``;
  const typeFilter = projectType && projectType !== 'all' ? sql`AND project_type = ${projectType}` : sql``;
  const categoryFilter = category && category !== 'all' ? sql`AND project_category = ${category}` : sql``;
  const searchFilter = search
    ? sql`AND (name ILIKE ${'%' + search + '%'} OR customer_name ILIKE ${'%' + search + '%'} OR customer_company ILIKE ${'%' + search + '%'})`
    : sql``;

  // Finestra di sovrapposizione (estremi inclusi) per la vista calendario e il widget agenda:
  // progetti con start_date <= overlap_to e coalesce(target_end_date, start_date) >= overlap_from.
  const overlapFrom = c.req.query('overlap_from');
  const overlapTo = c.req.query('overlap_to');
  const overlapFromFilter = validDay(overlapFrom) ? sql`AND COALESCE(target_end_date, start_date) >= ${overlapFrom}::date` : sql``;
  const overlapToFilter = validDay(overlapTo) ? sql`AND start_date <= ${overlapTo}::date` : sql``;

  const [projects, allProjects] = await Promise.all([
    sql`
      SELECT *, COUNT(*) OVER() AS _total_count
      FROM client_projects_view
      WHERE 1=1 ${statusFilter} ${customerFilter} ${typeFilter} ${categoryFilter} ${searchFilter} ${overlapFromFilter} ${overlapToFilter}
      ORDER BY updated_at DESC
      LIMIT ${limit} OFFSET ${offset}
    `,
    sql`SELECT status, is_overdue FROM client_projects_view`,
  ]);

  const count = projects[0]?._total_count ? parseInt(projects[0]._total_count as string) : 0;
  const cleaned = projects.map((p) => ({ ...p, _total_count: undefined }));

  const by = (status: string) => allProjects.filter((p) => p.status === status).length;
  const stats = {
    total: allProjects.length,
    // Attivi: in corso o in revisione (lo stesso conteggio di KPI e card).
    active: by('active') + by('review'),
    draft: by('draft'),
    review: by('review'),
    on_hold: by('on_hold'),
    completed: by('completed'),
    cancelled: by('cancelled'),
    overdue: allProjects.filter((p) => p.is_overdue).length,
  };

  return c.json({ projects: cleaned, count, stats });
});

clientProjects.get('/:id/profitability', async (c) => {
  const id = c.req.param('id');

  const projectRows = await sql`
    SELECT id, budget_amount, hourly_rate, currency
    FROM client_projects
    WHERE id = ${id} AND deleted_at IS NULL
  `;
  const project = projectRows[0];
  if (!project) return c.json({ error: 'Project not found' }, 404);

  const [settingsRows, timeRows, expenseRows] = await Promise.all([
    sql`
      SELECT (value->>'default_hourly_rate_cents')::int AS cents
      FROM site_settings
      WHERE key = 'freelancer.studio'
    `,
    sql`
      SELECT
        COALESCE(SUM(duration_minutes) FILTER (WHERE is_billable AND end_time IS NOT NULL), 0)::int AS billable_minutes,
        COALESCE(SUM(duration_minutes) FILTER (WHERE NOT is_billable AND end_time IS NOT NULL), 0)::int AS non_billable_minutes,
        COUNT(*) FILTER (WHERE end_time IS NULL)::int AS running_count
      FROM time_entries
      WHERE project_id = ${id}
    `,
    sql`SELECT COALESCE(SUM(amount), 0)::float8 AS total FROM expenses WHERE project_id = ${id}`,
  ]);

  const round2 = (value: number) => Math.round(value * 100) / 100;
  const projectHourlyRate = project.hourly_rate === null ? null : Number(project.hourly_rate);
  const defaultCents =
    settingsRows[0]?.cents === null || settingsRows[0]?.cents === undefined
      ? 5000
      : Number(settingsRows[0].cents);
  const defaultHourlyRate = defaultCents / 100;

  const hourlyRateSource =
    projectHourlyRate !== null
      ? 'project'
      : settingsRows[0]?.cents !== null && settingsRows[0]?.cents !== undefined
        ? 'freelancer_default'
        : 'hardcoded_fallback';
  const rateEur = round2(projectHourlyRate ?? defaultHourlyRate ?? 50);

  const timeMetrics = timeRows[0];
  const billableMinutes = Number(timeMetrics?.billable_minutes ?? 0);
  const nonBillableMinutes = Number(timeMetrics?.non_billable_minutes ?? 0);
  const hoursBillable = round2(billableMinutes / 60);
  const hoursNonBillable = round2(nonBillableMinutes / 60);
  const hoursTotal = round2(hoursBillable + hoursNonBillable);
  const timeCostEur = round2(hoursBillable * rateEur);
  const quotedEur = round2(project.budget_amount === null ? 0 : Number(project.budget_amount));
  // Spese registrate nel tab Spese del progetto
  const expensesEur = round2(Number(expenseRows[0]?.total ?? 0));
  const netEur = round2(quotedEur - timeCostEur - expensesEur);

  return c.json({
    project_id: project.id,
    currency: project.currency,
    hourly_rate_eur: rateEur,
    hourly_rate_source: hourlyRateSource,
    quoted_eur: quotedEur,
    time_cost_eur: timeCostEur,
    expenses_eur: expensesEur,
    net_eur: netEur,
    hours_billable: hoursBillable,
    hours_non_billable: hoursNonBillable,
    hours_total: hoursTotal,
    running_timers: Number(timeMetrics?.running_count ?? 0),
  });
});

// POST /:id/create-invoice (fattura "milestone" nella vecchia tabella invoices)
// è sparita con le milestone: le fatture nascono dagli incassi (F4).
clientProjects.post('/:id/create-invoice', (c) =>
  c.json({ error: 'Rimossa: le fatture nascono dagli incassi (Fatture elettroniche)' }, 410));

clientProjects.get('/:id/previews', async (c) => {
  const id = c.req.param('id');
  const project = await liveProject(id);
  if (!project) return c.json({ error: 'Progetto non trovato' }, 404);

  const previews = await sql<ProjectPreviewRow[]>`
    SELECT *
    FROM project_previews
    WHERE project_id = ${id}
    ORDER BY sort_order ASC, created_at ASC
  `;
  return c.json({ previews });
});

clientProjects.post('/:id/previews', async (c) => {
  const id = c.req.param('id');
  const project = await liveProject(id);
  if (!project) return c.json({ error: 'Progetto non trovato' }, 404);

  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const payload = previewPayload(body);
  if (payload.error) return c.json({ error: payload.error }, 400);

  const [preview] = await sql<ProjectPreviewRow[]>`
    INSERT INTO project_previews ${sql({ ...payload.data, project_id: id })}
    RETURNING *
  `;
  return c.json({ preview }, 201);
});

clientProjects.put('/:id/previews/:previewId', async (c) => {
  const id = c.req.param('id');
  const previewId = c.req.param('previewId');
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const payload = previewPayload(body, true);
  if (payload.error) return c.json({ error: payload.error }, 400);
  if (!payload.data || Object.keys(payload.data).length === 0) {
    return c.json({ error: 'Nessun campo da aggiornare' }, 400);
  }

  const [preview] = await sql<ProjectPreviewRow[]>`
    UPDATE project_previews
    SET ${sql(payload.data)}
    WHERE id = ${previewId} AND project_id = ${id}
    RETURNING *
  `;
  if (!preview) return c.json({ error: 'Anteprima non trovata' }, 404);
  return c.json({ preview });
});

clientProjects.delete('/:id/previews/:previewId', async (c) => {
  const id = c.req.param('id');
  const previewId = c.req.param('previewId');
  const [deleted] = await sql`
    DELETE FROM project_previews
    WHERE id = ${previewId} AND project_id = ${id}
    RETURNING id
  `;
  if (!deleted) return c.json({ error: 'Anteprima non trovata' }, 404);
  return c.json({ success: true });
});

// ─── Cestino ─────────────────────────────────────────────────────────
// Registrato prima di /:id ("trash" non è un id).

clientProjects.get('/trash', async (c) => c.json({ projects: await listTrash() }));

clientProjects.post('/:id/restore', async (c) => {
  try {
    await restoreProject(c.req.param('id'));
  } catch (err) {
    return projectError(c, err);
  }
  return c.json({ project: await projectState(c.req.param('id')) });
});

// Eliminazione definitiva: solo dal cestino. Incassi, crediti, fatture,
// spese e preventivi restano (scollegati dal progetto).
clientProjects.delete('/:id/purge', async (c) => {
  try {
    return c.json({ purged: await purgeProject(c.req.param('id')) });
  } catch (err) {
    return projectError(c, err);
  }
});

// ─── Stato ───────────────────────────────────────────────────────────

clientProjects.post('/:id/status', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({})) as { status?: unknown };
  if (!isProjectStatus(body.status)) return c.json({ error: 'Stato non valido' }, 400);
  const to: ProjectStatus = body.status;
  try {
    const change = await sql.begin((tx) => changeProjectStatus(tx, id, to));
    return c.json({ change, project: await projectState(id) });
  } catch (err) {
    return projectError(c, err);
  }
});

// ─── Fasi ────────────────────────────────────────────────────────────

clientProjects.get('/:id/phases', async (c) => {
  const id = c.req.param('id');
  if (!(await liveProject(id))) return c.json({ error: 'Progetto non trovato' }, 404);
  return c.json({ phases: await listPhases(id) });
});

clientProjects.post('/:id/phases', async (c) => {
  const parsed = phaseInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return zodError(c, parsed.error);
  try {
    const phase = await sql.begin((tx) => createPhase(tx, c.req.param('id'), parsed.data));
    return c.json({ phase, phases: await listPhases(c.req.param('id')) }, 201);
  } catch (err) {
    return projectError(c, err);
  }
});

// Nuovo ordine: tutte e sole le fasi del progetto.
clientProjects.put('/:id/phases/order', async (c) => {
  const body = await c.req.json().catch(() => ({})) as { ids?: unknown };
  if (!Array.isArray(body.ids) || !body.ids.every((v) => typeof v === 'string' && UUID_RE.test(v))) {
    return c.json({ error: 'ids: elenco degli id delle fasi nel nuovo ordine' }, 400);
  }
  try {
    const phases = await sql.begin((tx) => reorderPhases(tx, c.req.param('id'), body.ids as string[]));
    return c.json({ phases });
  } catch (err) {
    return projectError(c, err);
  }
});

// Proposta di fasi per i progetti di prima (passi e prefissi "M1:" dei task).
clientProjects.get('/:id/phases/proposal', async (c) => {
  const id = c.req.param('id');
  if (!(await liveProject(id))) return c.json({ error: 'Progetto non trovato' }, 404);
  return c.json({ proposal: await buildPhaseProposal(id) });
});

clientProjects.post('/:id/phases/proposal/apply', async (c) => {
  const parsed = applyProposalSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return zodError(c, parsed.error);
  try {
    const phases = await sql.begin((tx) => applyPhaseProposal(tx, c.req.param('id'), parsed.data));
    return c.json({ phases });
  } catch (err) {
    return projectError(c, err);
  }
});

clientProjects.post('/:id/phases/proposal/dismiss', async (c) => {
  const id = c.req.param('id');
  if (!(await liveProject(id))) return c.json({ error: 'Progetto non trovato' }, 404);
  await dismissPhaseProposal(id);
  return c.json({ success: true });
});

clientProjects.patch('/:id/phases/:phaseId', async (c) => {
  const parsed = phasePatchSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return zodError(c, parsed.error);
  if (!Object.keys(parsed.data).length) return c.json({ error: 'Nessun campo da aggiornare' }, 400);
  if (!UUID_RE.test(c.req.param('phaseId'))) return c.json({ error: 'Fase non trovata' }, 404);
  try {
    const phases = await sql.begin((tx) => updatePhase(tx, c.req.param('id'), c.req.param('phaseId'), parsed.data));
    return c.json({ phases });
  } catch (err) {
    return projectError(c, err);
  }
});

// I task della fase restano, senza fase.
clientProjects.delete('/:id/phases/:phaseId', async (c) => {
  if (!UUID_RE.test(c.req.param('phaseId'))) return c.json({ error: 'Fase non trovata' }, 404);
  try {
    const phases = await sql.begin((tx) => deletePhase(tx, c.req.param('id'), c.req.param('phaseId')));
    return c.json({ phases });
  } catch (err) {
    return projectError(c, err);
  }
});

// ─── File: una vista unica ───────────────────────────────────────────
// Caricamenti del cliente, consegne (versione corrente), anteprime e report,
// più i file dello stesso cliente non ancora associati a un progetto
// (si associano con PATCH /api/portal-admin/uploads/:id).

clientProjects.get('/:id/files', async (c) => {
  const id = c.req.param('id');
  const project = await liveProject(id);
  if (!project) return c.json({ error: 'Progetto non trovato' }, 404);

  const [uploads, deliverables, previews, reports, unlinked] = await Promise.all([
    sql`
      SELECT id, original_name, content_type, size, status, uploaded_at
      FROM client_uploads
      WHERE project_id = ${id} AND status = 'completed'
      ORDER BY uploaded_at DESC
    `,
    sql`
      SELECT d.id, d.title, d.status, d.quote_id, d.created_at,
             v.id AS version_id, v.version_number, v.file_url, v.file_name, v.file_size, v.mime_type, v.preview_url,
             v.created_at AS version_created_at,
             (SELECT count(*)::int FROM deliverable_versions dv WHERE dv.deliverable_id = d.id) AS versions
      FROM project_deliverables d
      LEFT JOIN LATERAL (
        SELECT * FROM deliverable_versions dv
        WHERE dv.deliverable_id = d.id
        ORDER BY dv.is_current DESC, dv.version_number DESC
        LIMIT 1
      ) v ON true
      WHERE d.project_id = ${id}
      ORDER BY d.created_at DESC
    `,
    sql`
      SELECT id, title, url, provider, status, visible_to_client, created_at
      FROM project_previews WHERE project_id = ${id}
      ORDER BY sort_order ASC, created_at ASC
    `,
    sql`
      SELECT id, title, month, year, pdf_url, published_at
      FROM portal_reports WHERE project_id = ${id}
      ORDER BY year DESC, month DESC
    `,
    sql`
      SELECT id, original_name, content_type, size, status, uploaded_at
      FROM client_uploads
      WHERE customer_id = ${project.customer_id} AND project_id IS NULL AND status = 'completed'
      ORDER BY uploaded_at DESC
      LIMIT 200
    `,
  ]);

  return c.json({ uploads, deliverables, previews, reports, unlinked_uploads: unlinked });
});

// ─── Soldi del progetto ──────────────────────────────────────────────
// Crediti (residuo dal registro), incassi, fatture elettroniche, spese,
// preventivi. La redditività per ore resta su /:id/profitability.

clientProjects.get('/:id/money', async (c) => {
  const id = c.req.param('id');
  const project = await liveProject(id);
  if (!project) return c.json({ error: 'Progetto non trovato' }, 404);

  const [receivables, payments, invoices, expenses, quotes, [project_row]] = await Promise.all([
    sql`
      SELECT r.id, r.description, r.amount_cents, r.due_on::text AS due_on, r.kind, r.quote_id, r.proforma_id,
             b.allocated_cents, b.outstanding_cents, b.status
      FROM receivables r JOIN receivable_balances b ON b.receivable_id = r.id
      WHERE r.project_id = ${id} AND r.cancelled_at IS NULL
      ORDER BY r.due_on NULLS LAST, r.created_at
    `,
    sql`
      SELECT id, amount_cents, refunded_cents, (amount_cents - COALESCE(refunded_cents, 0)) AS net_cents,
             received_on::text AS received_on, method, source, description
      FROM payments
      WHERE project_id = ${id} AND voided_at IS NULL
      ORDER BY received_on DESC, created_at DESC
    `,
    sql`
      SELECT id, document_type, status, number, issue_date::text AS issue_date, total_cents, sdi_state
      FROM e_invoices WHERE project_id = ${id}
      ORDER BY issue_date DESC NULLS FIRST, created_at DESC
    `,
    sql`
      SELECT id, occurred_on::text AS occurred_on, vendor, amount, category, description
      FROM expenses WHERE project_id = ${id}
      ORDER BY occurred_on DESC
    `,
    sql`
      SELECT id, title, status, total, signed_at, created_at
      FROM quotes WHERE project_id = ${id}
      ORDER BY created_at DESC
    `,
    sql`SELECT budget_amount, currency FROM client_projects WHERE id = ${id}`,
  ]);

  const sum = (rows: readonly Record<string, unknown>[], key: string) => rows.reduce((t, r) => t + Number(r[key] ?? 0), 0);
  const open = receivables.filter((r) => ['open', 'partial', 'overdue'].includes(String(r.status)));
  const summary = {
    budget_cents: project_row?.budget_amount != null ? Math.round(Number(project_row.budget_amount) * 100) : null,
    currency: project_row?.currency ?? 'EUR',
    collected_cents: sum(payments, 'net_cents'),
    outstanding_cents: sum(open, 'outstanding_cents'),
    overdue_cents: sum(receivables.filter((r) => r.status === 'overdue'), 'outstanding_cents'),
    invoiced_cents: sum(invoices.filter((i) => i.document_type !== 'TD04' && i.status !== 'draft'), 'total_cents'),
    expenses_cents: Math.round(sum(expenses, 'amount') * 100),
  };

  return c.json({ summary, receivables, payments, invoices, expenses, quotes });
});

clientProjects.get('/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) return c.json({ error: 'Progetto non trovato' }, 404);

  const project = await projectState(id);
  if (!project) return c.json({ error: 'Progetto non trovato' }, 404);

  const [tasks, phases] = await Promise.all([
    sql`
      SELECT t.*,
        p.email AS assignee_email,
        ph.name AS phase_name
      FROM project_tasks t
      LEFT JOIN profiles p ON p.id = t.assigned_to
      LEFT JOIN project_phases ph ON ph.id = t.phase_id
      WHERE t.project_id = ${id}
      ORDER BY ph.position ASC NULLS LAST, t.sort_order ASC, t.created_at ASC
    `,
    listPhases(id),
  ]);

  return c.json({ project, tasks, phases });
});

/**
 * Colonne di client_projects scrivibili dall'admin. Fuori: id, timestamp,
 * deleted_at (cestino), progress_percentage e actual_hours (trigger).
 * Lo stato passa da changeProjectStatus (solo transizioni ammesse).
 */
const PROJECT_WRITABLE_FIELDS = [
  'customer_id', 'name', 'description', 'project_type', 'project_category', 'status', 'priority',
  'start_date', 'target_end_date', 'actual_end_date',
  'budget_amount', 'estimated_hours', 'hourly_rate', 'currency',
  'staging_url', 'production_url', 'repo_url', 'figma_url',
  'visible_to_client', 'client_notes', 'internal_notes', 'tags', 'metadata',
  'collaborator_id', 'referred_by', 'assigned_to', 'subscription_id',
] as const;

/** Stati ammessi alla creazione: un progetto nasce in bozza o già avviato. */
const CREATE_STATUSES: readonly ProjectStatus[] = ['draft', 'active'];

clientProjects.post('/', async (c) => {
  const body = pickAllowedFields(await c.req.json(), PROJECT_WRITABLE_FIELDS, { entity: 'il progetto' });

  if (!body.name || !body.customer_id) {
    return c.json({ error: 'Nome e cliente richiesti' }, 400);
  }
  if (body.status !== undefined && !(isProjectStatus(body.status) && CREATE_STATUSES.includes(body.status))) {
    return c.json({ error: 'Un progetto nasce in bozza o in corso' }, 400);
  }
  const status = (body.status as ProjectStatus | undefined) ?? 'draft';

  const [project] = await sql`
    INSERT INTO client_projects ${sql({
      ...body,
      status,
      status_changed_at: new Date().toISOString(),
      ...(status === 'active' && !body.start_date ? { start_date: new Date().toISOString().slice(0, 10) } : {}),
    })}
    RETURNING id
  `;
  return c.json({ project: await projectState(String(project.id)) }, 201);
});

clientProjects.put('/:id', async (c) => {
  const id = c.req.param('id');
  const { status, ...fields } = pickAllowedFields(await c.req.json(), PROJECT_WRITABLE_FIELDS, { entity: 'il progetto' });
  if (!Object.keys(fields).length && status === undefined) return c.json({ error: 'Nessun campo da aggiornare' }, 400);
  if (status !== undefined && !isProjectStatus(status)) return c.json({ error: 'Stato non valido' }, 400);
  if (!(await liveProject(id))) return c.json({ error: 'Progetto non trovato' }, 404);

  try {
    await sql.begin(async (tx: Tx) => {
      if (Object.keys(fields).length) {
        await tx`
          UPDATE client_projects SET ${sql({ ...fields, updated_at: new Date().toISOString() })}
          WHERE id = ${id} AND deleted_at IS NULL
        `;
      }
      if (status !== undefined) await changeProjectStatus(tx, id, status as ProjectStatus);
    });
  } catch (err) {
    return projectError(c, err);
  }
  return c.json({ project: await projectState(id) });
});

// "Elimina" → cestino (ripristinabile per 30 giorni, poi definitivo).
clientProjects.delete('/:id', async (c) => {
  try {
    const trashed = await trashProject(c.req.param('id'));
    return c.json({ success: true, ...trashed });
  } catch (err) {
    return projectError(c, err);
  }
});
