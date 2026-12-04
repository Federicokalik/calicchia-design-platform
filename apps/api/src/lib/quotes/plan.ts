/**
 * Piano dei pagamenti del preventivo (fase 6).
 *
 *   quote_payment_options   le modalità proposte al cliente (anticipato con
 *                           sconto, 30/70, tre rate…), con sconto % oppure un
 *                           importo complessivo fisso
 *   quote_installments      le rate di ogni modalità, in percentuale, con la
 *                           regola di scadenza
 *
 * L'editor dei preventivi scrive ancora la sezione "pagamento" dentro
 * project_template (è anche ciò che il PDF mostra): a ogni salvataggio il
 * piano strutturato si ricava da lì (`syncPlanFromTemplate`). L'endpoint
 * strutturato fa il contrario: salva il piano e riscrive la sezione, così il
 * documento e i soldi dicono la stessa cosa.
 *
 * Alla firma il cliente sceglie una modalità e ogni sua rata diventa una
 * rata del progetto (payment_schedules) e quindi un credito (receivables,
 * trigger della 179): `createSchedulesForSignedQuote`.
 *
 * Importi: base = importo fisso, oppure totale scontato + bollo, oppure
 * totale + bollo (stessa formula del template PDF); ogni rata è la sua
 * percentuale della base in centesimi e l'ultima assorbe l'arrotondamento.
 */

import { z } from 'zod';
import { sql, jsonb } from '../../db';
import type { Tx } from '../money/ledger';

export const DUE_RULES = ['on_sign', 'days_after_sign', 'date', 'milestone'] as const;
export type DueRule = (typeof DUE_RULES)[number];

export class PlanError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) {
    super(message);
    this.name = 'PlanError';
  }
}

export interface InstallmentInput {
  label: string;
  percent: number;
  due_rule: DueRule;
  due_days?: number | null;
  due_date?: string | null;
  milestone?: string | null;
}

export interface PaymentOptionInput {
  label: string;
  discount_percent?: number;
  amount_cents?: number | null;
  method?: string | null;
  note?: string | null;
  is_recommended?: boolean;
  installments: InstallmentInput[];
}

export interface Installment extends InstallmentInput {
  id: string;
  position: number;
  due_days: number | null;
  due_date: string | null;
  milestone: string | null;
}

