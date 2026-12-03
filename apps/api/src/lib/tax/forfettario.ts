/**
 * Tasse del regime forfettario, per cassa, dal registro degli incassi (fase 3).
 * Riferimento: L. 190/2014 art. 1 commi 54-89 e successive modifiche.
 *
 *   incassato (anno)      = Σ incassi netti con data di incasso nell'anno
 *   reddito forfettario   = incassato × coefficiente di redditività
 *   imponibile            = reddito − contributi INPS versati nell'anno (per cassa)
 *   imposta sostitutiva   = imponibile × aliquota (5% nei primi 5 anni, poi 15%)
 *   contributi INPS (G.S.) = reddito × aliquota Gestione Separata (26,07% nel 2026)
 *
 * Prima: ricavi = fatture pagate, aperte e BOZZE per data di emissione; INPS
 * versato mai dedotto; scadenze calcolate sull'anno in corso.
 *
 * Scadenze di un anno Y (metodo storico, sull'anno precedente):
 *   30 giugno:  saldo Y−1 + 1° acconto Y
 *               imposta: acconto 40% dell'imposta Y−1 (sotto 257,52 € tutto a novembre,
 *               sotto 51,65 € nessun acconto); INPS G.S.: acconto 40% dei contributi Y−1.
 *   30 novembre: 2° acconto Y (imposta 60%, INPS 40%).
 * Le percentuali sono quelle più citate per il 2026: vanno confermate dal
 * commercialista, e i versamenti fatti si registrano in tax_payments (F24).
 */

import { sql } from '../../db';
import { collectedCents, yearPeriod } from '../money/kpi';

export interface FreelancerStudioConfig {
  vat_regime?: 'forfettario' | 'ordinario' | 'none';
  forfettario_coefficient?: number;
  inps_rate?: number;
  irpef_substitute_rate?: number;
  forfettario_plafond_eur?: number;
  /**
   * Imposta e contributi di anni senza dati nel registro (es. il 2025, prima
   * della fase 3), dalla dichiarazione: base degli acconti dell'anno dopo.
   */
  tax_history?: Record<string, { imposta_sostitutiva_eur?: number; inps_eur?: number }>;
}

export const ACCONTO_IMPOSTA_PRIMO = 0.4;
export const ACCONTO_IMPOSTA_SECONDO = 0.6;
export const ACCONTO_IMPOSTA_SOGLIA_UNICO_CENTS = 25_752; // sotto: unico versamento a novembre
export const ACCONTO_IMPOSTA_MINIMO_CENTS = 5_165;        // sotto: nessun acconto
export const ACCONTO_INPS_PRIMO = 0.4;
export const ACCONTO_INPS_SECONDO = 0.4;

export interface YearTax {
  year: number;
  collected_cents: number;
  coefficient: number;
  income_cents: number;            // reddito forfettario
  inps_paid_in_year_cents: number; // contributi versati nell'anno (dedotti)
  taxable_cents: number;           // imponibile per l'imposta sostitutiva
  substitute_rate: number;
  substitute_tax_cents: number;
  inps_rate: number;
  inps_due_cents: number;          // contributi Gestione Separata dovuti per l'anno
  /** 'ledger' = calcolato dal registro; 'history' = dalla dichiarazione (impostazioni). */
  basis: 'ledger' | 'history' | 'none';
}

const pct = (cents: number, rate: number) => Math.round(cents * rate);

export async function loadStudioConfig(): Promise<FreelancerStudioConfig> {
  const [row] = (await sql`SELECT value FROM site_settings WHERE key = 'freelancer.studio' LIMIT 1`) as Array<{ value: unknown }>;
  return (row?.value as FreelancerStudioConfig) ?? {};
}

async function inpsPaidIn(year: number): Promise<number> {
  const [row] = await sql`
    SELECT COALESCE(SUM(amount_cents), 0)::bigint AS total FROM tax_payments
    WHERE kind = 'inps' AND paid_on BETWEEN ${`${year}-01-01`}::date AND ${`${year}-12-31`}::date
  `;
  return Number(row.total);
}

