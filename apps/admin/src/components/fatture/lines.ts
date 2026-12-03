import { useState } from 'react';
import { centsToInput, parseEuroToCents } from '@/lib/money';
import { formatQuantity, parseQuantity, serviceLines, type EInvoiceLine, type LineInput } from '@/lib/einvoices';

export interface LineDraft {
  key: number;
  description: string;
  quantity: string;
  price: string;
}

let nextKey = 1;
const blank = (): LineDraft => ({ key: nextKey++, description: '', quantity: '1', price: '' });

export function draftsFromLines(lines: EInvoiceLine[] | undefined): LineDraft[] {
  const services = serviceLines(lines ?? []);
  if (!services.length) return [blank()];
  return services.map((l) => ({
    key: nextKey++,
    description: l.description,
    quantity: formatQuantity(l.quantity),
    price: centsToInput(l.unit_price_cents),
  }));
}

/** Stato delle righe con aggiunta, modifica e rimozione. */
export function useLineDrafts(initial: () => LineDraft[]) {
  const [lines, setLines] = useState<LineDraft[]>(initial);
  return {
    lines,
    setLines,
    update: (key: number, patch: Partial<LineDraft>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l))),
    add: () => setLines((ls) => [...ls, blank()]),
    remove: (key: number) => setLines((ls) => (ls.length > 1 ? ls.filter((l) => l.key !== key) : ls)),
  };
}

export interface ParsedLines {
  lines: LineInput[];
  servicesCents: number;
  error: string | null;
}

/**
 * Righe digitate → righe per l'API (prezzi in centesimi interi). Le righe
 * del tutto vuote si ignorano; una riga a metà è un errore che la nomina.
 */
export function parseLineDrafts(drafts: LineDraft[]): ParsedLines {
  const lines: LineInput[] = [];
  let servicesCents = 0;
  let error: string | null = null;
  drafts.forEach((d, i) => {
    const description = d.description.trim();
    const empty = !description && !d.price.trim();
    if (empty) return;
    const n = i + 1;
    const quantity = parseQuantity(d.quantity);
    const cents = parseEuroToCents(d.price);
    if (!description) error ??= `Riga ${n}: manca la descrizione`;
    else if (quantity === null) error ??= `Riga ${n}: quantità non valida`;
    else if (cents === null) error ??= `Riga ${n}: prezzo non valido`;
    if (!description || quantity === null || cents === null) return;
    lines.push({ description, quantity, unit_price_cents: cents });
    servicesCents += Math.round(quantity * cents);
  });
  if (!error && lines.length === 0) error = 'Aggiungi almeno una riga con descrizione e prezzo';
  return { lines, servicesCents, error };
}
