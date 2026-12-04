import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useEffect } from 'react';
import { useAuth } from '@/hooks/use-auth';
import { AppLayout } from '@/components/layout/app-layout';
import { useI18n } from '@/hooks/use-i18n';
import { localizeAdminPath } from '@/lib/admin-routes';

// Auth pages
import LoginPage from '@/pages/login';
import SetupPage from '@/pages/setup';
import QuoteSignPage from '@/pages/preventivi/sign';

// Main pages
import DashboardPage from '@/pages/dashboard';
import OggiPage from '@/pages/oggi';
import NotifichePage from '@/pages/notifiche';
import PostaPage from '@/pages/posta';
import PipelinePage from '@/pages/pipeline';
import ClientiPage from '@/pages/clienti';
import ClienteDetailPage from '@/pages/clienti/detail';
import PersonePage from '@/pages/persone';
import ProgettiPage from '@/pages/progetti';
import ProgettoDetailPage from '@/pages/progetti/detail';
import TimeTrackingPage from '@/pages/time-tracking';
import TassePage from '@/pages/tasse';
import IncassiPage from '@/pages/incassi';
import FatturePage from '@/pages/fatture';
import SpesePage from '@/pages/spese';
import FirmePage from '@/pages/firme';
import CalendarioPage from '@/pages/calendario';
import EventTypesPage from '@/pages/calendario/event-types';
import EventTypeEditPage from '@/pages/calendario/event-type-edit';
import DisponibilitaPage from '@/pages/calendario/disponibilita';
import PrenotazioniPage from '@/pages/calendario/prenotazioni';
import CalendariPage from '@/pages/calendario/calendari';
import MigrazionePage from '@/pages/calendario/migrazione';
import CestinoPage from '@/pages/calendario/cestino';
import SaluteCalendarioPage from '@/pages/calendario/salute';

// Content pages
import BlogPage from '@/pages/blog';
import BlogEditPage from '@/pages/blog/edit';
import BlogAIGeneratorPage from '@/pages/blog/ai-generator';
import PortfolioPage from '@/pages/portfolio';
import PortfolioEditorPage from '@/pages/portfolio/edit';

// Collaboratori
import CollaboratoriPage from '@/pages/collaboratori';
import CollaboratoreDetailPage from '@/pages/collaboratori/detail';

// Preventivi
import PreventiviPage from '@/pages/preventivi';
import PreventivoEditorPage from '@/pages/preventivi/edit';
import PreventivoDetailPage from '@/pages/preventivi/detail';

// Workflows
import WorkflowsPage from '@/pages/workflows';
import WorkflowEditorPage from '@/pages/workflows/editor';

// Second Brain & Knowledge
import BrainPage from '@/pages/brain';
import NotesPage from '@/pages/notes';
import NoteEditorPage from '@/pages/notes/edit';
import BoardListPage from '@/pages/boards/list';
import SketchEditorPage from '@/pages/boards/sketch';
import MindMapEditorPage from '@/pages/boards/mindmap';

// Tool pages
import DominiPage from '@/pages/domini';
import FatturazionePage from '@/pages/fatturazione';
import ServiziPage from '@/pages/servizi';
import AnalyticsPage from '@/pages/analytics';
import ImpostazioniPage from '@/pages/impostazioni';
import WhatsAppInboxPage from '@/pages/whatsapp';
import WhatsAppEventsPage from '@/pages/whatsapp/events';
import ContattiPage from '@/pages/contatti';
import GdprRequestsPage from '@/pages/privacy/gdpr-requests';
import CookieConsentAuditPage from '@/pages/privacy/cookie-consent';
import NewsletterPage from '@/pages/marketing/newsletter';
import CampagnePage from '@/pages/marketing/campagne';
import CampagnaDetailPage from '@/pages/marketing/campagne/detail';
import AudiencePage from '@/pages/email-marketing/audience';
import ListsPage from '@/pages/email-marketing/lists';
import SegmentsPage from '@/pages/email-marketing/segments';
import CampaignsPage from '@/pages/email-marketing/campaigns';
import CampaignEditorPage from '@/pages/email-marketing/campaign-editor';
import FormsPage from '@/pages/email-marketing/forms';
import AutomationsPage from '@/pages/email-marketing/automations';
import MarketingAnalyticsPage from '@/pages/email-marketing/analytics';
import FaqCmsPage from '@/pages/cms/faq';
import TeamCmsPage from '@/pages/cms/team';
import GlossarioCmsPage from '@/pages/cms/glossario';
import SeoCitiesCmsPage from '@/pages/cms/seo-cities';
import ServicesCmsPage from '@/pages/cms/services';
import CuriositaCmsPage from '@/pages/cms/curiosita';
import ApproachCmsPage from '@/pages/cms/approach';
import ClientsCmsPage from '@/pages/cms/clients';

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex h-screen items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    );
  }

  if (!user) {
    // ?next: aprendo a freddo un link profondo (es. da una notifica) si torna
    // lì dopo il login invece che in dashboard.
    const back = location.pathname + location.search;
    const target = back && back !== '/' ? `/login?next=${encodeURIComponent(back)}` : '/login';
    return <Navigate to={target} replace />;
  }

  return <>{children}</>;
}

