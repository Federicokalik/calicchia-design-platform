import { useState, useRef, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { Ban, CalendarX2, CheckCircle2, Download, FileText, Loader2, Mail, Send, PenTool } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Logo } from '@/components/brand/logo';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { API_BASE } from '@/lib/api';
import { dueHint, formatPercent, formatPlanDate, type DueRule } from '@/lib/payment-plan';

interface VessatoriaClause {
  numero: number;
  titolo: string;
  testo: string;
}

/** Formato legacy (API senza piano strutturato): solo per compatibilità. */
interface PagamentoOption {
  nome: string;
  importo: number | null;
  sconto_percentuale: number | null;
  rate: Array<{ percentuale: number; momento: string }>;
}

/** Modalità del piano strutturato, con gli importi già calcolati dall'API. */
interface PaymentOption {
  id: string;
  label: string;
  method: string | null;
  note: string | null;
  is_recommended: boolean;
  discount_percent: number;
  total_cents: number;
  installments: Array<{
    label: string;
    percent: number;
    amount_cents: number;
    due_rule: DueRule;
    due_days: number | null;
    due_date: string | null;
    milestone: string | null;
  }>;
}

/** Risposta della firma: le rate della modalità scelta, con importi e scadenze reali. */
interface SignResult {
  signed_at: string;
  payment_option_id: string | null;
  total_cents: number | null;
  installments: Array<{
    label: string;
    percent: number;
    amount_cents: number;
    due_rule: DueRule;
    due_days: number | null;
    milestone: string | null;
    due_date: string | null;
    schedule_id: string | null;
  }>;
}

/**
 * "1490" → "1.490,00". Hand-rolled: Intl it-IT omits the thousands separator
 * below 10.000 (CLDR min grouping digits = 2), so "€1490,00" next to
 * "€12.500,00" would look inconsistent.
 */
