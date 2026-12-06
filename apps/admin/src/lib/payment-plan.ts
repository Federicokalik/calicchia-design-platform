import { plural } from '@/lib/format';
/**
 * Piano dei pagamenti del preventivo, lato admin (fase 6).
 *
 * L'editor scrive le modalità nella sezione "pagamento" del template
 * (`modalita[].rate[]`), l'API ne ricava a ogni salvataggio il piano
 * strutturato (apps/api/src/lib/quotes/plan.ts). Qui vivono:
 *
 *   - la regola di scadenza di ogni rata, scritta nei campi senza perdita
 *     `scadenza` / `giorni` / `data` / `fase` oppure dedotta dal testo
 *     `momento` come fa l'API (`ruleFromMoment`, `ruleFromRate`);
 *   - gli importi rata per rata, con la stessa formula dell'API
 *     (`optionAmounts`): base = importo fisso, oppure totale scontato + bollo,
 *     oppure totale + bollo; l'ultima rata assorbe l'arrotondamento;
 *   - le descrizioni delle scadenze per la scheda e la pagina di firma.
 *
 * Se cambia la formula nell'API va cambiata anche qui.
 */

export const DUE_RULES = ['on_sign', 'days_after_sign', 'date', 'milestone'] as const;
export type DueRule = (typeof DUE_RULES)[number];

/** Voci del selettore "Scadenza" nell'editor. */
export const DUE_RULE_LABELS: Record<DueRule, string> = {
  on_sign: 'Alla firma',
  days_after_sign: 'N giorni dopo la firma',
  date: 'Data fissa',
  milestone: 'A una fase del lavoro',
};

/** Tolleranza sulla somma delle percentuali, come planFromTemplate dell'API. */
const SUM_TOLERANCE = 0.01;

// ─── Forma del template (sezione "pagamento" / pagamento_custom) ─────────────

/**
 * Rata nel template. `momento` è il testo libero che il PDF mostra; la regola
 * viaggia in `scadenza` (+ `giorni` / `data` / `fase`). Le chiavi sconosciute
 * restano: chi modifica una rata deve sempre partire da `{ ...rata }`.
 */
export interface TemplateRata {
  percentuale: number;
  momento: string;
  scadenza?: DueRule;
  giorni?: number;
  data?: string;
  fase?: string;
  [key: string]: unknown;
}

export interface TemplateModalita {
  id?: string;
  nome: string;
  sconto_percentuale?: number;
  importo?: number;
  metodo?: string;
  nota?: string;
  consigliata?: boolean;
  rate: TemplateRata[];
  [key: string]: unknown;
}

// ─── Forma dell'API (piano strutturato) ─────────────

export interface PlanInstallment {
  id?: string;
  position?: number;
  label: string;
  percent: number;
  due_rule: DueRule;
  due_days: number | null;
  due_date: string | null;
  milestone: string | null;
  amount_cents: number;
}

/** Modalità come la restituiscono GET /api/quotes-v2/:id e /payment-plan. */
export interface PlanOption {
  id: string;
  position: number;
  label: string;
  discount_percent: number;
  amount_cents: number | null;
  method: string | null;
  note: string | null;
  is_recommended: boolean;
  total_cents: number;
  valid: boolean;
  installments: PlanInstallment[];
}

export interface StampSettings {
  soglia_bollo?: number;
  importo_bollo?: number;
}

// ─── Numeri ───────────────────────────────

