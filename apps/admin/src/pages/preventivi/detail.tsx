import { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft, Pencil, CheckCircle2, Ban, CalendarX2, Copy, MoreHorizontal, RotateCcw, Send,
  Shield, ListChecks, FileDown, FolderKanban,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/shared/empty-state';
import { useTopbar } from '@/hooks/use-topbar';
import { useSetAiEntityContext } from '@/hooks/use-ai-entity-context';
import { apiFetch } from '@/lib/api';
import { cn } from '@/lib/utils';
import { LoadingState } from '@/components/shared/loading-state';
import { SignedCopyCard } from '@/components/preventivi/signed-copy-card';
import { PaymentPlanCard } from '@/components/preventivi/payment-plan-card';
import {
  CancelQuoteDialog, ReactivateQuoteDialog, SendQuoteDialog, type QuoteDialogTarget,
} from '@/components/preventivi/quote-dialogs';
import {
  QUOTE_STATUS_META, canCancelQuote, canSendQuote, effectiveQuoteStatus, validUntilDate,
} from '@/lib/quote-status';
import { formatPlanDate, type PlanOption } from '@/lib/payment-plan';

/** Voci del registro della firma (signature_audit_log.action). */
const AUDIT_LABELS: Record<string, string> = {
  viewed: 'Aperto dal cliente',
  otp_sent: 'Codice di verifica inviato',
  otp_failed: 'Codice di verifica errato',
  otp_locked: 'Codice bloccato dopo troppi tentativi',
  vessatorie_approved: 'Clausole vessatorie approvate',
  signature_submitted: 'Firmato dal cliente',
  signed_pdf_generated: 'PDF firmato generato',
  signed_copy_sent: 'Copia firmata inviata',
  signed_copy_failed: 'Invio della copia firmata non riuscito',
  reactivated: 'Riattivato',
  cancelled: 'Annullato',
};

function auditDetail(entry: { action: string; metadata?: unknown }): string | null {
  const m = (entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {}) as Record<string, unknown>;
  switch (entry.action) {
    case 'otp_sent':
      return m.channel === 'whatsapp' ? 'via WhatsApp' : 'via email';
    case 'signature_submitted':
      return typeof m.payment_option === 'string' && m.payment_option ? `Pagamento: ${m.payment_option}` : null;
    case 'reactivated':
      return typeof m.valid_until === 'string' ? `Valido fino al ${formatPlanDate(m.valid_until)}` : null;
    case 'cancelled':
      return typeof m.reason === 'string' && m.reason ? `Motivo: ${m.reason}` : null;
    case 'signed_copy_sent':
      return typeof m.to === 'string' ? `a ${m.to}` : null;
    case 'signed_copy_failed':
      return typeof m.error === 'string' ? m.error : null;
    default:
      return null;
  }
}

export default function PreventivoDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ['quote-v2', id],
    queryFn: () => apiFetch(`/api/quotes-v2/${id}`),
    enabled: !!id,
  });

  const materialsMutation = useMutation({
    mutationFn: (checklist: any[]) =>
      apiFetch(`/api/quotes-v2/${id}/materials`, { method: 'POST', body: JSON.stringify({ materials_checklist: checklist }) }),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['quote-v2', id] });
      if (res.materials_complete) toast.success('Tutti i materiali ricevuti! Progetto creato.');
      else toast.success('Checklist aggiornata');
    },
  });

  const [dialog, setDialog] = useState<'send' | 'reactivate' | 'cancel' | null>(null);

  const quote = data?.quote;
  const audit = data?.audit || [];
  const paymentPlan: PlanOption[] = Array.isArray(data?.payment_plan) ? data.payment_plan : [];
  const chosenPayment = paymentPlan.find((o) => o.id === quote?.chosen_payment_option_id);
  const status = quote ? effectiveQuoteStatus(quote) : 'draft';
  const statusMeta = QUOTE_STATUS_META[status];

  useTopbar({ title: quote?.title || 'Dettaglio Preventivo', subtitle: quote ? '€' + parseFloat(quote.total || '0').toLocaleString('it-IT') : '' });
  useSetAiEntityContext(
    quote
      ? {
          kind: 'preventivo',
          id: String(quote.id ?? id ?? ''),
          title: quote.title || 'Preventivo',
          summary: [`€${parseFloat(quote.total || '0').toLocaleString('it-IT')}`, statusMeta.label].filter(Boolean).join(' · '),
        }
      : null,
  );

  if (isLoading) return <LoadingState />;
  if (!quote) return <EmptyState title="Preventivo non trovato" />;

  const rawItems = quote.items;
  const items = typeof rawItems === 'string' ? JSON.parse(rawItems) : (rawItems || []);
  const rawChecklist = quote.materials_checklist;
  const checklist = typeof rawChecklist === 'string' ? JSON.parse(rawChecklist) : (Array.isArray(rawChecklist) ? rawChecklist : []);

  const dialogTarget: QuoteDialogTarget = {
    id: String(quote.id),
    title: quote.title || 'Preventivo',
    hasEmail: !!quote.customer_email,
    hasPhone: !!quote.customer_phone,
  };
  const expired = status === 'expired';
  const cancelled = quote.status === 'cancelled';
  const canEdit = quote.status !== 'signed' && quote.status !== 'cancelled';
  const validUntil = validUntilDate(quote.valid_until);

  const toggleMaterial = (index: number) => {
    const next = checklist.map((m: any, i: number) =>
      i === index ? { ...m, received: !m.received, received_at: !m.received ? new Date().toISOString() : null } : m
    );
    materialsMutation.mutate(next);
  };

  return (
    <div className="space-y-6 max-w-4xl">
      {/* Header */}
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <Button variant="ghost" size="icon" onClick={() => navigate('/preventivi')} className="mt-1" aria-label="Torna ai preventivi">
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-2xl font-bold tracking-tight truncate">{quote.title}</h1>
            <Badge variant={statusMeta.variant} className="text-xs">{statusMeta.label}</Badge>
          </div>
          <p className="text-sm text-muted-foreground mt-1">
            {quote.customer_name || 'Nessun cliente'}
            {quote.company_name ? ` · ${quote.company_name}` : ''}
            {' · '}€{parseFloat(quote.total || '0').toLocaleString('it-IT')}
            {validUntil && quote.status !== 'signed' && !cancelled && (
              <span className={cn(expired && 'text-amber-600 dark:text-amber-400')}>
                {' · '}{expired ? 'scaduto il' : 'valido fino al'} {formatPlanDate(validUntil)}
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              try {
                toast.info('Generazione PDF...');
                const res = await apiFetch(`/api/quotes-v2/${id}/generate-pdf`, { method: 'POST' });
                if (res.pdf_url) {
                  // pdf_url is an absolute, signed URL (SEC-10) — open it as-is.
                  window.open(res.pdf_url, '_blank');
                  toast.success('PDF generato!');
                }
              } catch (err: any) { toast.error(err?.message || 'Errore generazione PDF'); }
            }}
          >
            <FileDown className="h-4 w-4 mr-1.5" /> PDF
          </Button>
          {['signed', 'sent', 'viewed'].includes(quote.status) && !quote.project_id && (
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                try {
                  const res: any = await apiFetch(`/api/quotes-v2/${id}/convert-to-project`, {
                    method: 'POST',
                    body: JSON.stringify({}),
                  });
                  toast.success('Progetto creato dal preventivo');
                  queryClient.invalidateQueries({ queryKey: ['quote-v2', id] });
                  queryClient.invalidateQueries({ queryKey: ['client-projects'] });
                  if (res?.project?.id) {
                    navigate(`/progetti/${res.project.id}`);
                  }
                } catch (err: any) {
                  toast.error(err?.message || 'Errore creazione progetto');
                }
              }}
            >
              <FolderKanban className="h-4 w-4 mr-1.5" /> Crea progetto
            </Button>
          )}
          {quote.project_id && (
            <Button variant="ghost" size="sm" onClick={() => navigate(`/progetti/${quote.project_id}`)}>
              <FolderKanban className="h-4 w-4 mr-1.5" /> Vai al progetto
            </Button>
          )}
          {canEdit && (
            <Button variant={quote.status === 'draft' && !expired ? 'default' : 'outline'} size="sm" onClick={() => navigate(`/preventivi/${id}/edit`)}>
              <Pencil className="h-4 w-4 mr-1.5" /> Modifica
            </Button>
          )}
          {expired && !cancelled && (
            <Button size="sm" onClick={() => setDialog('reactivate')}>
              <RotateCcw className="h-4 w-4 mr-1.5" /> Riattiva
            </Button>
          )}
          {canSendQuote(quote) && (
            <Button size="sm" onClick={() => setDialog('send')}>
              <Send className="h-4 w-4 mr-1.5" /> {quote.status === 'draft' ? 'Invia' : 'Reinvia'}
            </Button>
          )}
          {(canCancelQuote(quote) || quote.sign_url) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="h-9 w-9" aria-label="Altre azioni">
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {quote.sign_url && (
                  <DropdownMenuItem
                    onClick={() => {
                      void navigator.clipboard.writeText(String(quote.sign_url)).then(
                        () => toast.success('Link di firma copiato'),
                        () => toast.error('Copia non riuscita'),
                      );
                    }}
                  >
                    <Copy className="h-3.5 w-3.5 mr-2" /> Copia link di firma
                  </DropdownMenuItem>
                )}
                {canCancelQuote(quote) && (
                  <DropdownMenuItem className="text-destructive" onClick={() => setDialog('cancel')}>
                    <Ban className="h-3.5 w-3.5 mr-2" /> Annulla preventivo
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      {/* Stato: scaduto / annullato */}
      {expired && !cancelled && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-300/60 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          <CalendarX2 className="h-4 w-4 shrink-0" />
          <span className="flex-1 min-w-[12rem]">
            {validUntil ? `Scaduto il ${formatPlanDate(validUntil)}` : 'Scaduto'}: il cliente non può più firmarlo.
            Riattivalo con una nuova validità e lo stesso link torna valido.
          </span>
          <Button size="sm" variant="outline" className="h-7" onClick={() => setDialog('reactivate')}>
            <RotateCcw className="h-3.5 w-3.5 mr-1" /> Riattiva
          </Button>
        </div>
      )}
      {cancelled && (
        <div className="flex items-start gap-3 rounded-lg border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          <Ban className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Annullato{quote.cancelled_at ? ` il ${new Date(quote.cancelled_at).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' })}` : ''}
            {quote.cancel_reason ? `: ${quote.cancel_reason}` : ''}. Il link di firma non funziona più.
          </span>
        </div>
      )}

      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview">Dettaglio</TabsTrigger>
          <TabsTrigger value="materials" className="gap-1.5">
            <ListChecks className="h-3.5 w-3.5" />
            Materiali
            {checklist.length > 0 && (
              <Badge variant="secondary" className="ml-1 h-5 px-1.5 text-[10px]">
                {checklist.filter((m: any) => m.received).length}/{checklist.length}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="audit" className="gap-1.5">
            <Shield className="h-3.5 w-3.5" />
            Audit Trail
          </TabsTrigger>
        </TabsList>

        {/* Overview */}
        <TabsContent value="overview" className="space-y-4">
          {/* Items table */}
          <div className="rounded-lg border bg-card overflow-hidden">
            <div className="hidden sm:grid grid-cols-[1fr_80px_100px_100px] gap-4 px-4 py-2.5 bg-muted/50 text-xs font-medium text-muted-foreground uppercase">
              <span>Descrizione</span>
              <span>Qtà</span>
              <span>Prezzo</span>
              <span>Totale</span>
            </div>
            {items.map((item: any, i: number) => (
              <div key={i} className="grid grid-cols-1 sm:grid-cols-[1fr_80px_100px_100px] gap-2 sm:gap-4 px-4 py-3 border-b last:border-b-0 text-sm">
                <span>{item.description || '—'}</span>
                <span className="text-muted-foreground">{item.quantity}</span>
                <span className="text-muted-foreground">€{parseFloat(item.unit_price || 0).toFixed(2)}</span>
                <span className="font-medium">€{parseFloat(item.total || 0).toFixed(2)}</span>
              </div>
            ))}
            {/* Totals */}
            <div className="px-4 py-3 bg-muted/30 space-y-1">
              <div className="flex justify-end gap-8 text-sm">
                <span className="text-muted-foreground">Subtotale</span>
                <span className="w-24 text-right">€{parseFloat(quote.subtotal || 0).toFixed(2)}</span>
              </div>
              <div className="flex justify-end gap-8 text-sm">
                <span className="text-muted-foreground">IVA ({quote.tax_rate}%)</span>
                <span className="w-24 text-right">€{parseFloat(quote.tax_amount || 0).toFixed(2)}</span>
              </div>
              <Separator />
              <div className="flex justify-end gap-8 text-base font-semibold">
                <span>Totale</span>
                <span className="w-24 text-right">€{parseFloat(quote.total || 0).toFixed(2)}</span>
              </div>
            </div>
          </div>

          {/* Payment plan */}
          <PaymentPlanCard
            options={paymentPlan}
            chosenOptionId={quote.chosen_payment_option_id ?? null}
            signed={quote.status === 'signed'}
            editable={canEdit}
            onEdit={() => navigate(`/preventivi/${id}/edit`)}
          />

          {/* Signature info */}
          {quote.signed_at && (
            <SignedCopyCard
              quoteId={String(id)}
              signerName={quote.signer_name}
              signerEmail={quote.signer_email}
              signedAt={quote.signed_at}
              signatureIp={quote.signature_ip}
              chosenPaymentLabel={chosenPayment?.label ?? null}
              signedCopy={data?.signed_copy ?? null}
            />
          )}

          {/* Notes */}
          {quote.notes && (
            <div className="rounded-lg border bg-card p-4">
              <Label className="text-xs text-muted-foreground">Note per il cliente</Label>
              <p className="text-sm mt-1">{quote.notes}</p>
            </div>
          )}
        </TabsContent>

        {/* Materials checklist */}
        <TabsContent value="materials" className="space-y-4">
          {checklist.length === 0 ? (
            <EmptyState title="Nessun materiale richiesto" description="Modifica il preventivo per aggiungere una checklist materiali" />
          ) : (
            <div className="rounded-lg border bg-card divide-y">
              {checklist.map((item: any, i: number) => (
                <div
                  key={i}
                  className="flex items-center gap-3 px-4 py-3 hover:bg-muted/30 cursor-pointer transition-colors"
                  onClick={() => toggleMaterial(i)}
                >
                  <div className={cn(
                    'flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors',
                    item.received ? 'bg-emerald-500 border-emerald-500 text-white' : 'border-border'
                  )}>
                    {item.received && <CheckCircle2 className="h-3 w-3" />}
                  </div>
                  <span className={cn('text-sm flex-1', item.received && 'line-through text-muted-foreground')}>
                    {item.label}
                  </span>
                  {item.received && item.received_at && (
                    <span className="text-[10px] text-muted-foreground">
                      {new Date(item.received_at).toLocaleDateString('it-IT')}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
          {quote.materials_complete && quote.project_id && (
            <div className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950 p-4">
              <p className="text-sm text-emerald-700 dark:text-emerald-300">
                Tutti i materiali ricevuti. Progetto creato automaticamente.
              </p>
              <Button size="sm" variant="outline" className="mt-2" onClick={() => navigate(`/progetti/${quote.project_id}`)}>
                Vai al progetto →
              </Button>
            </div>
          )}
        </TabsContent>

        {/* Audit trail */}
        <TabsContent value="audit">
          {audit.length === 0 ? (
            <EmptyState title="Nessun evento" description="L'audit trail apparirà dopo l'invio del preventivo" icon={Shield} />
          ) : (
            <div className="rounded-lg border bg-card divide-y">
              {audit.map((entry: any) => (
                <div key={entry.id} className="flex items-start gap-3 px-4 py-3">
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted">
                    <Shield className="h-3.5 w-3.5 text-muted-foreground" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium">{AUDIT_LABELS[entry.action] ?? entry.action.replace(/_/g, ' ')}</p>
                    {auditDetail(entry) && <p className="text-xs text-muted-foreground">{auditDetail(entry)}</p>}
                    <div className="text-[10px] text-muted-foreground mt-0.5">
                      {new Date(entry.created_at).toLocaleString('it-IT')}
                      {entry.ip_address && ` · IP: ${entry.ip_address}`}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>

      <SendQuoteDialog target={dialog === 'send' ? dialogTarget : null} onClose={() => setDialog(null)} />
      <ReactivateQuoteDialog target={dialog === 'reactivate' ? dialogTarget : null} onClose={() => setDialog(null)} />
      <CancelQuoteDialog target={dialog === 'cancel' ? dialogTarget : null} onClose={() => setDialog(null)} />
    </div>
  );
}