function formatEuro(value: unknown, decimals = 2): string {
  const n = parseFloat(String(value ?? 0)) || 0;
  const [int, dec] = Math.abs(n).toFixed(decimals).split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${n < 0 ? '-' : ''}€${grouped}${dec ? `,${dec}` : ''}`;
}

function formatEuroCents(cents: number): string {
  return formatEuro((Number(cents) || 0) / 100);
}

function capitalize(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** Perché il preventivo non si può firmare (null = firmabile). */
function unavailableReason(quote: any, goneMessage: string): 'expired' | 'cancelled' | 'rejected' | 'draft' | 'gone' | null {
  if (!quote || quote.status === 'signed') return null;
  if (quote.status === 'cancelled') return 'cancelled';
  if (quote.status === 'rejected') return 'rejected';
  if (quote.status === 'expired' || quote.is_expired === true) return 'expired';
  if (quote.status === 'draft') return 'draft';
  if (goneMessage) return 'gone';
  return null;
}

export default function QuoteSignPage() {
  const { token } = useParams();
  const [quote, setQuote] = useState<any>(null);
  const [pagamento, setPagamento] = useState<PagamentoOption[]>([]);
  // null: l'API non manda il piano strutturato (resta il riquadro legacy).
  const [paymentOptions, setPaymentOptions] = useState<PaymentOption[] | null>(null);
  const [chosenOptionId, setChosenOptionId] = useState<string | null>(null);
  const [signResult, setSignResult] = useState<SignResult | null>(null);
  // 410 durante il flusso: scaduto o ritirato mentre il cliente era sulla pagina.
  const [goneMessage, setGoneMessage] = useState('');
  const [vessatorie, setVessatorie] = useState<VessatoriaClause[]>([]);
  const [vessatorieApproved, setVessatorieApproved] = useState(false);
  const [expandedClause, setExpandedClause] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [step, setStep] = useState<'view' | 'otp_sent' | 'sign' | 'done'>('view');
  const [otpInput, setOtpInput] = useState('');
  const [emailHint, setEmailHint] = useState('');
  const [otpChannel, setOtpChannel] = useState<'email' | 'whatsapp'>('email');
  const [signerName, setSignerName] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Canvas
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [hasSignature, setHasSignature] = useState(false);

  // Fetch quote
  useEffect(() => {
    fetch(`${API_BASE}/api/quote-sign/${token}`, { credentials: 'include' })
      .then((r) => r.json())
      .then((data) => {
        if (data.error) setError(data.error);
        else {
          setQuote(data.quote);
          setPagamento(Array.isArray(data.pagamento) ? data.pagamento : []);
          setVessatorie(Array.isArray(data.vessatorie) ? data.vessatorie : []);
          if (Array.isArray(data.payment_options)) {
            const options = data.payment_options as PaymentOption[];
            setPaymentOptions(options);
            // Una sola modalità: è quella. Più modalità: nessuna preselezione,
            // salvo quella consigliata.
            setChosenOptionId(
              options.length === 1
                ? options[0].id
                : options.find((o) => o.is_recommended)?.id ?? null,
            );
          }
        }
      })
      .catch(() => setError('Errore nel caricamento'))
      .finally(() => setLoading(false));
  }, [token]);

  // Canvas drawing
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    canvas.width = canvas.offsetWidth * 2;
    canvas.height = canvas.offsetHeight * 2;
    ctx.scale(2, 2);
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#1a1a1a';
  }, [step]);

  const getPos = (e: React.MouseEvent | React.TouchEvent) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  const startDraw = (e: React.MouseEvent | React.TouchEvent) => {
    e.preventDefault();
    setIsDrawing(true);
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    const pos = getPos(e);
    ctx.beginPath();
    ctx.moveTo(pos.x, pos.y);
  };

  const draw = (e: React.MouseEvent | React.TouchEvent) => {
    if (!isDrawing) return;
    e.preventDefault();
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    const pos = getPos(e);
    ctx.lineTo(pos.x, pos.y);
    ctx.stroke();
    setHasSignature(true);
  };

  const stopDraw = () => setIsDrawing(false);

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasSignature(false);
  };

  // Request OTP (email or WhatsApp)
  const requestOTP = async (channel: 'email' | 'whatsapp') => {
    setIsSubmitting(true);
    setError('');
    try {
      const res = await fetch(`${API_BASE}/api/quote-sign/${token}/otp`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel }),
      });
      const data = await res.json();
      if (res.status === 410) { setGoneMessage(data.error || 'Preventivo non più valido'); return; }
      if (data.error) { setError(data.error); return; }
      setEmailHint(data.hint || data.email_hint);
      setOtpChannel(channel);
      setStep('otp_sent');
    } catch { setError('Errore invio OTP'); }
    finally { setIsSubmitting(false); }
  };

  const otpChannels: string[] = Array.isArray(quote?.otp_channels) ? quote.otp_channels : ['email'];

  // Verify OTP and show sign canvas
  const verifyAndSign = () => {
    if (otpInput.length !== 6) return;
    setStep('sign');
  };

  const options = paymentOptions ?? [];
  const needsChoice = options.length > 1;
  const chosenOption = options.find((o) => o.id === chosenOptionId) ?? null;
  const scrollToOptions = () => {
    document.getElementById('modalita-pagamento')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // Submit signature
  const submitSignature = async () => {
    if (!hasSignature || !otpInput) return;
    if (vessatorie.length && !vessatorieApproved) return;
    if (needsChoice && !chosenOption) {
      setError('Scegli la modalità di pagamento');
      return;
    }
    setIsSubmitting(true);
    setError('');
    const signatureImage = canvasRef.current?.toDataURL('image/png') || '';

    try {
      const res = await fetch(`${API_BASE}/api/quote-sign/${token}/sign`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          otp: otpInput,
          signature_image: signatureImage,
          signer_name: signerName,
          vessatorie_approved: vessatorie.length ? vessatorieApproved : undefined,
          payment_option_id: chosenOption?.id ?? undefined,
        }),
      });
      const data = await res.json();
      if (res.status === 410) { setGoneMessage(data.error || 'Preventivo non più valido'); setIsSubmitting(false); return; }
      if (data.error) { setError(data.error); setIsSubmitting(false); return; }
      setSignResult({
        signed_at: data.signed_at,
        payment_option_id: data.payment_option_id ?? chosenOption?.id ?? null,
        total_cents: typeof data.total_cents === 'number' ? data.total_cents : null,
        installments: Array.isArray(data.installments) ? data.installments : [],
      });
      setStep('done');
    } catch { setError('Errore durante la firma'); }
    finally { setIsSubmitting(false); }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-foreground" />
      </div>
    );
  }

  if (error && !quote) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="text-center">
          <p className="text-lg font-medium text-foreground">Preventivo non trovato</p>
          <p className="text-sm text-muted-foreground mt-1">{error}</p>
        </div>
      </div>
    );
  }

  if (step === 'done') {
    const doneOption = options.find((o) => o.id === signResult?.payment_option_id) ?? chosenOption;
    const created = signResult?.installments ?? [];
    return (
      <div className="min-h-screen bg-background text-foreground px-4 py-12">
        <div className="w-full max-w-md mx-auto">
          <div className="text-center">
            <CheckCircle2 className="h-16 w-16 text-status-success mx-auto mb-4" />
            <h1 className="text-2xl font-medium text-foreground mb-2">Preventivo firmato!</h1>
            <p className="text-muted-foreground">Grazie, la tua firma è registrata.</p>
          </div>

          {doneOption && (
            <div className="mt-6 bg-card rounded-sm border p-5">
              <p className="font-mono text-[0.75rem] uppercase tracking-[0.05em] text-muted-foreground">Pagamento scelto</p>
              <div className="mt-1 flex items-baseline justify-between gap-3">
                <span className="font-semibold">{doneOption.label}</span>
                <span className="font-semibold text-foreground tabular-nums">{formatEuroCents(signResult?.total_cents ?? doneOption.total_cents)}</span>
              </div>
              {doneOption.method && <p className="text-xs text-muted-foreground mt-0.5">Via {doneOption.method}</p>}
              <ul className="mt-3 divide-y text-sm">
                {created.length > 0
                  ? created.map((r, i) => {
                      const due = r.due_date
                        ? `Scadenza ${formatPlanDate(r.due_date)}`
                        : r.milestone || 'Alla fase del lavoro indicata';
                      return (
                        <li key={i} className="flex items-baseline justify-between gap-3 py-2">
                          <span className="min-w-0">
                            <span className="block text-foreground">{r.label} · {formatPercent(r.percent)}%</span>
                            <span className="block text-xs text-muted-foreground">{due}</span>
                          </span>
                          <span className="shrink-0 font-medium tabular-nums">{formatEuroCents(r.amount_cents)}</span>
                        </li>
                      );
                    })
                  : doneOption.installments.map((r, i) => {
                      const hint = dueHint(r.label, r);
                      return (
                        <li key={i} className="flex items-baseline justify-between gap-3 py-2">
                          <span className="min-w-0">
                            <span className="block text-foreground">{r.label}</span>
                            {hint && <span className="block text-xs text-muted-foreground">{capitalize(hint)}</span>}
                          </span>
                          <span className="shrink-0 font-medium tabular-nums">{formatEuroCents(r.amount_cents)}</span>
                        </li>
                      );
                    })}
              </ul>
            </div>
          )}

          <div className="mt-4 flex items-start gap-2 rounded-sm bg-muted px-4 py-3 text-sm text-foreground">
            <Mail className="h-4 w-4 mt-0.5 shrink-0 text-foreground" />
            <span>
              Ti arriva via email la copia firmata del preventivo in PDF
              {doneOption ? ', con le rate e le coordinate per il pagamento' : ''}.
              Se non la trovi, controlla anche nello spam.
            </span>
          </div>
        </div>
      </div>
    );
  }

  // Scaduto, annullato, bozza: niente OTP né firma. Più modalità: si sceglie.
  const unavailable = unavailableReason(quote, goneMessage);
  const choosable = !unavailable && quote?.status !== 'signed' && needsChoice;

  // items can arrive double-encoded from legacy rows (jsonb holding a JSON
  // string) — never call .map on a non-array or the whole page error-boundaries.
  const rawItems = typeof quote?.items === 'string'
    ? (() => { try { return JSON.parse(quote.items); } catch { return []; } })()
    : quote?.items;
  const items = Array.isArray(rawItems) ? rawItems : [];

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Header */}
      <div className="bg-card border-b border-border">
        <div className="max-w-3xl mx-auto px-4 py-5 flex items-center justify-between gap-3">
          <Logo className="h-7 w-auto text-foreground" />
          <span className="font-mono text-[0.75rem] uppercase tracking-[0.05em] text-muted-foreground">Preventivo</span>
        </div>
      </div>

      <div className="max-w-3xl mx-auto px-4 py-8">
        {/* Quote details */}
        <div className="bg-card rounded-sm border p-6 mb-6">
          <h1 className="text-xl font-medium text-foreground">{quote.title}</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Per: {quote.customer_name || '—'}{quote.company_name ? ` · ${quote.company_name}` : ''}
          </p>

          {/* Items */}
          {items.length > 0 && (
            <div className="mt-6 border rounded-sm overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="bg-background text-left font-mono text-[0.75rem] uppercase tracking-[0.05em] text-muted-foreground">
                  <th className="px-4 py-2">Descrizione</th>
                  <th className="px-4 py-2 text-right">Importo</th>
                </tr></thead>
                <tbody>
                  {items.map((item: any, i: number) => (
                    <tr key={i} className="border-t">
                      <td className="px-4 py-3">{item.description}</td>
                      <td className="px-4 py-3 text-right font-medium">{formatEuro(item.total)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t bg-background font-semibold">
                    <td className="px-4 py-3">Totale</td>
                    <td className="px-4 py-3 text-right text-foreground">{formatEuro(quote.total)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}

          {quote.amount_summary && (
            <div className="mt-3 flex items-baseline justify-between gap-3 rounded-sm bg-muted px-4 py-3 text-sm">
              <span className="text-foreground">Importo per te</span>
              <span className="font-semibold text-foreground text-right">{quote.amount_summary}</span>
            </div>
          )}

          {/* The items table above is only a summary — the real contract is the
              document (imported HTML or rendered PDF). Embed it so the
              customer reads what they sign; new-tab / download as fallback
              (mobile browsers often render only the first PDF page inline). */}
          {quote.has_document && (
            <div className="mt-6">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <p className="font-mono text-[0.75rem] uppercase tracking-[0.05em] text-muted-foreground">Documento completo · da leggere prima della firma</p>
                <div className="flex items-center gap-4">
                  <a
                    href={`${API_BASE}/api/quote-sign/${token}/document`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground hover:text-foreground"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    Apri a schermo intero
                  </a>
                  {quote.document_type === 'pdf' && (
                    <a
                      href={`${API_BASE}/api/quote-sign/${token}/document?download=1`}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground hover:text-foreground"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Scarica PDF
                    </a>
                  )}
                </div>
              </div>
              <iframe
                src={`${API_BASE}/api/quote-sign/${token}/document`}
                title="Documento preventivo completo"
                className="w-full rounded-sm border bg-card"
                style={{ height: '75vh' }}
              />
            </div>
          )}

          {/* Modalità di pagamento: il cliente le vede (e ne sceglie una) PRIMA
              di firmare, non solo dentro il documento. */}
          {paymentOptions !== null ? (
            options.length > 0 && (
              <fieldset id="modalita-pagamento" className="mt-4 border rounded-sm p-4 scroll-mt-4">
                <legend className="px-1 font-mono text-[0.75rem] uppercase tracking-[0.05em] text-muted-foreground">
                  {choosable ? 'Scegli come pagare' : 'Modalità di pagamento'}
                </legend>
                {choosable && (
                  <p className="text-sm text-muted-foreground mb-3">
                    Scegli la modalità che preferisci: vale insieme alla firma.
                  </p>
                )}
                <div className="space-y-3" role={choosable ? 'radiogroup' : undefined} aria-required={choosable || undefined}>
                  {options.map((o) => {
                    const selected = quote.status === 'signed'
                      ? o.id === quote.chosen_payment_option_id
                      : o.id === chosenOptionId;
                    const single = o.installments.length === 1;
                    const body = (
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                          <span className="font-semibold text-foreground">
                            {o.label}
                            {o.is_recommended && (
                              <span className="ml-2 inline-block rounded-sm bg-transparent border border-foreground px-1.5 py-0.5 align-middle text-[11px] font-medium text-foreground">Consigliata</span>
                            )}
                            {o.discount_percent > 0 && (
                              <span className="ml-2 inline-block rounded-sm bg-status-success-soft px-1.5 py-0.5 align-middle text-[11px] font-medium text-status-success-foreground">-{formatPercent(o.discount_percent)}%</span>
                            )}
                            {quote.status === 'signed' && selected && (
                              <span className="ml-2 inline-block rounded-sm bg-status-success-soft px-1.5 py-0.5 align-middle text-[11px] font-medium text-status-success-foreground">Scelta</span>
                            )}
                          </span>
                          <span className="font-semibold text-foreground tabular-nums">{formatEuroCents(o.total_cents)}</span>
                        </div>
                        {(o.method || o.note) && (
                          <p className="text-xs text-muted-foreground mt-0.5">
                            {[o.method ? `Via ${o.method}` : '', o.note ?? ''].filter(Boolean).join(' · ')}
                          </p>
                        )}
                        {o.installments.length > 0 && (
                          <ul className="mt-2 space-y-1 text-sm">
                            {o.installments.map((r, i) => {
                              const hint = dueHint(r.label, r);
                              return (
                                <li key={i} className="flex items-baseline justify-between gap-3">
                                  <span className="min-w-0 text-foreground">
                                    {r.label}
                                    {!single && <span className="text-muted-foreground/70"> · {formatPercent(r.percent)}%</span>}
                                    {hint && <span className="block text-xs text-muted-foreground">{capitalize(hint)}</span>}
                                  </span>
                                  <span className="shrink-0 tabular-nums text-foreground">{formatEuroCents(r.amount_cents)}</span>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    );
                    return choosable ? (
                      <label
                        key={o.id}
                        className={`flex items-start gap-3 rounded-sm border p-3 cursor-pointer transition-colors ${selected ? 'border-foreground bg-muted/60 ring-1 ring-foreground' : 'hover:border-border-strong'}`}
                      >
                        <input
                          type="radio"
                          name="payment_option"
                          value={o.id}
                          checked={selected}
                          onChange={() => { setChosenOptionId(o.id); setError(''); }}
                          className="mt-1 h-4 w-4 shrink-0 accent-foreground"
                        />
                        {body}
                      </label>
                    ) : (
                      <div
                        key={o.id}
                        className={`flex items-start gap-3 rounded-sm border p-3 ${quote.status === 'signed' && quote.chosen_payment_option_id && !selected ? 'opacity-50' : ''} ${quote.status === 'signed' && selected ? 'border-status-success/30 bg-status-success-soft/50' : ''}`}
                      >
                        {body}
                      </div>
                    );
                  })}
                </div>
              </fieldset>
            )
          ) : pagamento.length > 0 && (
            <div className="mt-4 border rounded-sm p-4">
              <p className="font-mono text-[0.75rem] uppercase tracking-[0.05em] text-muted-foreground mb-2">Modalità di pagamento</p>
              <ul className="space-y-2">
                {pagamento.map((p, i) => (
                  <li key={i} className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="text-foreground">
                      {p.nome}
                      {p.rate.length > 0 && (
                        <span className="text-muted-foreground/70 text-xs block">
                          {p.rate.map((r) => `${r.percentuale}% ${r.momento}`).join(' · ')}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 text-right">
                      {p.importo != null && (
                        <span className="font-semibold text-foreground">{formatEuro(p.importo, Number.isInteger(p.importo) ? 0 : 2)}</span>
                      )}
                      {p.sconto_percentuale != null && (
                        <span className="ml-2 text-xs text-status-success font-medium">-{p.sconto_percentuale}%</span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {quote.notes && (
            <div className="mt-4 p-3 bg-background rounded-sm text-sm text-muted-foreground">{quote.notes}</div>
          )}

          {quote.valid_until && (
            <p className="mt-3 text-xs text-muted-foreground/70">Valido fino al {new Date(quote.valid_until).toLocaleDateString('it-IT')}</p>
          )}
        </div>

        {/* Not signable (expired, cancelled, draft) / already signed / sign flow */}
        {unavailable ? (
          <div className="bg-card rounded-sm border p-6 text-center">
            {unavailable === 'cancelled' || unavailable === 'rejected'
              ? <Ban className="h-10 w-10 text-muted-foreground/70 mx-auto mb-3" />
              : <CalendarX2 className="h-10 w-10 text-status-warning mx-auto mb-3" />}
            <h2 className="text-lg font-medium text-foreground">
              {unavailable === 'expired'
                ? 'Preventivo scaduto'
                : unavailable === 'draft'
                  ? 'Preventivo non ancora disponibile'
                  : unavailable === 'gone'
                    ? 'Preventivo non più firmabile'
                    : 'Preventivo non più disponibile'}
            </h2>
            <p className="text-sm text-muted-foreground mt-1 max-w-md mx-auto">
              {unavailable === 'expired'
                ? `${quote.valid_until ? `La validità è terminata il ${formatPlanDate(String(quote.valid_until).slice(0, 10))}` : 'La validità è terminata'}: non si può più firmare. Contattaci per ricevere una versione aggiornata.`
                : unavailable === 'cancelled' || unavailable === 'rejected'
                  ? 'Questo preventivo è stato ritirato e non si può più firmare. Contattaci se hai domande.'
                  : unavailable === 'draft'
                    ? 'Il preventivo è ancora in preparazione: riceverai il link per firmarlo appena sarà pronto.'
                    : `${goneMessage.replace(/[.\s]+$/, '')}. Contattaci per ricevere una versione aggiornata.`}
            </p>
          </div>
        ) : quote.status === 'signed' ? (
          <div className="bg-status-success-soft border border-status-success/30 rounded-sm p-6 text-center">
            <CheckCircle2 className="h-10 w-10 text-status-success mx-auto mb-2" />
            <p className="font-semibold text-status-success-foreground">Questo preventivo è già stato firmato</p>
            <p className="text-sm text-status-success mt-1">Firmato da {quote.signer_name || 'il cliente'} il {new Date(quote.signed_at).toLocaleDateString('it-IT')}</p>
          </div>
        ) : (
          <>
            {/* Step: View → Request OTP */}
            {step === 'view' && (
              <div className="bg-card rounded-sm border p-6 text-center">
                <PenTool className="h-8 w-8 text-foreground mx-auto mb-3" />
                <h2 className="text-lg font-medium mb-1">Firma questo preventivo</h2>
                <p className="text-sm text-muted-foreground mb-4">
                  Ti invieremo un codice di verifica per confermare la tua identità.
                </p>
                <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
                  {otpChannels.includes('email') && (
                    <Button onClick={() => requestOTP('email')} disabled={isSubmitting}>
                      {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Send className="h-4 w-4 mr-2" />}
                      Codice via Email
                    </Button>
                  )}
                  {otpChannels.includes('whatsapp') && (
                    <Button onClick={() => requestOTP('whatsapp')} disabled={isSubmitting} variant="outline">
                      {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Send className="h-4 w-4 mr-2" />}
                      Codice via WhatsApp
                    </Button>
                  )}
                </div>
                {error && <p className="text-sm text-status-danger mt-3">{error}</p>}
              </div>
            )}

            {/* Step: OTP sent → Enter code */}
            {step === 'otp_sent' && (
              <div className="bg-card rounded-sm border p-6">
                <h2 className="text-lg font-medium mb-1">Inserisci il codice</h2>
                <p className="text-sm text-muted-foreground mb-4">
                  Abbiamo inviato un codice a 6 cifre {otpChannel === 'whatsapp' ? 'su WhatsApp al numero' : 'a'} <strong>{emailHint}</strong>
                </p>
                <div className="max-w-xs mx-auto space-y-3">
                  <Input
                    value={otpInput}
                    onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    className="text-center text-2xl tracking-[0.5em] h-12 font-mono"
                    maxLength={6}
                    autoFocus
                  />
                  <Button onClick={verifyAndSign} disabled={otpInput.length !== 6} className="w-full">
                    Verifica e procedi alla firma
                  </Button>
                  {error && <p className="text-sm text-status-danger">{error}</p>}
                </div>
              </div>
            )}

            {/* Step: Sign → Canvas */}
            {step === 'sign' && (
              <div className="bg-card rounded-sm border p-6 space-y-4">
                <h2 className="text-lg font-medium">Firma qui sotto</h2>
                <div className="space-y-2">
                  <Label className="text-sm">Il tuo nome</Label>
                  <Input value={signerName} onChange={(e) => setSignerName(e.target.value)} placeholder="Nome e cognome" />
                </div>
                <div>
                  <Label className="text-sm">Firma</Label>
                  <div className="mt-1 border-2 border-dashed border-border-strong rounded-sm bg-card relative" style={{ height: '160px' }}>
                    <canvas
                      ref={canvasRef}
                      className="w-full h-full cursor-crosshair touch-none"
                      onMouseDown={startDraw}
                      onMouseMove={draw}
                      onMouseUp={stopDraw}
                      onMouseLeave={stopDraw}
                      onTouchStart={startDraw}
                      onTouchMove={draw}
                      onTouchEnd={stopDraw}
                    />
                    {!hasSignature && (
                      <p className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground/70 pointer-events-none">
                        Firma qui con il mouse o il dito
                      </p>
                    )}
                  </div>
                  <button onClick={clearCanvas} className="text-xs text-muted-foreground/70 hover:text-muted-foreground mt-1">Cancella firma</button>
                </div>

                {/* Artt. 1341-1342 c.c. — specific approval of vessatorie clauses */}
                {/* Modalità di pagamento: scelta sopra, riepilogata qui. */}
                {options.length > 0 && (
                  <div className={`rounded-sm border p-3 text-sm ${needsChoice && !chosenOption ? 'border-status-danger/30 bg-status-danger-soft' : 'bg-background'}`}>
                    {chosenOption ? (
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span>
                          <span className="text-muted-foreground">Pagamento: </span>
                          <b>{chosenOption.label}</b> · <span className="tabular-nums">{formatEuroCents(chosenOption.total_cents)}</span>
                        </span>
                        {needsChoice && (
                          <button type="button" onClick={scrollToOptions} className="text-xs font-medium text-foreground hover:text-foreground">
                            Cambia
                          </button>
                        )}
                      </div>
                    ) : (
                      <p className="text-status-danger">
                        Scegli la modalità di pagamento{' '}
                        <button type="button" onClick={scrollToOptions} className="font-medium underline">qui sopra</button>{' '}
                        prima di firmare.
                      </p>
                    )}
                  </div>
                )}

                {vessatorie.length > 0 && (
                  <div className="border border-border bg-muted/50 rounded-sm p-4 space-y-3">
                    <p className="text-sm font-semibold text-foreground">Clausole che richiedono approvazione specifica</p>
                    <p className="text-xs text-muted-foreground">
                      Ai sensi degli artt. 1341 e 1342 del Codice Civile, le seguenti clausole richiedono
                      la tua approvazione esplicita e distinta dalla firma del preventivo.
                    </p>
                    <ul className="space-y-1">
                      {vessatorie.map((clause) => (
                        <li key={clause.numero} className="text-sm">
                          <button
                            type="button"
                            className="text-left w-full hover:bg-muted rounded-sm px-2 py-1 transition-colors"
                            onClick={() => setExpandedClause(expandedClause === clause.numero ? null : clause.numero)}
                          >
                            <span className="font-medium text-foreground">Art. {clause.numero} — {clause.titolo}</span>
                            <span className="text-muted-foreground/70 text-xs ml-1">{expandedClause === clause.numero ? '▲' : '▼'}</span>
                          </button>
                          {expandedClause === clause.numero && (
                            <p className="text-xs text-muted-foreground px-2 pb-1 pt-0.5">{clause.testo}</p>
                          )}
                        </li>
                      ))}
                    </ul>
                    <label className="flex items-start gap-2 cursor-pointer pt-1">
                      <input
                        type="checkbox"
                        className="mt-0.5 h-4 w-4 accent-foreground"
                        checked={vessatorieApproved}
                        onChange={(e) => setVessatorieApproved(e.target.checked)}
                      />
                      <span className="text-sm text-foreground">
                        Dichiaro di aver letto e compreso le clausole sopra elencate e le
                        <strong> approvo specificamente</strong> ai sensi degli artt. 1341-1342 c.c.
                      </span>
                    </label>
                  </div>
                )}

                <Button
                  onClick={submitSignature}
                  disabled={!hasSignature || isSubmitting || (vessatorie.length > 0 && !vessatorieApproved) || (needsChoice && !chosenOption)}
                  className="w-full"
                >
                  {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <PenTool className="h-4 w-4 mr-2" />}
                  Conferma e firma
                </Button>
                {error && <p className="text-sm text-status-danger">{error}</p>}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
