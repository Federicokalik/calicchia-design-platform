import { notFound } from 'next/navigation';
import { PortalRedirect } from '@/components/portal/PortalRedirect';
import { getLocale, getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { PortalShell } from '@/components/portal/PortalShell';
import { PortalTopbar } from '@/components/portal/PortalTopbar';
import { PortalCard } from '@/components/portal/PortalCard';
import { PortalStatBlock } from '@/components/portal/PortalStatBlock';
import { PortalTimeline } from '@/components/portal/PortalTimeline';
import { ProjectPhases } from '@/components/portal/ProjectPhases';
import { MessageThread } from '@/components/portal/MessageThread';
import { DeliverableReview } from '@/components/portal/DeliverableReview';
import { SitePreviewFrame } from '@/components/portal/SitePreviewFrame';
import {
  PortalDisplay,
  PortalH1,
  PortalBody,
  PortalLabel,
} from '@/components/portal/ui/typography';
import {
  getMessages,
  getProject,
  LegalAcceptanceRequiredError,
  PortalUnauthorizedError,
  requirePortalAccess,
} from '@/lib/portal-api';
import {
  formatPortalDate,
  formatProjectStatus,
  getPortalCustomerLabel,
} from '@/lib/portal-format';
import type { Locale } from '@/lib/i18n';

interface PageProps {
  params: Promise<{ locale: Locale; id: string }>;
}

function daysUntil(value: string | null | undefined, fallback: string) {
  if (!value) return fallback;
  const delta = new Date(value).getTime() - Date.now();
  return Math.max(0, Math.ceil(delta / 86_400_000));
}

export default async function ProgettoDetailPage({ params }: PageProps) {
  const { id } = await params;

  try {
    const [customer, project, messages, t, locale] = await Promise.all([
      requirePortalAccess(),
      getProject(id),
      getMessages(id),
      getTranslations('portal'),
      getLocale(),
    ]);

    if (!project) notFound();

    const phases = project.phases ?? [];
    const deliverables = project.deliverables ?? [];
    const previews = project.previews ?? [];
    const completedPhases = phases.filter((phase) => phase.status === 'completed').length;
    const currentPhase =
      phases.find((phase) => phase.status === 'active') ??
      phases.find((phase) => phase.status === 'pending') ??
      null;

    return (
      <PortalShell userLabel={getPortalCustomerLabel(customer, t)} role={customer.role}>
        <PortalTopbar
          breadcrumbs={[
            { label: t('nav.items.dashboard'), href: '/clienti/dashboard' },
            { label: t('nav.items.projects'), href: '/clienti/progetti' },
            { label: project.name },
          ]}
        />

        <div className="flex flex-col gap-10 max-w-[1280px]">
          <header className="flex flex-col gap-3">
            <PortalLabel>{formatProjectStatus(project.status, t)}</PortalLabel>
            <PortalDisplay>{project.name}</PortalDisplay>
            {customer.role === 'client' && (
              <Link
                href={`/clienti/upload?project=${encodeURIComponent(project.id)}`}
                className="self-start text-sm underline underline-offset-4 hover:text-foreground"
              >
                {t('projects.detail.uploadFiles')}
              </Link>
            )}
            {project.description && (
              <PortalBody className="text-muted-foreground max-w-[60ch]">
                {project.description}
              </PortalBody>
            )}
            <dl className="grid grid-cols-2 md:grid-cols-4 gap-x-8 gap-y-4 pt-6 mt-2 border-t border-border">
              {[
                [t('projects.detail.metaLabels.type'), project.project_type ?? t('projects.detail.metaFallbacks.type')],
                [t('projects.detail.metaLabels.start'), formatPortalDate(project.start_date, locale)],
                [t('projects.detail.metaLabels.due'), formatPortalDate(project.target_end_date, locale)],
                [
                  t('projects.detail.metaLabels.currentPhase'),
                  currentPhase?.name ??
                    (phases.length > 0 && completedPhases === phases.length
                      ? t('projects.detail.metaFallbacks.allPhasesDone')
                      : t('projects.detail.metaFallbacks.phase')),
                ],
              ].map(([label, value]) => (
                <div key={label} className="flex flex-col gap-1">
                  <PortalLabel as="dt">{label}</PortalLabel>
                  <dd className="text-portal-body text-foreground">{value}</dd>
                </div>
              ))}
            </dl>
          </header>

          <PortalStatBlock
            eyebrow={t('projects.detail.stats.label')}
            stats={[
              { label: t('projects.detail.stats.progress'), value: `${project.progress_percentage ?? 0}%` },
              {
                label: t('projects.detail.stats.phases'),
                value: `${completedPhases}/${phases.length}`,
              },
              { label: t('projects.detail.stats.deliverables'), value: deliverables.length },
              {
                label: t('projects.detail.stats.daysToTarget'),
                value: daysUntil(project.target_end_date, t('projects.detail.daysNotDefined')),
              },
            ]}
          />

          <section className="flex flex-col gap-5">
            <PortalH1>{t('projects.detail.sections.phases')}</PortalH1>
            {phases.length === 0 ? (
              <PortalCard
                eyebrow={t('projects.detail.phasesEmpty.eyebrow')}
                title={t('projects.detail.phasesEmpty.title')}
                description={t('projects.detail.phasesEmpty.description')}
              />
            ) : (
              <ProjectPhases
                phases={phases}
                formatDate={(value) => formatPortalDate(value, locale, { day: '2-digit', month: 'short' })}
                labels={{
                  status: {
                    pending: t('projects.detail.phaseStatus.pending'),
                    active: t('projects.detail.phaseStatus.active'),
                    completed: t('projects.detail.phaseStatus.completed'),
                  },
                  tasks: (done, total) => t('projects.detail.phaseTasks', { done, total }),
                  due: (date) => t('projects.detail.phaseDue', { date }),
                }}
              />
            )}
          </section>

          {previews.length > 0 && (
            <section className="flex flex-col gap-5">
              <div className="flex flex-col gap-1">
                <PortalLabel>{t('projects.detail.preview.eyebrow')}</PortalLabel>
                <PortalH1>{t('projects.detail.sections.preview')}</PortalH1>
              </div>
              <SitePreviewFrame
                previews={previews}
                labels={{
                  openExternal: t('projects.detail.preview.openExternal'),
                  refresh: t('projects.detail.preview.refresh'),
                  blockedHint: t('projects.detail.preview.blockedHint'),
                  loading: t('projects.detail.preview.loading'),
                }}
              />
            </section>
          )}

          <section className="flex flex-col gap-5">
            <div className="flex items-baseline justify-between gap-3">
              <PortalH1>{t('projects.detail.sections.deliverables')}</PortalH1>
              {project.staging_url && previews.length === 0 && (
                <PortalLabel
                  as={Link}
                  href={project.staging_url}
                  className="hover:text-foreground transition-colors"
                >
                  {t('projects.detail.openStaging')}
                </PortalLabel>
              )}
            </div>
            <DeliverableReview projectId={project.id} deliverables={deliverables} />
          </section>

          <section className="flex flex-col gap-5">
            <PortalH1>{t('projects.detail.sections.messages')}</PortalH1>
            <MessageThread projectId={project.id} messages={messages} />
          </section>
        </div>
      </PortalShell>
    );
  } catch (error) {
    if (error instanceof PortalUnauthorizedError) {
      return <PortalRedirect to="/clienti/login" />;
    }
    if (error instanceof LegalAcceptanceRequiredError) {
      return <PortalRedirect to="/clienti/accettazione-legale" />;
    }
    throw error;
  }
}
