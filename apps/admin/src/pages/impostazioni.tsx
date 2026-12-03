import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Bell,
  User, Link2, Key, KeyRound, History, Palette, FileSignature, Sparkles,
  Trash2, CheckCircle2, XCircle, RefreshCw, Building2, CreditCard, MapPin,
  Shield, Activity, ChevronDown, Scale, Database, Download, Upload, AlertTriangle,
  Briefcase, Users, Calculator, Coins, Copy, MessageCircle, CalendarClock, ServerCog, FileCode2,
} from 'lucide-react';
import { DEFAULT_CONTRACT_ARTICLES, DEFAULT_CLAUSOLE_VESSATORIE, parseContractArticle } from '@calicchia/shared';
import { McpTokensSection } from './impostazioni/mcp-tokens-section';
import { CaldavTokensSection } from './impostazioni/caldav-tokens-section';
import { WhatsAppSection } from './impostazioni/whatsapp-section';
import { SecuritySection } from './impostazioni/security-section';
import { KnowledgeBaseSection } from './impostazioni/knowledge-base-section';
import { CaptchaSection } from './impostazioni/captcha-section';
import { StackBackupSection } from './impostazioni/stack-backup-section';
import { SystemJobsSection } from './impostazioni/system-jobs-section';
import { NotificationsSection } from './impostazioni/notifications-section';
import { EInvoiceSection } from './impostazioni/einvoice-section';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { useTopbar } from '@/hooks/use-topbar';
import { EmptyState } from '@/components/shared/empty-state';
import { apiFetch, apiFetchRaw } from '@/lib/api';
import { useConfirm } from '@/hooks/use-confirm';
import { useLocalizedPath } from '@/hooks/use-localized-navigation';
import { calV2Keys, getSyncStateV2, useCalendarV2Capabilities } from '@/lib/calendar-v2-api';
import { cn } from '@/lib/utils';

function Field({ label, value, onChange, type = 'text', placeholder = '', rows, description }: {
  label: string; value: string; onChange: (v: string) => void; type?: string; placeholder?: string; rows?: number; description?: string;
}) {
  return (
    <div className="space-y-1">
      <Label className="text-xs font-medium">{label}</Label>
      {rows ? (
        <Textarea value={value} onChange={(e) => onChange(e.target.value)} rows={rows} placeholder={placeholder} className="text-sm" />
      ) : (
        <Input type={type} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="text-sm h-9" />
      )}
      {description && <p className="text-[10px] text-muted-foreground">{description}</p>}
    </div>
  );
}

const NAV_GROUPS = [
  {
    label: 'Business',
    items: [
      { id: 'profilo', label: 'Profilo', icon: User },
      { id: 'studio-freelance', label: 'Operatività', icon: Briefcase },
      { id: 'sito-pubblico', label: 'Sito pubblico', icon: Palette },
    ],
  },
  {
    label: 'Documenti',
    items: [
      { id: 'preventivi', label: 'Preventivi & PDF', icon: FileSignature },
      { id: 'fattura-elettronica', label: 'Fattura elettronica', icon: FileCode2 },
    ],
  },
  {
    label: 'Integrazioni',
    items: [
      { id: 'integrazioni', label: 'Stato servizi', icon: Link2 },
      { id: 'whatsapp', label: 'WhatsApp', icon: MessageCircle },
    ],
  },
  {
    label: 'Sicurezza & accesso',
    items: [
      { id: 'sicurezza', label: 'Accesso e dispositivi', icon: Shield },
      { id: 'api-keys', label: 'API Keys', icon: Key },
      { id: 'mcp-tokens', label: 'Token MCP', icon: KeyRound },
      { id: 'caldav-tokens', label: 'CalDAV', icon: CalendarClock },
      { id: 'captcha', label: 'Captcha (Cap)', icon: Shield },
    ],
  },
  {
    label: 'AI & dati',
    items: [
      { id: 'knowledge-base', label: 'Knowledge Base AI', icon: Sparkles },
      { id: 'ai-costs', label: 'Costi AI', icon: Activity },
    ],
  },
  {
    label: 'Sistema',
    items: [
      { id: 'notifiche', label: 'Notifiche', icon: Bell },
      { id: 'sistema', label: 'Job in background', icon: ServerCog },
      { id: 'backup', label: 'Backup', icon: Database },
      { id: 'audit', label: 'Audit Log', icon: History },
    ],
  },
];

