import { useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, FileArchive, History, Loader2, Upload, X } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { ResponsiveTable, type ResponsiveTableColumn } from '@/components/ui/responsive-table';
import { SectionCard } from '@/components/money/money-ui';
import { useConfirm } from '@/hooks/use-confirm';
import { cn } from '@/lib/utils';
import { formatCents, formatDay, plural } from '@/lib/money';
import {
  DOCUMENT_TYPE_LABELS,
  IMPORT_ACTIONS,
  IMPORT_ACTION_ORDER,
  SDI_STATE_LABELS,
  einvoiceApi,
  formatInvoiceNumber,
  type DocumentType,
  type ImportAction,
  type ImportItem,
  type ImportPreview,
  type ImportResult,
} from '@/lib/einvoices';
import { Notice } from './fatture-ui';
import { PaperImport } from './paper-import';

const ACCEPT = '.xml,.p7m,.zip,application/xml,text/xml,application/zip';
const ACCEPTED = /\.(xml|p7m|zip)$/i;
/** Gruppi lunghi e poco interessanti partono chiusi. */
const COLLAPSED: ImportAction[] = ['duplicate', 'received_duplicate', 'skip'];

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toLocaleString('it-IT', { maximumFractionDigits: 1 })} MB`;
}

/** Esempio del formato: il prossimo numero dell'ultimo anno dell'archivio. */
function exampleNumber(preview: ImportPreview, template: string): string {
  const last = preview.next_numbers[preview.next_numbers.length - 1];
  return formatInvoiceNumber(template, last?.next_seq ?? 1, last?.year ?? new Date().getFullYear());
}

const docType = (t?: string) => DOCUMENT_TYPE_LABELS[t as DocumentType] ?? (t ? `Tipo ${t}` : null);

const columns: ResponsiveTableColumn<ImportItem>[] = [
  {
    key: 'doc',
    header: 'Documento',
    primary: true,
    cell: (it) => (
      <div className="min-w-0 lg:max-w-[30ch]">
        <p className="truncate">
          {it.number ? <span className="font-medium tabular-nums">{it.number}</span> : <span className="text-muted-foreground">Senza numero</span>}
          {it.document_type && <span className="text-xs text-muted-foreground"> · {docType(it.document_type)}</span>}
          {it.series && it.series !== '{n}' && <span className="text-xs text-muted-foreground"> · serie <code>{it.series}</code></span>}
        </p>
        <p className="truncate text-xs text-muted-foreground" title={it.file}>{it.file}</p>
      </div>
    ),
  },
  { key: 'date', header: 'Data', cell: (it) => <span className="whitespace-nowrap tabular-nums">{it.date ? formatDay(it.date) : '—'}</span> },
  {
    key: 'counterpart',
    header: 'Controparte',
    cell: (it) => (
      <div className="min-w-0 lg:max-w-[26ch]">
        <p className="truncate">{it.customer_name || it.counterpart || '—'}</p>
        {it.action === 'import' && !it.customer_id && it.new_customer && (
          <p className="truncate text-[11px] text-status-info-foreground">nuovo cliente{it.new_customer.vat_number ? ` · P.IVA ${it.new_customer.vat_number}` : ''}</p>
        )}
        {it.action === 'import' && !it.customer_id && !it.new_customer && it.counterpart && (
          <p className="truncate text-[11px] text-status-warning-foreground">cliente non trovato in anagrafica</p>
        )}
      </div>
    ),
  },
  {
    key: 'total',
    header: 'Totale',
    align: 'right',
    cell: (it) => <span className="tabular-nums">{it.total_cents != null ? formatCents(it.total_cents) : '—'}</span>,
  },
  {
    key: 'notes',
    header: 'Note',
    cell: (it) => {
      const parts: string[] = [];
      if (it.reason) parts.push(it.reason);
      if (it.sdi_state) parts.push(SDI_STATE_LABELS[it.sdi_state] ?? it.sdi_state);
      if (it.payment_ids?.length) parts.push(`abbinata a ${plural(it.payment_ids.length, 'incasso', 'incassi')}`);
      return parts.length ? (
        <span className="block text-xs text-muted-foreground lg:max-w-[36ch]">{parts.join(' · ')}</span>
      ) : (
        <span className="text-xs text-muted-foreground">—</span>
      );
    },
  },
];

/** Import dello storico: fatture elettroniche (XML) o cartacee (PDF). */
export function ImportTab() {
  const [mode, setMode] = useState<'xml' | 'paper'>('xml');
  return (
    <div className="space-y-4">
      <div role="radiogroup" aria-label="Tipo di fatture" className="inline-flex rounded-sm border bg-card p-0.5">
        {([['xml', 'Elettroniche (XML)'], ['paper', 'Cartacee (PDF)']] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={mode === value}
            onClick={() => setMode(value)}
            className={cn('rounded-[2px] px-3 py-1.5 text-sm', mode === value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground')}
          >
            {label}
          </button>
        ))}
      </div>
      {mode === 'xml' ? <XmlImport /> : <PaperImport />}
    </div>
  );
}

/**
 * Import dello storico (Desksite o altro gestionale): XML, .p7m o zip con
 * fatture e ricevute SDI. Prima l'anteprima per azione, poi l'import, con la
 * scelta di continuare il formato dei numeri dell'archivio e di creare i
 * clienti che mancano.
 */
function XmlImport() {
  const confirm = useConfirm();
  const inputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [applyTemplate, setApplyTemplate] = useState(true);
  const [createCustomers, setCreateCustomers] = useState(true);
  const [open, setOpen] = useState<Set<ImportAction>>(new Set());

  const addFiles = (list: FileList | File[] | null) => {
    if (!list) return;
    const incoming = Array.from(list);
    const ok = incoming.filter((f) => ACCEPTED.test(f.name));
    if (ok.length < incoming.length) toast.warning(`${incoming.length - ok.length} file ignorati: servono .xml, .p7m o .zip`);
    if (!ok.length) return;
    setFiles((cur) => {
      const names = new Set(cur.map((f) => `${f.name}:${f.size}`));
      return [...cur, ...ok.filter((f) => !names.has(`${f.name}:${f.size}`))];
    });
    setPreview(null);
    setResult(null);
  };

  const previewMutation = useMutation({
    mutationFn: () => einvoiceApi.importPreview(files),
    onSuccess: (res) => {
      setPreview(res);
      setApplyTemplate(!!res.suggested_template);
      setOpen(new Set());
    },
    onError: (err: Error) => toast.error(err.message || 'Anteprima non riuscita'),
  });

  const applyMutation = useMutation({
    mutationFn: () => einvoiceApi.importApply(files, applyTemplate && !!preview?.suggested_template, createCustomers && newCustomers > 0),
    onSuccess: (res) => {
      setResult(res);
      setPreview(null);
      setFiles([]);
      toast.success(`${plural(res.imported, 'documento importato', 'documenti importati')}, ${plural(res.received_imported, 'fattura passiva', 'fatture passive')}${res.customers_created ? `, ${plural(res.customers_created, 'cliente creato', 'clienti creati')}` : ''}`);
    },
    onError: (err: Error) => toast.error(err.message || 'Import non riuscito'),
  });

  const grouped = useMemo(() => {
    const map = new Map<ImportAction, ImportItem[]>();
    for (const it of preview?.items ?? []) map.set(it.action, [...(map.get(it.action) ?? []), it]);
    return IMPORT_ACTION_ORDER.filter((a) => map.has(a)).map((a) => ({ action: a, items: map.get(a)! }));
  }, [preview]);

  const toImport = (preview?.counts.import ?? 0) + (preview?.counts.received ?? 0);
  /** Clienti distinti da creare (stessa P.IVA, CF o nome = uno). */
  const newCustomers = useMemo(() => {
    const keys = new Set<string>();
    for (const it of preview?.items ?? []) {
      if (it.action !== 'import' || it.customer_id || !it.new_customer) continue;
      const d = it.new_customer;
      keys.add(d.vat_number ? `v:${d.vat_number}` : d.fiscal_code ? `c:${d.fiscal_code}` : `n:${d.name.toLowerCase()}`);
    }
    return keys.size;
  }, [preview]);

  const runImport = async () => {
    if (!preview) return;
    const ok = await confirm({
      title: `Importare ${plural(preview.counts.import, 'documento emesso', 'documenti emessi')} e ${plural(preview.counts.received, 'fattura passiva', 'fatture passive')}?`,
      description:
        'I documenti emessi entrano come "importati" (solo consultazione, con il loro esito SDI) e la numerazione di ogni serie riparte dopo l\'ultimo numero dell\'anno. ' +
        'Doppioni e conflitti vengono saltati.',
      confirmText: 'Importa',
      variant: 'default',
    });
    if (ok) applyMutation.mutate();
  };

  const busy = previewMutation.isPending || applyMutation.isPending;

  return (
    <div className="space-y-4">
      <div className="rounded-sm border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
        Carica l'archivio esportato dal vecchio gestionale (Desksite): file XML, .p7m firmati o uno zip con fatture e ricevute SDI.
        Prima vedi cosa succederà a ogni file, poi decidi: niente entra senza conferma.
      </div>

      {result && (
        <SectionCard
          icon={CheckCircle2}
          title="Import completato"
          actions={<Button size="sm" variant="ghost" onClick={() => setResult(null)}>Chiudi</Button>}
        >
          <div className="space-y-2 px-4 py-3 text-sm">
            <p>
              <strong className="font-medium">{result.imported}</strong> documenti emessi importati ·{' '}
              <strong className="font-medium">{result.received_imported}</strong> fatture passive in Ricevute
            </p>
            {result.template_applied && (
              <p className="text-muted-foreground">
                Formato dei numeri impostato su <code className="rounded-sm bg-muted px-1">{result.template_applied}</code>.
              </p>
            )}
            {result.customers_created > 0 && (
              <p className="text-muted-foreground">{plural(result.customers_created, 'cliente creato', 'clienti creati')} dalle fatture: completa email e telefono dalla scheda.</p>
            )}
            <NextNumbers preview={result} />
          </div>
        </SectionCard>
      )}

      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}
        className={cn(
          'flex flex-col items-start gap-3 rounded-sm border border-dashed border-border-strong bg-card/40 px-5 py-6 transition-colors',
          dragging && 'border-primary bg-primary/5',
        )}
      >
        <FileArchive className="h-5 w-5 text-muted-foreground" />
        <div className="space-y-1">
          <p className="font-display text-base font-medium tracking-tight">Trascina qui i file, o sceglili</p>
          <p className="text-sm text-muted-foreground">Più file insieme: .xml, .p7m, .zip.</p>
        </div>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPT}
          className="sr-only"
          aria-label="Scegli i file da importare"
          onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }}
        />
        <Button size="sm" variant="outline" onClick={() => inputRef.current?.click()} disabled={busy}>
          <Upload /> Scegli file
        </Button>
      </div>

      {files.length > 0 && (
        <div className="space-y-2">
          <ul className="divide-y rounded-sm border bg-card">
            {files.map((f) => (
              <li key={`${f.name}:${f.size}`} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{f.name}</span>
                <span className="text-xs tabular-nums text-muted-foreground">{formatSize(f.size)}</span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  aria-label={`Togli ${f.name}`}
                  disabled={busy}
                  onClick={() => { setFiles((cur) => cur.filter((x) => x !== f)); setPreview(null); }}
                >
                  <X />
                </Button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => previewMutation.mutate()} disabled={busy}>
              {previewMutation.isPending ? <Loader2 className="animate-spin" /> : <History />}
              {preview ? 'Rifai l\'anteprima' : 'Anteprima'}
            </Button>
            <Button variant="ghost" onClick={() => { setFiles([]); setPreview(null); }} disabled={busy}>Svuota</Button>
          </div>
        </div>
      )}

      {preview && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {IMPORT_ACTION_ORDER.filter((a) => preview.counts[a] > 0).map((a) => (
              <Badge key={a} variant={IMPORT_ACTIONS[a].variant}>
                {IMPORT_ACTIONS[a].label}: {preview.counts[a]}
              </Badge>
            ))}
            {preview.receipts > 0 && <Badge variant="outline">{plural(preview.receipts, 'ricevuta SDI letta', 'ricevute SDI lette')}</Badge>}
          </div>

          {preview.suggested_template && (
            <div className="flex items-start gap-3 rounded-sm border bg-card px-4 py-3">
              <Switch id="imp-template" checked={applyTemplate} onCheckedChange={setApplyTemplate} className="mt-0.5" />
              <Label htmlFor="imp-template" className="space-y-1 font-normal">
                <span className="block text-sm font-medium">Continua il formato dei numeri dell'archivio</span>
                <span className="block text-xs text-muted-foreground">
                  Trovato <code className="rounded-sm bg-muted px-1">{preview.suggested_template}</code> (es.{' '}
                  {exampleNumber(preview, preview.suggested_template)}), ora è{' '}
                  <code className="rounded-sm bg-muted px-1">{preview.current_template}</code>. Si cambia anche dopo, in Impostazioni.
                </span>
              </Label>
            </div>
          )}

          {newCustomers > 0 && (
            <div className="flex items-start gap-3 rounded-sm border bg-card px-4 py-3">
              <Switch id="imp-customers" checked={createCustomers} onCheckedChange={setCreateCustomers} className="mt-0.5" />
              <Label htmlFor="imp-customers" className="space-y-1 font-normal">
                <span className="block text-sm font-medium">Crea {plural(newCustomers, 'il cliente mancante', 'i clienti mancanti')}</span>
                <span className="block text-xs text-muted-foreground">
                  Dai dati della fattura: nome, P.IVA o codice fiscale, indirizzo, codice destinatario e PEC. Email e telefono si aggiungono dopo dalla scheda.
                  Se lo spegni, le fatture entrano senza cliente collegato.
                </span>
              </Label>
            </div>
          )}

          <NextNumbers preview={preview} />

          {preview.counts.conflict > 0 && (
            <Notice tone="danger" title="Alcuni numeri si scontrano con fatture già presenti">
              <p>Quei file non vengono importati. Controlla che non siano già stati emessi dal gestionale con lo stesso numero.</p>
            </Notice>
          )}

          {grouped.map(({ action, items }) => {
            const info = IMPORT_ACTIONS[action];
            const collapsed = COLLAPSED.includes(action) && !open.has(action);
            return (
              <SectionCard
                key={action}
                title={
                  <span className="flex items-center gap-2">
                    <Badge variant={info.variant}>{info.label}</Badge>
                    <span className="text-xs font-normal text-muted-foreground">{items.length}</span>
                  </span>
                }
                actions={
                  COLLAPSED.includes(action) ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setOpen((cur) => {
                        const next = new Set(cur);
                        if (next.has(action)) next.delete(action);
                        else next.add(action);
                        return next;
                      })}
                    >
                      {collapsed ? 'Mostra' : 'Nascondi'}
                    </Button>
                  ) : undefined
                }
              >
                <p className="border-b px-4 py-2 text-xs text-muted-foreground">{info.hint}</p>
                {!collapsed && (
                  <div className="p-2 lg:p-0">
                    <ResponsiveTable columns={columns} rows={items} rowKey={(it) => `${it.file}:${it.number ?? ''}`} />
                  </div>
                )}
              </SectionCard>
            );
          })}

          <div className="flex flex-col gap-3 rounded-sm border bg-card p-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm">
              {toImport === 0
                ? 'Niente di nuovo da importare.'
                : `${plural(preview.counts.import, 'documento emesso', 'documenti emessi')} e ${plural(preview.counts.received, 'fattura passiva', 'fatture passive')} da importare.`}
            </p>
            <Button onClick={runImport} disabled={toImport === 0 || busy}>
              {applyMutation.isPending && <Loader2 className="animate-spin" />}
              Importa
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Prossimo numero di ogni anno e serie dopo l'import (le serie coesistono: "1-2023" e "1-2023-FE"). */
function NextNumbers({ preview }: { preview: ImportPreview }) {
  if (!preview.next_numbers.length) return null;
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground">Prossimo numero dopo l'import, per serie</p>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {preview.next_numbers.map((n) => (
          <li key={`${n.year}|${n.series}`} className="tabular-nums">
            {n.year}: <span className="font-medium">{formatInvoiceNumber(n.series, n.next_seq, n.year)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