/** Come `num` dell'API: accetta anche "12,5". */
export function toNumber(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') {
    const n = Number(v.trim().replace(',', '.'));
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/** "33.3333" → "33,3333", "50" → "50". */
export function formatPercent(n: number): string {
  return String(round4(n)).replace('.', ',');
}

/** Impostazioni del bollo da quote.settings (soglia ed importo in euro). */
export function stampFromSettings(settings: Record<string, unknown> | null | undefined): StampSettings {
  const s = settings ?? {};
  return {
    soglia_bollo: s.soglia_bollo != null && s.soglia_bollo !== '' ? toNumber(s.soglia_bollo) : undefined,
    importo_bollo: s.importo_bollo != null && s.importo_bollo !== '' ? toNumber(s.importo_bollo) : undefined,
  };
}

/** Bollo in centesimi dovuto sul totale (0 sotto la soglia). */
export function stampCents(totalEuro: number, stamp: StampSettings): number {
  const soglia = stamp.soglia_bollo ?? 77.47;
  return totalEuro > soglia ? Math.round((stamp.importo_bollo ?? 2) * 100) : 0;
}

// ─── Regola di scadenza ───────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ON_SIGN = /(firma|accettaz|anticip|conferma|ordine|avvio|inizio|subito)/;
const PHASE_WORDS = /(consegna|fine|termine|collaudo|lavori|pubblicaz)/;

export interface EffectiveRule {
  due_rule: DueRule;
  due_days: number | null;
  due_date: string | null;
  milestone: string | null;
  /** true se la regola è scritta nella rata, false se dedotta dal testo. */
  explicit: boolean;
}

/** Testo "momento" → regola. Identica a ruleFromMoment dell'API. */
export function ruleFromMoment(momento: string, position: number): Omit<EffectiveRule, 'explicit'> {
  const text = momento.trim();
  const low = text.toLowerCase();
  const days = low.match(/(\d+)\s*(?:gg|giorni)/);
  if (days && !PHASE_WORDS.test(low) && Number(days[1]) <= 3650) {
    return { due_rule: 'days_after_sign', due_days: Number(days[1]), due_date: null, milestone: null };
  }
  if ((!low && position === 0) || ON_SIGN.test(low)) {
    return { due_rule: 'on_sign', due_days: null, due_date: null, milestone: null };
  }
  return { due_rule: 'milestone', due_days: null, due_date: null, milestone: text || 'Consegna' };
}

/**
 * Regola che l'API ricaverà dalla rata: quella scritta (se completa),
 * altrimenti dedotta dal testo. Identica a ruleFromRate dell'API.
 */
export function effectiveRule(rata: Partial<TemplateRata>, position: number): EffectiveRule {
  const momento = String(rata.momento ?? '').trim();
  const rule = rata.scadenza;
  if (rule === 'on_sign') return { due_rule: 'on_sign', due_days: null, due_date: null, milestone: null, explicit: true };
  if (rule === 'days_after_sign' && rata.giorni != null && toNumber(rata.giorni) >= 0) {
    return { due_rule: 'days_after_sign', due_days: Math.min(Math.round(toNumber(rata.giorni)), 3650), due_date: null, milestone: null, explicit: true };
  }
  if (rule === 'date' && typeof rata.data === 'string' && DATE_RE.test(rata.data)) {
    return { due_rule: 'date', due_days: null, due_date: rata.data, milestone: null, explicit: true };
  }
  if (rule === 'milestone' && String(rata.fase ?? '').trim()) {
    return { due_rule: 'milestone', due_days: null, due_date: null, milestone: String(rata.fase).trim().slice(0, 200), explicit: true };
  }
  return { ...ruleFromMoment(momento, position), explicit: false };
}

/**
 * Problema della regola scritta nella rata (campo richiesto mancante):
 * l'API ricadrebbe sulla deduzione dal testo, quindi va segnalato.
 */
export function ruleProblem(rata: Partial<TemplateRata>): string | null {
  switch (rata.scadenza) {
    case 'days_after_sign': {
      if (rata.giorni == null || String(rata.giorni) === '') return 'Indica dopo quanti giorni dalla firma';
      const n = toNumber(rata.giorni);
      if (n < 0 || n > 3650) return 'Giorni tra 0 e 3650';
      return null;
    }
    case 'date':
      return typeof rata.data === 'string' && DATE_RE.test(rata.data) ? null : 'Indica la data di scadenza';
    case 'milestone':
      return String(rata.fase ?? '').trim() ? null : 'Indica la fase del lavoro (es. "Alla consegna")';
    default:
      return null;
  }
}

/** "2027-01-15" → "15 gennaio 2027" (data civile, senza fuso). */
export function formatPlanDate(iso: string | null | undefined): string {
  if (!iso || !DATE_RE.test(iso.slice(0, 10))) return '';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('it-IT', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });
}

/**
 * Testo proposto per "momento" quando la regola cambia. Il testo scritto a
 * mano resta: si sostituisce solo se vuoto o uguale a quello proposto per la
 * regola precedente (vedi `nextMomento`).
 */
export function suggestedMomento(rule: Pick<EffectiveRule, 'due_rule' | 'due_days' | 'due_date' | 'milestone'>): string {
  switch (rule.due_rule) {
    case 'on_sign':
      return 'Alla firma';
    case 'days_after_sign':
      return rule.due_days == null ? 'Dopo la firma' : rule.due_days === 0 ? 'Alla firma' : `A ${rule.due_days} giorni dalla firma`;
    case 'date':
      return rule.due_date ? `Entro il ${formatPlanDate(rule.due_date)}` : 'Entro la data indicata';
    case 'milestone':
      return rule.milestone?.trim() || 'Alla consegna';
  }
}