/** Imposta e contributi di un anno, dal registro (o dalla dichiarazione se il registro è vuoto). */
export async function computeYearTax(year: number, config?: FreelancerStudioConfig): Promise<YearTax> {
  const cfg = config ?? await loadStudioConfig();
  const coefficient = cfg.forfettario_coefficient ?? 0.78;
  const inpsRate = cfg.inps_rate ?? 0.2607;
  const substituteRate = cfg.irpef_substitute_rate ?? 0.05;
  const collected = await collectedCents(yearPeriod(year));
  const history = cfg.tax_history?.[String(year)];

  if (collected === 0 && history) {
    return {
      year, collected_cents: 0, coefficient, income_cents: 0, inps_paid_in_year_cents: 0, taxable_cents: 0,
      substitute_rate: substituteRate,
      substitute_tax_cents: Math.round((history.imposta_sostitutiva_eur ?? 0) * 100),
      inps_rate: inpsRate,
      inps_due_cents: Math.round((history.inps_eur ?? 0) * 100),
      basis: 'history',
    };
  }
  if ((cfg.vat_regime ?? 'forfettario') !== 'forfettario') {
    return {
      year, collected_cents: collected, coefficient, income_cents: 0, inps_paid_in_year_cents: 0, taxable_cents: 0,
      substitute_rate: substituteRate, substitute_tax_cents: 0, inps_rate: inpsRate, inps_due_cents: 0, basis: 'none',
    };
  }
  const income = pct(collected, coefficient);
  const inpsPaid = await inpsPaidIn(year);
  const taxable = Math.max(income - inpsPaid, 0);
  return {
    year,
    collected_cents: collected,
    coefficient,
    income_cents: income,
    inps_paid_in_year_cents: inpsPaid,
    taxable_cents: taxable,
    substitute_rate: substituteRate,
    substitute_tax_cents: pct(taxable, substituteRate),
    inps_rate: inpsRate,
    inps_due_cents: pct(income, inpsRate),
    basis: collected > 0 ? 'ledger' : 'none',
  };
}

