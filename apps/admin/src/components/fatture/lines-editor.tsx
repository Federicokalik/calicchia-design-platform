import { Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatCents, parseEuroToCents } from '@/lib/money';
import { parseQuantity, previewTotals } from '@/lib/einvoices';
import type { useLineDrafts } from './lines';

/** Editor delle righe di servizio: descrizione, quantità, prezzo in euro, importo. */
export function LinesEditor({
  state,
  disabled = false,
}: {
  state: ReturnType<typeof useLineDrafts>;
  disabled?: boolean;
}) {
  const { lines, update, add, remove } = state;
  return (
    <div className="space-y-2">
      <div className="hidden grid-cols-[1fr_72px_112px_96px_36px] gap-2 px-0.5 text-xs text-muted-foreground sm:grid">
        <span>Descrizione</span>
        <span>Quantità</span>
        <span>Prezzo (€)</span>
        <span className="text-right">Importo</span>
        <span className="sr-only">Rimuovi</span>
      </div>
      {lines.map((l, i) => {
        const q = parseQuantity(l.quantity);
        const c = parseEuroToCents(l.price);
        const amount = q !== null && c !== null ? Math.round(q * c) : null;
        return (
          <div
            key={l.key}
            className="grid grid-cols-[72px_1fr_36px] gap-2 rounded-sm border p-2 sm:grid-cols-[1fr_72px_112px_96px_36px] sm:border-0 sm:p-0"
          >
            <Input
              aria-label={`Descrizione riga ${i + 1}`}
              placeholder="Descrizione del servizio"
              value={l.description}
              disabled={disabled}
              onChange={(e) => update(l.key, { description: e.target.value })}
              className="col-span-3 sm:col-span-1"
            />
            <Input
              aria-label={`Quantità riga ${i + 1}`}
              inputMode="decimal"
              value={l.quantity}
              disabled={disabled}
              onChange={(e) => update(l.key, { quantity: e.target.value })}
            />
            <Input
              aria-label={`Prezzo unitario in euro riga ${i + 1}`}
              inputMode="decimal"
              placeholder="0,00"
              value={l.price}
              disabled={disabled}
              onChange={(e) => update(l.key, { price: e.target.value })}
            />
            <span className="hidden self-center text-right text-sm tabular-nums sm:block">
              {amount === null ? '—' : formatCents(amount)}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-10 w-9"
              aria-label={`Rimuovi riga ${i + 1}`}
              disabled={disabled || lines.length === 1}
              onClick={() => remove(l.key)}
            >
              <X />
            </Button>
          </div>
        );
      })}
      <Button type="button" variant="outline" size="sm" onClick={add} disabled={disabled}>
        <Plus /> Aggiungi riga
      </Button>
    </div>
  );
}

/** Anteprima dei totali: servizi, rivalsa del bollo, totale. */
export function TotalsPreview({ servicesCents, note }: { servicesCents: number; note?: string }) {
  const t = previewTotals(servicesCents);
  return (
    <div className="space-y-1 rounded-sm border bg-muted/30 px-3 py-2 text-sm">
      <div className="flex justify-between gap-3">
        <span className="text-muted-foreground">Servizi</span>
        <span className="tabular-nums">{formatCents(t.subtotal)}</span>
      </div>
      <div className="flex justify-between gap-3">
        <span className="text-muted-foreground">Rivalsa imposta di bollo</span>
        <span className="tabular-nums">{t.stamp ? formatCents(t.stamp) : '—'}</span>
      </div>
      <div className="flex justify-between gap-3 border-t pt-1 font-medium">
        <span>Totale</span>
        <span className="tabular-nums">{formatCents(t.total)}</span>
      </div>
      <p className="pt-0.5 text-[11px] text-muted-foreground">
        {note ?? 'Stima: in forfettario il bollo da 2 € si aggiunge sopra 77,47 € di servizi. Il totale definitivo lo calcola il gestionale al salvataggio.'}
      </p>
    </div>
  );
}