function sameText(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * La rata ha un testo proposto automaticamente (vuoto o uguale alla proposta
 * per la sua regola)? Solo allora `momento` segue i cambi di regola. Per una
 * rata senza regola scritta, il testo che descrive una fase è il nome della
 * fase stessa, scritto a mano: resta.
 */
function hasSuggestedMomento(rata: TemplateRata, position: number): boolean {
  const current = String(rata.momento ?? '');
  if (!current.trim()) return true;
  if (rata.scadenza) {
    return sameText(current, suggestedMomento({
      due_rule: rata.scadenza,
      due_days: rata.giorni != null && String(rata.giorni) !== '' ? toNumber(rata.giorni) : null,
      due_date: typeof rata.data === 'string' && rata.data ? rata.data : null,
      milestone: typeof rata.fase === 'string' ? rata.fase : null,
    }));
  }
  const inferred = effectiveRule(rata, position);
  return inferred.due_rule !== 'milestone' && sameText(current, suggestedMomento(inferred));
}

/** La rata con la regola corrente scritta nei campi espliciti (chiavi sconosciute incluse). */
export function materializeRule(rata: TemplateRata, position: number): TemplateRata {
  if (rata.scadenza) return { ...rata };
  const rule = effectiveRule(rata, position);
  const next: TemplateRata = { ...rata, scadenza: rule.due_rule };
  if (rule.due_rule === 'days_after_sign') next.giorni = rule.due_days ?? 0;
  if (rule.due_rule === 'date' && rule.due_date) next.data = rule.due_date;
  if (rule.due_rule === 'milestone' && rule.milestone) next.fase = rule.milestone;
  return next;
}

/**
 * Applica una modifica della regola (o dei suoi campi) a una rata, tenendo
 * le chiavi sconosciute. La regola corrente viene prima resa esplicita (una
 * rata dedotta dal testo non cambia regola se poi si cambia il testo), poi
 * `momento` si aggiorna solo se non è stato scritto a mano.
 */
export function updateRataRule(
  rata: TemplateRata,
  position: number,
  patch: { scadenza?: DueRule; giorni?: number | null; data?: string; fase?: string },
): TemplateRata {
  const followSuggestion = hasSuggestedMomento(rata, position);
  const next: TemplateRata = materializeRule(rata, position);
  if (patch.scadenza !== undefined) next.scadenza = patch.scadenza;
  if ('giorni' in patch) {
    if (patch.giorni == null) delete next.giorni;
    else next.giorni = patch.giorni;
  }
  if (patch.data !== undefined) next.data = patch.data;
  if (patch.fase !== undefined) next.fase = patch.fase;

  // Campi della nuova regola: valori sensati di partenza.
  if (patch.scadenza === 'days_after_sign' && next.giorni == null) next.giorni = 30;
  if (patch.scadenza === 'milestone' && !String(next.fase ?? '').trim()) next.fase = 'Alla consegna';

  // Campi delle altre regole: via, così il documento salvato resta pulito.
  if (next.scadenza !== 'days_after_sign') delete next.giorni;
  if (next.scadenza !== 'date') delete next.data;
  if (next.scadenza !== 'milestone') delete next.fase;

  if (followSuggestion && next.scadenza) {
    next.momento = suggestedMomento({
      due_rule: next.scadenza,
      due_days: next.giorni ?? null,
      due_date: next.data || null,
      milestone: next.fase ?? null,
    });
  }
  return next;
}

/** Testo libero della rata: la regola resta quella di prima (non si deduce più dal testo). */
export function updateRataMomento(rata: TemplateRata, position: number, momento: string): TemplateRata {
  return { ...materializeRule(rata, position), momento };
}

/** Nuova rata: la prima alla firma, le successive alla consegna; % = quanto manca a 100. */
export function newRata(existing: TemplateRata[]): TemplateRata {
  const sum = existing.reduce((s, r) => s + (toNumber(r.percentuale) > 0 ? toNumber(r.percentuale) : 0), 0);
  const remaining = round4(Math.max(0, 100 - sum));
  if (!existing.length) return { percentuale: 100, momento: 'Alla firma', scadenza: 'on_sign' };
  return { percentuale: remaining, momento: 'Alla consegna', scadenza: 'milestone', fase: 'Alla consegna' };
}

// ─── Importi ───────────────────────────────

export interface OptionPreviewRata {
  /** Indice nella lista `rate` del template. */
  index: number;
  /** Posizione tra le rate che l'API tiene (percentuale > 0): conta per la deduzione dal testo. */
  position: number;
  percent: number;
  /** null: rata a 0% (l'API la scarta). */
  amount_cents: number | null;
  rule: EffectiveRule;
  problem: string | null;
}

export interface OptionPreview {
  /** Totale che il cliente paga con questa modalità (centesimi). */
  base_cents: number;
  bollo_cents: number;
  /** Somma delle percentuali delle rate (> 0). */
  percent_sum: number;
  /** Nessuna rata nel template: pagamento unico alla firma. */
  single_payment: boolean;
  /** Le rate sommano al 100% (o non ce ne sono). */
  sum_ok: boolean;
  /** Sconto % e importo fisso entrambi indicati. */
  discount_and_amount: boolean;
  rate: OptionPreviewRata[];
}

/**
 * Importi di una modalità del template, rata per rata. Stessa formula di
 * optionAmounts dell'API, applicata alle rate che planFromTemplate tiene
 * (percentuale > 0); a somma sbagliata ogni rata è la sua quota senza
 * correzione dell'arrotondamento (l'API non ne crea nessuna).
 */
export function previewOption(totalEuro: number, m: Partial<TemplateModalita>, stamp: StampSettings): OptionPreview {
  const totalCents = Math.round(totalEuro * 100);
  const bollo = stampCents(totalEuro, stamp);
  const importo = toNumber(m.importo);
  const discount = Math.min(Math.max(toNumber(m.sconto_percentuale), 0), 99.99);
  const amountCents = importo > 0 ? Math.round(importo * 100) : null;
  const base = amountCents
    ? amountCents
    : discount > 0
      ? Math.round(totalCents * (1 - discount / 100)) + bollo
      : totalCents + bollo;

  const rates = Array.isArray(m.rate) ? m.rate : [];
  const kept = rates
    .map((r, index) => ({ r, index }))
    .filter(({ r }) => toNumber(r?.percentuale) > 0);
  const sum = kept.reduce((s, { r }) => s + toNumber(r.percentuale), 0);
  const sumOk = !rates.length || Math.abs(sum - 100) <= SUM_TOLERANCE;

  let allocated = 0;
  const amountByIndex = new Map<number, number>();
  kept.forEach(({ r, index }, i) => {
    const pct = toNumber(r.percentuale);
    const last = i === kept.length - 1;
    const amount = sumOk && last ? base - allocated : Math.round((base * pct) / 100);
    allocated += amount;
    amountByIndex.set(index, amount);
  });

  return {
    base_cents: base,
    bollo_cents: amountCents ? 0 : bollo,
    percent_sum: round4(sum),
    single_payment: !rates.length,
    sum_ok: sumOk,
    discount_and_amount: discount > 0 && importo > 0,
    rate: rates.map((r, index) => {
      const keptAt = kept.findIndex((k) => k.index === index);
      const position = keptAt >= 0 ? keptAt : index;
      return {
        index,
        position,
        percent: toNumber(r?.percentuale),
        amount_cents: amountByIndex.get(index) ?? null,
        rule: effectiveRule(r ?? {}, position),
        problem: ruleProblem(r ?? {}),
      };
    }),
  };
}

/** Problemi bloccanti di una modalità (per l'avviso al salvataggio). */
export function optionProblems(totalEuro: number, m: Partial<TemplateModalita>, stamp: StampSettings): string[] {
  const p = previewOption(totalEuro, m, stamp);
  const out: string[] = [];
  if (!p.sum_ok) out.push(`le rate sommano al ${formatPercent(p.percent_sum)}%`);
  if (p.discount_and_amount) out.push('sconto e importo fisso insieme');
  if (p.rate.some((r) => r.problem)) out.push('una scadenza è incompleta');
  return out;
}

// ─── Descrizioni ───────────────────────────────

/** Scadenza di una rata del piano: "alla firma", "entro 30 giorni dalla firma", "entro il 15 gennaio 2027", "Alla consegna". */
export function describeDue(inst: { due_rule: DueRule | string; due_days?: number | null; due_date?: string | null; milestone?: string | null }): string {
  switch (inst.due_rule) {
    case 'on_sign':
      return 'alla firma';
    case 'days_after_sign': {
      const n = Number(inst.due_days ?? 0);
      return n <= 0 ? 'alla firma' : `entro ${plural(n, 'giorno', 'giorni')} dalla firma`;
    }
    case 'date':
      return inst.due_date ? `entro il ${formatPlanDate(inst.due_date)}` : 'alla data indicata';
    case 'milestone':
      return inst.milestone?.trim() || 'a una fase del lavoro';
    default:
      return '';
  }
}

/** La descrizione della scadenza solo se aggiunge qualcosa al nome della rata. */
export function dueHint(label: string, inst: Parameters<typeof describeDue>[0]): string | null {
  const due = describeDue(inst);
  return due && !sameText(due, label) ? due : null;
}
