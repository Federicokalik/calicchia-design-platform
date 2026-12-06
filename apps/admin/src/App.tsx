import { Suspense } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/hooks/use-auth';
import { AppLayout } from '@/components/layout/app-layout';
import { lazyWithReload as page } from '@/lib/chunk-reload';

/*
 * Ogni pagina è un chunk a sé, caricato alla prima visita (prima 80 pagine
 * nel bundle di avvio). L'admin è solo in italiano: niente alias inglesi.
 * Il crawler e2e (e2e/crawl/crawl.ts) legge le <Route path="…" element={<X />}>
 * di questo file: mantenere il formato.
 */

// Accesso e firma (pubbliche)
const LoginPage = page(() => import('@/pages/login'));
const SetupPage = page(() => import('@/pages/setup'));
const QuoteSignPage = page(() => import('@/pages/preventivi/sign'));

// Home, notifiche, comunicazioni
const HomePage = page(() => import('@/pages/home'));
const NotifichePage = page(() => import('@/pages/notifiche'));
const PostaPage = page(() => import('@/pages/posta'));
const WhatsAppInboxPage = page(() => import('@/pages/whatsapp'));
const WhatsAppEventsPage = page(() => import('@/pages/whatsapp/events'));

// Clienti e trattative
const PipelinePage = page(() => import('@/pages/pipeline'));
const ContattiPage = page(() => import('@/pages/contatti'));
const ClientiPage = page(() => import('@/pages/clienti'));
const ClienteDetailPage = page(() => import('@/pages/clienti/detail'));
const PersonePage = page(() => import('@/pages/persone'));
const CollaboratoriPage = page(() => import('@/pages/collaboratori'));
const CollaboratoreDetailPage = page(() => import('@/pages/collaboratori/detail'));

// Preventivi e firme
const PreventiviPage = page(() => import('@/pages/preventivi'));
const PreventivoEditorPage = page(() => import('@/pages/preventivi/edit'));
const PreventivoDetailPage = page(() => import('@/pages/preventivi/detail'));
const FirmePage = page(() => import('@/pages/firme'));

// Progetti
const ProgettiPage = page(() => import('@/pages/progetti'));
const ProgettoDetailPage = page(() => import('@/pages/progetti/detail'));
const TimeTrackingPage = page(() => import('@/pages/time-tracking'));
const CampagnePage = page(() => import('@/pages/marketing/campagne'));
const CampagnaDetailPage = page(() => import('@/pages/marketing/campagne/detail'));

// Incassi e amministrazione
const IncassiPage = page(() => import('@/pages/incassi'));
const FatturePage = page(() => import('@/pages/fatture'));
const PeperoniPage = page(() => import('@/pages/peperoni'));
const FatturazionePage = page(() => import('@/pages/fatturazione'));
const SpesePage = page(() => import('@/pages/spese'));
const TassePage = page(() => import('@/pages/tasse'));
const DominiPage = page(() => import('@/pages/domini'));
const ServiziPage = page(() => import('@/pages/servizi'));

// Calendario
const CalendarioPage = page(() => import('@/pages/calendario'));
const CalendariPage = page(() => import('@/pages/calendario/calendari'));
const PrenotazioniPage = page(() => import('@/pages/calendario/prenotazioni'));
const EventTypesPage = page(() => import('@/pages/calendario/event-types'));
const EventTypeEditPage = page(() => import('@/pages/calendario/event-type-edit'));
const DisponibilitaPage = page(() => import('@/pages/calendario/disponibilita'));
const MigrazionePage = page(() => import('@/pages/calendario/migrazione'));
const CestinoPage = page(() => import('@/pages/calendario/cestino'));
const SaluteCalendarioPage = page(() => import('@/pages/calendario/salute'));

// Contenuti
const BlogPage = page(() => import('@/pages/blog'));
const BlogEditPage = page(() => import('@/pages/blog/edit'));
const BlogAIGeneratorPage = page(() => import('@/pages/blog/ai-generator'));
const PortfolioPage = page(() => import('@/pages/portfolio'));
const PortfolioEditorPage = page(() => import('@/pages/portfolio/edit'));
const FaqCmsPage = page(() => import('@/pages/cms/faq'));
const TeamCmsPage = page(() => import('@/pages/cms/team'));
const GlossarioCmsPage = page(() => import('@/pages/cms/glossario'));
const SeoCitiesCmsPage = page(() => import('@/pages/cms/seo-cities'));
const ServicesCmsPage = page(() => import('@/pages/cms/services'));
const CuriositaCmsPage = page(() => import('@/pages/cms/curiosita'));
const ApproachCmsPage = page(() => import('@/pages/cms/approach'));
const ClientsCmsPage = page(() => import('@/pages/cms/clients'));