/** Primo giorno lavorativo dal giorno indicato (sabato e domenica slittano al lunedì). */
export function shiftToBusinessDay(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  const dow = d.getUTCDay();
  if (dow === 6) d.setUTCDate(d.getUTCDate() + 2);
  if (dow === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export interface DeadlineItem {
  kind: 'imposta_sostitutiva' | 'inps';
  installment: 'saldo' | 'primo_acconto' | 'secondo_acconto';
  reference_year: number;
  label: string;
  due_cents: number;
  paid_cents: number;
}

export interface Deadline {
  date: string;
  label: string;
  items: DeadlineItem[];
  due_cents: number;
  paid_cents: number;
  status: 'paid' | 'overdue' | 'upcoming' | 'nothing_due';
}

async function paidFor(kind: string, installment: string, referenceYear: number): Promise<number> {
  const [row] = await sql`
    SELECT COALESCE(SUM(amount_cents), 0)::bigint AS total FROM tax_payments
    WHERE kind = ${kind} AND installment = ${installment} AND reference_year = ${referenceYear}
  `;
  return Number(row.total);
}

/** Scadenze F24 dell'anno Y: saldo Y−1 e acconti Y, con quanto già versato. */
export async function deadlinesFor(year: number, config?: FreelancerStudioConfig, today = new Date().toISOString().slice(0, 10)): Promise<Deadline[]> {
  const cfg = config ?? await loadStudioConfig();
  const prev = await computeYearTax(year - 1, cfg);

  // Acconti dell'imposta sostitutiva: soglie sull'imposta dell'anno prima.
  const base = prev.substitute_tax_cents;
  let impostaPrimo = 0;
  let impostaSecondo = 0;
  if (base >= ACCONTO_IMPOSTA_SOGLIA_UNICO_CENTS) {
    impostaPrimo = pct(base, ACCONTO_IMPOSTA_PRIMO);
    impostaSecondo = base - impostaPrimo;
  } else if (base >= ACCONTO_IMPOSTA_MINIMO_CENTS) {
    impostaSecondo = base;
  }
  const inpsPrimo = pct(prev.inps_due_cents, ACCONTO_INPS_PRIMO);
  const inpsSecondo = pct(prev.inps_due_cents, ACCONTO_INPS_SECONDO);

  // Saldo dell'anno prima = dovuto − acconti già versati per quell'anno.
  const accontiImpostaPrev = (await paidFor('imposta_sostitutiva', 'primo_acconto', year - 1)) + (await paidFor('imposta_sostitutiva', 'secondo_acconto', year - 1));
  const accontiInpsPrev = (await paidFor('inps', 'primo_acconto', year - 1)) + (await paidFor('inps', 'secondo_acconto', year - 1));
  const saldoImposta = Math.max(prev.substitute_tax_cents - accontiImpostaPrev, 0);
  const saldoInps = Math.max(prev.inps_due_cents - accontiInpsPrev, 0);

  const june: DeadlineItem[] = [
    { kind: 'imposta_sostitutiva', installment: 'saldo', reference_year: year - 1, label: `Saldo imposta sostitutiva ${year - 1}`, due_cents: saldoImposta, paid_cents: await paidFor('imposta_sostitutiva', 'saldo', year - 1) },
    { kind: 'imposta_sostitutiva', installment: 'primo_acconto', reference_year: year, label: `1° acconto imposta ${year}`, due_cents: impostaPrimo, paid_cents: await paidFor('imposta_sostitutiva', 'primo_acconto', year) },
    { kind: 'inps', installment: 'saldo', reference_year: year - 1, label: `Saldo contributi INPS ${year - 1}`, due_cents: saldoInps, paid_cents: await paidFor('inps', 'saldo', year - 1) },
    { kind: 'inps', installment: 'primo_acconto', reference_year: year, label: `1° acconto INPS ${year}`, due_cents: inpsPrimo, paid_cents: await paidFor('inps', 'primo_acconto', year) },
  ];
  const november: DeadlineItem[] = [
    { kind: 'imposta_sostitutiva', installment: 'secondo_acconto', reference_year: year, label: `2° acconto imposta ${year}`, due_cents: impostaSecondo, paid_cents: await paidFor('imposta_sostitutiva', 'secondo_acconto', year) },
    { kind: 'inps', installment: 'secondo_acconto', reference_year: year, label: `2° acconto INPS ${year}`, due_cents: inpsSecondo, paid_cents: await paidFor('inps', 'secondo_acconto', year) },
  ];

  const build = (date: string, label: string, items: DeadlineItem[]): Deadline => {
    const due = items.reduce((s, i) => s + i.due_cents, 0);
    const paid = items.reduce((s, i) => s + Math.min(i.paid_cents, i.due_cents), 0);
    const status: Deadline['status'] = due === 0 ? 'nothing_due' : paid >= due ? 'paid' : date < today ? 'overdue' : 'upcoming';
    return { date, label, items: items.filter((i) => i.due_cents > 0 || i.paid_cents > 0), due_cents: due, paid_cents: paid, status };
  };
  return [
    build(shiftToBusinessDay(`${year}-06-30`), `Saldo ${year - 1} e 1° acconto ${year}`, june),
    build(shiftToBusinessDay(`${year}-11-30`), `2° acconto ${year}`, november),
  ];
}

export interface PlafondCheck {
  plafond_cents: number;
  percent: number;
  warning: 'ok' | 'approaching' | 'exceeded';
}

/** Soglia di permanenza nel regime, sui ricavi incassati dell'anno. */
export function plafondCheck(collectedCentsInYear: number, config: FreelancerStudioConfig): PlafondCheck {
  const plafond = Math.round((config.forfettario_plafond_eur ?? 85000) * 100);
  const percent = plafond > 0 ? Math.round((collectedCentsInYear / plafond) * 10000) / 100 : 0;
  return { plafond_cents: plafond, percent, warning: percent > 100 ? 'exceeded' : percent >= 82 ? 'approaching' : 'ok' };
}
