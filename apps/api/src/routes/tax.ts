import { Hono } from 'hono';
import { z } from 'zod';
import { sql } from '../db';
import { collectedSummary, currentRomeYear, yearPeriod } from '../lib/money/kpi';
import { romeDate } from '../lib/money/ledger';
import { computeYearTax, deadlinesFor, loadStudioConfig, plafondCheck } from '../lib/tax/forfettario';
import { currentUserId } from '../lib/auth/current-user';

/**
 * Tasse del forfettario per cassa (fase 3): base = incassi del registro per
 * data di incasso, INPS versato dedotto, scadenze sull'anno precedente,
 * versamenti F24 registrati in tax_payments.
 */
export const tax = new Hono();

const eur = (cents: number) => Math.round(cents) / 100;

tax.get('/forecast', async (c) => {
  const year = Number(c.req.query('year')) || currentRomeYear();
  const config = await loadStudioConfig();
  const current = await computeYearTax(year, config);
  const previous = await computeYearTax(year - 1, config);
  const deadlines = await deadlinesFor(year, config, romeDate());
  const collected = await collectedSummary(yearPeriod(year));
  const plafond = plafondCheck(current.collected_cents, config);
  const totalDue = current.substitute_tax_cents + current.inps_due_cents;

  return c.json({
    year,
    basis: 'cash',
    regime: config.vat_regime ?? 'forfettario',
    // Chiavi di prima (widget della home e pagina Tasse), ora per cassa.
    taxes: {
      gross_revenue_eur: eur(current.collected_cents),
      taxable_eur: eur(current.taxable_cents),
      irpef_eur: eur(current.substitute_tax_cents),
      inps_eur: eur(current.inps_due_cents),
      total_due_eur: eur(totalDue),
      plafond_eur: eur(plafond.plafond_cents),
      plafond_percent: plafond.percent,
      plafond_warning: plafond.warning,
      effective_tax_rate: current.collected_cents > 0 ? Math.round((totalDue / current.collected_cents) * 100) / 100 : 0,
      regime: config.vat_regime ?? 'forfettario',
      income_eur: eur(current.income_cents),
      inps_paid_in_year_eur: eur(current.inps_paid_in_year_cents),
    },
    current,
    previous,
    // Da mettere da parte per l'anno in corso (si paga l'anno prossimo).
    set_aside_cents: totalDue,
    deadlines: deadlines.map((d) => ({
      ...d,
      amount_eur: eur(d.due_cents - d.paid_cents),
      due_eur: eur(d.due_cents),
      paid_eur: eur(d.paid_cents),
    })),
    monthly_revenue: collected.by_month.map((m) => ({ month: `${m.month}-01`, total: eur(m.total_cents) })),
  });
});

// ─── Versamenti F24 ───────────────────────────────

const TAX_KINDS = ['imposta_sostitutiva', 'inps', 'inail', 'camera_commercio', 'altro'] as const;
const INSTALLMENTS = ['saldo', 'primo_acconto', 'secondo_acconto', 'unico', 'rata'] as const;

const taxPaymentSchema = z.object({
  kind: z.enum(TAX_KINDS),
  installment: z.enum(INSTALLMENTS).nullable().optional(),
  reference_year: z.number().int().min(2000).max(2100),
  paid_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount_cents: z.number().int().positive(),
  description: z.string().max(300).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
}).strict();

const UUID_RE = /^[0-9a-f-]{36}$/i;

tax.get('/payments', async (c) => {
  const year = Number(c.req.query('year')) || null;
  const rows = await sql`
    SELECT * FROM tax_payments
    ${year ? sql`WHERE paid_on BETWEEN ${`${year}-01-01`}::date AND ${`${year}-12-31`}::date OR reference_year = ${year}` : sql``}
    ORDER BY paid_on DESC, created_at DESC
  `;
  return c.json({
    payments: rows.map((r) => ({ ...r, amount_cents: Number(r.amount_cents), paid_on: romeDate(r.paid_on as Date) })),
  });
});

tax.post('/payments', async (c) => {
  const parsed = taxPaymentSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Dati non validi', details: parsed.error.issues }, 400);
  const [row] = await sql`
    INSERT INTO tax_payments ${sql({ ...parsed.data, installment: parsed.data.installment ?? null, created_by: currentUserId(c) })}
    RETURNING *
  `;
  return c.json({ payment: { ...row, amount_cents: Number(row.amount_cents) } }, 201);
});

tax.put('/payments/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) return c.json({ error: 'id non valido' }, 400);
  const parsed = taxPaymentSchema.partial().safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Dati non validi', details: parsed.error.issues }, 400);
  if (!Object.keys(parsed.data).length) return c.json({ error: 'Niente da aggiornare' }, 400);
  const [row] = await sql`UPDATE tax_payments SET ${sql({ ...parsed.data, updated_at: new Date() })} WHERE id = ${id} RETURNING *`;
  if (!row) return c.json({ error: 'Versamento non trovato' }, 404);
  return c.json({ payment: { ...row, amount_cents: Number(row.amount_cents) } });
});

tax.delete('/payments/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) return c.json({ error: 'id non valido' }, 400);
  const rows = await sql`DELETE FROM tax_payments WHERE id = ${id} RETURNING id`;
  if (!rows.length) return c.json({ error: 'Versamento non trovato' }, 404);
  return c.json({ success: true });
});