// Marketing
const AudiencePage = page(() => import('@/pages/email-marketing/audience'));
const ListsPage = page(() => import('@/pages/email-marketing/lists'));
const SegmentsPage = page(() => import('@/pages/email-marketing/segments'));
const CampaignsPage = page(() => import('@/pages/email-marketing/campaigns'));
const CampaignEditorPage = page(() => import('@/pages/email-marketing/campaign-editor'));
const FormsPage = page(() => import('@/pages/email-marketing/forms'));
const AutomationsPage = page(() => import('@/pages/email-marketing/automations'));
const MarketingAnalyticsPage = page(() => import('@/pages/email-marketing/analytics'));

// Appunti (Second Brain)
const BrainPage = page(() => import('@/pages/brain'));
const NotesPage = page(() => import('@/pages/notes'));
const NoteEditorPage = page(() => import('@/pages/notes/edit'));
const BoardListPage = page(() => import('@/pages/boards/list'));
const SketchEditorPage = page(() => import('@/pages/boards/sketch'));
const MindMapEditorPage = page(() => import('@/pages/boards/mindmap'));

// Impostazioni e sistema
const ImpostazioniPage = page(() => import('@/pages/impostazioni'));
const WorkflowsPage = page(() => import('@/pages/workflows'));
const WorkflowEditorPage = page(() => import('@/pages/workflows/editor'));
const AnalyticsPage = page(() => import('@/pages/analytics'));
const GdprRequestsPage = page(() => import('@/pages/privacy/gdpr-requests'));
const CookieConsentAuditPage = page(() => import('@/pages/privacy/cookie-consent'));

function FullScreenSpinner() {
  return (
    <div className="flex h-screen items-center justify-center" role="status" aria-label="Caricamento">
      <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-primary" />
    </div>
  );
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) return <FullScreenSpinner />;

  if (!user) {
    // ?next: aprendo a freddo un link profondo (es. da una notifica) si torna
    // lì dopo il login invece che in Home.
    const back = location.pathname + location.search;
    const target = back && back !== '/' ? `/login?next=${encodeURIComponent(back)}` : '/login';
    return <Navigate to={target} replace />;
  }

  return <>{children}</>;
}