export interface PaymentOption {
  id: string;
  position: number;
  label: string;
  discount_percent: number;
  amount_cents: number | null;
  method: string | null;
  note: string | null;
  is_recommended: boolean;
  installments: Installment[];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

const installmentSchema = z.object({
  label: z.string().trim().min(1, 'Nome della rata richiesto').max(200),
  percent: z.number().positive().max(100),
  due_rule: z.enum(DUE_RULES),
  due_days: z.number().int().min(0).max(3650).nullable().optional(),
  due_date: z.string().regex(DATE, 'Data nel formato AAAA-MM-GG').nullable().optional(),
  milestone: z.string().trim().max(200).nullable().optional(),
}).strict().superRefine((r, ctx) => {
  if (r.due_rule === 'days_after_sign' && r.due_days == null) {
    ctx.addIssue({ code: 'custom', message: 'Indica dopo quanti giorni dalla firma', path: ['due_days'] });
  }
  if (r.due_rule === 'date' && !r.due_date) {
    ctx.addIssue({ code: 'custom', message: 'Indica la data di scadenza', path: ['due_date'] });
  }
  if (r.due_rule === 'milestone' && !r.milestone?.trim()) {
    ctx.addIssue({ code: 'custom', message: 'Indica la fase del lavoro (es. "Alla consegna")', path: ['milestone'] });
  }
});

const optionSchema = z.object({
  label: z.string().trim().min(1, 'Nome della modalità richiesto').max(200),
  discount_percent: z.number().min(0).max(99.99).optional(),
  amount_cents: z.number().int().positive().nullable().optional(),
  method: z.string().trim().max(100).nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
  is_recommended: z.boolean().optional(),
  installments: z.array(installmentSchema).min(1, 'Almeno una rata').max(12),
}).strict().superRefine((o, ctx) => {
  if ((o.discount_percent ?? 0) > 0 && o.amount_cents) {
    ctx.addIssue({ code: 'custom', message: 'Indica lo sconto oppure l\'importo fisso, non entrambi', path: ['amount_cents'] });
  }
  const sum = o.installments.reduce((s, r) => s + r.percent, 0);
  if (Math.abs(sum - 100) > 0.001) {
    ctx.addIssue({ code: 'custom', message: `Le rate devono sommare al 100% (ora ${round4(sum)}%)`, path: ['installments'] });
  }
});

export const paymentPlanSchema = z.array(optionSchema).max(6, 'Al massimo 6 modalità');

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function clean(s: unknown): string | null {
  const v = typeof s === 'string' ? s.trim() : '';
  return v ? v : null;
}

// ─── Lettura ───────────────────────────────

export async function getPaymentPlan(quoteId: string, tx: Tx = sql): Promise<PaymentOption[]> {
  const options = await tx`
    SELECT id, position, label, discount_percent, amount_cents, method, note, is_recommended
    FROM quote_payment_options WHERE quote_id = ${quoteId} ORDER BY position
  `;
  if (!options.length) return [];
  const installments = await tx`
    SELECT id, option_id, position, label, percent, due_rule, due_days, due_date::text AS due_date, milestone
    FROM quote_installments WHERE option_id IN ${tx(options.map((o: { id: string }) => o.id))}
    ORDER BY option_id, position
  `;
  return options.map((o: Record<string, unknown>) => ({
    id: String(o.id),
    position: Number(o.position),
    label: String(o.label),
    discount_percent: Number(o.discount_percent),
    amount_cents: o.amount_cents == null ? null : Number(o.amount_cents),
    method: (o.method as string | null) ?? null,
    note: (o.note as string | null) ?? null,
    is_recommended: Boolean(o.is_recommended),
    installments: installments
      .filter((i: Record<string, unknown>) => i.option_id === o.id)
      .map((i: Record<string, unknown>) => ({
        id: String(i.id),
        position: Number(i.position),
        label: String(i.label),
        percent: Number(i.percent),
        due_rule: i.due_rule as DueRule,
        due_days: i.due_days == null ? null : Number(i.due_days),
        due_date: (i.due_date as string | null) ?? null,
        milestone: (i.milestone as string | null) ?? null,
      })),
  }));
}

// ─── Scrittura ───────────────────────────────

/**
 * Sostituisce il piano (le modalità vecchie spariscono, la scelta del
 * cliente con loro). Vietato sui preventivi firmati (anche il trigger
 * quote_plan_guard lo impedisce).
 */
export async function replacePaymentPlan(tx: Tx, quoteId: string, plan: PaymentOptionInput[]): Promise<PaymentOption[]> {
  const [quote] = await tx`SELECT id, status FROM quotes WHERE id = ${quoteId} FOR UPDATE`;
  if (!quote) throw new PlanError('Preventivo non trovato', 404);
  if (quote.status === 'signed') throw new PlanError('Preventivo firmato: il piano dei pagamenti non è modificabile', 409);

  await tx`DELETE FROM quote_payment_options WHERE quote_id = ${quoteId}`;
  for (const [position, option] of plan.entries()) {
    const [row] = await tx`
      INSERT INTO quote_payment_options (quote_id, position, label, discount_percent, amount_cents, method, note, is_recommended)
      VALUES (
        ${quoteId}, ${position}, ${option.label.trim()},
        ${Math.min(Math.max(option.discount_percent ?? 0, 0), 99.99)},
        ${option.amount_cents && option.amount_cents > 0 ? Math.round(option.amount_cents) : null},
        ${clean(option.method)}, ${clean(option.note)}, ${option.is_recommended ?? false}
      )
      RETURNING id
    `;
    for (const [i, inst] of option.installments.entries()) {
      await tx`
        INSERT INTO quote_installments (option_id, position, label, percent, due_rule, due_days, due_date, milestone)
        VALUES (
          ${row.id}, ${i}, ${inst.label.trim()}, ${round4(inst.percent)}, ${inst.due_rule},
          ${inst.due_rule === 'days_after_sign' ? inst.due_days ?? 0 : null},
          ${inst.due_rule === 'date' ? inst.due_date ?? null : null},
          ${inst.due_rule === 'milestone' ? clean(inst.milestone) : null}
        )
      `;
    }
  }
  return getPaymentPlan(quoteId, tx);
}

// ─── Template ↔ piano ───────────────────────────────

function parseJson(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return null; }
}

function asRecord(v: unknown): Record<string, unknown> | null {
  const p = parseJson(v);
  return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : null;
}

