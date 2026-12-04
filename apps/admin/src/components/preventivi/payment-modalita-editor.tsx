import { AlertTriangle, CheckCircle2, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { formatCents } from '@/lib/money';
import {
  DUE_RULES, DUE_RULE_LABELS, formatPercent, newRata, previewOption,
  toNumber, updateRataMomento, updateRataRule,
  type DueRule, type StampSettings, type TemplateModalita, type TemplateRata,
} from '@/lib/payment-plan';

const MAX_OPTIONS = 6;
const MAX_RATE = 12;

interface Props {
  modalita: TemplateModalita[];
  onChange: (next: TemplateModalita[]) => void;
  /** Totale del preventivo in euro (base degli importi). */
  totalEuro: number;
  stamp: StampSettings;
  disabled?: boolean;
}

function uid() { return Math.random().toString(36).slice(2, 10); }

/** Numero da un input: '' → undefined (campo tolto), altrimenti il valore. */
function numberInput(value: string): number | undefined {
  if (value.trim() === '') return undefined;
  const n = toNumber(value);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Editor delle modalità di pagamento (sezione "pagamento" del documento o
 * pagamento_custom dei documenti su misura). Ogni rata ha percentuale,
 * regola di scadenza (scadenza/giorni/data/fase) e testo per il PDF
 * (momento); per ogni modalità mostra in diretta somma delle percentuali e
 * importi, con la stessa formula dell'API. Le chiavi sconosciute delle
 * modalità e delle rate restano: ogni modifica parte da `{ ...oggetto }`.
 */
export function PaymentModalitaEditor({ modalita, onChange, totalEuro, stamp, disabled }: Props) {
  const list = Array.isArray(modalita) ? modalita : [];

  const setOption = (mi: number, next: TemplateModalita) => {
    onChange(list.map((m, i) => (i === mi ? next : m)));
  };
  const setRate = (mi: number, rate: TemplateRata[]) => {
    setOption(mi, { ...list[mi], rate });
  };

  return (
    <div className="space-y-3">
      {list.map((rawOption, mi) => {
        const m: TemplateModalita = { ...rawOption, rate: Array.isArray(rawOption.rate) ? rawOption.rate : [] };
        const preview = previewOption(totalEuro, m, stamp);
        const sconto = toNumber(m.sconto_percentuale);
        const importo = toNumber(m.importo);
        const both = preview.discount_and_amount;
        const nameMissing = !String(m.nome ?? '').trim();

        return (
          <div key={m.id ?? mi} className="rounded border p-3 space-y-2.5 bg-muted/20">
            {/* Nome, consigliata, elimina */}
            <div className="flex items-center gap-2">
              <Input
                className={cn('flex-1 h-7 text-xs', nameMissing && 'border-amber-500/60')}
                value={m.nome ?? ''}
                disabled={disabled}
                placeholder="Nome della modalità (es. Saldo anticipato)"
                aria-label="Nome della modalità"
                onChange={(e) => setOption(mi, { ...m, nome: e.target.value })}
              />
              <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground shrink-0" title="Mostrata come consigliata e preselezionata nella pagina di firma">
                <Switch
                  checked={m.consigliata === true}
                  disabled={disabled}
                  onCheckedChange={(v) => {
                    const next = { ...m };
                    if (v) next.consigliata = true;
                    else delete next.consigliata;
                    setOption(mi, next);
                  }}
                />
                Consigliata
              </label>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0"
                disabled={disabled}
                aria-label="Elimina modalità"
                onClick={() => onChange(list.filter((_, j) => j !== mi))}
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            </div>

            {/* Sconto XOR importo fisso, metodo, nota */}
            <div className="grid grid-cols-2 sm:grid-cols-[6rem_7.5rem_1fr] gap-2">
              <div className="space-y-0.5">
                <Label className="text-[10px] text-muted-foreground">Sconto %</Label>
                <Input
                  className={cn('h-7 text-xs', both && 'border-destructive')}
                  type="number"
                  min={0}
                  max={99.99}
                  step="0.01"
                  value={sconto > 0 ? sconto : ''}
                  placeholder="0"
                  disabled={disabled || (importo > 0 && !both)}
                  title={importo > 0 && !both ? 'Con un importo fisso lo sconto non si applica: togli l\'importo per usare lo sconto' : 'Sconto sul totale (il bollo si aggiunge dopo)'}
                  onChange={(e) => {
                    const v = numberInput(e.target.value);
                    setOption(mi, { ...m, sconto_percentuale: v == null ? 0 : Math.min(Math.max(v, 0), 99.99) });
                  }}
                />
              </div>
              <div className="space-y-0.5">
                <Label className="text-[10px] text-muted-foreground">Importo fisso €</Label>
                <Input
                  className={cn('h-7 text-xs', both && 'border-destructive')}
                  type="number"
                  min={0}
                  step="0.01"
                  value={importo > 0 ? importo : ''}
                  placeholder="opzionale"
                  disabled={disabled || (sconto > 0 && !both)}
                  title={sconto > 0 && !both ? 'Con uno sconto l\'importo fisso non si applica: togli lo sconto per usarlo' : 'Totale di questa modalità, bollo compreso (es. rate con costo maggiorato)'}
                  onChange={(e) => {
                    const v = numberInput(e.target.value);
                    const next = { ...m };
                    if (v == null || v <= 0) delete next.importo;
                    else next.importo = v;
                    setOption(mi, next);
                  }}
                />
              </div>
              <div className="space-y-0.5 col-span-2 sm:col-span-1">
                <Label className="text-[10px] text-muted-foreground">Metodo</Label>
                <Input
                  className="h-7 text-xs"
                  value={m.metodo ?? ''}
                  disabled={disabled}
                  placeholder="bonifico · carta · PayPal · Klarna"
                  onChange={(e) => setOption(mi, { ...m, metodo: e.target.value })}
                />
              </div>
            </div>
            {both && (
              <p className="flex items-center gap-1 text-[11px] text-destructive">
                <AlertTriangle className="h-3 w-3 shrink-0" />
                Indica lo sconto oppure l'importo fisso, non entrambi: vale l'importo fisso.
              </p>
            )}
            <Input
              className="h-7 text-xs"
              value={m.nota ?? ''}
              disabled={disabled}
              placeholder="Nota per il cliente (opzionale)"
              aria-label="Nota per il cliente"
              onChange={(e) => setOption(mi, { ...m, nota: e.target.value })}
            />

            {/* Rate */}
            <div className="space-y-1.5 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                {/* Non "Rate" da solo: il traduttore del DOM lo prende per l'inglese e lo cambia in "Tariffa". */}
                <Label className="text-[10px]">Rate di pagamento</Label>
                {!preview.single_payment && (
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 text-[10px] font-medium tabular-nums',
                      preview.sum_ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive',
                    )}
                  >
                    {preview.sum_ok ? <CheckCircle2 className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
                    {preview.sum_ok
                      ? 'Totale 100%'
                      : `Totale ${formatPercent(preview.percent_sum)}%: deve fare 100%`}
                  </span>
                )}
                <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
                  Il cliente paga <b className="text-foreground">{formatCents(preview.base_cents)}</b>
                  {preview.bollo_cents > 0 && ` (bollo ${formatCents(preview.bollo_cents)} incluso)`}
                </span>
              </div>

              {preview.single_payment ? (
                <p className="text-[11px] text-muted-foreground">
                  Nessuna rata: pagamento unico alla firma di {formatCents(preview.base_cents)}.
                </p>
              ) : (
                m.rate.map((r, ri) => {
                  const row = preview.rate[ri];
                  const rule = row.rule;
                  const shownRule: DueRule = r.scadenza ?? rule.due_rule;
                  const setRata = (next: TemplateRata) => setRate(mi, m.rate.map((x, j) => (j === ri ? next : x)));
                  return (
                    <div key={ri} className="space-y-1">
                      <div className="flex items-center gap-1.5">
                        <div className="relative w-[4.5rem] shrink-0">
                          <Input
                            className={cn('h-7 pr-5 text-[11px] tabular-nums', !preview.sum_ok && 'border-destructive/60')}
                            type="number"
                            min={0}
                            max={100}
                            step="0.01"
                            value={r.percentuale ?? ''}
                            disabled={disabled}
                            aria-label={`Percentuale rata ${ri + 1}`}
                            onChange={(e) => setRata({ ...r, percentuale: numberInput(e.target.value) ?? 0 })}
                          />
                          <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground">%</span>
                        </div>
                        <Select
                          value={shownRule}
                          disabled={disabled}
                          onValueChange={(v) => setRata(updateRataRule(r, row.position, { scadenza: v as DueRule }))}
                        >
                          <SelectTrigger
                            className="h-7 w-[11.5rem] shrink-0 text-[11px]"
                            aria-label={`Scadenza rata ${ri + 1}`}
                            title={r.scadenza ? undefined : 'Dedotta dal testo: sceglila per fissarla'}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {DUE_RULES.map((rule) => (
                              <SelectItem key={rule} value={rule} className="text-xs">{DUE_RULE_LABELS[rule]}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {shownRule === 'days_after_sign' && (
                          <div className="flex items-center gap-1 shrink-0">
                            <Input
                              className={cn('h-7 w-16 text-[11px] tabular-nums', row.problem && 'border-destructive')}
                              type="number"
                              min={0}
                              max={3650}
                              step={1}
                              value={r.scadenza ? (r.giorni ?? '') : (rule.due_days ?? '')}
                              disabled={disabled}
                              aria-label={`Giorni dalla firma, rata ${ri + 1}`}
                              onChange={(e) => {
                                const v = numberInput(e.target.value);
                                setRata(updateRataRule(r, row.position, { giorni: v == null ? null : Math.max(0, Math.round(v)) }));
                              }}
                            />
                            <span className="text-[10px] text-muted-foreground">giorni</span>
                          </div>
                        )}
                        {shownRule === 'date' && (
                          <Input
                            className={cn('h-7 w-[8.5rem] shrink-0 text-[11px]', row.problem && 'border-destructive')}
                            type="date"
                            value={typeof r.data === 'string' ? r.data : ''}
                            disabled={disabled}
                            aria-label={`Data di scadenza, rata ${ri + 1}`}
                            onChange={(e) => setRata(updateRataRule(r, row.position, { data: e.target.value }))}
                          />
                        )}
                        {shownRule === 'milestone' && (
                          <Input
                            className={cn('h-7 min-w-[7rem] flex-1 text-[11px]', row.problem && 'border-destructive')}
                            value={r.scadenza ? String(r.fase ?? '') : (rule.milestone ?? '')}
                            disabled={disabled}
                            placeholder="Alla consegna"
                            aria-label={`Fase del lavoro, rata ${ri + 1}`}
                            onChange={(e) => setRata(updateRataRule(r, row.position, { fase: e.target.value }))}
                          />
                        )}
                        {shownRule !== 'milestone' && <span className="flex-1" aria-hidden />}
                        <span
                          className={cn(
                            'ml-auto w-[5.5rem] shrink-0 text-right text-[11px] font-medium tabular-nums',
                            (!preview.sum_ok || row.amount_cents == null) && 'text-muted-foreground',
                          )}
                        >
                          {row.amount_cents == null ? '—' : formatCents(row.amount_cents)}
                        </span>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6 shrink-0"
                          disabled={disabled}
                          aria-label={`Elimina rata ${ri + 1}`}
                          onClick={() => setRate(mi, m.rate.filter((_, j) => j !== ri))}
                        >
                          <Trash2 className="h-2.5 w-2.5" />
                        </Button>
                      </div>
                      <div className="flex items-center gap-1.5 pl-[5rem]">
                        <span className="shrink-0 text-[10px] text-muted-foreground">Nel documento</span>
                        <Input
                          className="h-7 flex-1 text-[11px]"
                          value={r.momento ?? ''}
                          disabled={disabled}
                          placeholder="es. Alla firma"
                          aria-label={`Testo della rata ${ri + 1} nel documento`}
                          title="Testo mostrato nel PDF accanto alla rata"
                          onChange={(e) => setRata(updateRataMomento(r, row.position, e.target.value))}
                        />
                      </div>
                      {row.problem && <p className="pl-1 text-[10px] text-destructive">{row.problem}</p>}
                    </div>
                  );
                })
              )}
              {m.rate.length < MAX_RATE && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-5 text-[10px]"
                  disabled={disabled}
                  onClick={() => setRate(mi, [...m.rate, newRata(m.rate)])}
                >
                  + rata
                </Button>
              )}
            </div>
          </div>
        );
      })}

      {list.length < MAX_OPTIONS ? (
        <Button
          variant="ghost"
          size="sm"
          className="h-6 text-xs"
          disabled={disabled}
          onClick={() => onChange([...list, { id: uid(), nome: '', sconto_percentuale: 0, rate: [] }])}
        >
          <Plus className="h-3 w-3 mr-1" /> Aggiungi modalità
        </Button>
      ) : (
        <p className="text-[11px] text-muted-foreground">Al massimo {MAX_OPTIONS} modalità.</p>
      )}
      {list.length > 1 && (
        <p className="text-[11px] text-muted-foreground">
          Con più modalità il cliente ne sceglie una quando firma; le sue rate diventano le rate del progetto.
        </p>
      )}
    </div>
  );
}
