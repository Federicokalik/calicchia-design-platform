import { useState, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  Plus, Filter, Send, Eye, CheckCircle2, Clock, XCircle,
  FileSignature, MoreHorizontal, Trash2, Ban, RotateCcw, CalendarX2,
  FileUp, Loader2, Sparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { RowContextMenu, type RowAction } from '@/components/ui/row-context-menu';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  CancelQuoteDialog, ReactivateQuoteDialog, SendQuoteDialog, type QuoteDialogTarget,
} from '@/components/preventivi/quote-dialogs';
import { useTopbar } from '@/hooks/use-topbar';
import { EmptyState } from '@/components/shared/empty-state';
import { apiFetch } from '@/lib/api';
import { useConfirm } from '@/hooks/use-confirm';
import { cn } from '@/lib/utils';
import { LoadingState } from '@/components/shared/loading-state';
import {
  QUOTE_STATUSES, QUOTE_STATUS_META, canCancelQuote, canSendQuote, effectiveQuoteStatus,
  todayRome, validUntilDate, type QuoteStatus,
} from '@/lib/quote-status';

const STATUS_ICONS: Record<QuoteStatus, typeof Clock> = {
  draft: Clock,
  sent: Send,
  viewed: Eye,
  signed: CheckCircle2,
  expired: CalendarX2,
  rejected: XCircle,
  cancelled: Ban,
};

/**
 * Piano di un documento su misura dai campi dell'import: saldo anticipato
 * (importo fisso alla firma) e "N x importo" (N rate uguali, la prima alla
 * firma e le altre ogni 30 giorni; si ritoccano nell'editor). L'import salva
 * solo nome e importo delle modalità: le rate arrivano con il piano strutturato.
 */
function importedPlan(anticipato: number, rate: { n: number; perRata: number | null } | null) {
  const plan: Array<Record<string, unknown>> = [];
  if (anticipato > 0) {
    plan.push({
      label: 'Saldo anticipato unico',
      amount_cents: Math.round(anticipato * 100),
      installments: [{ label: 'Alla firma', percent: 100, due_rule: 'on_sign' }],
    });
  }
  if (rate && rate.n > 1) {
    const share = Math.floor((100 / rate.n) * 10000) / 10000;
    plan.push({
      label: `${rate.n} rate`,
      ...(rate.perRata ? { amount_cents: Math.round(rate.perRata * rate.n * 100) } : {}),
      installments: Array.from({ length: rate.n }, (_, i) => ({
        label: i === 0 ? 'Alla firma' : `A ${30 * i} giorni dalla firma`,
        // L'ultima rata chiude a 100 (le percentuali devono sommare esatte).
        percent: i === rate.n - 1 ? Math.round((100 - share * (rate.n - 1)) * 10000) / 10000 : share,
        ...(i === 0 ? { due_rule: 'on_sign' } : { due_rule: 'days_after_sign', due_days: 30 * i }),
      })),
    });
  }
  return plan;
}