export default function ImpostazioniPage() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const location = useLocation();
  // Deep link: dallo stato della navigazione (banner KB) o dall'URL ?tab=
  // (link delle notifiche, es. ?tab=sistema per i job non riusciti).
  const [searchParams] = useSearchParams();
  const initialTab =
    (location.state as { activeTab?: string } | null)?.activeTab ?? searchParams.get('tab') ?? 'profilo';
  const [activeTab, setActiveTab] = useState(initialTab);
  useEffect(() => {
    const fromState = (location.state as { activeTab?: string } | null)?.activeTab;
    if (fromState && fromState !== activeTab) setActiveTab(fromState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);

  const { data: settingsData } = useQuery({ queryKey: ['settings'], queryFn: () => apiFetch('/api/settings') });
  const { data: keysData } = useQuery({ queryKey: ['api-keys'], queryFn: () => apiFetch('/api/keys') });
  const { data: auditData } = useQuery({ queryKey: ['audit-logs'], queryFn: () => apiFetch('/api/audit-logs?limit=50') });
  const { data: integrationsStatus, refetch: refetchIntegrations } = useQuery({
    queryKey: ['integrations-check'],
    queryFn: async () => { try { return await apiFetch('/api/settings/integrations-check'); } catch { return {}; } },
    // Interroga servizi esterni (Telegram, WhatsApp…): si aggiorna solo col bottone dedicato.
    meta: { skipGlobalRefetch: true },
  });
  const { data: aiUsage } = useQuery({
    queryKey: ['ai-usage'],
    queryFn: async () => { try { return await apiFetch('/api/settings/ai-usage'); } catch { return { totals: {}, byProvider: [], byDay: [], recentCalls: [] }; } },
  });

  // /api/settings risponde con { settings: {...keys} } — unwrap se presente.
  const settings = (((settingsData as any)?.settings ?? settingsData) || {}) as Record<string, any>;
  const businessProfile = settings['business.profile'] || {};
  const quoteSettings = settings['quote.settings'] || {};
  const freelancerStudio = settings['freelancer.studio'] || {};
  // Audit C-013/C-014: site.public is the marketing-surface key consumed by
  // sito-v3 through /api/public/site-config (brand/social/geo/desc/cal).
  const sitePublic = settings['site.public'] || {};
  // GET /api/keys risponde con l'array nudo: leggere solo .keys lasciava il
  // tab sempre vuoto (chiavi non visibili né revocabili).
  const apiKeys = Array.isArray(keysData) ? keysData : keysData?.keys || [];
  const auditLogs = auditData?.logs || auditData?.entries || [];

  const saveMutation = useMutation({
    mutationFn: async ({ key, value }: { key: string; value: any }) =>
      apiFetch(`/api/settings/${key}`, { method: 'PUT', body: JSON.stringify({ value }) }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['settings'] }); toast.success('Salvato'); },
    onError: (err) => toast.error(err instanceof Error && err.message ? err.message : 'Errore'),
  });

  const deleteKeyMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/keys/${id}`, { method: 'DELETE' }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['api-keys'] }); toast.success('Eliminata'); },
  });

  const [qs, setQs] = useState<Record<string, any>>({});
  const getQs = (key: string, fallback = '') => qs[key] !== undefined ? qs[key] : quoteSettings[key] ?? fallback;
  const setQsField = (key: string, value: any) => setQs((prev) => ({ ...prev, [key]: value }));

  const [openArticles, setOpenArticles] = useState<Set<number>>(new Set());
  const toggleArticle = (i: number) => setOpenArticles((prev) => {
    const next = new Set(prev);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    return next;
  });

  const [bp, setBp] = useState<Record<string, any>>({});
  // Il form usa chiavi piatte; lo schema canonico (seed, MCP, API) usa
  // fiscal_code, pec_email e address.{street,postal_code,city}. In lettura si
  // ripiega sulle canoniche così i campi non appaiono vuoti.
  const BP_ALIASES: Record<string, (p: Record<string, any>) => unknown> = {
    tax_code: (p) => p.fiscal_code,
    pec: (p) => p.pec_email,
    address_street: (p) => p.address?.street,
    address_zip: (p) => p.address?.postal_code,
    address_city: (p) => p.address?.city,
  };
  const getBp = (key: string) =>
    bp[key] !== undefined ? bp[key] : businessProfile[key] ?? BP_ALIASES[key]?.(businessProfile) ?? '';
  const setBpField = (key: string, value: any) => setBp((prev) => ({ ...prev, [key]: value }));

  const [fs, setFs] = useState<Record<string, any>>({});
  const getFs = (key: string, fallback: any = '') =>
    fs[key] !== undefined ? fs[key] : freelancerStudio[key] ?? fallback;
  const setFsField = (key: string, value: any) => setFs((prev) => ({ ...prev, [key]: value }));

  // site.public local state: simple scalars + a JSON-edited social[] and geo{}
  // (advanced shapes don't justify a custom array editor for now — the
  // textarea + JSON.parse path is fine because admin authors are trusted).
  const [sp, setSp] = useState<Record<string, any>>({});
  const getSp = (key: string, fallback = '') =>
    sp[key] !== undefined ? sp[key] : sitePublic[key] ?? fallback;
  const setSpField = (key: string, value: any) => setSp((prev) => ({ ...prev, [key]: value }));
  const [spSocialText, setSpSocialText] = useState<string | null>(null);
  const [spGeoText, setSpGeoText] = useState<string | null>(null);
  const socialJson = spSocialText !== null
    ? spSocialText
    : JSON.stringify(sitePublic.social ?? [], null, 2);
  const geoJson = spGeoText !== null
    ? spGeoText
    : JSON.stringify(sitePublic.geo ?? {}, null, 2);

  // Lo stato locale si azzera solo a salvataggio riuscito: prima veniva
  // svuotato subito e un 400 di validazione buttava via le modifiche.
  const saveQs = () => saveMutation.mutate(
    { key: 'quote.settings', value: { ...quoteSettings, ...qs } },
    { onSuccess: () => setQs({}) },
  );
  const saveBp = () => saveMutation.mutate(
    { key: 'business.profile', value: { ...businessProfile, ...bp } },
    { onSuccess: () => setBp({}) },
  );
  const saveFs = () => saveMutation.mutate(
    { key: 'freelancer.studio', value: { ...freelancerStudio, ...fs } },
    { onSuccess: () => setFs({}) },
  );
  const saveSp = () => {
    // Parse the JSON textareas with a tolerant fallback to the existing value
    // — the Save button is the user's commit, so a malformed JSON should
    // surface as an error toast rather than silently discarding their edits.
    let parsedSocial = sitePublic.social ?? [];
    let parsedGeo = sitePublic.geo ?? {};
    if (spSocialText !== null) {
      try { parsedSocial = JSON.parse(spSocialText); }
      catch { toast.error('JSON social non valido'); return; }
    }
    if (spGeoText !== null) {
      try { parsedGeo = JSON.parse(spGeoText); }
      catch { toast.error('JSON geo non valido'); return; }
    }
    const value = {
      ...sitePublic,
      ...sp,
      social: parsedSocial,
      geo: parsedGeo,
    };
    saveMutation.mutate({ key: 'site.public', value }, {
      onSuccess: () => {
        setSp({});
        setSpSocialText(null);
        setSpGeoText(null);
      },
    });
  };

  useTopbar({ title: 'Impostazioni', subtitle: 'Business, integrazioni, sicurezza, AI e sistema' });

  const intStatus = (integrationsStatus || {}) as Record<string, any>;

  return (
    <div className="flex gap-6 min-h-[calc(100vh-8rem)]">
      {/* Left nav */}
      <nav className="w-56 shrink-0 space-y-4">
        {NAV_GROUPS.map((group) => (
          <div key={group.label} className="space-y-1">
            <p className="px-3 text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/50">
              {group.label}
            </p>
            {group.items.map((item) => (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                className={cn(
                  'flex items-center gap-2.5 w-full rounded-lg px-3 py-2 text-sm transition-colors text-left',
                  activeTab === item.id
                    ? 'bg-primary/10 text-primary font-medium'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                <item.icon className="h-4 w-4 shrink-0" />
                {item.label}
              </button>
            ))}
          </div>
        ))}
      </nav>

      {/* Right content */}
      <div className="flex-1 max-w-3xl space-y-6">

        {/* === PROFILO === */}
        {activeTab === 'profilo' && (
          <>
            <div>
              <h2 className="text-lg font-semibold">Profilo Business</h2>
              <p className="text-sm text-muted-foreground">I tuoi dati aziendali e di contatto.</p>
            </div>

            <div className="rounded-xl border bg-card p-6 space-y-5">
              <div className="flex items-center gap-2 text-sm font-medium"><Building2 className="h-4 w-4 text-muted-foreground" /> Azienda</div>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Nome azienda" value={getBp('company_name')} onChange={(v) => setBpField('company_name', v)} placeholder="Calicchia Design" />
                <Field label="Ragione sociale" value={getBp('legal_name')} onChange={(v) => setBpField('legal_name', v)} />
                <Field label="P.IVA" value={getBp('vat_number')} onChange={(v) => setBpField('vat_number', v)} />
                <Field label="Codice Fiscale" value={getBp('tax_code')} onChange={(v) => setBpField('tax_code', v)} />
                <Field label="Email" value={getBp('email')} onChange={(v) => setBpField('email', v)} />
                <Field label="Telefono" value={getBp('phone')} onChange={(v) => setBpField('phone', v)} />
                <Field label="Sito web" value={getBp('website')} onChange={(v) => setBpField('website', v)} />
                <Field label="PEC" value={getBp('pec')} onChange={(v) => setBpField('pec', v)} />
              </div>
            </div>

            <div className="rounded-xl border bg-card p-6 space-y-5">
              <div className="flex items-center gap-2 text-sm font-medium"><MapPin className="h-4 w-4 text-muted-foreground" /> Indirizzo</div>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Via" value={getBp('address_street')} onChange={(v) => setBpField('address_street', v)} />
                <Field label="CAP" value={getBp('address_zip')} onChange={(v) => setBpField('address_zip', v)} />
                <Field label="Città" value={getBp('address_city')} onChange={(v) => setBpField('address_city', v)} />
                <Field label="Provincia" value={getBp('address_province')} onChange={(v) => setBpField('address_province', v)} />
              </div>
            </div>

            <div className="rounded-xl border bg-card p-6 space-y-5">
              <div className="flex items-center gap-2 text-sm font-medium"><CreditCard className="h-4 w-4 text-muted-foreground" /> Coordinate Bancarie</div>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Banca" value={getBp('bank_name')} onChange={(v) => setBpField('bank_name', v)} />
                <Field label="IBAN" value={getBp('bank_iban')} onChange={(v) => setBpField('bank_iban', v)} />
                <Field label="BIC/SWIFT" value={getBp('bank_bic')} onChange={(v) => setBpField('bank_bic', v)} />
              </div>
            </div>

            <Button onClick={saveBp} disabled={saveMutation.isPending || Object.keys(bp).length === 0}>
              {saveMutation.isPending ? 'Salvataggio...' : 'Salva profilo'}
            </Button>
          </>
        )}

        {/* === STUDIO FREELANCE === */}
        {activeTab === 'studio-freelance' && (
          <>
            <div>
              <h2 className="text-lg font-semibold">Studio freelance</h2>
              <p className="text-sm text-muted-foreground">
                Capacità mensile, tariffa di default e regime fiscale.
                Determinano badge disponibilità del sito, calcoli profittabilità e tasse stimate.
              </p>
            </div>

            <div className="rounded-xl border bg-card p-6 space-y-5">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Users className="h-4 w-4 text-muted-foreground" /> Capacità
              </div>
              <div className="grid grid-cols-2 gap-4">
                <Field
                  label="Max clienti / mese (reale)"
                  value={String(getFs('max_clients_per_month', 3))}
                  onChange={(v) => setFsField('max_clients_per_month', parseInt(v, 10) || 0)}
                  type="number"
                  description="Limite operativo interno. Usato dal dashboard capacity. Non mostrato al pubblico se i due campi sotto sono valorizzati."
                />
                <Field
                  label="Ore disponibili / settimana"
                  value={String(getFs('weekly_capacity_hours', 40))}
                  onChange={(v) => setFsField('weekly_capacity_hours', parseInt(v, 10) || 0)}
                  type="number"
                  description="Usato dal widget capacity nel dashboard"
                />
              </div>

              <div className="rounded-md border border-dashed bg-muted/30 p-4 space-y-3">
                <p className="text-xs font-medium text-muted-foreground">
                  Vetrina pubblica (scarcity marketing)
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Override cosmetici del badge "Disponibile · X/Y posti questo mese" sulla home.
                  Lasciali vuoti (o 0) per mostrare i numeri reali. Esempio: max reale 3,
                  imposta <em>visibile 6</em> + <em>fantasma 3</em> → al sito appare "3/6"
                  con zero clienti effettivi e "5/6 → ultimo posto" già al secondo cliente vero.
                </p>
                <div className="grid grid-cols-2 gap-4">
                  <Field
                    label="Slot visibili (display max)"
                    value={String(getFs('displayed_max_clients', 6))}
                    onChange={(v) => setFsField('displayed_max_clients', parseInt(v, 10) || 0)}
                    type="number"
                    description="Numero esibito a destra della frazione. Default 6."
                  />
                  <Field
                    label="Slot fantasma precaricati"
                    value={String(getFs('phantom_used_clients', 2))}
                    onChange={(v) => setFsField('phantom_used_clients', parseInt(v, 10) || 0)}
                    type="number"
                    description="Quantità sommata al conteggio clienti reali. Default 2 (parte già occupato). 0 disattiva l'effetto."
                  />
                </div>
              </div>
            </div>

            <div className="rounded-xl border bg-card p-6 space-y-5">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Coins className="h-4 w-4 text-muted-foreground" /> Tariffa
              </div>
              <div className="grid grid-cols-2 gap-4">
                <Field
                  label="Tariffa oraria default (€)"
                  value={String((getFs('default_hourly_rate_cents', 5000) || 0) / 100)}
                  onChange={(v) => setFsField('default_hourly_rate_cents', Math.round((parseFloat(v) || 0) * 100))}
                  type="number"
                  description="Usata quando un progetto non ha una tariffa propria"
                />
              </div>
            </div>

            <div className="rounded-xl border bg-card p-6 space-y-5">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Calculator className="h-4 w-4 text-muted-foreground" /> Regime fiscale
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <Label className="text-xs font-medium">Regime</Label>
                  <select
                    value={getFs('vat_regime', 'forfettario')}
                    onChange={(e) => setFsField('vat_regime', e.target.value)}
                    className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm"
                  >
                    <option value="forfettario">Forfettario</option>
                    <option value="ordinario">Ordinario</option>
                    <option value="none">Nessuno (non applicabile)</option>
                  </select>
                </div>
                <Field
                  label="Coefficiente redditività"
                  value={String(getFs('forfettario_coefficient', 0.78))}
                  onChange={(v) => setFsField('forfettario_coefficient', parseFloat(v) || 0)}
                  type="number"
                  description="Default 0.78 per codici ATECO web/IT"
                />
                <Field
                  label="Aliquota INPS gest. separata"
                  value={String(getFs('inps_rate', 0.2607))}
                  onChange={(v) => setFsField('inps_rate', parseFloat(v) || 0)}
                  type="number"
                  description="Es. 0.2607 = 26.07%"
                />
                <Field
                  label="Imposta sostitutiva IRPEF"
                  value={String(getFs('irpef_substitute_rate', 0.05))}
                  onChange={(v) => setFsField('irpef_substitute_rate', parseFloat(v) || 0)}
                  type="number"
                  description="5% primi 5 anni, poi 15%"
                />
                <Field
                  label="Plafond forfettario (€)"
                  value={String(getFs('forfettario_plafond_eur', 85000))}
                  onChange={(v) => setFsField('forfettario_plafond_eur', parseFloat(v) || 0)}
                  type="number"
                  description="Tetto ricavi annui (85.000€ dal 2023)"
                />
              </div>
              {(() => {
                // Anno precedente senza incassi nel registro (es. il primo anno
                // dopo la fase 3): imposta e contributi dalla dichiarazione, base
                // di saldo e acconti nella pagina Tasse.
                const prevYear = String(new Date().getFullYear() - 1);
                const history = (getFs('tax_history', {}) || {}) as Record<string, { imposta_sostitutiva_eur?: number; inps_eur?: number }>;
                const row = history[prevYear] ?? {};
                const setHistory = (field: 'imposta_sostitutiva_eur' | 'inps_eur', v: string) => {
                  const n = parseFloat(v.replace(',', '.'));
                  setFsField('tax_history', { ...history, [prevYear]: { ...row, [field]: Number.isFinite(n) ? n : 0 } });
                };
                return (
                  <div className="space-y-3 border-t pt-4">
                    <p className="text-xs text-muted-foreground">
                      Dalla dichiarazione del {prevYear}: servono per saldo e acconti nella pagina Tasse quando il {prevYear} non ha incassi nel registro.
                    </p>
                    <div className="grid grid-cols-2 gap-4">
                      <Field
                        label={`Imposta sostitutiva ${prevYear} (€)`}
                        value={String(row.imposta_sostitutiva_eur ?? '')}
                        onChange={(v) => setHistory('imposta_sostitutiva_eur', v)}
                        type="number"
                        description="Imposta dovuta per l'anno, non quanto versato"
                      />
                      <Field
                        label={`Contributi INPS ${prevYear} (€)`}
                        value={String(row.inps_eur ?? '')}
                        onChange={(v) => setHistory('inps_eur', v)}
                        type="number"
                        description="Contributi Gestione Separata dovuti per l'anno"
                      />
                    </div>
                  </div>
                );
              })()}
            </div>

            <Button onClick={saveFs} disabled={saveMutation.isPending || Object.keys(fs).length === 0}>
              {saveMutation.isPending ? 'Salvataggio...' : 'Salva impostazioni studio'}
            </Button>

            {/* Embed lead form */}
            <div className="rounded-xl border bg-card p-6 space-y-4 mt-6">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Sparkles className="h-4 w-4 text-muted-foreground" /> Embed form lead
              </div>
              <p className="text-xs text-muted-foreground">
                Genera uno snippet iframe da incollare su siti partner, landing esterne o newsletter.
                Le lead vengono inserite con sorgente <code className="text-[10px] bg-muted px-1 rounded">embed_form</code>
                e UTM tracking automatico.
              </p>
              {(() => {
                const baseUrl = (typeof window !== 'undefined'
                  ? `${window.location.protocol}//calicchia.design`
                  : 'https://calicchia.design');
                const sourceToken = (businessProfile.company_name || 'embed').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || 'embed';
                const iframeSrc = `${baseUrl}/it/embed/lead?source=${sourceToken}`;
                const snippet = `<iframe
  src="${iframeSrc}"
  width="100%"
  height="640"
  frameborder="0"
  style="border:0;max-width:560px;"
  title="Richiedi un preventivo"
></iframe>
<script>
  window.addEventListener('message', function(e) {
    if (e.data?.type === 'calicchia:lead-embed:resize') {
      var iframe = document.querySelector('iframe[src*="${baseUrl.replace(/^https?:\/\//, '')}/it/embed/lead"]');
      if (iframe) iframe.style.height = e.data.height + 'px';
    }
  });
</script>`;
                return (
                  <>
                    <Textarea
                      readOnly
                      value={snippet}
                      rows={12}
                      className="text-[10px] font-mono"
                      onFocus={(e) => e.currentTarget.select()}
                    />
                    <div className="flex items-center justify-between">
                      <a
                        href={iframeSrc}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[10px] text-primary hover:underline"
                      >
                        Anteprima form →
                      </a>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(snippet);
                            toast.success('Snippet copiato');
                          } catch {
                            toast.error('Impossibile copiare');
                          }
                        }}
                      >
                        <Copy className="h-3.5 w-3.5 mr-1.5" /> Copia snippet
                      </Button>
                    </div>
                    <p className="text-[10px] text-muted-foreground">
                      Token sorgente: <code className="bg-muted px-1 rounded">{sourceToken}</code>
                      (deriva dal nome azienda — modifica in alto per cambiarlo).
                      Aggiungi parametri UTM allo URL per tracciare campagne: <code className="bg-muted px-1 rounded">&amp;utm_source=...</code>
                    </p>
                  </>
                );
              })()}
            </div>
          </>
        )}

        {/* === SITO PUBBLICO === */}
        {activeTab === 'sito-pubblico' && (
          <>
            <div>
              <h2 className="text-lg font-semibold">Sito pubblico</h2>
              <p className="text-sm text-muted-foreground">
                Contenuto editabile del sito pubblico (calicchia.design) — brand, descrizione,
                CTA prenotazione, social, coordinate geografiche. Modificato qui, riflesso
                sul sito senza redeploy via{' '}
                <code className="bg-muted px-1 rounded">/api/public/site-config</code>{' '}
                (5 min cache).
              </p>
              <p className="text-[11px] text-muted-foreground mt-1">
                Email / telefono / indirizzo / P.IVA stanno in <strong>Profilo</strong>{' '}
                (chiave <code className="bg-muted px-1 rounded">business.profile</code>) —
                sono condivisi col PDF preventivi.
              </p>
            </div>

            <div className="rounded-xl border bg-card p-6 space-y-5">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Palette className="h-4 w-4 text-muted-foreground" /> Brand
              </div>
              <Field
                label="Brand"
                value={getSp('brand')}
                onChange={(v) => setSpField('brand', v)}
                placeholder="Caldes"
                description="Nome corto usato in metadata + footer (es. tab title)"
              />
              <Field
                label="Descrizione SEO"
                value={getSp('description')}
                onChange={(v) => setSpField('description', v)}
                rows={3}
                placeholder="Web Designer & Developer Freelance a Frosinone..."
                description="<meta name='description'> globale + OG/Twitter."
              />
              <Field
                label="URL prenotazione (cal)"
                value={getSp('cal')}
                onChange={(v) => setSpField('cal', v)}
                placeholder="/prenota/consulenza-gratuita-30min"
                description="CTA 'Prenota una call' nei menu e pagina contatti."
              />
            </div>

            <div className="rounded-xl border bg-card p-6 space-y-4">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Link2 className="h-4 w-4 text-muted-foreground" /> Social links
              </div>
              <p className="text-[11px] text-muted-foreground">
                Array JSON di <code className="bg-muted px-1 rounded">{`{ label, url, icon? }`}</code>.
                Le icone supportate sono Phosphor: <code>instagram-logo</code>, <code>linkedin-logo</code>,{' '}
                <code>github-logo</code>, <code>facebook-logo</code>, <code>telegram-logo</code>,{' '}
                <code>whatsapp-logo</code>, <code>mastodon-logo</code>, <code>git-branch</code>.
                Lasciare vuoto <code>[]</code> per disattivare la sezione social.
              </p>
              <Textarea
                value={socialJson}
                onChange={(e) => setSpSocialText(e.target.value)}
                rows={10}
                className="font-mono text-xs"
                placeholder='[{"label":"Instagram","url":"https://instagram.com/calicchia.design","icon":"instagram-logo"}]'
              />
            </div>

            <div className="rounded-xl border bg-card p-6 space-y-4">
              <div className="flex items-center gap-2 text-sm font-medium">
                <MapPin className="h-4 w-4 text-muted-foreground" /> Coordinate geografiche
              </div>
              <p className="text-[11px] text-muted-foreground">
                Oggetto JSON con <code>lat</code>, <code>lng</code>, <code>city</code>,{' '}
                <code>province</code>, <code>region</code>, <code>country</code>,{' '}
                <code>postalCode</code>. Pin sulla mappa del footer + LocalBusiness JSON-LD.
              </p>
              <Textarea
                value={geoJson}
                onChange={(e) => setSpGeoText(e.target.value)}
                rows={8}
                className="font-mono text-xs"
                placeholder='{"lat":41.60,"lng":13.35,"city":"Ceccano","province":"FR","region":"Lazio","country":"IT","postalCode":"03023"}'
              />
            </div>

            <Button
              onClick={saveSp}
              disabled={
                saveMutation.isPending
                && Object.keys(sp).length === 0
                && spSocialText === null
                && spGeoText === null
              }
            >
              {saveMutation.isPending ? 'Salvataggio...' : 'Salva sito pubblico'}
            </Button>
          </>
        )}

        {/* === PREVENTIVI === */}
        {activeTab === 'preventivi' && (
          <>
            <div>
              <h2 className="text-lg font-semibold">Preventivi & PDF</h2>
              <p className="text-sm text-muted-foreground">Brand, dati fornitore, regime fiscale e contratto per i PDF.</p>
            </div>

            <div className="rounded-xl border bg-card p-6 space-y-5">
              <div className="flex items-center gap-2 text-sm font-medium"><Palette className="h-4 w-4 text-muted-foreground" /> Brand</div>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Colore primario" value={getQs('colore_primario', '#f57f44')} onChange={(v) => setQsField('colore_primario', v)} type="color" />
                <Field label="Logo URL" value={getQs('logo_url', '')} onChange={(v) => setQsField('logo_url', v)} placeholder="/media/logo.svg" description="Wordmark su copertina e intestazioni; vuoto = ragione sociale in Funnel Display" />
              </div>
            </div>

            <div className="rounded-xl border bg-card p-6 space-y-5">
              <div className="flex items-center gap-2 text-sm font-medium"><FileSignature className="h-4 w-4 text-muted-foreground" /> Intestazione PDF</div>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Ragione sociale" value={getQs('ragione_sociale', '')} onChange={(v) => setQsField('ragione_sociale', v)} />
                <Field label="P.IVA" value={getQs('piva', '')} onChange={(v) => setQsField('piva', v)} />
                <Field label="Indirizzo" value={getQs('indirizzo', '')} onChange={(v) => setQsField('indirizzo', v)} />
                <Field label="Rappresentante" value={getQs('legale_rappresentante', '')} onChange={(v) => setQsField('legale_rappresentante', v)} />
                <Field label="Telefono" value={getQs('telefono', '')} onChange={(v) => setQsField('telefono', v)} />
                <Field label="Email" value={getQs('email_fornitore', '')} onChange={(v) => setQsField('email_fornitore', v)} />
                <Field label="Banca" value={getQs('banca', '')} onChange={(v) => setQsField('banca', v)} />
                <Field label="IBAN" value={getQs('iban', '')} onChange={(v) => setQsField('iban', v)} />
                <Field label="BIC / SWIFT" value={getQs('bic', '')} onChange={(v) => setQsField('bic', v)} />
                <Field label="Sito web" value={getQs('sito_web', '')} onChange={(v) => setQsField('sito_web', v)} placeholder="calicchia.design" />
              </div>
            </div>

            <div className="rounded-xl border bg-card p-6 space-y-5">
              <div className="flex items-center gap-2 text-sm font-medium"><Shield className="h-4 w-4 text-muted-foreground" /> Regime Fiscale</div>
              <Field label="Nota IVA" value={getQs('nota_iva', '')} onChange={(v) => setQsField('nota_iva', v)} rows={3} description="Apparirà nel footer di ogni pagina del PDF" />
              <Field label="Nota marca da bollo" value={getQs('marca_bollo_nota', '')} onChange={(v) => setQsField('marca_bollo_nota', v)} rows={2} />
              <div className="grid grid-cols-2 gap-4">
                <Field label="Soglia bollo (€)" value={getQs('soglia_bollo', '77.47')} onChange={(v) => setQsField('soglia_bollo', parseFloat(v) || 0)} type="number" />
                <Field label="Importo bollo (€)" value={getQs('importo_bollo', '2')} onChange={(v) => setQsField('importo_bollo', parseFloat(v) || 0)} type="number" />
              </div>
            </div>

            <div className="rounded-xl border bg-card p-6 space-y-5">
              <div className="flex items-center gap-2 text-sm font-medium"><Scale className="h-4 w-4 text-muted-foreground" /> Contratto Standard</div>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Foro competente" value={getQs('foro_competente', 'Tribunale di Frosinone')} onChange={(v) => setQsField('foro_competente', v)} />
                <Field label="Durata standard (mesi)" value={getQs('durata_standard_mesi', '12')} onChange={(v) => setQsField('durata_standard_mesi', parseInt(v) || 12)} type="number" />
              </div>

              <div className="space-y-1 pt-2">
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-medium">Articoli del contratto</Label>
                  <button
                    type="button"
                    className="text-[10px] text-primary hover:underline"
                    onClick={() => {
                      if (openArticles.size === 15) setOpenArticles(new Set());
                      else setOpenArticles(new Set(Array.from({ length: 15 }, (_, i) => i)));
                    }}
                  >
                    {openArticles.size === 15 ? 'Chiudi tutti' : 'Espandi tutti'}
                  </button>
                </div>
                <p className="text-[10px] text-muted-foreground mb-3">Modifica il testo di ciascun articolo. Verranno inclusi nei PDF dei preventivi.</p>

                <div className="space-y-1">
                  {Array.from({ length: 15 }, (_, i) => {
                    const articles: string[] = qs.contratto_articoli || quoteSettings.contratto_articoli || DEFAULT_CONTRACT_ARTICLES;
                    const vessatorie: number[] = qs.clausole_vessatorie || quoteSettings.clausole_vessatorie || DEFAULT_CLAUSOLE_VESSATORIE;
                    const value = articles[i] || DEFAULT_CONTRACT_ARTICLES[i];
                    const isOpen = openArticles.has(i);
                    const parsed = parseContractArticle(value, i);
                    const artTitle = `Art. ${parsed.numero} — ${parsed.titolo}`;
                    const isVessatoria = vessatorie.includes(parsed.numero);

                    return (
                      <div key={i} className="rounded-lg border bg-muted/20">
                        <div className="flex items-center gap-2 px-3 py-2">
                          <button
                            type="button"
                            className="flex items-center justify-between flex-1 text-left text-xs font-medium hover:bg-muted/40 transition-colors rounded"
                            onClick={() => toggleArticle(i)}
                          >
                            <span>{artTitle}</span>
                            <ChevronDown className={cn('h-3.5 w-3.5 text-muted-foreground transition-transform', isOpen && 'rotate-180')} />
                          </button>
                          <label
                            className="flex items-center gap-1.5 shrink-0 cursor-pointer text-[10px] text-muted-foreground"
                            title="Clausola vessatoria — richiede specifica approvazione ai sensi degli artt. 1341-1342 c.c."
                          >
                            <input
                              type="checkbox"
                              className="h-3 w-3 accent-primary"
                              checked={isVessatoria}
                              onChange={(e) => {
                                const next = e.target.checked
                                  ? [...vessatorie, parsed.numero].sort((a, b) => a - b)
                                  : vessatorie.filter((n) => n !== parsed.numero);
                                setQsField('clausole_vessatorie', next);
                              }}
                            />
                            Vessatoria
                          </label>
                        </div>
                        {isOpen && (
                          <div className="px-3 pb-3">
                            <Textarea
                              value={value}
                              onChange={(e) => {
                                const updated = [...articles];
                                updated[i] = e.target.value;
                                setQsField('contratto_articoli', updated);
                              }}
                              rows={3}
                              className="text-xs"
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <Button onClick={saveQs} disabled={saveMutation.isPending || Object.keys(qs).length === 0}>
              {saveMutation.isPending ? 'Salvataggio...' : 'Salva impostazioni preventivi'}
            </Button>
          </>
        )}

        {/* === INTEGRAZIONI === */}
        {activeTab === 'integrazioni' && (
          <>
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold">Integrazioni</h2>
                <p className="text-sm text-muted-foreground">Stato delle connessioni con servizi esterni.</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => refetchIntegrations()}>
                <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Verifica
              </Button>
            </div>

            <div className="space-y-3">
              {[
                { key: 'calcom', name: 'Cal.com', desc: 'Booking appuntamenti', category: 'Calendario' },
                { key: 'whatsapp', name: 'WhatsApp (GOWA)', desc: 'Gateway WhatsApp self-hosted', category: 'Comunicazione' },
                { key: 'resend', name: 'Resend', desc: 'Email transazionali', category: 'Comunicazione' },
                { key: 'smtp', name: 'SMTP', desc: 'Email operative e notifiche', category: 'Comunicazione' },
                { key: 'telegram', name: 'Telegram Bot', desc: 'Comandi + notifiche push', category: 'Comunicazione' },
                { key: 'turnstile', name: 'Turnstile', desc: 'Anti-bot per i form del sito', category: 'Sicurezza' },
                { key: 'infomaniak', name: 'Infomaniak AI', desc: 'LLM principale EU/Svizzera', category: 'AI & Generazione' },
                { key: 'openai', name: 'OpenAI', desc: 'Fallback AI, tool calling e immagini', category: 'AI & Generazione' },
                { key: 'anthropic', name: 'Anthropic', desc: 'Copy e email di qualita', category: 'AI & Generazione' },
                { key: 'perplexity', name: 'Perplexity', desc: 'Ricerca web per blog', category: 'AI & Generazione' },
                { key: 'zimage', name: 'Z-Image (KIE)', desc: 'Generazione cover blog AI', category: 'AI & Generazione' },
                { key: 'dalle', name: 'DALL-E', desc: 'Generazione immagini (usa OpenAI)', category: 'AI & Generazione' },
                { key: 'gemini', name: 'Google Gemini', desc: 'Fallback LLM aggiuntivo', category: 'AI & Generazione' },
                { key: 'unsplash', name: 'Unsplash', desc: 'Foto stock per cover blog', category: 'AI & Generazione' },
                { key: 's4', name: 'MEGA S4', desc: 'Storage Knowledge Base AI', category: 'AI & Dati' },
                { key: 'stripe', name: 'Stripe', desc: 'Pagamenti online', category: 'Pagamenti' },
                { key: 'paypal', name: 'PayPal', desc: 'Pagamenti PayPal', category: 'Pagamenti' },
                { key: 'revolut', name: 'Revolut', desc: 'Pagamenti Revolut', category: 'Pagamenti' },
                { key: 'bugsink', name: 'Bugsink', desc: 'Error tracking', category: 'Monitoring' },
              ].map((int, i, arr) => {
                const status = intStatus[int.key];
                const connected = status?.connected ?? false;
                const showCategory = i === 0 || arr[i - 1].category !== int.category;
                return (
                  <div key={int.key}>
                    {showCategory && (
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/50 mt-4 mb-2 first:mt-0">{int.category}</p>
                    )}
                    <div className="rounded-xl border bg-card px-4 py-3.5 flex items-center gap-4">
                      <div className={cn(
                        'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg',
                        connected ? 'bg-emerald-500/10 text-emerald-600' : 'bg-red-500/10 text-red-500'
                      )}>
                        {connected ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium">{int.name}</p>
                        <p className="text-xs text-muted-foreground truncate">
                          {connected ? (status?.detail || 'Connesso') : (status?.action || int.desc)}
                        </p>
                      </div>
                      <Badge variant="outline" className={cn(
                        'text-[10px] px-2 shrink-0',
                        connected ? 'border-emerald-500/20 text-emerald-600 bg-emerald-500/5' : 'border-red-500/20 text-red-500 bg-red-500/5'
                      )}>
                        {connected ? 'Attivo' : 'Inattivo'}
                      </Badge>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
        {/* === COSTI AI === */}
        {activeTab === 'ai-costs' && (() => {
          const usage = (aiUsage || {}) as any;
          const totals = usage.totals || {};
          const byProvider = usage.byProvider || [];
          const recentCalls = usage.recentCalls || [];
          return (
            <>
              <div>
                <h2 className="text-lg font-semibold">Costi AI</h2>
                <p className="text-sm text-muted-foreground">Tracciamento completo di ogni chiamata LLM.</p>
              </div>

              {/* KPI */}
              <div className="grid grid-cols-4 gap-3">
                <div className="rounded-xl border bg-card p-4 text-center">
                  <p className="text-2xl font-bold">{totals.calls || 0}</p>
                  <p className="text-[10px] text-muted-foreground mt-1">Chiamate (30gg)</p>
                </div>
                <div className="rounded-xl border bg-card p-4 text-center">
                  <p className="text-2xl font-bold">{((totals.total_tokens || 0) / 1000).toFixed(0)}k</p>
                  <p className="text-[10px] text-muted-foreground mt-1">Token totali</p>
                </div>
                <div className="rounded-xl border bg-card p-4 text-center">
                  <p className="text-2xl font-bold text-primary">€{(totals.total_cost || 0).toFixed(4)}</p>
                  <p className="text-[10px] text-muted-foreground mt-1">Costo totale</p>
                </div>
                <div className="rounded-xl border bg-card p-4 text-center">
                  <p className="text-2xl font-bold">€{totals.calls ? ((totals.total_cost || 0) / totals.calls).toFixed(4) : '0'}</p>
                  <p className="text-[10px] text-muted-foreground mt-1">Costo medio/call</p>
                </div>
              </div>

              {/* By provider */}
              {byProvider.length > 0 && (
                <div className="rounded-xl border bg-card p-5 space-y-3">
                  <h3 className="text-sm font-semibold">Per provider</h3>
                  <div className="space-y-2">
                    {byProvider.map((p: any) => (
                      <div key={p.provider} className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <div className="h-2 w-2 rounded-full bg-primary" />
                          <span className="text-sm">{p.provider}</span>
                        </div>
                        <div className="flex items-center gap-4 text-xs text-muted-foreground">
                          <span>{p.calls} calls</span>
                          <span>{(p.tokens / 1000).toFixed(0)}k token</span>
                          <span className="font-medium text-foreground">€{parseFloat(p.cost).toFixed(4)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Recent calls */}
              <div className="rounded-xl border bg-card overflow-hidden">
                <div className="px-5 py-3 border-b">
                  <h3 className="text-sm font-semibold">Ultime chiamate</h3>
                </div>
                {recentCalls.length === 0 ? (
                  <div className="p-8 text-center text-xs text-muted-foreground">Nessuna chiamata AI registrata.</div>
                ) : (
                  <div className="max-h-[400px] overflow-y-auto scrollbar-thin divide-y">
                    {recentCalls.map((call: any, i: number) => (
                      <div key={i} className="flex items-center gap-3 px-5 py-2.5 text-xs">
                        <div className={cn('h-1.5 w-1.5 rounded-full shrink-0', call.success ? 'bg-emerald-500' : 'bg-red-500')} />
                        <div className="flex-1 min-w-0">
                          <span className="font-medium">{call.model}</span>
                          <span className="text-muted-foreground ml-2">{call.task_type} · {call.channel}</span>
                        </div>
                        <span className="text-muted-foreground">{call.input_tokens + call.output_tokens} tok</span>
                        <span className="text-muted-foreground">{call.duration_ms}ms</span>
                        <span className="font-medium w-16 text-right">€{parseFloat(call.cost_eur || 0).toFixed(5)}</span>
                        <span className="text-muted-foreground w-12 text-right">
                          {new Date(call.created_at).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          );
        })()}

        {/* === API KEYS === */}
        {activeTab === 'api-keys' && (
          <>
            <div>
              <h2 className="text-lg font-semibold">API Keys</h2>
              <p className="text-sm text-muted-foreground">Chiavi di accesso per integrazioni esterne.</p>
            </div>

            {apiKeys.length === 0 ? (
              <EmptyState title="Nessuna API key" description="Le chiavi create appariranno qui" icon={Key} />
            ) : (
              <div className="rounded-xl border bg-card divide-y">
                {apiKeys.map((key: any) => (
                  <div key={key.id} className="flex items-center gap-3 px-5 py-3.5">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                      <Key className="h-3.5 w-3.5 text-muted-foreground" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium">{key.name || 'API Key'}</p>
                      <p className="text-xs text-muted-foreground font-mono">{key.key_prefix || key.id?.slice(0, 8)}...</p>
                    </div>
                    <span className="text-[10px] text-muted-foreground">
                      {key.created_at ? new Date(key.created_at).toLocaleDateString('it-IT') : ''}
                    </span>
                    <Button variant="ghost" size="icon" className="h-7 w-7" onClick={async () => {
                      if (await confirm({ title: 'Eliminare questa chiave?', variant: 'destructive' })) deleteKeyMutation.mutate(key.id);
                    }}>
                      <Trash2 className="h-3.5 w-3.5 text-destructive" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* === FATTURA ELETTRONICA === */}
        {activeTab === 'fattura-elettronica' && <EInvoiceSection />}

        {/* === KNOWLEDGE BASE AI === */}
        {activeTab === 'knowledge-base' && <KnowledgeBaseSection />}

        {/* === TOKEN MCP === */}
        {activeTab === 'sicurezza' && <SecuritySection />}

        {activeTab === 'mcp-tokens' && <McpTokensSection />}

        {/* === APP-PASSWORD CALDAV (Radicale) === */}
        {activeTab === 'caldav-tokens' && <CaldavTokensSection />}

        {/* === CAPTCHA (Cap) === */}
        {activeTab === 'captcha' && <CaptchaSection />}

        {/* === WHATSAPP === */}
        {activeTab === 'whatsapp' && <WhatsAppSection />}

        {/* === NOTIFICHE: CANALI PER EVENTO === */}
        {activeTab === 'notifiche' && <NotificationsSection />}

        {/* === SISTEMA: JOB IN BACKGROUND === */}
        {activeTab === 'sistema' && <SystemJobsSection />}

        {/* === BACKUP === */}
        {activeTab === 'backup' && <BackupSection />}

        {/* === AUDIT LOG === */}
        {activeTab === 'audit' && (
          <>
            <div>
              <h2 className="text-lg font-semibold">Audit Log</h2>
              <p className="text-sm text-muted-foreground">Registro delle azioni eseguite nel gestionale.</p>
            </div>

            {auditLogs.length === 0 ? (
              <EmptyState title="Nessun evento registrato" description="Le azioni appariranno qui" icon={History} />
            ) : (
              <div className="rounded-xl border bg-card divide-y max-h-[60vh] overflow-y-auto scrollbar-thin">
                {auditLogs.map((entry: any, i: number) => (
                  <div key={entry.id || i} className="flex items-start gap-3 px-5 py-3.5">
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted mt-0.5">
                      <History className="h-3 w-3 text-muted-foreground" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm">
                        <span className="font-medium">{entry.action || entry.event_type || 'Azione'}</span>
                        {(entry.table_name || entry.entity_type) && (
                          <span className="text-muted-foreground">
                            {' '}su {entry.table_name || entry.entity_type}
                            {entry.record_id ? ` #${String(entry.record_id).slice(0, 8)}` : ''}
                          </span>
                        )}
                      </p>
                      <p className="text-[10px] text-muted-foreground mt-0.5">
                        {entry.created_at ? new Date(entry.created_at).toLocaleString('it-IT') : ''}
                        {entry.user_email ? ` · ${entry.user_email}` : ''}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const CONFIRM_TOKEN = 'RIPRISTINA-DATABASE';

/**
 * Stato del backend calendario restituito da GET /api/backup/info (design
 * §16.2): con il calendario servito da Radicale il ripristino da file salta
 * calendari, eventi e iscrizioni; dopo un ripristino i dispositivi CalDAV
 * restano in sola lettura per 48 ore (restore_guard) e finché la verifica del
 * calendario non è completata (rebuild_required).
 */
interface BackupCalendarInfo {
  status: 'ok' | 'absent' | 'unreadable';
  mode: 'postgres' | 'cutover' | 'radicale' | 'rollback' | 'finalized' | null;
  restorable: boolean;
  rebuild_required: boolean;
  restore_guard_until: string | null;
}

const CALENDAR_MODE_LABELS: Record<NonNullable<BackupCalendarInfo['mode']>, string> = {
  postgres: 'Postgres',
  cutover: 'passaggio a Radicale in corso',
  radicale: 'Radicale',
  rollback: 'ritorno a Postgres in corso',
  finalized: 'Radicale (definitivo)',
};

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });
}

/**
 * Con il calendario su Radicale (mode diverso da postgres) e la capacità
 * `health_page`: età dell'ultimo backup coordinato (database più volume) e
 * link alla pagina Salute e al Cestino. Componente a parte, così in mode
 * postgres non parte nessuna chiamata v2 (nemmeno le capacità).
 */
function BackupCalendarHealth() {
  const { caps } = useCalendarV2Capabilities();
  const localizedPath = useLocalizedPath();
  const enabled = caps?.health_page === true;
  const { data } = useQuery({
    queryKey: calV2Keys.syncState,
    queryFn: getSyncStateV2,
    enabled,
    retry: false,
    meta: { skipGlobalRefetch: true },
  });
  if (!enabled) return null;

  const backup = data?.backup;
  const hours = backup?.age_hours ?? null;
  const age = !backup
    ? null
    : backup.last_stack_backup_at === null
      ? 'mai eseguito'
      : hours !== null && hours < 1
        ? 'meno di un\'ora fa'
        : hours !== null && hours < 48
          ? `${Math.round(hours)} ore fa`
          : `${Math.round((hours ?? 0) / 24)} giorni fa`;

  return (
    <div
      data-testid="cal-backup-notice"
      data-stale={backup ? String(backup.stale) : undefined}
      className={cn(
        'flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs',
        backup?.stale
          ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200'
          : 'bg-muted/40 text-muted-foreground',
      )}
    >
      {backup?.stale
        ? <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0 text-amber-600" />
        : <CalendarClock className="h-3.5 w-3.5 mt-0.5 shrink-0" />}
      <div className="space-y-1">
        {backup && age && (
          <p>
            <span className="font-medium">Ultimo backup coordinato (database e volume Radicale): {age}</span>
            {backup.last_stack_backup_at ? ` · ${formatDateTime(backup.last_stack_backup_at)}` : ''}
            {backup.stale ? '. Il backup è più vecchio di 12 ore o non risulta: controlla che l\'esecuzione pianificata funzioni.' : '.'}
          </p>
        )}
        <p>
          <Link to={localizedPath('/calendario/salute')} className="underline underline-offset-2 hover:text-foreground">Salute del calendario</Link>
          {caps?.trash && (
            <>
              {' · '}
              <Link to={localizedPath('/calendario/cestino')} className="underline underline-offset-2 hover:text-foreground">Cestino</Link>
              {' e cronologia delle versioni di ogni evento, per recuperare quello che serve senza un ripristino da file'}
            </>
          )}
        </p>
      </div>
    </div>
  );
}

function BackupCalendarNotice({ calendar }: { calendar: BackupCalendarInfo }) {
  const guardActive = !!calendar.restore_guard_until && new Date(calendar.restore_guard_until).getTime() > Date.now();
  return (
    <>
      {!calendar.restorable && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200">
          <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0 text-amber-600" />
          <div className="space-y-1">
            <p className="font-medium">
              {calendar.status === 'unreadable'
                ? 'Stato del calendario illeggibile'
                : `Calendario servito da Radicale (modalità: ${calendar.mode ? CALENDAR_MODE_LABELS[calendar.mode] : 'sconosciuta'})`}
            </p>
            <p>
              Il ripristino da file <strong>non tocca calendari, eventi e iscrizioni</strong>: vengono saltati e
              restano quelli attuali. Per il calendario usa il ripristino coordinato (dump del database più snapshot
              del volume Radicale) o il ripristino da versioni.
            </p>
          </div>
        </div>
      )}
      {(guardActive || calendar.rebuild_required) && (
        <div className="flex items-start gap-2 rounded-lg border bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground">
          <CalendarClock className="h-3.5 w-3.5 mt-0.5 shrink-0" />
          <p>
            Ripristino recente: i dispositivi CalDAV restano in sola lettura
            {guardActive && calendar.restore_guard_until ? ` almeno fino al ${formatDateTime(calendar.restore_guard_until)}` : ''}
            {calendar.rebuild_required ? ' e finché la verifica del calendario dopo il ripristino non è completata' : ''}.
          </p>
        </div>
      )}
      {calendar.mode && calendar.mode !== 'postgres' && <BackupCalendarHealth />}
    </>
  );
}

function BackupSection() {
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [confirmText, setConfirmText] = useState('');
  const [exporting, setExporting] = useState(false);

  const { data: info, isLoading } = useQuery({
    queryKey: ['backup-info'],
    queryFn: () => apiFetch('/api/backup/info'),
    // COUNT(*) su tutte le tabelle: non serve rifarla a ogni salvataggio o focus.
    meta: { skipGlobalRefetch: true },
    refetchOnWindowFocus: false,
  });

  const exportBackup = async () => {
    setExporting(true);
    try {
      // apiFetchRaw applies the same 401 refresh flow as apiFetch but returns
      // the Response so we can stream the blob (audit D-005).
      const res = await apiFetchRaw('/api/backup/export');
      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition') || '';
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match?.[1] ?? `caldes-backup-${Date.now()}.json`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success('Backup scaricato');
      queryClient.invalidateQueries({ queryKey: ['audit-logs'] });
    } catch (err) {
      toast.error((err as Error).message || 'Errore export');
    } finally {
      setExporting(false);
    }
  };

  const restoreMutation = useMutation({
    mutationFn: async () => {
      if (!selectedFile) throw new Error('Seleziona un file di backup');
      const fd = new FormData();
      fd.append('file', selectedFile);
      fd.append('confirm', confirmText);
      return apiFetch('/api/backup/import', { method: 'POST', body: fd });
    },
    onSuccess: (data: any) => {
      // Audit D-006: after restore the users table has been wiped and reloaded,
      // so the current admin's session cookie likely references a stale or
      // missing row. Force a logout + redirect so the next page load goes
      // through /login, instead of silently 401-ing on the next protected fetch.
      toast.success(
        `Ripristino completato: ${data?.stats?.rowsInserted ?? 0} righe. Devi effettuare nuovamente l'accesso.`,
        { duration: 6000 },
      );
      // Avvisi del ripristino (calendario saltato fuori da Postgres, calendari
      // assenti dal file mantenuti e da rivedere): restano visibili più a lungo
      // e il redirect aspetta che si possano leggere.
      const warnings: string[] = Array.isArray(data?.warnings) ? data.warnings : [];
      for (const warning of warnings) toast.warning(warning, { duration: 12000 });
      setSelectedFile(null);
      setConfirmText('');
      if (fileRef.current) fileRef.current.value = '';
      // Hard reload to /login — drops in-memory caches and forces a fresh
      // auth handshake against the restored DB.
      setTimeout(() => {
        window.location.assign('/login?restored=1');
      }, warnings.length > 0 ? 8000 : 800);
    },
    onError: (err: any) => toast.error(err?.message || 'Errore ripristino'),
  });

  const canRestore = !!selectedFile && confirmText === CONFIRM_TOKEN && !restoreMutation.isPending;
  const calendarInfo: BackupCalendarInfo | undefined = info?.calendar;

  return (
    <>
      <div>
        <h2 className="text-lg font-semibold">Backup database</h2>
        <p className="text-sm text-muted-foreground">Esporta uno snapshot completo del database o ripristinalo da un file di backup.</p>
      </div>

      {calendarInfo && <BackupCalendarNotice calendar={calendarInfo} />}

      <StackBackupSection />

      {/* Stats */}
      <div className="rounded-xl border bg-card p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Database className="h-4 w-4 text-muted-foreground" /> Contenuto del database
        </div>
        {isLoading ? (
          <p className="text-xs text-muted-foreground">Caricamento...</p>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-lg bg-muted/40 p-4 text-center">
              <p className="text-2xl font-bold">{info?.tableCount ?? 0}</p>
              <p className="text-[10px] text-muted-foreground mt-1">Tabelle</p>
            </div>
            <div className="rounded-lg bg-muted/40 p-4 text-center">
              <p className="text-2xl font-bold">{(info?.totalRows ?? 0).toLocaleString('it-IT')}</p>
              <p className="text-[10px] text-muted-foreground mt-1">Righe totali</p>
            </div>
          </div>
        )}
      </div>

      {/* Export */}
      <div className="rounded-xl border bg-card p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Download className="h-4 w-4 text-muted-foreground" /> Esporta backup
        </div>
        <p className="text-xs text-muted-foreground">
          Scarica un file JSON contenente tutti i dati del database. Conservalo in un luogo sicuro:
          contiene anche dati sensibili (hash password, secret cifrati, dati clienti).
        </p>
        {calendarInfo && !calendarInfo.restorable && (
          <p className="text-xs text-amber-700 dark:text-amber-300">
            Con il calendario su Radicale gli eventi stanno nel volume Radicale: questo file ne contiene solo
            l&apos;indice e lo stato, non una copia ripristinabile. Per il calendario serve il backup coordinato
            (database più volume).
          </p>
        )}
        <Button onClick={exportBackup} disabled={exporting}>
          {exporting ? 'Esportazione...' : 'Scarica backup completo'}
        </Button>
      </div>

      {/* Restore */}
      <div className="rounded-xl border border-destructive/30 bg-destructive/[0.02] p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-medium text-destructive">
          <Upload className="h-4 w-4" /> Ripristina da backup
        </div>

        <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-xs text-destructive">
          <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
          <div className="space-y-1">
            <p className="font-medium">Operazione irreversibile</p>
            <p className="text-destructive/80">
              Il ripristino <strong>cancella tutti i dati attuali</strong> e li sostituisce con il contenuto del file.
              Verrà creato automaticamente un backup di sicurezza in <code>uploads/backups/</code> prima di procedere.
            </p>
            <p className="text-destructive/80">
              Fanno eccezione lo stato del calendario (modalità, identità del volume, indice) e il registro delle
              migrazioni, che non vengono mai ripristinati.
              {calendarInfo?.restorable !== false &&
                ' I calendari assenti dal file non vengono cancellati: restano, vuoti, e vengono segnalati da rivedere.'}
            </p>
          </div>
        </div>

        <div className="space-y-2">
          <Label className="text-xs font-medium">File di backup (.json)</Label>
          <Input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
            className="text-sm h-9"
          />
          {selectedFile && (
            <p className="text-[10px] text-muted-foreground">
              {selectedFile.name} · {(selectedFile.size / 1024 / 1024).toFixed(2)} MB
            </p>
          )}
        </div>

        <div className="space-y-2">
          <Label className="text-xs font-medium">
            Per confermare, digita <code className="text-destructive">{CONFIRM_TOKEN}</code>
          </Label>
          <Input
            type="text"
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            placeholder={CONFIRM_TOKEN}
            className="text-sm h-9 font-mono"
            autoComplete="off"
          />
        </div>

        <Button
          variant="destructive"
          onClick={() => restoreMutation.mutate()}
          disabled={!canRestore}
        >
          {restoreMutation.isPending ? 'Ripristino in corso...' : 'Ripristina database'}
        </Button>
      </div>
    </>
  );
}
