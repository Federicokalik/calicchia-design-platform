import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, FileCode2, Hash, Loader2, Mail, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { apiFetch } from '@/lib/api';
import { currentYear } from '@/lib/money';
import {
  DEFAULT_EINVOICE_SETTINGS,
  SDI_PAYMENT_METHODS,
  einvoiceApi,
  einvoiceKeys,
  formatInvoiceNumber,
  type EInvoiceSettings,
} from '@/lib/einvoices';

const TEMPLATE_PRESETS = ['{n}', '{n}/{yyyy}', 'FPR {n}/{yy}', '{nnn}/{yyyy}'];

/**
 * Impostazioni → Fattura elettronica (`billing.einvoice`): formato del
 * numero, modalità e giorni di pagamento di default, copia di cortesia
 * automatica. Stessa lettura/scrittura delle altre sezioni (PUT
 * /api/settings/:key con il valore intero).
 */
export function EInvoiceSection() {
  const queryClient = useQueryClient();
  const year = currentYear();
  const { data } = useQuery<{ settings?: Record<string, unknown> }>({
    queryKey: ['settings'],
    queryFn: () => apiFetch('/api/settings'),
  });
  const { data: summary } = useQuery({ queryKey: einvoiceKeys.summary(year), queryFn: () => einvoiceApi.summary(year) });
  const stored = { ...DEFAULT_EINVOICE_SETTINGS, ...((data?.settings?.['billing.einvoice'] ?? {}) as Partial<EInvoiceSettings>) };
  const [draft, setDraft] = useState<Partial<EInvoiceSettings>>({});
  const value: EInvoiceSettings = { ...stored, ...draft };
  const set = <K extends keyof EInvoiceSettings>(key: K, v: EInvoiceSettings[K]) => setDraft((d) => ({ ...d, [key]: v }));

  const save = useMutation({
    mutationFn: () =>
      apiFetch('/api/settings/billing.einvoice', {
        method: 'PUT',
        body: JSON.stringify({ value: { ...(data?.settings?.['billing.einvoice'] as object | undefined), ...value } }),
      }),
    onSuccess: () => {
      setDraft({});
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      toast.success('Impostazioni della fattura elettronica salvate');
    },
    onError: (err: Error) => toast.error(err.message || 'Impostazioni non salvate'),
  });

  const template = value.number_template.trim() || '{n}';
  const templateValid = /\{n+\}/.test(template) && template.length <= 40;
  const nextSeq = summary?.next_seq ?? 1;
  const days = Number(value.payment_due_days);
  const daysValid = Number.isInteger(days) && days >= 0 && days <= 365;
  const dirty = Object.keys(draft).length > 0;
  const provider = summary?.provider;

  return (
    <>
      <div>
        <h2 className="text-lg font-semibold">Fattura elettronica</h2>
        <p className="text-sm text-muted-foreground">
          Numerazione, pagamento e copia di cortesia delle fatture emesse da{' '}
          <Link to="/fatture" className="underline underline-offset-2">Fatture</Link>. I dati del fornitore arrivano da Profilo.
        </p>
      </div>

      <div className="rounded-xl border bg-card p-6 space-y-3">
        <div className="flex items-center gap-2 text-sm font-medium"><FileCode2 className="h-4 w-4 text-muted-foreground" /> Invio allo SDI</div>
        {provider ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {provider.transmits ? (
              <>
                <Badge variant="success">Collegato</Badge>
                <span>Le fatture partono dal gestionale tramite Invoicetronic.</span>
                {provider.sandbox && <Badge variant="warning">Modalità di prova (sandbox)</Badge>}
              </>
            ) : (
              <>
                <Badge variant="warning">Nessun provider</Badge>
                <span>Scarichi l'XML e lo carichi sul portale Fatture e Corrispettivi, poi segni l'esito a mano.</span>
              </>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Carico lo stato del provider…</p>
        )}
        <p className="text-xs text-muted-foreground">Il provider si collega dal server (chiave API nelle variabili d'ambiente dell'API).</p>
      </div>

      <div className="rounded-xl border bg-card p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-medium"><Hash className="h-4 w-4 text-muted-foreground" /> Numerazione</div>
        <div className="space-y-1">
          <Label htmlFor="einv-template" className="text-xs font-medium">Formato del numero</Label>
          <Input
            id="einv-template"
            className="h-9 max-w-xs font-mono text-sm"
            value={value.number_template}
            maxLength={40}
            onChange={(e) => set('number_template', e.target.value)}
          />
          <div className="flex flex-wrap gap-1.5 pt-1">
            {TEMPLATE_PRESETS.map((p) => (
              <Button key={p} type="button" size="sm" variant={template === p ? 'secondary' : 'outline'} className="h-7 font-mono text-xs" onClick={() => set('number_template', p)}>
                {p}
              </Button>
            ))}
          </div>
          <p className="text-[11px] text-muted-foreground">
            {'{n}'} è il progressivo dell'anno ({'{nnn}'} con gli zeri davanti), {'{yyyy}'} e {'{yy}'} l'anno. Riparte da 1 ogni anno.
          </p>
          {templateValid ? (
            <p className="text-sm">
              Prossima fattura: <span className="font-medium tabular-nums">{formatInvoiceNumber(template, nextSeq, year)}</span>
            </p>
          ) : (
            <p className="text-sm text-status-danger-foreground">Il formato deve contenere {'{n}'}.</p>
          )}
          <p className="text-[11px] text-muted-foreground">
            Cambialo solo a inizio anno o per continuare il formato del gestionale di prima: l'import dello storico lo propone da solo.
          </p>
        </div>
      </div>

      <div className="rounded-xl border bg-card p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-medium"><Wallet className="h-4 w-4 text-muted-foreground" /> Pagamento</div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="einv-method" className="text-xs font-medium">Modalità di default</Label>
            <Select value={value.payment_method} onValueChange={(v) => set('payment_method', v)}>
              <SelectTrigger id="einv-method" className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>
                {SDI_PAYMENT_METHODS.map((m) => <SelectItem key={m.value} value={m.value}>{m.label} ({m.value})</SelectItem>)}
                {!SDI_PAYMENT_METHODS.some((m) => m.value === value.payment_method) && (
                  <SelectItem value={value.payment_method}>{value.payment_method}</SelectItem>
                )}
              </SelectContent>
            </Select>
            <p className="text-[11px] text-muted-foreground">Per le bozze create a mano. Quelle dagli incassi usano il metodo dell'incasso.</p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="einv-days" className="text-xs font-medium">Giorni per pagare</Label>
            <Input
              id="einv-days"
              type="number"
              min={0}
              max={365}
              className="h-9 w-28"
              value={String(value.payment_due_days)}
              onChange={(e) => set('payment_due_days', e.target.value === '' ? 0 : Number(e.target.value))}
            />
            <p className="text-[11px] text-muted-foreground">Scadenza nell'XML = data della fattura + questi giorni (0 = stesso giorno).</p>
            {!daysValid && <p className="text-xs text-status-danger-foreground">Da 0 a 365 giorni.</p>}
          </div>
        </div>
      </div>

      <div className="rounded-xl border bg-card p-6 space-y-3">
        <div className="flex items-center gap-2 text-sm font-medium"><Mail className="h-4 w-4 text-muted-foreground" /> Copia di cortesia</div>
        <div className="flex items-start gap-3">
          <Switch id="einv-courtesy" checked={value.send_courtesy_email} onCheckedChange={(v) => set('send_courtesy_email', v)} className="mt-0.5" />
          <Label htmlFor="einv-courtesy" className="space-y-1 font-normal">
            <span className="block text-sm">Mandala in automatico</span>
            <span className="block text-xs text-muted-foreground">
              Quando lo SDI consegna la fattura (o non riesce e la lascia nel cassetto fiscale del cliente), PDF e XML partono alle email
              amministrative del cliente dalla casella di Posta. Si può sempre mandare a mano dal dettaglio.
            </span>
          </Label>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => save.mutate()} disabled={!dirty || !templateValid || !daysValid || save.isPending}>
          {save.isPending && <Loader2 className="animate-spin" />} Salva
        </Button>
        <Button variant="ghost" asChild>
          <Link to="/fatture">Vai a Fatture <ArrowRight /></Link>
        </Button>
      </div>
    </>
  );
}