function LocalizedRouteSync() {
  const { locale } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    const current = `${location.pathname}${location.search}${location.hash}`;
    const next = localizeAdminPath(current, locale);
    if (next !== current) navigate(next, { replace: true });
  }, [locale, location.hash, location.pathname, location.search, navigate]);

  return null;
}

export default function App() {
  return (
    <Routes>
      {/* Public */}
      <Route path="/login" element={<LoginPage />} />
      <Route path="/setup" element={<SetupPage />} />
      <Route path="/firma/:token" element={<QuoteSignPage />} />

      {/* Protected — AppLayout with sidebar */}
      <Route
        path="/"
        element={
          <ProtectedRoute>
            <LocalizedRouteSync />
            <AppLayout />
          </ProtectedRoute>
        }
      >
        <Route index element={<DashboardPage />} />
        <Route path="oggi" element={<OggiPage />} />
        <Route path="today" element={<OggiPage />} />
        <Route path="notifiche" element={<NotifichePage />} />
        <Route path="notifications" element={<NotifichePage />} />
        <Route path="posta" element={<PostaPage />} />
        <Route path="mail" element={<PostaPage />} />
        <Route path="whatsapp" element={<WhatsAppInboxPage />} />
        <Route path="whatsapp/events" element={<WhatsAppEventsPage />} />
        <Route path="whatsapp/:conversationId" element={<WhatsAppInboxPage />} />

        {/* CRM */}
        <Route path="pipeline" element={<PipelinePage />} />
        <Route path="clienti" element={<ClientiPage />} />
        <Route path="clienti/:id" element={<ClienteDetailPage />} />
        <Route path="clients" element={<ClientiPage />} />
        <Route path="clients/:id" element={<ClienteDetailPage />} />
        {/* Rubrica (fase 5): ogni persona una volta sola */}
        <Route path="persone" element={<PersonePage />} />
        <Route path="people" element={<PersonePage />} />

        {/* Collaboratori */}
        <Route path="collaboratori" element={<CollaboratoriPage />} />
        <Route path="collaboratori/:id" element={<CollaboratoreDetailPage />} />
        <Route path="collaborators" element={<CollaboratoriPage />} />
        <Route path="collaborators/:id" element={<CollaboratoreDetailPage />} />

        {/* Preventivi */}
        <Route path="preventivi" element={<PreventiviPage />} />
        <Route path="preventivi/new" element={<PreventivoEditorPage />} />
        <Route path="preventivi/:id" element={<PreventivoDetailPage />} />
        <Route path="preventivi/:id/edit" element={<PreventivoEditorPage />} />
        <Route path="quotes" element={<PreventiviPage />} />
        <Route path="quotes/new" element={<PreventivoEditorPage />} />
        <Route path="quotes/:id" element={<PreventivoDetailPage />} />
        <Route path="quotes/:id/edit" element={<PreventivoEditorPage />} />

        {/* Projects */}
        <Route path="progetti" element={<ProgettiPage />} />
        <Route path="progetti/:id" element={<ProgettoDetailPage />} />
        <Route path="projects" element={<ProgettiPage />} />
        <Route path="projects/:id" element={<ProgettoDetailPage />} />

        {/* Time tracking */}
        <Route path="time-tracking" element={<TimeTrackingPage />} />

        {/* Soldi: registro incassi, crediti, da abbinare (fase 3) */}
        <Route path="incassi" element={<IncassiPage />} />
        <Route path="income" element={<IncassiPage />} />
        {/* Fatture elettroniche (fase 4) */}
        <Route path="fatture" element={<FatturePage />} />
        <Route path="invoices" element={<FatturePage />} />

        {/* Tasse / fiscal */}
        <Route path="tasse" element={<TassePage />} />
        <Route path="taxes" element={<TassePage />} />
        <Route path="spese" element={<SpesePage />} />
        <Route path="expenses" element={<SpesePage />} />

        {/* Firme / e-sign */}
        <Route path="firme" element={<FirmePage />} />
        <Route path="signatures" element={<FirmePage />} />

        {/* Calendar */}
        <Route path="calendario" element={<CalendarioPage />} />
        <Route path="calendario/calendari" element={<CalendariPage />} />
        <Route path="calendario/prenotazioni" element={<PrenotazioniPage />} />
        <Route path="calendario/event-types" element={<EventTypesPage />} />
        <Route path="calendario/event-types/:id" element={<EventTypeEditPage />} />
        <Route path="calendario/disponibilita" element={<DisponibilitaPage />} />
        <Route path="calendario/migrazione" element={<MigrazionePage />} />
        <Route path="calendario/cestino" element={<CestinoPage />} />
        <Route path="calendario/salute" element={<SaluteCalendarioPage />} />
        <Route path="calendar" element={<CalendarioPage />} />
        <Route path="calendar/calendars" element={<CalendariPage />} />
        <Route path="calendar/bookings" element={<PrenotazioniPage />} />
        <Route path="calendar/event-types" element={<EventTypesPage />} />
        <Route path="calendar/event-types/:id" element={<EventTypeEditPage />} />
        <Route path="calendar/availability" element={<DisponibilitaPage />} />
        <Route path="calendar/migration" element={<MigrazionePage />} />
        <Route path="calendar/trash" element={<CestinoPage />} />
        <Route path="calendar/health" element={<SaluteCalendarioPage />} />

        {/* Content */}
        <Route path="blog" element={<BlogPage />} />
        <Route path="blog/new" element={<BlogEditPage />} />
        <Route path="blog/:id" element={<BlogEditPage />} />
        <Route path="blog/ai" element={<BlogAIGeneratorPage />} />
        <Route path="portfolio" element={<PortfolioPage />} />
        <Route path="portfolio/new" element={<PortfolioEditorPage />} />
        <Route path="portfolio/:id" element={<PortfolioEditorPage />} />

        {/* Second Brain & Knowledge */}
        <Route path="brain" element={<BrainPage />} />
        <Route path="second-brain" element={<BrainPage />} />
        <Route path="notes" element={<NotesPage />} />
        <Route path="notes/:id" element={<NoteEditorPage />} />
        <Route path="boards/sketch" element={<BoardListPage type="sketch" />} />
        <Route path="boards/sketch/:id" element={<SketchEditorPage />} />
        <Route path="boards/mindmap" element={<BoardListPage type="mindmap" />} />
        <Route path="boards/mindmap/:id" element={<MindMapEditorPage />} />
        <Route path="boards/mind-maps" element={<BoardListPage type="mindmap" />} />
        <Route path="boards/mind-maps/:id" element={<MindMapEditorPage />} />

        {/* Workflows */}
        <Route path="workflows" element={<WorkflowsPage />} />
        <Route path="workflows/:id" element={<WorkflowEditorPage />} />

        {/* Tools */}
        <Route path="domini" element={<DominiPage />} />
        <Route path="fatturazione" element={<FatturazionePage />} />
        <Route path="servizi" element={<ServiziPage />} />
        <Route path="analytics" element={<AnalyticsPage />} />
        <Route path="impostazioni" element={<ImpostazioniPage />} />
        <Route path="domains" element={<DominiPage />} />
        <Route path="billing" element={<FatturazionePage />} />
        <Route path="services" element={<ServiziPage />} />
        <Route path="settings" element={<ImpostazioniPage />} />

        {/* Inbox / CRM intake (audit J-08) */}
        <Route path="contatti" element={<ContattiPage />} />
        <Route path="contacts" element={<ContattiPage />} />

        {/* Privacy / GDPR (audit J-10 + J-11) */}
        <Route path="privacy/gdpr-requests" element={<GdprRequestsPage />} />
        <Route path="privacy/cookie-consent" element={<CookieConsentAuditPage />} />

        {/* Marketing (audit J-09) */}
        <Route path="marketing/newsletter" element={<NewsletterPage />} />
        <Route path="marketing/campagne" element={<CampagnePage />} />
        <Route path="marketing/campagne/:id" element={<CampagnaDetailPage />} />
        <Route path="marketing/campaigns" element={<CampagnePage />} />
        <Route path="marketing/campaigns/:id" element={<CampagnaDetailPage />} />

        {/* Email Marketing (self-hosted platform — Phase 1: audience) */}
        <Route path="email-marketing/audience" element={<AudiencePage />} />
        <Route path="email-marketing/contacts" element={<AudiencePage />} />
        <Route path="email-marketing/liste" element={<ListsPage />} />
        <Route path="email-marketing/lists" element={<ListsPage />} />
        <Route path="email-marketing/segmenti" element={<SegmentsPage />} />
        <Route path="email-marketing/segments" element={<SegmentsPage />} />
        <Route path="email-marketing/campagne" element={<CampaignsPage />} />
        <Route path="email-marketing/campaigns" element={<CampaignsPage />} />
        <Route path="email-marketing/campagne/:id" element={<CampaignEditorPage />} />
        <Route path="email-marketing/campaigns/:id" element={<CampaignEditorPage />} />
        <Route path="email-marketing/form" element={<FormsPage />} />
        <Route path="email-marketing/forms" element={<FormsPage />} />
        <Route path="email-marketing/automazioni" element={<AutomationsPage />} />
        <Route path="email-marketing/automations" element={<AutomationsPage />} />
        <Route path="email-marketing/analytics" element={<MarketingAnalyticsPage />} />

        {/* CMS pubblico (audit C-013/C-014) */}
        <Route path="cms/faq" element={<FaqCmsPage />} />
        <Route path="cms/team" element={<TeamCmsPage />} />
        <Route path="cms/glossario" element={<GlossarioCmsPage />} />
        <Route path="cms/seo-cities" element={<SeoCitiesCmsPage />} />
        <Route path="cms/services" element={<ServicesCmsPage />} />
        <Route path="cms/curiosita" element={<CuriositaCmsPage />} />
        <Route path="cms/approach" element={<ApproachCmsPage />} />
        <Route path="cms/clients" element={<ClientsCmsPage />} />
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
