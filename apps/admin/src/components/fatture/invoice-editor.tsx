import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { CustomerPicker, ProjectSelect, type PickedCustomer } from '@/components/money/pickers';
import { useEInvoiceSettings } from '@/hooks/use-einvoices';
import { formatCents } from '@/lib/money';
import {
  SDI_PAYMENT_METHODS,
  einvoiceApi,
  missingFromError,
  previewTotals,
  type EInvoice,
  type MissingData,
} from '@/lib/einvoices';
import { MissingDataNotice, Notice } from './fatture-ui';
import { LinesEditor, TotalsPreview } from './lines-editor';
import { draftsFromLines, parseLineDrafts, useLineDrafts } from './lines';

export type EditorMode = 'create' | 'edit' | 'correct';

/**
 * Bozza di fattura: cliente, progetto, righe, pagamento, causale e note.
 * Con mode "correct" corregge una fattura scartata dallo SDI (numero e data
 * restano, XML rigenerato al salvataggio).
 */
export function InvoiceEditorDialog({
  mode,
  invoice,
  linkedPaymentsCents,
  onClose,
  onSaved,
}: {
  mode: EditorMode;
  invoice?: EInvoice;
  /** Incassi collegati alla bozza: avviso se le righe non tornano. */
  linkedPaymentsCents?: number | null;
  onClose: () => void;
  onSaved?: (invoice: EInvoice) => void;
}) {
  const settings = useEInvoiceSettings();
  const creditNote = invoice?.document_type === 'TD04';
  const [customer, setCustomer] = useState<PickedCustomer | null>(
    invoice?.customer_id
      ? { id: invoice.customer_id, name: invoice.customer_name || invoice.customer_snapshot?.name || 'Cliente' }
      : null,
  );
  const [projectId, setProjectId] = useState<string | null>(invoice?.project_id ?? null);
  const lineState = useLineDrafts(() => draftsFromLines(invoice?.line_items));
  const [method, setMethod] = useState<string>(invoice?.payment_method ?? '');
  const [causale, setCausale] = useState(invoice?.causale ?? '');
  const [notes, setNotes] = useState(invoice?.notes ?? '');
  const [missing, setMissing] = useState<MissingData | null>(null);
  const [touched, setTouched] = useState(false);

  const parsed = parseLineDrafts(lineState.lines);
  const effectiveMethod = method || settings.payment_method;
  const methods = SDI_PAYMENT_METHODS.some((m) => m.value === effectiveMethod)
    ? SDI_PAYMENT_METHODS
    : [...SDI_PAYMENT_METHODS, { value: effectiveMethod, label: effectiveMethod }];

  const mutation = useMutation({
    mutationFn: async () => {
      const body = {
        project_id: projectId,
        lines: parsed.lines,
        causale: causale.trim() || null,
        notes: notes.trim() || null,
      };
      if (mode === 'create') {
        return einvoiceApi.create({ ...body, customer_id: customer!.id, payment_method: effectiveMethod });
      }
      return einvoiceApi.update(invoice!.id, {
        ...body,
        ...(customer && customer.id !== invoice!.customer_id ? { customer_id: customer.id } : {}),
        ...(creditNote ? {} : { payment_method: effectiveMethod }),
      });
    },
    onSuccess: (res) => {
      toast.success(
        mode === 'create' ? 'Bozza creata' : mode === 'correct' ? 'Fattura corretta: ora rinviala allo SDI' : 'Bozza salvata',
      );
      onSaved?.(res.invoice);
      onClose();
    },
    onError: (err: Error) => {
      const m = missingFromError(err);
      setMissing(m);
      toast.error(m ? 'Mancano dati fiscali: vedi l\'avviso nel modulo' : err.message || 'Salvataggio non riuscito');
    },
  });

  const error = !customer ? 'Scegli il cliente' : parsed.error;
  const save = () => {
    setTouched(true);
    if (!error) mutation.mutate();
  };

  // Gli incassi possono coprire i soli servizi o anche il bollo (proforma): avvisa solo se non torna nessuno dei due.
  const mismatch =
    linkedPaymentsCents != null &&
    linkedPaymentsCents > 0 &&
    !parsed.error &&
    parsed.servicesCents !== linkedPaymentsCents &&
    previewTotals(parsed.servicesCents).total !== linkedPaymentsCents;

  const title =
    mode === 'create'
      ? 'Nuova fattura'
      : mode === 'correct'
        ? `Correggi la fattura ${invoice?.number ?? ''}`
        : creditNote
          ? 'Modifica la nota di credito'
          : 'Modifica la bozza';
  const description =
    mode === 'correct'
      ? 'Numero e data restano gli stessi. Dopo il salvataggio rinviala allo SDI, entro 5 giorni dallo scarto.'
      : mode === 'create'
        ? 'Nasce come bozza: il numero arriva solo quando la emetti.'
        : 'Finché è in bozza puoi cambiare tutto.';

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {missing && <MissingDataNotice missing={missing} customerId={customer?.id ?? invoice?.customer_id} />}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="inv-customer" className="text-xs">Cliente</Label>
              <CustomerPicker id="inv-customer" value={customer} onChange={(c) => { setCustomer(c); setProjectId(null); }} disabled={creditNote} />
              {creditNote && <p className="text-[11px] text-muted-foreground">Quello della fattura stornata.</p>}
            </div>
            <div className="space-y-1">
              <Label htmlFor="inv-project" className="text-xs">Progetto (facoltativo)</Label>
              <ProjectSelect id="inv-project" customerId={customer?.id ?? null} value={projectId} onChange={setProjectId} />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">Righe</Label>
            <LinesEditor state={lineState} />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_260px]">
            <div className="space-y-3">
              {!creditNote && (
                <div className="space-y-1">
                  <Label htmlFor="inv-method" className="text-xs">Modalità di pagamento</Label>
                  <Select value={effectiveMethod} onValueChange={setMethod}>
                    <SelectTrigger id="inv-method" className="h-9"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {methods.map((m) => (
                        <SelectItem key={m.value} value={m.value}>{m.label} ({m.value})</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="space-y-1">
                <Label htmlFor="inv-causale" className="text-xs">Causale (facoltativa)</Label>
                <Input
                  id="inv-causale"
                  value={causale}
                  maxLength={200}
                  placeholder={creditNote ? 'Storno della fattura…' : 'Es. Acconto per la realizzazione del sito'}
                  onChange={(e) => setCausale(e.target.value)}
                />
                <p className="text-[11px] text-muted-foreground">Va nell'XML e nel PDF.</p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="inv-notes" className="text-xs">Note (facoltative)</Label>
                <Textarea id="inv-notes" rows={2} value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
                <p className="text-[11px] text-muted-foreground">Solo sul PDF di cortesia.</p>
              </div>
            </div>
            <div className="space-y-2">
              <TotalsPreview servicesCents={parsed.servicesCents} />
              {mismatch && (
                <Notice tone="warning">
                  <p className="text-xs">
                    Le righe sommano {formatCents(parsed.servicesCents)}, gli incassi collegati {formatCents(linkedPaymentsCents!)}.
                  </p>
                </Notice>
              )}
            </div>
          </div>

          {touched && error && <p className="text-sm text-status-danger-foreground">{error}</p>}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>Annulla</Button>
          <Button onClick={save} disabled={mutation.isPending}>
            {mutation.isPending && <Loader2 className="animate-spin" />}
            {mode === 'create' ? 'Crea bozza' : mode === 'correct' ? 'Salva la correzione' : 'Salva'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