function num(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') {
    const n = Number(v.trim().replace(',', '.'));
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

const ON_SIGN = /(firma|accettaz|anticip|conferma|ordine|avvio|inizio|subito)/;
const PHASE_WORDS = /(consegna|fine|termine|collaudo|lavori|pubblicaz)/;

/** "momento" della rata (testo libero) → regola di scadenza. Come la migrazione 182. */
export function ruleFromMoment(momento: string, position: number): Pick<InstallmentInput, 'due_rule' | 'due_days' | 'milestone'> {
  const text = momento.trim();
  const low = text.toLowerCase();
  const days = low.match(/(\d+)\s*(?:gg|giorni)/);
  if (days && !PHASE_WORDS.test(low) && Number(days[1]) <= 3650) {
    return { due_rule: 'days_after_sign', due_days: Number(days[1]), milestone: null };
  }
  if ((!low && position === 0) || ON_SIGN.test(low)) return { due_rule: 'on_sign', due_days: null, milestone: null };
  return { due_rule: 'milestone', due_days: null, milestone: text || 'Consegna' };
}

/**
 * Regola della rata: quella scritta dal piano strutturato (scadenza, giorni,
 * data, fase dentro l'oggetto rata) se c'è, altrimenti ricavata dal testo.
 */
function ruleFromRate(r: Record<string, unknown>, momento: string, position: number): Pick<InstallmentInput, 'due_rule' | 'due_days' | 'due_date' | 'milestone'> {
  const rule = r.scadenza;
  if (rule === 'on_sign') return { due_rule: 'on_sign', due_days: null, due_date: null, milestone: null };
  if (rule === 'days_after_sign' && num(r.giorni) >= 0 && r.giorni != null) {
    return { due_rule: 'days_after_sign', due_days: Math.min(Math.round(num(r.giorni)), 3650), due_date: null, milestone: null };
  }
  if (rule === 'date' && typeof r.data === 'string' && DATE.test(r.data)) {
    return { due_rule: 'date', due_days: null, due_date: r.data, milestone: null };
  }
  if (rule === 'milestone' && String(r.fase ?? '').trim()) {
    return { due_rule: 'milestone', due_days: null, due_date: null, milestone: String(r.fase).trim().slice(0, 200) };
  }
  return { ...ruleFromMoment(momento, position), due_date: null };
}

/** Le modalità scritte nel template: pagamento_custom (HTML su misura) o la sezione "pagamento". */
function templateModalities(projectTemplate: unknown): Array<Record<string, unknown>> | null {
  const pt = asRecord(projectTemplate);
  if (!pt) return null;
  if (Array.isArray(pt.pagamento_custom) && pt.pagamento_custom.length) {
    return pt.pagamento_custom as Array<Record<string, unknown>>;
  }
  if (pt.custom_html) return [];
  const sections = parseJson(pt.sections);
  if (!Array.isArray(sections)) return [];
  const pagamento = sections.find((s) => s && typeof s === 'object' && (s as { type?: unknown }).type === 'pagamento') as
    | { data?: unknown } | undefined;
  const modalita = asRecord(pagamento?.data)?.modalita;
  return Array.isArray(modalita) ? (modalita as Array<Record<string, unknown>>) : [];
}

/**
 * Piano ricavato dalla sezione "pagamento". Una modalità le cui rate non
 * fanno 100% resta senza rate (la firma la accetta ma non crea crediti e
 * l'editor la segnala): meglio di un piano inventato.
 */
export function planFromTemplate(projectTemplate: unknown): PaymentOptionInput[] {
  const modalities = templateModalities(projectTemplate) ?? [];
  return modalities
    .filter((m) => m && typeof m === 'object' && String(m.nome ?? '').trim())
    .map((m) => {
      const rates = Array.isArray(m.rate) ? (m.rate as Array<Record<string, unknown>>) : [];
      const valid = rates.filter((r) => num(r?.percentuale) > 0);
      const sum = valid.reduce((s, r) => s + num(r.percentuale), 0);
      let installments: InstallmentInput[];
      if (!rates.length) {
        installments = [{ label: 'Pagamento unico', percent: 100, due_rule: 'on_sign' }];
      } else if (Math.abs(sum - 100) > 0.01) {
        installments = [];
      } else {
        installments = valid.map((r, i) => {
          const momento = String(r.momento ?? '').trim();
          return { label: momento || `Rata ${i + 1}`, percent: num(r.percentuale), ...ruleFromRate(r, momento, i) };
        });
      }
      const importo = num(m.importo);
      return {
        label: String(m.nome).trim(),
        discount_percent: Math.min(Math.max(num(m.sconto_percentuale), 0), 99.99),
        amount_cents: importo > 0 ? Math.round(importo * 100) : null,
        method: clean(m.metodo),
        note: clean(m.nota),
        is_recommended: m.consigliata === true,
        installments,
      };
    });
}

/** Forma confrontabile di un piano (senza id e posizioni). */
function planKey(plan: PaymentOptionInput[]): string {
  return JSON.stringify(plan.map((o) => [
    o.label.trim(), round4(o.discount_percent ?? 0), o.amount_cents ?? null, clean(o.method), clean(o.note), o.is_recommended ?? false,
    o.installments.map((r) => [
      r.label.trim(), round4(r.percent), r.due_rule,
      r.due_rule === 'days_after_sign' ? r.due_days ?? 0 : null,
      r.due_rule === 'date' ? r.due_date ?? null : null,
      r.due_rule === 'milestone' ? clean(r.milestone) : null,
    ]),
  ]));
}

/**
 * Sincronizza il piano dal template (salvataggio dall'editor). Se la sezione
 * "pagamento" non è cambiata non tocca nulla: gli id delle modalità restano
 * quelli che la pagina di firma ha già mostrato al cliente.
 */
export async function syncPlanFromTemplate(tx: Tx, quoteId: string, projectTemplate: unknown): Promise<PaymentOption[]> {
  const next = planFromTemplate(projectTemplate);
  const current = await getPaymentPlan(quoteId, tx);
  if (planKey(current) === planKey(next)) return current;
  return replacePaymentPlan(tx, quoteId, next);
}

/** Come sopra in una transazione propria (dopo gli INSERT dei generatori e dell'import). */
export function syncPlanFromTemplateNow(quoteId: string, projectTemplate: unknown): Promise<PaymentOption[]> {
  return sql.begin((tx: Tx) => syncPlanFromTemplate(tx, quoteId, projectTemplate)) as Promise<PaymentOption[]>;
}

/** Il piano scritto nella sezione "pagamento" (o in pagamento_custom per l'HTML su misura). */
export function writePlanIntoTemplate(projectTemplate: unknown, plan: PaymentOptionInput[]): Record<string, unknown> {
  const pt = asRecord(projectTemplate) ?? {};
  const modalita = plan.map((o) => ({
    nome: o.label,
    ...(o.discount_percent ? { sconto_percentuale: o.discount_percent } : {}),
    ...(o.amount_cents ? { importo: o.amount_cents / 100 } : {}),
    ...(o.method ? { metodo: o.method } : {}),
    ...(o.note ? { nota: o.note } : {}),
    ...(o.is_recommended ? { consigliata: true } : {}),
    // Pagamento unico alla firma: nessuna rata (il PDF lo mostra come saldo unico).
    rate: o.installments.length === 1 && o.installments[0].percent === 100 && o.installments[0].due_rule === 'on_sign'
      ? []
      : o.installments.map((r) => ({
          percentuale: r.percent,
          momento: r.label,
          // La regola viaggia con la rata: il prossimo salvataggio dall'editor
          // ricostruisce lo stesso piano (il PDF legge solo percentuale e momento).
          scadenza: r.due_rule,
          ...(r.due_rule === 'days_after_sign' ? { giorni: r.due_days ?? 0 } : {}),
          ...(r.due_rule === 'date' && r.due_date ? { data: r.due_date } : {}),
          ...(r.due_rule === 'milestone' && r.milestone ? { fase: r.milestone } : {}),
        })),
  }));

  if (pt.custom_html || (Array.isArray(pt.pagamento_custom) && pt.pagamento_custom.length)) {
    return { ...pt, pagamento_custom: modalita };
  }
  const sections = parseJson(pt.sections);
  const list = Array.isArray(sections) ? [...(sections as Array<Record<string, unknown>>)] : [];
  const idx = list.findIndex((s) => s?.type === 'pagamento');
  if (idx >= 0) {
    const data = asRecord(list[idx].data) ?? {};
    list[idx] = { ...list[idx], data: { ...data, modalita } };
  } else if (modalita.length) {
    list.push({ id: 'pagamento', type: 'pagamento', data: { modalita } });
  }
  return { ...pt, sections: list };
}

// ─── Importi ───────────────────────────────

export interface StampSettings {
  soglia_bollo?: number;
  importo_bollo?: number;
}

export async function quoteStampSettings(tx: Tx = sql): Promise<StampSettings> {
  const [row] = await tx`SELECT value FROM site_settings WHERE key = 'quote.settings'`;
  const v = (row?.value ?? {}) as Record<string, unknown>;
  return {
    soglia_bollo: v.soglia_bollo != null ? num(v.soglia_bollo) : undefined,
    importo_bollo: v.importo_bollo != null ? num(v.importo_bollo) : undefined,
  };
}

export interface OptionAmounts {
  base_cents: number;
  bollo_cents: number;
  installments: Array<{ id?: string; label: string; percent: number; amount_cents: number }>;
}

/** Quanto paga il cliente con questa modalità, rata per rata (in centesimi). */
export function optionAmounts(
  quote: { total?: unknown },
  option: Pick<PaymentOptionInput, 'discount_percent' | 'amount_cents'> & { installments: Array<{ id?: string; label: string; percent: number }> },
  stamp: StampSettings,
): OptionAmounts {
  const total = num(quote.total);
  const totalCents = Math.round(total * 100);
  const soglia = stamp.soglia_bollo ?? 77.47;
  const bolloCents = total > soglia ? Math.round((stamp.importo_bollo ?? 2) * 100) : 0;
  const discount = option.discount_percent ?? 0;
  const base = option.amount_cents && option.amount_cents > 0
    ? option.amount_cents
    : discount > 0
      ? Math.round(totalCents * (1 - discount / 100)) + bolloCents
      : totalCents + bolloCents;
  let allocated = 0;
  const installments = option.installments.map((r, i) => {
    const last = i === option.installments.length - 1;
    const amount = last ? base - allocated : Math.round((base * r.percent) / 100);
    allocated += amount;
    return { ...(r.id ? { id: r.id } : {}), label: r.label, percent: r.percent, amount_cents: amount };
  });
  return { base_cents: base, bollo_cents: option.amount_cents ? 0 : bolloCents, installments };
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Scadenza della rata data la data della firma (giorno civile di Roma). Fase → nessuna data. */
export function installmentDueDate(inst: Pick<InstallmentInput, 'due_rule' | 'due_days' | 'due_date'>, signedOn: string): string | null {
  switch (inst.due_rule) {
    case 'on_sign': return signedOn;
    case 'days_after_sign': return addDays(signedOn, inst.due_days ?? 0);
    case 'date': return inst.due_date && inst.due_date > signedOn ? inst.due_date : signedOn;
    default: return null;
  }
}

/**
 * Rate del progetto per la modalità scelta (idempotente: una rata del
 * preventivo genera al più una payment_schedules, vincolo UNIQUE). Il
 * trigger della 179 crea il credito di ciascuna.
 */
export async function createSchedulesForSignedQuote(
  tx: Tx,
  quote: { id: string; title: string; total: unknown; currency?: string | null; project_id?: string | null },
  option: PaymentOption,
  signedOn: string,
  stamp: StampSettings,
): Promise<Array<{ id: string; installment_id: string; title: string; amount_cents: number; due_date: string | null }>> {
  const amounts = optionAmounts(quote, option, stamp);
  const n = option.installments.length;
  const created: Array<{ id: string; installment_id: string; title: string; amount_cents: number; due_date: string | null }> = [];
  for (const [i, inst] of option.installments.entries()) {
    const amount = amounts.installments[i].amount_cents;
    if (amount <= 0) continue;
    const due = installmentDueDate(inst, signedOn);
    const type = n === 1 ? 'balance'
      : inst.due_rule === 'milestone' ? 'milestone'
        : i === 0 && inst.due_rule === 'on_sign' ? 'deposit'
          : i === n - 1 ? 'balance' : 'installment';
    const pct = Number.isInteger(inst.percent) ? String(inst.percent) : String(round4(inst.percent)).replace('.', ',');
    const title = n === 1 ? `${inst.label} — ${option.label}` : `${inst.label} (${pct}%) — ${option.label}`;
    const rows = await tx`
      INSERT INTO payment_schedules (
        quote_id, project_id, quote_installment_id, schedule_type, title, amount, currency,
        due_date, due_days_from_acceptance, status, paid_amount, sort_order, trigger_rule
      ) VALUES (
        ${quote.id}, ${quote.project_id ?? null}, ${inst.id}, ${type}, ${title}, ${amount / 100},
        ${quote.currency || 'EUR'}, ${due},
        ${inst.due_rule === 'days_after_sign' ? inst.due_days : inst.due_rule === 'on_sign' ? 0 : null},
        'pending', 0, ${inst.position},
        ${jsonb({ due_rule: inst.due_rule, due_days: inst.due_days, due_date: inst.due_date, milestone: inst.milestone, option_id: option.id })}
      )
      ON CONFLICT (quote_installment_id) DO NOTHING
      RETURNING id, title, due_date::text AS due_date
    `;
    if (rows[0]) created.push({ id: String(rows[0].id), installment_id: inst.id, title: String(rows[0].title), amount_cents: amount, due_date: rows[0].due_date ?? null });
  }
  return created;
}