export default function App() {
  return (
    <Suspense fallback={<FullScreenSpinner />}>
      <Routes>
        {/* Pubbliche. /firma/:token arriva ai clienti per email: non si rinomina. */}
        <Route path="/login" element={<LoginPage />} />
        <Route path="/setup" element={<SetupPage />} />
        <Route path="/firma/:token" element={<QuoteSignPage />} />

        {/* Protette — AppLayout con sidebar; le pagine si caricano dentro il suo Suspense */}
        <Route
          path="/"
          element={
            <ProtectedRoute>
              <AppLayout />
            </ProtectedRoute>
          }
        >
          {/* Home unica: sostituisce Dashboard e Oggi */}
          <Route index element={<HomePage />} />
          <Route path="oggi" element={<Navigate to="/" replace />} />
          <Route path="notifiche" element={<NotifichePage />} />
          <Route path="posta" element={<PostaPage />} />
          <Route path="whatsapp" element={<WhatsAppInboxPage />} />
          <Route path="whatsapp/events" element={<WhatsAppEventsPage />} />
          <Route path="whatsapp/:conversationId" element={<WhatsAppInboxPage />} />

          {/* Clienti e trattative */}
          <Route path="pipeline" element={<PipelinePage />} />
          <Route path="contatti" element={<ContattiPage />} />
          <Route path="clienti" element={<ClientiPage />} />
          <Route path="clienti/:id" element={<ClienteDetailPage />} />
          <Route path="persone" element={<PersonePage />} />
          <Route path="collaboratori" element={<CollaboratoriPage />} />
          <Route path="collaboratori/:id" element={<CollaboratoreDetailPage />} />

          {/* Preventivi e firme */}
          <Route path="preventivi" element={<PreventiviPage />} />
          <Route path="preventivi/new" element={<PreventivoEditorPage />} />
          <Route path="preventivi/:id" element={<PreventivoDetailPage />} />
          <Route path="preventivi/:id/edit" element={<PreventivoEditorPage />} />
          <Route path="firme" element={<FirmePage />} />

          {/* Progetti */}
          <Route path="progetti" element={<ProgettiPage />} />
          <Route path="progetti/:id" element={<ProgettoDetailPage />} />
          <Route path="time-tracking" element={<TimeTrackingPage />} />
          <Route path="marketing/campagne" element={<CampagnePage />} />
          <Route path="marketing/campagne/:id" element={<CampagnaDetailPage />} />

          {/* Incassi e amministrazione */}
          <Route path="incassi" element={<IncassiPage />} />
          <Route path="fatture" element={<FatturePage />} />
          <Route path="peperoni" element={<PeperoniPage />} />
          <Route path="fatturazione" element={<FatturazionePage />} />
          <Route path="spese" element={<SpesePage />} />
          <Route path="tasse" element={<TassePage />} />
          <Route path="domini" element={<DominiPage />} />
          <Route path="servizi" element={<ServiziPage />} />

          {/* Calendario: /calendario/prenotazioni?uid= è scritto in Radicale e nei feed ICS */}
          <Route path="calendario" element={<CalendarioPage />} />
          <Route path="calendario/calendari" element={<CalendariPage />} />
          <Route path="calendario/prenotazioni" element={<PrenotazioniPage />} />
          <Route path="calendario/event-types" element={<EventTypesPage />} />
          <Route path="calendario/event-types/:id" element={<EventTypeEditPage />} />
          <Route path="calendario/disponibilita" element={<DisponibilitaPage />} />
          <Route path="calendario/migrazione" element={<MigrazionePage />} />
          <Route path="calendario/cestino" element={<CestinoPage />} />
          <Route path="calendario/salute" element={<SaluteCalendarioPage />} />

          {/* Contenuti */}
          <Route path="blog" element={<BlogPage />} />
          <Route path="blog/new" element={<BlogEditPage />} />
          <Route path="blog/:id" element={<BlogEditPage />} />
          <Route path="blog/ai" element={<BlogAIGeneratorPage />} />
          <Route path="portfolio" element={<PortfolioPage />} />
          <Route path="portfolio/new" element={<PortfolioEditorPage />} />
          <Route path="portfolio/:id" element={<PortfolioEditorPage />} />
          <Route path="cms/faq" element={<FaqCmsPage />} />
          <Route path="cms/team" element={<TeamCmsPage />} />
          <Route path="cms/glossario" element={<GlossarioCmsPage />} />
          <Route path="cms/seo-cities" element={<SeoCitiesCmsPage />} />
          <Route path="cms/services" element={<ServicesCmsPage />} />
          <Route path="cms/curiosita" element={<CuriositaCmsPage />} />
          <Route path="cms/approach" element={<ApproachCmsPage />} />
          <Route path="cms/clients" element={<ClientsCmsPage />} />

          {/* Marketing */}
          <Route path="email-marketing/audience" element={<AudiencePage />} />
          <Route path="email-marketing/liste" element={<ListsPage />} />
          <Route path="email-marketing/segmenti" element={<SegmentsPage />} />
          <Route path="email-marketing/campagne" element={<CampaignsPage />} />
          <Route path="email-marketing/campagne/:id" element={<CampaignEditorPage />} />
          <Route path="email-marketing/form" element={<FormsPage />} />
          <Route path="email-marketing/automazioni" element={<AutomationsPage />} />
          <Route path="email-marketing/analytics" element={<MarketingAnalyticsPage />} />

          {/* Appunti (Second Brain) */}
          <Route path="brain" element={<BrainPage />} />
          <Route path="notes" element={<NotesPage />} />
          <Route path="notes/:id" element={<NoteEditorPage />} />
          <Route path="boards/sketch" element={<BoardListPage type="sketch" />} />
          <Route path="boards/sketch/:id" element={<SketchEditorPage />} />
          <Route path="boards/mindmap" element={<BoardListPage type="mindmap" />} />
          <Route path="boards/mindmap/:id" element={<MindMapEditorPage />} />

          {/* Impostazioni e sistema */}
          <Route path="impostazioni" element={<ImpostazioniPage />} />
          <Route path="workflows" element={<WorkflowsPage />} />
          <Route path="workflows/:id" element={<WorkflowEditorPage />} />
          <Route path="analytics" element={<AnalyticsPage />} />
          <Route path="privacy/gdpr-requests" element={<GdprRequestsPage />} />
          <Route path="privacy/cookie-consent" element={<CookieConsentAuditPage />} />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
