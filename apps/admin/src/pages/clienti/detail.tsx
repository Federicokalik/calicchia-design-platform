import { useState } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft, Building2, Mail, Phone, Globe,
  FolderKanban, Receipt, MessageSquare,
  Send, KeyRound, RefreshCw,
  FileBarChart, Plus, Eye, EyeOff, FileCode2,
  MessageCircle, Loader2, Paperclip, Users, Handshake, Inbox, Star,
} from 'lucide-react';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { StatusBadge } from '@/components/shared/status-badge';
import { EmptyState } from '@/components/shared/empty-state';
import { useTopbar } from '@/hooks/use-topbar';
import { useSetAiEntityContext } from '@/hooks/use-ai-entity-context';
import { apiFetch } from '@/lib/api';
import { downloadSdiXml } from '@/lib/sdi';
import { cn } from '@/lib/utils';
import { LoadingState } from '@/components/shared/loading-state';
import { ClientUploadsPanel } from '@/components/projects/client-uploads-panel';
import { useClientUploads } from '@/hooks/use-client-uploads';
import { CustomerMoneyPanel } from '@/components/money/customer-money-panel';
import { CustomerPeoplePanel } from '@/components/clienti/customer-people-panel';
import {
  BillingRecipients, CustomerCommsPanel, CustomerLeadsPanel, CustomerSummary,
} from '@/components/clienti/customer-overview';
import { fetchCustomerSummary, formatCents } from '@/lib/money';
import { INVOICE_TIMING_OPTIONS } from '@/lib/einvoices';
import { hasActivePortal, peopleApi, peopleKeys } from '@/lib/people';
import type { Customer, CustomerNote } from '@/types/customer';
import {
  PORTAL_PROJECT_STATUSES, PROJECT_CATEGORY_LABELS, PROJECT_TYPE_LABELS, projectStatusLabel, type ProjectCategory, type ProjectType,
} from '@/types/projects';
import { CUSTOMER_STATUS_CONFIG, NOTE_TYPE_CONFIG } from '@/types/customer';

// key per id: gli input non controllati (defaultValue + salvataggio su blur)
// riusati passando da un record all'altro mostravano, e al blur salvavano,
// i valori del record precedente.
export default function ClienteDetailRoute() {
  const { id } = useParams();
  return <ClienteDetailPage key={id} />;
}

function ClienteDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  // Fetch customer
  const { data, isLoading } = useQuery({
    queryKey: ['customer', id],
    queryFn: () => apiFetch(`/api/customers/${id}`),
    enabled: !!id,
  });

  // Fetch customer notes
  const { data: notesData } = useQuery({
    queryKey: ['customer-notes', id],
    queryFn: () => apiFetch(`/api/customer-notes?customer_id=${id}`),
    enabled: !!id,
  });

  // Fetch customer projects
  const { data: projectsData } = useQuery({
    queryKey: ['customer-projects', id],
    queryFn: () => apiFetch(`/api/client-projects?customer_id=${id}`),
    enabled: !!id,
  });

  // Fetch customer domains
  const { data: domainsData } = useQuery({
    queryKey: ['customer-domains', id],
    queryFn: () => apiFetch(`/api/domains?customer_id=${id}`),
    enabled: !!id,
  });

  // Incassato dal registro unico (fase 3): sostituisce customers.total_revenue, mai aggiornato.
  const { data: moneySummary } = useQuery({
    queryKey: ['money', 'customer-summary', id],
    queryFn: () => fetchCustomerSummary(id!),
    enabled: !!id,
  });

  // Files the customer uploaded from the portal (count for the tab badge)
  const { data: uploadsData } = useClientUploads({ customerId: id });

  // Fase 5: persone del cliente (ruoli, referente, accessi al portale) e
  // scheda 360° (trattative, comunicazioni, documenti, note) in una chiamata.
  const { data: peopleData } = useQuery({
    queryKey: peopleKeys.customer(id!),
    queryFn: () => peopleApi.listForCustomer(id!),
    enabled: !!id,
  });
  const { data: overview, isLoading: overviewLoading } = useQuery({
    queryKey: peopleKeys.overview(id!),
    queryFn: () => peopleApi.overview(id!),
    enabled: !!id,
  });

  // Fetch portal preview (lazy: only when tab opens)
  // Tab nell'URL (?tab=): i link delle notifiche (es. ?tab=files) aprono la
  // tab giusta e il ricaricamento la mantiene.
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get('tab') || 'overview';
  const setTab = (tab: string) =>
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('tab', tab);
      return next;
    }, { replace: true });
  const portalTabActive = activeTab === 'portal-preview';
  const { data: portalPreviewData, isLoading: portalPreviewLoading } = useQuery<{
    customer: { id: string; email: string | null; contact_name: string | null; company_name: string | null };
    projects: Array<{
      id: string; name: string; status: string;
      progress_percentage: number | null; client_notes: string | null;
      project_category: string | null; visible_to_client: boolean;
    }>;
    schedules: Array<{
      id: string; title: string; schedule_type: string;
      amount: number | string; currency: string; due_date: string | null;
      status: string; paid_amount: number | string | null;
      project: { id: string; name: string } | null;
    }>;
    invoices: Array<{
      id: string; invoice_number: string | null; status: string;
      total: number | string; issue_date: string | null;
      due_date: string | null; payment_status: string | null;
      sdi_status: 'pending' | 'generated' | 'sent' | 'accepted' | 'rejected' | null;
      sdi_xml_generated_at: string | null;
      sdi_xml_filename: string | null;
    }>;
    summary: {
      projects_total: number; projects_visible: number;
      schedules_total: number; schedules_paid: number;
      invoices_total: number; invoices_total_amount: number;
    };
  }>({
    queryKey: ['portal-preview', id],
    queryFn: () => apiFetch(`/api/portal-admin/preview/${id}`),
    enabled: !!id && portalTabActive,
  });

  const customer: Customer | null = data?.customer || null;
  const notes: CustomerNote[] = notesData?.notes || [];
  const projects = projectsData?.projects || [];
  const domains = domainsData?.domains || [];
  const uploadsCount = uploadsData?.files.length ?? 0;
  const people = peopleData?.people;
  const portalPeople = (people ?? []).filter(hasActivePortal);
  const openLeads = (overview?.leads ?? []).filter((l) => l.status !== 'won' && l.status !== 'lost').length;
  const unreadWhatsApp = (overview?.conversations ?? []).reduce((s, c) => s + (Number(c.unread_count) || 0), 0);

  useTopbar({ title: customer?.contact_name || 'Dettaglio Cliente', subtitle: customer?.company_name || '' });
  useSetAiEntityContext(
    customer
      ? {
          kind: 'cliente',
          id: String(customer.id ?? id ?? ''),
          title: customer.contact_name || customer.company_name || 'Cliente',
          summary: [customer.company_name, customer.status].filter(Boolean).join(' · ') || undefined,
        }
      : null,
  );

  // Note form
  const [noteContent, setNoteContent] = useState('');
  const [noteType, setNoteType] = useState('note');

  const addNoteMutation = useMutation({
    mutationFn: async (data: { customer_id: string; content: string; type: string }) =>
      apiFetch('/api/customer-notes', { method: 'POST', body: JSON.stringify(data) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['customer-notes', id] });
      queryClient.invalidateQueries({ queryKey: peopleKeys.overview(id!) });
      setNoteContent('');
      toast.success('Nota aggiunta');
    },
    onError: (err: Error) => toast.error(err.message || 'Nota non salvata'),
  });

  // Fase 5: gli accessi al portale sono per persona (tab Persone); qui resta
  // solo il logo del portale, che è del cliente.

  // Reports
  const { data: reportsData } = useQuery({
    queryKey: ['portal-reports', id],
    queryFn: () => apiFetch(`/api/portal-admin/reports/${id}`),
    enabled: !!id,
  });
  const reports = reportsData?.reports || [];

  const [showReportForm, setShowReportForm] = useState(false);
  const [reportMonth, setReportMonth] = useState(String(new Date().getMonth() + 1));
  const [reportYear, setReportYear] = useState(String(new Date().getFullYear()));
  const [reportTitle, setReportTitle] = useState('');
  const [reportSummary, setReportSummary] = useState('');
  const [reportProjectId, setReportProjectId] = useState('');

  const publishReportMutation = useMutation({
    mutationFn: async (data: Record<string, unknown>) =>
      apiFetch('/api/portal-admin/reports', { method: 'POST', body: JSON.stringify(data) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['portal-reports', id] });
      setShowReportForm(false);
      setReportTitle('');
      setReportSummary('');
      toast.success('Report pubblicato');
    },
  });

  // Update customer
  const updateMutation = useMutation({
    mutationFn: async (data: Partial<Customer>) =>
      apiFetch(`/api/customers/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    onSuccess: (_res, data) => {
      queryClient.invalidateQueries({ queryKey: ['customer', id] });
      // Nome, email e telefono del cliente sono quelli del referente principale.
      if ('contact_name' in data || 'email' in data || 'phone' in data) {
        queryClient.invalidateQueries({ queryKey: peopleKeys.customer(id!) });
        queryClient.invalidateQueries({ queryKey: peopleKeys.overview(id!) });
      }
      toast.success('Cliente aggiornato');
    },
    // Errori di validazione (es. email non valida in billing_emails): il messaggio dice quale campo.
    onError: (err: Error) => toast.error(err.message || 'Aggiornamento non riuscito'),
  });

  // WhatsApp send dialog — hooks dichiarati prima dei return condizionali (rules-of-hooks).
  const [waOpen, setWaOpen] = useState(false);
  const [waText, setWaText] = useState('');
  const [waCategory, setWaCategory] = useState<'transactional' | 'operational' | 'marketing'>('operational');
  const waSendMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/whatsapp-admin/send-to-phone', {
        method: 'POST',
        body: JSON.stringify({
          phone: customer?.phone,
          text: waText.trim(),
          category: waCategory,
          customerId: customer?.id,
        }),
      }),
    onSuccess: (res: { conversationId?: string }) => {
      toast.success('Messaggio inviato');
      setWaOpen(false);
      setWaText('');
      if (res?.conversationId) navigate(`/whatsapp/${res.conversationId}`);
    },
    onError: (err: Error) => {
      if (err.message?.includes('opt_out')) {
        toast.error('Il cliente ha disattivato i messaggi non essenziali per questa categoria');
      } else {
        toast.error(err.message || 'Errore invio');
      }
    },
  });

  // Link existing Stripe subscriptions (created directly on Stripe, e.g.
  // historical yearly plans): matches by email, backfills `subscriptions`,
  // repoints stripe_customer_id — the webhook keeps them updated afterwards.
  const stripeSyncMutation = useMutation({
    mutationFn: () => apiFetch(`/api/customers/${id}/stripe-sync`, { method: 'POST' }),
    onSuccess: (res: { subscriptions_synced?: number; stripe_customers_checked?: number }) => {
      toast.success(
        `Stripe collegato: ${res.subscriptions_synced ?? 0} abbonamenti sincronizzati` +
        (res.stripe_customers_checked ? ` (${res.stripe_customers_checked} account Stripe controllati)` : ''),
      );
      queryClient.invalidateQueries({ queryKey: ['customer', id] });
      queryClient.invalidateQueries({ queryKey: ['money'] });
    },
    onError: (err: Error) => toast.error(err.message || 'Sincronizzazione Stripe fallita'),
  });

  if (isLoading) {
    return <LoadingState />;
  }

  if (!customer) {
    return <EmptyState title="Cliente non trovato" />;
  }

  const statusCfg = CUSTOMER_STATUS_CONFIG[customer.status];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start gap-4">
        <Button variant="ghost" size="icon" onClick={() => navigate('/clienti')} className="mt-1">
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight truncate">{customer.contact_name}</h1>
            <StatusBadge {...statusCfg} />
          </div>
          {customer.company_name && (
            <div className="flex items-center gap-1.5 mt-1">
              <Building2 className="h-4 w-4 text-muted-foreground" />
              <span className="text-sm text-muted-foreground">{customer.company_name}</span>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-4 mt-2 text-sm text-muted-foreground">
            {customer.email && (
              <span className="flex items-center gap-1">
                <Mail className="h-3.5 w-3.5" /> {customer.email}
              </span>
            )}
            {customer.phone && (
              <span className="flex items-center gap-1">
                <Phone className="h-3.5 w-3.5" /> {customer.phone}
              </span>
            )}
            <span className="font-medium text-foreground" title="Incassato netto di sempre, dal registro degli incassi">
              Incassato: {moneySummary ? formatCents(moneySummary.revenue_cents) : '—'}
            </span>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {customer.phone && (
              <Button size="sm" variant="outline" onClick={() => setWaOpen(true)}>
                <MessageCircle className="h-3.5 w-3.5 mr-1.5" /> Manda WhatsApp
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => stripeSyncMutation.mutate()}
              disabled={stripeSyncMutation.isPending}
            >
              {stripeSyncMutation.isPending
                ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                : <RefreshCw className="h-3.5 w-3.5 mr-1.5" />}
              Sincronizza Stripe
            </Button>
          </div>
        </div>
      </div>

      {/* WhatsApp send dialog */}
      <Dialog open={waOpen} onOpenChange={setWaOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Invia WhatsApp a {customer.contact_name}</DialogTitle>
            <DialogDescription>
              Numero: {customer.phone}. Le preferenze del cliente vengono rispettate automaticamente.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div>
              <Label className="text-xs font-medium">Categoria</Label>
              <Select value={waCategory} onValueChange={(v) => setWaCategory(v as any)}>
                <SelectTrigger className="h-9 text-sm mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="transactional">Transazionale (fatture / scadenze)</SelectItem>
                  <SelectItem value="operational">Operativo (reminder, follow-up)</SelectItem>
                  <SelectItem value="marketing">Marketing (richiede opt-in)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs font-medium">Messaggio</Label>
              <Textarea
                value={waText}
                onChange={(e) => setWaText(e.target.value)}
                placeholder="Scrivi il messaggio…"
                className="min-h-[120px] text-sm mt-1"
                autoFocus
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setWaOpen(false)}>Annulla</Button>
            <Button
              onClick={() => waSendMutation.mutate()}
              disabled={!waText.trim() || waSendMutation.isPending}
            >
              {waSendMutation.isPending ? (
                <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> Invio…</>
              ) : (
                <><Send className="h-3.5 w-3.5 mr-1.5" /> Invia</>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Tabs */}
      <Tabs value={activeTab} className="space-y-4" onValueChange={setTab}>
        <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <TabsList>
          <TabsTrigger value="overview">Panoramica</TabsTrigger>
          <TabsTrigger value="persone" className="gap-1.5">
            <Users className="h-3.5 w-3.5" />
            Persone
            {people && people.length > 0 && (
              <Badge variant="secondary" className="ml-1 h-5 px-1.5 text-[10px]">{people.length}</Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="trattative" className="gap-1.5">
            <Handshake className="h-3.5 w-3.5" />
            Trattative
            {openLeads > 0 && (
              <Badge variant="secondary" className="ml-1 h-5 px-1.5 text-[10px]" title="Trattative aperte">{openLeads}</Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="comunicazioni" className="gap-1.5">
            <Inbox className="h-3.5 w-3.5" />
            Comunicazioni
            {unreadWhatsApp > 0 && (
              <Badge variant="warning" className="ml-1 h-5 px-1.5 text-[10px]" title="Messaggi WhatsApp da leggere">{unreadWhatsApp}</Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="projects" className="gap-1.5">
            <FolderKanban className="h-3.5 w-3.5" />
            Progetti
            {projects.length > 0 && (
              <Badge variant="secondary" className="ml-1 h-5 px-1.5 text-[10px]">{projects.length}</Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="files" className="gap-1.5">
            <Paperclip className="h-3.5 w-3.5" />
            File
            {uploadsCount > 0 && (
              <Badge variant="secondary" className="ml-1 h-5 px-1.5 text-[10px]">{uploadsCount}</Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="payments" className="gap-1.5">
            <Receipt className="h-3.5 w-3.5" />
            Pagamenti
          </TabsTrigger>
          <TabsTrigger value="domains" className="gap-1.5">
            <Globe className="h-3.5 w-3.5" />
            Domini
          </TabsTrigger>
          <TabsTrigger value="reports" className="gap-1.5">
            <FileBarChart className="h-3.5 w-3.5" />
            Report
            {reports.length > 0 && (
              <Badge variant="secondary" className="ml-1 h-5 px-1.5 text-[10px]">{reports.length}</Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="notes" className="gap-1.5">
            <MessageSquare className="h-3.5 w-3.5" />
            Note
            {notes.length > 0 && (
              <Badge variant="secondary" className="ml-1 h-5 px-1.5 text-[10px]">{notes.length}</Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="portal-preview" className="gap-1.5">
            <Eye className="h-3.5 w-3.5" />
            Anteprima portale
          </TabsTrigger>
        </TabsList>
        </div>

        {/* Overview tab: riepilogo 360°, poi anagrafica e portale */}
        <TabsContent value="overview" className="space-y-4">
          <CustomerSummary overview={overview} loading={overviewLoading} onTab={setTab} />

          <div className="rounded-lg border bg-card p-6 space-y-4">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold">Anagrafica</h3>
              <p className="text-xs text-muted-foreground">
                Nome, email e telefono sono quelli del referente principale. Le altre persone e i loro ruoli sono nella{' '}
                <button type="button" onClick={() => setTab('persone')} className="underline decoration-border-strong underline-offset-2 hover:text-foreground hover:decoration-primary">
                  tab Persone
                </button>.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label className="inline-flex items-center gap-1.5">
                  <Star className="h-3 w-3 text-muted-foreground" /> Nome del referente
                </Label>
                <Input defaultValue={customer.contact_name} onBlur={(e) => {
                  if (e.target.value !== customer.contact_name) updateMutation.mutate({ contact_name: e.target.value });
                }} />
              </div>
              <div className="space-y-1.5">
                <Label>Azienda</Label>
                <Input defaultValue={customer.company_name || ''} onBlur={(e) => {
                  if (e.target.value !== (customer.company_name || '')) updateMutation.mutate({ company_name: e.target.value || null });
                }} />
              </div>
              <div className="space-y-1.5">
                <Label>Email</Label>
                <Input defaultValue={customer.email || ''} onBlur={(e) => {
                  const value = e.target.value.trim() || null;
                  if (value !== customer.email) updateMutation.mutate({ email: value });
                }} />
              </div>
              <div className="space-y-1.5">
                <Label>Telefono</Label>
                <Input defaultValue={customer.phone || ''} onBlur={(e) => {
                  if (e.target.value !== (customer.phone || '')) updateMutation.mutate({ phone: e.target.value || null });
                }} />
              </div>
              {/* Fase 5: destinatari = persone con il ruolo billing; si cambiano dalla tab Persone. */}
              <div className="sm:col-span-2">
                <BillingRecipients
                  people={people}
                  billingEmails={customer.billing_emails ?? []}
                  fallbackEmail={customer.email}
                  onManage={() => setTab('persone')}
                />
              </div>
              {/* Dati fiscali: validati dall'API (cifra di controllo di P.IVA e codice fiscale). */}
              {([
                ['vat_number', 'Partita IVA', '12345678903'],
                ['fiscal_code', 'Codice fiscale', 'RSSMRA80A01H501U'],
                ['sdi_code', 'Codice SDI', '0000000'],
                ['pec', 'PEC', 'azienda@pec.it'],
              ] as const).map(([field, label, placeholder]) => (
                <div key={field} className="space-y-1.5">
                  <Label htmlFor={`customer-${field}`}>{label}</Label>
                  <Input
                    id={`customer-${field}`}
                    defaultValue={customer[field] || ''}
                    placeholder={placeholder}
                    onBlur={(e) => {
                      const value = e.target.value.trim();
                      if (value !== (customer[field] || '')) updateMutation.mutate({ [field]: value || null } as Partial<Customer>);
                    }}
                  />
                </div>
              ))}
              {/* Indirizzo di fatturazione: obbligatorio nella fattura elettronica (fase 4). */}
              <div className="sm:col-span-2 border-t pt-4">
                <p className="text-sm font-medium">Indirizzo di fatturazione</p>
                <p className="text-xs text-muted-foreground">Serve per emettere la fattura elettronica: via, CAP, città e provincia.</p>
              </div>
              {([
                ['street', 'Via e numero civico', 'Via Roma 1', 'sm:col-span-2'],
                ['postal_code', 'CAP', '00100', ''],
                ['city', 'Città', 'Roma', ''],
                ['province', 'Provincia (sigla)', 'RM', ''],
                ['country', 'Paese (codice)', 'IT', ''],
              ] as const).map(([field, label, placeholder, span]) => {
                const current = String((customer.billing_address as Record<string, unknown> | null)?.[field] ?? '');
                return (
                  <div key={field} className={`space-y-1.5 ${span}`}>
                    <Label htmlFor={`customer-address-${field}`}>{label}</Label>
                    <Input
                      id={`customer-address-${field}`}
                      defaultValue={current}
                      placeholder={placeholder}
                      maxLength={field === 'province' || field === 'country' ? 2 : undefined}
                      onBlur={(e) => {
                        let value = e.target.value.trim();
                        if (field === 'province' || field === 'country') value = value.toUpperCase();
                        if (value !== current) updateMutation.mutate({ billing_address: { [field]: value || null } });
                      }}
                    />
                  </div>
                );
              })}
              <div className="space-y-1.5 sm:col-span-2 border-t pt-4">
                <Label htmlFor="customer-invoice-timing">Fatture elettroniche</Label>
                <Select
                  value={customer.invoice_timing ?? 'per_payment'}
                  onValueChange={(v) => {
                    if (v !== (customer.invoice_timing ?? 'per_payment')) updateMutation.mutate({ invoice_timing: v as Customer['invoice_timing'] });
                  }}
                >
                  <SelectTrigger id="customer-invoice-timing" className="sm:max-w-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {INVOICE_TIMING_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {INVOICE_TIMING_OPTIONS.find((o) => o.value === (customer.invoice_timing ?? 'per_payment'))?.hint}
                </p>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Note generali</Label>
              <Textarea defaultValue={customer.notes || ''} rows={3} onBlur={(e) => {
                if (e.target.value !== (customer.notes || '')) updateMutation.mutate({ notes: e.target.value || null });
              }} />
            </div>
          </div>

          {/* Portale: il logo è del cliente, gli accessi sono per persona (tab Persone). */}
          <div className="rounded-lg border bg-card p-6 space-y-4">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-muted-foreground" />
              <h3 className="text-sm font-semibold">Portale cliente</h3>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="customer-portal-logo">Logo del portale (URL immagine)</Label>
              <div className="flex gap-2">
                <Input
                  id="customer-portal-logo"
                  defaultValue={customer.portal_logo || ''}
                  placeholder="https://..."
                  onBlur={(e) => {
                    const val = e.target.value.trim() || null;
                    if (val !== (customer.portal_logo || null)) {
                      updateMutation.mutate({ portal_logo: val });
                    }
                  }}
                  className="flex-1"
                />
                {customer.portal_logo && (
                  <img src={customer.portal_logo} alt="" className="h-9 w-9 rounded object-contain border bg-muted" />
                )}
              </div>
              <p className="text-[10px] text-muted-foreground">Logo personalizzato mostrato nel portale cliente</p>
            </div>

            <div className="flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-0.5 text-sm">
                <p className="font-medium">
                  {people === undefined
                    ? 'Accessi al portale'
                    : portalPeople.length === 0
                      ? 'Nessuno entra ancora nel portale'
                      : `${portalPeople.length === 1 ? '1 persona entra' : `${portalPeople.length} persone entrano`} nel portale: ${portalPeople.map((p) => p.full_name).join(', ')}`}
                </p>
                <p className="text-xs text-muted-foreground">
                  Ogni persona ha il suo codice: si generano, si inviano e si revocano dalla tab Persone, uno per uno.
                </p>
              </div>
              <Button size="sm" variant="outline" className="shrink-0" onClick={() => setTab('persone')}>
                <Users /> Gestisci gli accessi
              </Button>
            </div>
          </div>
        </TabsContent>

        {/* Persone: ruoli, referente principale, accesso al portale per persona */}
        <TabsContent value="persone">
          <CustomerPeoplePanel customerId={customer.id} customerName={customer.company_name || customer.contact_name || 'questo cliente'} />
        </TabsContent>

        {/* Trattative del cliente e delle sue persone, anche chiuse */}
        <TabsContent value="trattative">
          <CustomerLeadsPanel overview={overview} loading={overviewLoading} />
        </TabsContent>

        {/* Email collegate e conversazioni WhatsApp */}
        <TabsContent value="comunicazioni">
          <CustomerCommsPanel overview={overview} loading={overviewLoading} />
        </TabsContent>

        {/* Projects tab */}
        <TabsContent value="projects">
          {projects.length === 0 ? (
            <EmptyState title="Nessun progetto" description="Converti un lead dalla pipeline per creare il primo progetto" icon={FolderKanban} />
          ) : (
            <div className="rounded-lg border bg-card divide-y">
              {projects.map((p: any) => (
                <div
                  key={p.id}
                  className="flex items-center gap-4 px-4 py-3 hover:bg-muted/30 cursor-pointer transition-colors"
                  onClick={() => navigate(`/progetti/${p.id}`)}
                >
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">{p.name}</p>
                    <p className="text-xs text-muted-foreground">{PROJECT_TYPE_LABELS[p.project_type as ProjectType] ?? p.project_type} · {projectStatusLabel(p.status)}</p>
                  </div>
                  <span className="text-xs text-muted-foreground">→</span>
                </div>
              ))}
            </div>
          )}
        </TabsContent>

        {/* Files uploaded by the customer from the portal */}
        <TabsContent value="files">
          <ClientUploadsPanel customerId={id} />
        </TabsContent>

        {/* Pagamenti: registro unico (incassi + crediti del cliente) */}
        <TabsContent value="payments">
          <CustomerMoneyPanel customer={{ id: customer.id, name: customer.company_name || customer.contact_name || 'Cliente' }} />
        </TabsContent>

        {/* Domains tab */}
        <TabsContent value="domains">
          {domains.length === 0 ? (
            <EmptyState title="Nessun dominio" description="I domini associati a questo cliente appariranno qui" icon={Globe} />
          ) : (
            <div className="rounded-lg border bg-card divide-y">
              {domains.map((d: any) => (
                <div key={d.id} className="flex items-center gap-4 px-4 py-3">
                  <Globe className="h-4 w-4 text-muted-foreground shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium">{d.full_domain || `${d.domain_name}.${d.tld}`}</p>
                    <p className="text-xs text-muted-foreground">
                      Scadenza: {d.expiration_date ? new Date(d.expiration_date).toLocaleDateString('it-IT') : 'N/D'}
                    </p>
                  </div>
                  <Badge variant="outline" className="text-xs">{d.auto_renew ? 'Auto-rinnovo' : 'Manuale'}</Badge>
                </div>
              ))}
            </div>
          )}
        </TabsContent>

        {/* Reports tab */}
        <TabsContent value="reports">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Report Portale</h3>
              <Button size="sm" onClick={() => setShowReportForm(!showReportForm)} className="gap-1.5">
                <Plus className="h-3.5 w-3.5" />
                Pubblica report
              </Button>
            </div>

            {showReportForm && (
              <div className="rounded-lg border bg-card p-4 space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <Label>Mese</Label>
                    <Select value={reportMonth} onValueChange={setReportMonth}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {['Gennaio','Febbraio','Marzo','Aprile','Maggio','Giugno','Luglio','Agosto','Settembre','Ottobre','Novembre','Dicembre'].map((m, i) => (
                          <SelectItem key={i} value={String(i + 1)}>{m}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label>Anno</Label>
                    <Input value={reportYear} onChange={(e) => setReportYear(e.target.value)} />
                  </div>
                  <div className="space-y-1 col-span-2">
                    <Label>Progetto (opzionale)</Label>
                    <Select value={reportProjectId} onValueChange={setReportProjectId}>
                      <SelectTrigger><SelectValue placeholder="Nessuno" /></SelectTrigger>
                      <SelectContent>
                        {/* Radix Select vieta value="" sugli item: lancia e manda in crash l'app */}
                        <SelectItem value="none">Nessuno</SelectItem>
                        {projects.map((p: any) => (
                          <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="space-y-1">
                  <Label>Titolo</Label>
                  <Input
                    value={reportTitle}
                    onChange={(e) => setReportTitle(e.target.value)}
                    placeholder={`Report ${['','Gennaio','Febbraio','Marzo','Aprile','Maggio','Giugno','Luglio','Agosto','Settembre','Ottobre','Novembre','Dicembre'][Number(reportMonth)]} ${reportYear}`}
                  />
                </div>
                <div className="space-y-1">
                  <Label>Riepilogo</Label>
                  <Textarea
                    value={reportSummary}
                    onChange={(e) => setReportSummary(e.target.value)}
                    placeholder="Attività svolte nel periodo..."
                    rows={3}
                  />
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    disabled={publishReportMutation.isPending}
                    onClick={() => {
                      const title = reportTitle.trim() || `Report ${['','Gennaio','Febbraio','Marzo','Aprile','Maggio','Giugno','Luglio','Agosto','Settembre','Ottobre','Novembre','Dicembre'][Number(reportMonth)]} ${reportYear}`;
                      publishReportMutation.mutate({
                        customer_id: id,
                        month: Number(reportMonth),
                        year: Number(reportYear),
                        title,
                        summary: reportSummary.trim() || undefined,
                        project_id: reportProjectId && reportProjectId !== 'none' ? reportProjectId : undefined,
                      });
                    }}
                  >
                    Pubblica
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setShowReportForm(false)}>Annulla</Button>
                </div>
              </div>
            )}

            {reports.length === 0 && !showReportForm ? (
              <EmptyState title="Nessun report" description="Pubblica il primo report mensile per il cliente" icon={FileBarChart} />
            ) : (
              <div className="space-y-2">
                {reports.map((r: any) => (
                  <div key={r.id} className="rounded-lg border bg-card px-4 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-medium">{r.title}</p>
                        {r.summary && <p className="text-xs text-muted-foreground mt-0.5 line-clamp-1">{r.summary}</p>}
                      </div>
                      <span className="text-[10px] text-muted-foreground shrink-0">
                        {r.published_at ? new Date(r.published_at).toLocaleDateString('it-IT') : 'Bozza'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </TabsContent>

        {/* Notes tab */}
        <TabsContent value="notes">
          <div className="space-y-4">
            {/* Add note form */}
            <div className="rounded-lg border bg-card p-4 space-y-3">
              <div className="flex gap-2">
                <Select value={noteType} onValueChange={setNoteType}>
                  <SelectTrigger className="w-[130px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="note">Nota</SelectItem>
                    <SelectItem value="email">Email</SelectItem>
                    <SelectItem value="call">Chiamata</SelectItem>
                    <SelectItem value="meeting">Meeting</SelectItem>
                  </SelectContent>
                </Select>
                <Input
                  placeholder="Scrivi una nota..."
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  className="flex-1"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && noteContent.trim()) {
                      addNoteMutation.mutate({ customer_id: id!, content: noteContent.trim(), type: noteType });
                    }
                  }}
                />
                <Button
                  size="icon"
                  disabled={!noteContent.trim() || addNoteMutation.isPending}
                  onClick={() => {
                    if (noteContent.trim()) {
                      addNoteMutation.mutate({ customer_id: id!, content: noteContent.trim(), type: noteType });
                    }
                  }}
                >
                  <Send className="h-4 w-4" />
                </Button>
              </div>
            </div>

            {/* Notes list */}
            {notes.length === 0 ? (
              <EmptyState title="Nessuna nota" description="Aggiungi la prima nota per tracciare le interazioni" icon={MessageSquare} />
            ) : (
              <div className="space-y-2">
                {notes.map((note) => {
                  const typeCfg = NOTE_TYPE_CONFIG[note.type] || NOTE_TYPE_CONFIG.note;
                  return (
                    <div key={note.id} className="rounded-lg border bg-card px-4 py-3">
                      <div className="flex items-center gap-2 mb-1">
                        <Badge variant="secondary" className="text-[10px]">{typeCfg.label}</Badge>
                        <span className="text-[10px] text-muted-foreground">
                          {new Date(note.created_at).toLocaleDateString('it-IT', {
                            day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
                          })}
                        </span>
                      </div>
                      <p className="text-sm">{note.content}</p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </TabsContent>

        {/* Portal preview — what the customer sees when logged into /portal */}
        <TabsContent value="portal-preview">
          <div className="space-y-4">
            <div className="rounded-lg border bg-muted/30 border-dashed p-3 flex items-start gap-3">
              <Eye className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
              <div className="text-xs text-muted-foreground">
                <p className="font-medium text-foreground">Vista del cliente</p>
                <p>Mostra le entità così come le vede {customer?.contact_name || 'il cliente'} nel proprio portale.
                Le voci con badge <span className="text-foreground font-medium">"nascosto"</span> sono
                presenti in admin ma non vengono mostrate al cliente.</p>
              </div>
            </div>

            {portalPreviewLoading ? (
              <LoadingState />
            ) : !portalPreviewData ? (
              <EmptyState
                title="Nessun dato"
                description="L'anteprima non è ancora stata caricata."
                icon={Eye}
              />
            ) : (
              <>
                {/* Summary KPIs */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="rounded-lg border bg-card p-3">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Progetti visibili</p>
                    <p className="text-xl font-semibold mt-1 tabular-nums">
                      {portalPreviewData.summary.projects_visible} <span className="text-xs text-muted-foreground">/ {portalPreviewData.summary.projects_total}</span>
                    </p>
                  </div>
                  <div className="rounded-lg border bg-card p-3">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Schedule pagate</p>
                    <p className="text-xl font-semibold mt-1 tabular-nums">
                      {portalPreviewData.summary.schedules_paid} <span className="text-xs text-muted-foreground">/ {portalPreviewData.summary.schedules_total}</span>
                    </p>
                  </div>
                  <div className="rounded-lg border bg-card p-3">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Fatture</p>
                    <p className="text-xl font-semibold mt-1 tabular-nums">{portalPreviewData.summary.invoices_total}</p>
                  </div>
                  <div className="rounded-lg border bg-card p-3">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Totale fatturato</p>
                    <p className="text-xl font-semibold mt-1 tabular-nums">
                      €{Number(portalPreviewData.summary.invoices_total_amount).toLocaleString('it-IT', { minimumFractionDigits: 2 })}
                    </p>
                  </div>
                </div>

                {/* Projects */}
                <div className="rounded-lg border bg-card overflow-hidden">
                  <div className="px-4 py-2.5 border-b bg-muted/20 flex items-center gap-2">
                    <FolderKanban className="h-3.5 w-3.5 text-muted-foreground" />
                    <p className="text-xs font-semibold uppercase tracking-wider">Progetti</p>
                  </div>
                  {portalPreviewData.projects.length === 0 ? (
                    <p className="text-xs text-muted-foreground px-4 py-3">Nessun progetto.</p>
                  ) : (
                    <div className="divide-y">
                      {portalPreviewData.projects.map((p) => {
                        // Il portale mostra solo i progetti visibili e in corso,
                        // in revisione o conclusi (regola dell'API, fase 7).
                        const hidden = !p.visible_to_client || !PORTAL_PROJECT_STATUSES.includes(p.status);
                        return (
                        <div key={p.id} className="px-4 py-2.5 flex items-center gap-3">
                          {hidden && (
                            <EyeOff className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                          )}
                          <div className="flex-1 min-w-0">
                            <p className={cn(
                              'text-sm font-medium truncate',
                              hidden && 'text-muted-foreground italic',
                            )}>{p.name}</p>
                            <p className="text-xs text-muted-foreground">
                              {projectStatusLabel(p.status)}{p.project_category ? ` · ${PROJECT_CATEGORY_LABELS[p.project_category as ProjectCategory] ?? p.project_category}` : ''}
                            </p>
                          </div>
                          {p.progress_percentage != null && (
                            <span className="text-xs tabular-nums text-muted-foreground shrink-0">
                              {p.progress_percentage}%
                            </span>
                          )}
                          {hidden && (
                            <Badge
                              variant="outline"
                              className="text-[10px] shrink-0"
                              title={p.visible_to_client ? `Stato «${projectStatusLabel(p.status)}»: non compare nel portale` : 'Nascosto al cliente'}
                            >
                              nascosto
                            </Badge>
                          )}
                        </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Payment schedules */}
                <div className="rounded-lg border bg-card overflow-hidden">
                  <div className="px-4 py-2.5 border-b bg-muted/20 flex items-center gap-2">
                    <Receipt className="h-3.5 w-3.5 text-muted-foreground" />
                    <p className="text-xs font-semibold uppercase tracking-wider">Pagamenti pianificati</p>
                  </div>
                  {portalPreviewData.schedules.length === 0 ? (
                    <p className="text-xs text-muted-foreground px-4 py-3">Nessuna schedule attiva.</p>
                  ) : (
                    <div className="divide-y">
                      {portalPreviewData.schedules.map((s) => (
                        <div key={s.id} className="px-4 py-2.5 flex items-center gap-3">
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium truncate">{s.title}</p>
                            <p className="text-xs text-muted-foreground">
                              {s.project?.name ? `${s.project.name} · ` : ''}
                              {s.due_date ? new Date(s.due_date).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' }) : 'senza scadenza'}
                            </p>
                          </div>
                          <Badge variant="outline" className="text-[10px] shrink-0">{s.status}</Badge>
                          <span className="text-sm font-semibold tabular-nums shrink-0">
                            €{Number(s.amount || 0).toLocaleString('it-IT', { minimumFractionDigits: 2 })}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Invoices */}
                <div className="rounded-lg border bg-card overflow-hidden">
                  <div className="px-4 py-2.5 border-b bg-muted/20 flex items-center gap-2">
                    <FileBarChart className="h-3.5 w-3.5 text-muted-foreground" />
                    <p className="text-xs font-semibold uppercase tracking-wider">Fatture</p>
                  </div>
                  {portalPreviewData.invoices.length === 0 ? (
                    <p className="text-xs text-muted-foreground px-4 py-3">Nessuna fattura.</p>
                  ) : (
                    <div className="divide-y">
                      {portalPreviewData.invoices.map((i) => {
                        const sdiGenerated = i.sdi_status && i.sdi_status !== 'pending';
                        const sdiTitle = i.status === 'draft'
                          ? 'Emetti la fattura prima di generare XML SDI'
                          : sdiGenerated
                            ? `XML SDI già generato${i.sdi_xml_generated_at ? ` il ${new Date(i.sdi_xml_generated_at).toLocaleDateString('it-IT')}` : ''} · clicca per riscaricare`
                            : 'Scarica XML FatturaPA';

                        return (
                          <div key={i.id} className="px-4 py-2.5 flex items-center gap-3">
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium truncate">{i.invoice_number || 'Bozza'}</p>
                              <p className="text-xs text-muted-foreground">
                                {i.issue_date ? new Date(i.issue_date).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'}
                              </p>
                            </div>
                            <Badge variant="outline" className="text-[10px] shrink-0">{i.status}</Badge>
                            <span className="text-sm font-semibold tabular-nums shrink-0">
                              €{Number(i.total || 0).toLocaleString('it-IT', { minimumFractionDigits: 2 })}
                            </span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 shrink-0"
                              disabled={i.status === 'draft'}
                              title={sdiTitle}
                              onClick={async () => {
                                try {
                                  await downloadSdiXml(i.id);
                                  toast.success('XML SDI scaricato');
                                  queryClient.invalidateQueries({ queryKey: ['portal-preview', id] });
                                } catch (err) {
                                  toast.error(err instanceof Error ? err.message : 'Errore generazione XML');
                                }
                              }}
                            >
                              <FileCode2 className={cn('h-3.5 w-3.5', sdiGenerated && 'text-emerald-600')} />
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
