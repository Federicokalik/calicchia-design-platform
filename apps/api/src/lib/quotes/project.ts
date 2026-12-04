import { sql } from '../../db';
import type { Tx } from '../money/ledger';
import { logger } from '../logger';
import { quoteDisplayTitle } from './format';

const log = logger.child({ scope: 'quote-project' });

const PROJECT_TYPES = new Set(['website', 'landing_page', 'ecommerce', 'maintenance', 'website_template', 'consulting', 'other']);

export interface QuoteProject {
  id: string;
  name: string;
  created: boolean;
}

export interface EnsureProjectOptions {
  /** Conversione manuale dall'admin: ignora auto_create_project. */
  force?: boolean;
  name?: string | null;
  projectType?: string | null;
}

function parseTemplate(v: unknown): Record<string, unknown> {
  try {
    const parsed = typeof v === 'string' ? JSON.parse(v) : v;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Fasi della sezione "tempistiche" del preventivo (label in ordine). */
function phasesFromTemplate(template: Record<string, unknown>): string[] {
  let sections: unknown = template.sections;
  if (typeof sections === 'string') {
    try { sections = JSON.parse(sections); } catch { sections = []; }
  }
  if (!Array.isArray(sections)) return [];
  const tempistiche = sections.find((s) => s && typeof s === 'object' && (s as { type?: unknown }).type === 'tempistiche') as
    | { data?: { fasi?: unknown } } | undefined;
  const fasi = Array.isArray(tempistiche?.data?.fasi) ? (tempistiche!.data!.fasi as Array<Record<string, unknown>>) : [];
  return fasi.map((f) => String(f?.label ?? '').trim()).filter(Boolean).slice(0, 20);
}

/**
 * Il progetto del preventivo: lo crea una volta sola (riga del preventivo
 * bloccata, project_id già valorizzato → restituisce quello) e da qualunque
 * strada arrivi — firma, conversione manuale, materiali completi, tool MCP.
 *
 * Stato 'approved' (contratto firmato, lavori non iniziati), budget = totale
 * del preventivo, fasi dalle tempistiche del preventivo (project_milestones,
 * che F7 trasforma in fasi). Le rate del preventivo già create senza
 * progetto vengono agganciate.
 *
 * null: preventivo senza cliente, o auto_create_project spento (senza force).
 */
export async function ensureProjectForQuote(tx: Tx, quoteId: string, opts: EnsureProjectOptions = {}): Promise<QuoteProject | null> {
  const [quote] = await tx`
    SELECT q.id, q.title, q.description, q.total, q.currency, q.customer_id, q.project_id,
           q.auto_create_project, q.project_template, cp.name AS project_name
    FROM quotes q LEFT JOIN client_projects cp ON cp.id = q.project_id
    WHERE q.id = ${quoteId}
    FOR UPDATE OF q
  `;
  if (!quote) return null;
  if (quote.project_id) return { id: String(quote.project_id), name: String(quote.project_name ?? ''), created: false };
  if (!quote.customer_id) return null;
  if (!opts.force && !quote.auto_create_project) return null;

  const template = parseTemplate(quote.project_template);
  const name = String(opts.name ?? '').trim()
    || String(template.name ?? '').trim()
    || quoteDisplayTitle(quote.title)
    || 'Progetto';
  const requestedType = String(opts.projectType ?? template.type ?? 'website');
  const projectType = PROJECT_TYPES.has(requestedType) ? requestedType : 'website';

  const [project] = await tx`
    INSERT INTO client_projects (customer_id, name, description, project_type, status, priority, budget_amount, currency)
    VALUES (
      ${quote.customer_id}, ${name}, ${quote.description ?? null}, ${projectType}, 'approved', 5,
      ${quote.total ?? null}, ${quote.currency || 'EUR'}
    )
    RETURNING id, name
  `;

  const phases = phasesFromTemplate(template);
  for (const [i, phase] of phases.entries()) {
    await tx`
      INSERT INTO project_milestones (project_id, name, status, sort_order, visible_to_client)
      VALUES (${project.id}, ${phase}, 'pending', ${i}, true)
    `;
  }

  await tx`UPDATE quotes SET project_id = ${project.id}, updated_at = now() WHERE id = ${quoteId}`;
  await tx`UPDATE payment_schedules SET project_id = ${project.id}, updated_at = now() WHERE quote_id = ${quoteId} AND project_id IS NULL`;

  log.info({ quoteId, projectId: project.id, phases: phases.length }, 'project created from quote');
  return { id: String(project.id), name: String(project.name), created: true };
}

/** Variante fuori transazione (tool MCP, script). */
export function ensureProjectForQuoteNow(quoteId: string, opts: EnsureProjectOptions = {}): Promise<QuoteProject | null> {
  return sql.begin((tx: Tx) => ensureProjectForQuote(tx, quoteId, opts)) as Promise<QuoteProject | null>;
}