export default function PreventiviPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [statusFilter, setStatusFilter] = useState<'all' | QuoteStatus>('all');
  const [dialog, setDialog] = useState<{ kind: 'send' | 'reactivate' | 'cancel'; target: QuoteDialogTarget } | null>(null);

  // Import dialog state — two modes: Markdown brief (parser/AI) or hand-made HTML document
  const [importOpen, setImportOpen] = useState(false);
  const [importMode, setImportMode] = useState<'md' | 'html'>('md');
  const [importMarkdown, setImportMarkdown] = useState('');
  const [importFileName, setImportFileName] = useState('');
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [importKey, setImportKey] = useState('');
  // Custom HTML fields (the document itself isn't parsable → explicit data)
  const [htmlContent, setHtmlContent] = useState('');
  const [htmlTitle, setHtmlTitle] = useState('');
  const [htmlTotale, setHtmlTotale] = useState('');
  const [htmlAnticipato, setHtmlAnticipato] = useState('');
  const [htmlRate, setHtmlRate] = useState('');
  const [htmlVessatorie, setHtmlVessatorie] = useState('');
  const [htmlCustomerId, setHtmlCustomerId] = useState('');

  const { data: customersData } = useQuery({
    queryKey: ['customers-select'],
    queryFn: () => apiFetch('/api/customers?limit=100'),
    enabled: importOpen,
  });
  const customers = customersData?.customers || [];

  const openImportDialog = () => {
    setImportMode('md');
    setImportMarkdown('');
    setImportFileName('');
    setHtmlContent('');
    setHtmlTitle('');
    setHtmlTotale('');
    setHtmlAnticipato('');
    setHtmlRate('');
    setHtmlVessatorie('');
    setHtmlCustomerId('');
    setImportKey(crypto.randomUUID());
    setImportOpen(true);
  };

  const readImportFile = (file: File) => {
    const name = file.name.toLowerCase();
    const isHtml = name.endsWith('.html') || name.endsWith('.htm') || file.type === 'text/html';
    const isMd = name.endsWith('.md') || file.type === 'text/markdown' || file.type === 'text/plain';
    if (!isHtml && !isMd) {
      toast.error('Carica un file .md oppure .html');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || '');
      setImportFileName(file.name);
      if (isHtml) {
        setImportMode('html');
        setHtmlContent(content);
        const t = /<title>([^<]{1,200})<\/title>/i.exec(content)?.[1]?.trim();
        if (t) setHtmlTitle(t);
      } else {
        setImportMode('md');
        setImportMarkdown(content);
      }
    };
    reader.readAsText(file);
  };

  const importMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/quotes-v2/generate-from-markdown', {
        method: 'POST',
        headers: { 'Idempotency-Key': importKey },
        body: JSON.stringify({ markdown: importMarkdown }),
      }),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['quotes-v2'] });
      setImportOpen(false);
      toast.success('Bozza generata — rivedila prima di inviare');
      // → editor (not detail): the draft needs review, and the customer
      //   suggestion banner lives there.
      navigate(`/preventivi/${res.quote_id}/edit`, {
        state: {
          suggestedCustomers: res.suggested_customers || [],
          clientHint: res.client_hint || null,
        },
      });
    },
    onError: (err: any) => toast.error(err?.message || 'Generazione fallita'),
  });

  const importHtmlMutation = useMutation({
    mutationFn: async () => {
      const totale = parseFloat(htmlTotale.replace(',', '.'));
      const pagamento: Array<{ nome: string; importo?: number }> = [];
      const anticipatoRaw = parseFloat(htmlAnticipato.replace(',', '.'));
      const anticipato = Number.isFinite(anticipatoRaw) && anticipatoRaw > 0 ? anticipatoRaw : 0;
      if (anticipato > 0) {
        pagamento.push({ nome: 'Saldo anticipato unico', importo: anticipato });
      }
      // "3 x 916" = 3 rate da 916 €: l'importo della modalità è il totale
      // (2748 €). Senza importo per rata vale il totale del preventivo + bollo.
      const rateMatch = /^(\d+)\s*[x×@]?\s*([\d.,]+)?/.exec(htmlRate.trim());
      let rate: { n: number; perRata: number | null } | null = null;
      if (rateMatch) {
        const n = parseInt(rateMatch[1], 10);
        const perRataRaw = rateMatch[2] ? parseFloat(rateMatch[2].replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')) : NaN;
        const perRata = Number.isFinite(perRataRaw) && perRataRaw > 0 ? perRataRaw : null;
        if (n > 1 && n <= 12) {
          rate = { n, perRata };
          pagamento.push({ nome: `${n} rate`, ...(perRata ? { importo: Math.round(perRata * n * 100) / 100 } : {}) });
        }
      }
      // One clause per line: "4 — Titolo" (number optional)
      const vessatorie = htmlVessatorie
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l, i) => {
          const m = /^(\d+)?\s*[—–-]?\s*(.+)$/.exec(l);
          return { numero: m?.[1] ? parseInt(m[1], 10) : i + 1, titolo: m?.[2]?.trim() || l };
        });
      const res = await apiFetch('/api/quotes-v2/import-html', {
        method: 'POST',
        body: JSON.stringify({
          html: htmlContent,
          title: htmlTitle.trim() || undefined,
          totale,
          pagamento,
          vessatorie,
          customer_id: htmlCustomerId || undefined,
        }),
      });
      // Le rate: piano strutturato (riscrive anche pagamento_custom).
      let planError: string | null = null;
      if (rate && res?.quote_id) {
        try {
          await apiFetch(`/api/quotes-v2/${res.quote_id}/payment-plan`, {
            method: 'PUT',
            body: JSON.stringify(importedPlan(anticipato, rate)),
          });
        } catch (err: any) {
          planError = err?.message || 'errore';
        }
      }
      return { ...res, planError, withRate: !!rate };
    },
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['quotes-v2'] });
      setImportOpen(false);
      if (res.planError) {
        toast.warning(`Preventivo su misura creato, ma le rate non sono state impostate (${res.planError}): sistemale nell'editor`, { duration: 10000 });
      } else if (res.withRate) {
        toast.success('Preventivo su misura creato: controlla le scadenze delle rate nell\'editor');
      } else {
        toast.success('Preventivo su misura creato');
      }
      navigate(`/preventivi/${res.quote_id}`);
    },
    onError: (err: any) => toast.error(err?.message || 'Import fallito'),
  });

  // Tutti i preventivi, filtrati qui: "Scaduto" comprende gli inviati con la
  // validità passata che il job notturno non ha ancora marcato.
  const { data, isLoading } = useQuery({
    queryKey: ['quotes-v2', 'all'],
    queryFn: () => apiFetch('/api/quotes-v2'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/quotes-v2/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['quotes-v2'] });
      toast.success('Eliminato');
    },
    onError: (err: any) => toast.error(err?.message || 'Eliminazione non riuscita'),
  });

  const cancelScheduleMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/quotes-v2/${id}/schedule-send`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['quotes-v2'] });
      toast.success('Invio programmato annullato');
    },
  });

  const today = todayRome();
  const allQuotes: any[] = data?.quotes || [];
  const quotes = statusFilter === 'all'
    ? allQuotes
    : allQuotes.filter((q) => effectiveQuoteStatus(q, today) === statusFilter);
  const stats = data?.stats || { total: 0, draft: 0, sent: 0, signed: 0, totalValue: 0 };

  const targetOf = (q: any): QuoteDialogTarget => ({
    id: q.id,
    title: q.title || 'Preventivo',
    hasEmail: !!q.customer_email,
    hasPhone: !!q.customer_phone,
  });

  // Azioni shared per riga: usate sia dal kebab DropdownMenu sia dal RowContextMenu (right-click).
  const rowActions = (q: any): RowAction[] => {
    const items: RowAction[] = [
      { label: 'Dettaglio', icon: Eye, onClick: () => navigate(`/preventivi/${q.id}`) },
    ];
    if (canSendQuote(q)) {
      items.push({
        label: q.status === 'draft' ? 'Invia' : 'Reinvia',
        icon: Send,
        onClick: () => setDialog({ kind: 'send', target: targetOf(q) }),
      });
    }
    if (effectiveQuoteStatus(q, today) === 'expired') {
      items.push({
        label: 'Riattiva',
        icon: RotateCcw,
        onClick: () => setDialog({ kind: 'reactivate', target: targetOf(q) }),
      });
    }
    if (q.scheduled_send_at && q.status !== 'signed') {
      items.push({
        label: 'Annulla invio programmato',
        icon: Clock,
        onClick: () => cancelScheduleMutation.mutate(q.id),
      });
    }
    if (canCancelQuote(q)) {
      items.push({ divider: true });
      items.push({
        label: 'Annulla preventivo',
        icon: Ban,
        destructive: true,
        onClick: () => setDialog({ kind: 'cancel', target: targetOf(q) }),
      });
    }
    if (q.status !== 'signed') {
      if (!canCancelQuote(q)) items.push({ divider: true });
      items.push({
        label: 'Elimina',
        icon: Trash2,
        destructive: true,
        onClick: async () => { if (await confirm({ title: 'Eliminare preventivo?', description: 'Il preventivo e il suo registro della firma vengono cancellati definitivamente.', variant: 'destructive' })) deleteMutation.mutate(q.id); },
      });
    }
    return items;
  };

  const topbarActions = useMemo(() => (
    <div className="flex items-center gap-2">
      <Button size="sm" variant="outline" onClick={openImportDialog}>
        <FileUp className="h-4 w-4 mr-1.5" />
        Importa documento
      </Button>
      <Button size="sm" onClick={() => navigate('/preventivi/new')}>
        <Plus className="h-4 w-4 mr-1.5" />
        Nuovo Preventivo
      </Button>
    </div>
  ), [navigate]);

  useTopbar({
    title: 'Preventivi',
    subtitle: `${stats.total} preventivi · ${stats.signed} firmati · €${stats.totalValue.toLocaleString('it-IT')} valore totale`,
    actions: topbarActions,
  });

  return (
    <div className="space-y-4">
      {/* Filters */}
      <div className="flex gap-3">
        <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as 'all' | QuoteStatus)}>
          <SelectTrigger className="w-[160px]" aria-label="Filtra per stato">
            <Filter className="h-3.5 w-3.5 mr-1.5" />
            <SelectValue placeholder="Stato" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Tutti</SelectItem>
            {QUOTE_STATUSES.map((key) => (
              <SelectItem key={key} value={key}>{QUOTE_STATUS_META[key].label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* List */}
      {isLoading ? (
        <LoadingState />
      ) : allQuotes.length === 0 ? (
        <EmptyState title="Nessun preventivo" description="Crea il primo preventivo per un cliente" icon={FileSignature}>
          <Button size="sm" onClick={() => navigate('/preventivi/new')}>Crea preventivo</Button>
        </EmptyState>
      ) : quotes.length === 0 ? (
        <EmptyState
          title="Nessun preventivo in questo stato"
          description={statusFilter === 'all' ? undefined : `Nessun preventivo "${QUOTE_STATUS_META[statusFilter].label.toLowerCase()}"`}
          icon={Filter}
        >
          <Button size="sm" variant="outline" onClick={() => setStatusFilter('all')}>Mostra tutti</Button>
        </EmptyState>
      ) : (
        <div className="rounded-lg border bg-card overflow-hidden">
          {quotes.map((q: any) => {
            const status = effectiveQuoteStatus(q, today);
            const statusCfg = QUOTE_STATUS_META[status];
            const StatusIcon = STATUS_ICONS[status];
            const validUntil = validUntilDate(q.valid_until);
            const actions = rowActions(q);
            return (
              <RowContextMenu key={q.id} actions={actions}>
                <div className="flex items-center gap-4 px-4 py-3 border-b last:border-b-0 hover:bg-muted/30 transition-colors">
                  {/* Status icon */}
                  <div className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-lg', statusCfg.color)}>
                    <StatusIcon className="h-4 w-4" />
                  </div>

                  {/* Info */}
                  <div
                    className="flex-1 min-w-0 cursor-pointer"
                    onClick={() => navigate(`/preventivi/${q.id}`)}
                  >
                    <p className="text-sm font-medium truncate">{q.title}</p>
                    <p className="text-xs text-muted-foreground">
                      {q.customer_name || 'Nessun cliente'}
                      {q.company_name ? ` · ${q.company_name}` : ''}
                      {' · '}
                      {new Date(q.created_at).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })}
                    </p>
                  </div>

                  {/* Amount */}
                  <div className="text-right shrink-0">
                    <p className="text-sm font-semibold">€{parseFloat(q.total || '0').toLocaleString('it-IT')}</p>
                    {validUntil && !['signed', 'cancelled'].includes(q.status) && (
                      <p className={cn('text-[10px]', status === 'expired' ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground')}>
                        {status === 'expired' ? 'Scaduto il' : 'Valido fino al'} {new Date(`${validUntil}T12:00:00`).toLocaleDateString('it-IT')}
                      </p>
                    )}
                  </div>

                  {/* Scheduled send badge */}
                  {q.scheduled_send_at && !['signed', 'cancelled'].includes(q.status) && (
                    <Badge variant="outline" className="shrink-0 text-[10px] px-1.5 border-amber-400/50 text-amber-600 dark:text-amber-400">
                      <Clock className="h-2.5 w-2.5 mr-1" />
                      Invio {new Date(q.scheduled_send_at).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })} {new Date(q.scheduled_send_at).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}
                    </Badge>
                  )}

                  {/* Status badge */}
                  <Badge variant="outline" className={cn('shrink-0 text-[10px] px-1.5', statusCfg.color)}>
                    {statusCfg.label}
                  </Badge>

                  {/* Actions */}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0">
                        <MoreHorizontal className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {actions.map((action, i) => {
                        if ('divider' in action) {
                          return <DropdownMenuSeparator key={`sep-${i}`} />;
                        }
                        const Icon = action.icon;
                        return (
                          <DropdownMenuItem
                            key={`${action.label}-${i}`}
                            disabled={action.disabled}
                            onClick={action.onClick}
                            className={action.destructive ? 'text-destructive' : undefined}
                          >
                            {Icon && <Icon className="h-3.5 w-3.5 mr-2" />}
                            {action.label}
                          </DropdownMenuItem>
                        );
                      })}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </RowContextMenu>
            );
          })}
        </div>
      )}

      {/* Invio, riattivazione, annullamento */}
      <SendQuoteDialog target={dialog?.kind === 'send' ? dialog.target : null} onClose={() => setDialog(null)} />
      <ReactivateQuoteDialog target={dialog?.kind === 'reactivate' ? dialog.target : null} onClose={() => setDialog(null)} />
      <CancelQuoteDialog target={dialog?.kind === 'cancel' ? dialog.target : null} onClose={() => setDialog(null)} />

      {/* Import from Markdown dialog */}
      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary" /> Importa preventivo (Markdown o HTML)
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            <b>.md</b>: brief Markdown → bozza strutturata da rivedere nell'editor.{' '}
            <b>.html</b>: documento su misura già impaginato — indichi solo totale,
            pagamento e clausole. Nulla viene inviato al cliente.
          </p>
          <div
            className={cn(
              'border-2 border-dashed rounded-lg p-6 text-center cursor-pointer transition-colors',
              isDraggingFile ? 'border-primary bg-primary/5' : 'border-muted-foreground/25 hover:border-muted-foreground/50',
            )}
            onDragOver={(e) => { e.preventDefault(); setIsDraggingFile(true); }}
            onDragLeave={() => setIsDraggingFile(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDraggingFile(false);
              const file = e.dataTransfer.files?.[0];
              if (file) readImportFile(file);
            }}
            onClick={() => document.getElementById('md-import-input')?.click()}
          >
            <FileUp className="h-6 w-6 mx-auto mb-2 text-muted-foreground" />
            <p className="text-sm font-medium">
              {importFileName || 'Trascina un file .md o .html, oppure clicca per selezionarlo'}
            </p>
            <input
              id="md-import-input"
              type="file"
              accept=".md,.html,.htm,text/markdown,text/plain,text/html"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) readImportFile(file);
                e.target.value = '';
              }}
            />
          </div>

          {importMode === 'md' && (
            <>
              <div className="space-y-1.5">
                <p className="text-xs text-muted-foreground">…oppure incolla il contenuto Markdown:</p>
                <Textarea
                  value={importMarkdown}
                  onChange={(e) => { setImportMarkdown(e.target.value); setImportFileName(''); }}
                  rows={8}
                  className="font-mono text-xs"
                  placeholder={'---\ncliente: Nome Cliente\noggetto: Sito web\n---\n\n## Cosa include\n…'}
                />
              </div>
              <Button
                onClick={() => importMutation.mutate()}
                disabled={importMarkdown.trim().length < 30 || importMutation.isPending}
                className="w-full"
              >
                {importMutation.isPending
                  ? (<><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Generazione bozza in corso…</>)
                  : (<><Sparkles className="h-4 w-4 mr-2" /> Genera bozza con AI</>)}
              </Button>
            </>
          )}

          {importMode === 'html' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2 space-y-1">
                  <p className="text-xs font-medium">Titolo</p>
                  <input
                    className="w-full h-8 rounded-md border bg-background px-2 text-sm"
                    value={htmlTitle}
                    onChange={(e) => setHtmlTitle(e.target.value)}
                    placeholder="Oggetto del preventivo"
                  />
                </div>
                <div className="space-y-1">
                  <p className="text-xs font-medium">Totale (€) *</p>
                  <input
                    className="w-full h-8 rounded-md border bg-background px-2 text-sm"
                    value={htmlTotale}
                    onChange={(e) => setHtmlTotale(e.target.value)}
                    placeholder="2748"
                  />
                </div>
                <div className="space-y-1">
                  <p className="text-xs font-medium">Saldo anticipato (€, opz.)</p>
                  <input
                    className="w-full h-8 rounded-md border bg-background px-2 text-sm"
                    value={htmlAnticipato}
                    onChange={(e) => setHtmlAnticipato(e.target.value)}
                    placeholder="2500"
                  />
                </div>
                <div className="space-y-1">
                  <p className="text-xs font-medium">Rate (opz., n° × importo rata)</p>
                  <input
                    className="w-full h-8 rounded-md border bg-background px-2 text-sm"
                    value={htmlRate}
                    onChange={(e) => setHtmlRate(e.target.value)}
                    placeholder="3 x 916"
                  />
                </div>
                <div className="space-y-1">
                  <p className="text-xs font-medium">Cliente (opz.)</p>
                  <Select value={htmlCustomerId} onValueChange={setHtmlCustomerId}>
                    <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Seleziona…" /></SelectTrigger>
                    <SelectContent>
                      {customers.map((c: any) => (
                        <SelectItem key={c.id} value={c.id}>{c.contact_name}{c.company_name ? ` (${c.company_name})` : ''}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1">
                <p className="text-xs font-medium">Clausole vessatorie (una per riga: "4 — Titolo"; vuoto = nessuna)</p>
                <Textarea
                  value={htmlVessatorie}
                  onChange={(e) => setHtmlVessatorie(e.target.value)}
                  rows={3}
                  className="font-mono text-xs"
                  placeholder={'4 — Specifiche sul pagamento\n9 — Recesso\n15 — Foro competente'}
                />
              </div>
              <p className="text-[11px] text-muted-foreground">
                Firma nel documento: aggiungi <code>{'<div data-sign="cliente"></div>'}</code> dove
                va la firma e <code>{'<div data-sign="vessatorie"></div>'}</code> sul box clausole —
                alla firma digitale il PDF viene rigenerato con nome, data e immagine firma in quei punti.
              </p>
              <Button
                onClick={() => importHtmlMutation.mutate()}
                disabled={!htmlContent || !Number.isFinite(parseFloat(htmlTotale.replace(',', '.'))) || importHtmlMutation.isPending}
                className="w-full"
              >
                {importHtmlMutation.isPending
                  ? (<><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Creazione in corso…</>)
                  : (<><FileUp className="h-4 w-4 mr-2" /> Crea preventivo su misura</>)}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
