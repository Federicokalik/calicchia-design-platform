import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ExternalLink, FileText, History, Loader2, Upload, X } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SectionCard } from '@/components/money/money-ui';
import { CustomerPicker, type PickedCustomer } from '@/components/money/pickers';
import { useConfirm } from '@/hooks/use-confirm';
import { cn } from '@/lib/utils';
import { formatCents, plural } from '@/lib/money';
import { einvoiceApi, type PaperItem, type PaperPreview, type PaperResult, type PaperRow } from '@/lib/einvoices';
import { Notice } from './fatture-ui';

const ACCEPTED = /\.(pdf|zip)$/i;

/** Riga modificabile dell'anteprima. */
interface Draft {
  include: boolean;
  number: string;
  date: string;
  total: string;
  stamp: string;
  customer: PickedCustomer | null;
  newName: string;
  newVat: string;
}

const STAMP_DEFAULT = '2,00';

/** "1.100,50" o "1100.5" → centesimi; null se non è un importo. */
function parseEuro(v: string): number | null {
  const t = v.trim().replace(/\s|€/g, '');
  if (!t) return null;
  const normalized = /,\d{1,2}$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  const n = Number(normalized);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

const centsToInput = (c: number | null | undefined) => (c == null ? '' : (c / 100).toLocaleString('it-IT', { minimumFractionDigits: 2 }));

function draftFrom(it: PaperItem): Draft {
  return {
    include: it.action === 'import',
    number: it.number ?? '',
    date: it.date ?? '',
    total: centsToInput(it.total_cents),
    stamp: it.stamp_duty_cents ? centsToInput(it.stamp_duty_cents) : '',
    customer: it.customer_id ? { id: it.customer_id, name: it.customer_name ?? '' } : null,
    newName: it.new_customer?.name ?? it.customer_name ?? '',
    newVat: it.new_customer?.vat_number ?? '',
  };
}

/** Problemi di una riga inclusa, in parole semplici. */
function rowProblem(d: Draft): string | null {
  if (!d.number.trim()) return 'manca il numero';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return 'manca la data';
  if (!d.number.includes(d.date.slice(0, 4))) return "l'anno della data non è quello del numero";
  const total = parseEuro(d.total);
  if (!total) return 'manca il totale';
  const stamp = d.stamp.trim() ? parseEuro(d.stamp) : 0;
  if (stamp == null || stamp >= total) return 'bollo non valido';
  if (!d.customer && !d.newName.trim()) return 'manca il cliente';
  return null;
}

/**
 * Import delle fatture cartacee (PDF) degli anni senza obbligo di fattura
 * elettronica. Numero e cliente vengono dal nome del file; data, totale e
 * bollo si confermano qui, guardando il PDF (il testo delle scansioni non è
 * affidabile). Si importa tutto insieme o niente.
 */
export function PaperImport() {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [preview, setPreview] = useState<PaperPreview | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [result, setResult] = useState<PaperResult | null>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});

  // Anteprima del PDF nel browser: i PDF caricati (non quelli dentro uno zip).
  const pdfUrls = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of files) if (/\.pdf$/i.test(f.name)) map.set(f.name, URL.createObjectURL(f));
    return map;
  }, [files]);
  useEffect(() => () => { for (const url of pdfUrls.values()) URL.revokeObjectURL(url); }, [pdfUrls]);

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    const incoming = Array.from(list);
    const ok = incoming.filter((f) => ACCEPTED.test(f.name));
    if (ok.length < incoming.length) toast.warning(`${incoming.length - ok.length} file ignorati: servono .pdf o .zip`);
    if (!ok.length) return;
    setFiles((cur) => {
      const names = new Set(cur.map((f) => `${f.name}:${f.size}`));
      return [...cur, ...ok.filter((f) => !names.has(`${f.name}:${f.size}`))];
    });
    setPreview(null);
    setResult(null);
  };

  const previewMutation = useMutation({
    mutationFn: () => einvoiceApi.paperPreview(files),
    onSuccess: (res) => {
      setPreview(res);
      setDrafts(Object.fromEntries(res.items.map((it) => [it.sha256, draftFrom(it)])));
      setProblems({});
    },
    onError: (err: Error) => toast.error(err.message || 'Anteprima non riuscita'),
  });

  const rows = useMemo<PaperRow[]>(() => {
    if (!preview) return [];
    return preview.items.flatMap((it) => {
      const d = drafts[it.sha256];
      if (!d?.include || rowProblem(d)) return [];
      const stamp = d.stamp.trim() ? parseEuro(d.stamp) ?? 0 : 0;
      return [{
        sha256: it.sha256,
        number: d.number.trim(),
        date: d.date,
        total_cents: parseEuro(d.total)!,
        stamp_duty_cents: stamp,
        ...(d.customer
          ? { customer_id: d.customer.id }
          : { new_customer: { name: d.newName.trim(), vat_number: d.newVat.trim() || null, kind: it.new_customer?.kind } }),
      }];
    });
  }, [preview, drafts]);

  const included = preview?.items.filter((it) => drafts[it.sha256]?.include) ?? [];
  const incomplete = included.filter((it) => rowProblem(drafts[it.sha256]));

  const applyMutation = useMutation({
    mutationFn: () => einvoiceApi.paperApply(files, rows),
    onSuccess: (res) => {
      setResult(res);
      setPreview(null);
      setFiles([]);
      setProblems({});
      queryClient.invalidateQueries({ queryKey: ['einvoices'] });
      toast.success(`${plural(res.imported, 'fattura cartacea importata', 'fatture cartacee importate')}${res.customers_created ? `, ${plural(res.customers_created, 'cliente creato', 'clienti creati')}` : ''}`);
    },
    onError: (err: Error & { details?: { problems?: Array<{ sha256: string; reason: string }> } }) => {
      const list = err.details?.problems ?? [];
      setProblems(Object.fromEntries(list.map((p) => [p.sha256, p.reason])));
      toast.error(err.message || 'Import non riuscito: nessuna fattura importata');
    },
  });

  const set = (sha: string, patch: Partial<Draft>) => {
    setDrafts((cur) => ({ ...cur, [sha]: { ...cur[sha], ...patch } }));
    setProblems((cur) => { const next = { ...cur }; delete next[sha]; return next; });
  };

  const run = async () => {
    const ok = await confirm({
      title: `Importare ${plural(rows.length, 'fattura cartacea', 'fatture cartacee')}?`,
      description: 'Entrano come "importate", con il PDF originale allegato, nella loro serie di numerazione (es. 1-2022), separata da quella elettronica. Si importano tutte insieme: se una ha un problema non entra nessuna.',
      confirmText: 'Importa',
      variant: 'default',
    });
    if (ok) applyMutation.mutate();
  };

  const busy = previewMutation.isPending || applyMutation.isPending;

  return (
    <div className="space-y-4">
      <div className="rounded-sm border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
        Fatture cartacee degli anni senza obbligo di fattura elettronica: PDF o zip di PDF.
        Numero e cliente si leggono dal nome del file (es. <em>Fattura 7-2022 Nome Cliente.pdf</em>);
        data, totale e bollo li confermi tu guardando il PDF.
      </div>

      {result && (
        <SectionCard icon={CheckCircle2} title="Import completato" actions={<Button size="sm" variant="ghost" onClick={() => setResult(null)}>Chiudi</Button>}>
          <p className="px-4 py-3 text-sm">
            <strong className="font-medium">{result.imported}</strong> fatture cartacee importate
            {result.customers_created > 0 && <> · <strong className="font-medium">{result.customers_created}</strong> clienti creati (completa email e telefono dalla scheda)</>}
          </p>
        </SectionCard>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".pdf,.zip,application/pdf,application/zip"
          className="sr-only"
          aria-label="Scegli i PDF da importare"
          onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }}
        />
        <Button size="sm" variant="outline" onClick={() => inputRef.current?.click()} disabled={busy}>
          <Upload /> Scegli PDF o zip
        </Button>
        {files.length > 0 && (
          <>
            <Button size="sm" onClick={() => previewMutation.mutate()} disabled={busy}>
              {previewMutation.isPending ? <Loader2 className="animate-spin" /> : <History />}
              {preview ? 'Rifai l\'anteprima' : 'Anteprima'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setFiles([]); setPreview(null); }} disabled={busy}>Svuota</Button>
          </>
        )}
      </div>

      {files.length > 0 && !preview && (
        <ul className="divide-y rounded-sm border bg-card">
          {files.map((f) => (
            <li key={`${f.name}:${f.size}`} className="flex items-center gap-3 px-3 py-2 text-sm">
              <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Togli ${f.name}`} disabled={busy}
                onClick={() => setFiles((cur) => cur.filter((x) => x !== f))}>
                <X />
              </Button>
            </li>
          ))}
        </ul>
      )}

      {preview && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {preview.counts.import > 0 && <Badge variant="success">Da importare: {preview.counts.import}</Badge>}
            {preview.counts.conflict > 0 && <Badge variant="danger">Da controllare: {preview.counts.conflict}</Badge>}
            {preview.counts.duplicate > 0 && <Badge variant="neutral">Già presenti o copie: {preview.counts.duplicate}</Badge>}
            {preview.counts.skip > 0 && <Badge variant="neutral">Saltati: {preview.counts.skip}</Badge>}
          </div>

          {Object.keys(problems).length > 0 && (
            <Notice tone="danger" title="Nessuna fattura importata">
              <p>Correggi le righe segnate in rosso e riprova.</p>
            </Notice>
          )}

          <ul className="space-y-2">
            {preview.items.map((it) => {
              const d = drafts[it.sha256];
              if (!d) return null;
              const fileName = it.file.split('/').pop() ?? it.file;
              const url = pdfUrls.get(fileName);
              const problem = problems[it.sha256] ?? (d.include ? rowProblem(d) : null);
              const locked = it.action === 'skip' || (it.action === 'duplicate' && it.reason?.startsWith('Già'));
              return (
                <li key={it.sha256} className={cn('rounded-sm border bg-card p-3 space-y-3', !d.include && 'opacity-60', problems[it.sha256] && 'border-status-danger')}>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <label className="flex items-center gap-2">
                      <input type="checkbox" className="h-4 w-4" checked={d.include} disabled={locked}
                        onChange={(e) => set(it.sha256, { include: e.target.checked })} aria-label={`Importa ${fileName}`} />
                      <span className="font-medium truncate max-w-[40ch]" title={it.file}>{fileName}</span>
                    </label>
                    {url && (
                      <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
                        Apri il PDF <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {it.reason && <span className="text-xs text-muted-foreground">· {it.reason}</span>}
                  </div>
                  {d.include && (
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[8rem_10rem_8rem_6rem_1fr]">
                      <label className="space-y-1 text-xs text-muted-foreground">Numero
                        <Input value={d.number} onChange={(e) => set(it.sha256, { number: e.target.value })} className="h-8 tabular-nums" />
                      </label>
                      <label className="space-y-1 text-xs text-muted-foreground">Data
                        <Input type="date" value={d.date} onChange={(e) => set(it.sha256, { date: e.target.value })} className="h-8 tabular-nums" />
                      </label>
                      <label className="space-y-1 text-xs text-muted-foreground">Totale €
                        <Input inputMode="decimal" value={d.total} placeholder="0,00" onChange={(e) => set(it.sha256, { total: e.target.value })} className="h-8 tabular-nums" />
                      </label>
                      <label className="space-y-1 text-xs text-muted-foreground">
                        <span className="flex items-center justify-between">Bollo €
                          {!d.stamp && <button type="button" className="text-primary hover:underline" onClick={() => set(it.sha256, { stamp: STAMP_DEFAULT })}>2,00</button>}
                        </span>
                        <Input inputMode="decimal" value={d.stamp} placeholder="0" onChange={(e) => set(it.sha256, { stamp: e.target.value })} className="h-8 tabular-nums" />
                      </label>
                      <div className="space-y-1 text-xs text-muted-foreground">
                        <span>Cliente</span>
                        {d.customer ? (
                          <CustomerPicker value={d.customer} onChange={(c) => set(it.sha256, { customer: c })} allowClear />
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            <Input value={d.newName} placeholder="Nuovo cliente" onChange={(e) => set(it.sha256, { newName: e.target.value })} className="h-8 min-w-[12rem] flex-1" />
                            <Input value={d.newVat} placeholder="P.IVA (facoltativa)" onChange={(e) => set(it.sha256, { newVat: e.target.value })} className="h-8 w-40" />
                            <CustomerPicker value={null} onChange={(c) => set(it.sha256, { customer: c })} placeholder="…o scegli un cliente" />
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                  {d.include && problem && <p className="text-xs text-status-danger-foreground">{problem}</p>}
                  {d.include && !problem && parseEuro(d.total) != null && (
                    <p className="text-xs text-muted-foreground">
                      {d.customer ? `Cliente: ${d.customer.name}` : `Nuovo cliente: ${d.newName.trim()}`} · totale {formatCents(parseEuro(d.total)!)}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>

          <div className="flex flex-col gap-3 rounded-sm border bg-card p-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm">
              {included.length === 0
                ? 'Nessuna fattura selezionata.'
                : incomplete.length > 0
                  ? `${plural(incomplete.length, 'fattura da completare', 'fatture da completare')} su ${included.length}.`
                  : `${plural(rows.length, 'fattura pronta', 'fatture pronte')} da importare.`}
            </p>
            <Button onClick={run} disabled={busy || rows.length === 0 || incomplete.length > 0}>
              {applyMutation.isPending && <Loader2 className="animate-spin" />}
              Importa
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
