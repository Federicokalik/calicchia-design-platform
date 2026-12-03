import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight, ExternalLink, FileSignature, Handshake, Mail, MessageCircle, Pin, ReceiptText, StickyNote, Wallet,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { KpiTile, SectionCard } from '@/components/money/money-ui';
import { DocTypeBadge } from '@/components/fatture/fatture-ui';
import { cn } from '@/lib/utils';
import { formatCents, plural, romeToday } from '@/lib/money';
import { STATUS_INFO } from '@/lib/einvoices';
import {
  ROLE_LABELS,
  formatDate,
  formatDateTime,
  formatEuro,
  hasActivePortal,
  type CustomerOverview,
  type CustomerPerson,
  type OverviewLead,
  type OverviewNote,
} from '@/lib/people';
import { LEAD_STATUS_CONFIG, getLeadSourceConfig } from '@/types/lead';

/** Tab della scheda cliente raggiungibili dal riepilogo. */
export type CustomerTab = 'persone' | 'trattative' | 'comunicazioni' | 'notes';

/** Limiti delle liste di /overview: oltre, l'API non dice quanti sono. */
const LIMITS = { quotes: 20, proformas: 20, einvoices: 20, notes: 50, leads: 50, conversations: 20 } as const;

function count(n: number, limit: number): string {
  return n >= limit ? `${limit}+` : String(n);
}

const QUOTE_STATUS: Record<string, { label: string; variant: 'success' | 'warning' | 'danger' | 'info' | 'neutral' }> = {
  draft: { label: 'Bozza', variant: 'neutral' },
  sent: { label: 'Inviato', variant: 'info' },
  viewed: { label: 'Visualizzato', variant: 'info' },
  signed: { label: 'Firmato', variant: 'success' },
  rejected: { label: 'Rifiutato', variant: 'danger' },
  expired: { label: 'Scaduto', variant: 'warning' },
};

const PROFORMA_STATUS: Record<string, { label: string; variant: 'success' | 'warning' | 'danger' | 'info' | 'neutral' }> = {
  draft: { label: 'Bozza', variant: 'neutral' },
  issued: { label: 'Emessa', variant: 'warning' },
  sent: { label: 'Inviata', variant: 'info' },
  converted: { label: 'Pagata', variant: 'success' },
  cancelled: { label: 'Annullata', variant: 'neutral' },
};

const CONVERSATION_STATUS: Record<string, { label: string; variant: 'success' | 'warning' | 'neutral' }> = {
  waiting: { label: 'In attesa', variant: 'warning' },
  resolved: { label: 'Risolta', variant: 'success' },
};

const isOpenLead = (l: Pick<OverviewLead, 'status'>) => l.status !== 'won' && l.status !== 'lost';

/** Testo della nota senza la prima riga quando è già il titolo. */
function noteBody(n: Pick<OverviewNote, 'title' | 'raw_markdown'>): string {
  const lines = (n.raw_markdown ?? '').trim().split('\n');
  if (n.title && lines[0]?.replace(/^#+\s*/, '').trim() === n.title.trim()) lines.shift();
  return lines.join(' ').trim();
}

function LeadStatusBadge({ status }: { status: OverviewLead['status'] }) {
  const cfg = LEAD_STATUS_CONFIG[status];
  if (!cfg) return <Badge variant="outline">{status}</Badge>;
  return <Badge variant="outline" className={cn('border-transparent', cfg.bgColor, cfg.color)}>{cfg.label}</Badge>;
}

/** Riga cliccabile di una lista: link interno con titolo, meta e coda a destra. */
function RowLink({ to, title, meta, trailing, children }: {
  to: string;
  title: ReactNode;
  meta?: ReactNode;
  trailing?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li>
      <Link to={to} className="flex items-start gap-3 px-4 py-2.5 transition-colors hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm">{title}</div>
          {meta && <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">{meta}</div>}
          {children}
        </div>
        {trailing && <div className="flex shrink-0 flex-col items-end gap-1 text-right">{trailing}</div>}
      </Link>
    </li>
  );
}

function CardFooterLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <div className="border-t px-4 py-2 text-xs">
      <Link to={to} className="inline-flex items-center gap-1 text-muted-foreground underline decoration-border-strong underline-offset-2 hover:text-foreground hover:decoration-primary">
        {children} <ArrowRight className="h-3 w-3" />
      </Link>
    </div>
  );
}

function EmptyRow({ children }: { children: ReactNode }) {
  return <p className="px-4 py-3 text-sm text-muted-foreground">{children}</p>;
}

// ─── Riepilogo (tab Overview) ───────────────────────────────

/**
 * In testa alla scheda: persone, trattative, comunicazioni, documenti e
 * note in un colpo d'occhio, ognuno con il link alla sua sezione.
 */
export function CustomerSummary({
  overview,
  loading,
  onTab,
}: {
  overview: CustomerOverview | undefined;
  loading: boolean;
  onTab: (tab: CustomerTab) => void;
}) {
  const dash = '—';
  const o = overview;
  const today = romeToday();

  const openLeads = o ? o.leads.filter(isOpenLead) : [];
  const wonLeads = o ? o.leads.filter((l) => l.status === 'won').length : 0;
  const unread = o ? o.conversations.reduce((s, c) => s + (Number(c.unread_count) || 0), 0) : 0;
  const activePortal = o ? o.people.filter(hasActivePortal).length : 0;

  const signedQuotes = o ? o.quotes.filter((q) => q.status === 'signed').length : 0;
  const pendingQuotes = o ? o.quotes.filter((q) => q.status === 'sent' || q.status === 'viewed').length : 0;

  const unpaidProformas = o ? o.proformas.filter((p) => p.status === 'issued' || p.status === 'sent') : [];
  const unpaidCents = unpaidProformas.reduce((s, p) => s + p.total_cents, 0);
  const overdueProformas = unpaidProformas.filter((p) => p.due_date && p.due_date < today).length;

  const issuedInvoices = o ? o.einvoices.filter((e) => e.status !== 'draft') : [];
  const invoicedCents = issuedInvoices.reduce((s, e) => s + (e.document_type === 'TD04' ? -e.total_cents : e.total_cents), 0);
  const rejected = o ? o.einvoices.filter((e) => e.status === 'rejected').length : 0;
  const drafts = o ? o.einvoices.filter((e) => e.status === 'draft').length : 0;

  const pinned = o ? o.notes.filter((n) => n.is_pinned).length : 0;
  const scrollToDocs = () => document.getElementById('cliente-documenti')?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
        <KpiTile
          label="Persone"
          value={o ? String(o.people.length) : dash}
          hint={o ? (activePortal ? `${activePortal} con accesso al portale` : 'nessuno nel portale') : undefined}
          onClick={() => onTab('persone')}
        />
        <KpiTile
          label="Trattative aperte"
          value={o ? String(openLeads.length) : dash}
          hint={o ? `${count(o.leads.length, LIMITS.leads)} in tutto${wonLeads ? `, ${plural(wonLeads, 'vinta', 'vinte')}` : ''}` : undefined}
          onClick={() => onTab('trattative')}
        />
        <KpiTile
          label="Email"
          value={o ? String(o.emails_total) : dash}
          hint={o?.emails[0]?.received_at ? `l'ultima ${formatDate(o.emails[0].received_at)}` : o ? 'nessuna collegata' : undefined}
          onClick={() => onTab('comunicazioni')}
        />
        <KpiTile
          label="WhatsApp"
          value={o ? count(o.conversations.length, LIMITS.conversations) : dash}
          tone={unread > 0 ? 'warning' : 'default'}
          hint={o ? (unread ? `${plural(unread, 'messaggio', 'messaggi')} da leggere` : plural(o.conversations.length, 'conversazione', 'conversazioni')) : undefined}
          onClick={() => onTab('comunicazioni')}
        />
        <KpiTile
          label="Preventivi"
          value={o ? count(o.quotes.length, LIMITS.quotes) : dash}
          hint={o ? (!o.quotes.length ? 'nessun preventivo' : [signedQuotes && plural(signedQuotes, 'firmato', 'firmati'), pendingQuotes && `${pendingQuotes} in attesa di risposta`].filter(Boolean).join(', ') || 'nessuno firmato') : undefined}
          onClick={scrollToDocs}
        />
        <KpiTile
          label="Proforma da pagare"
          value={o ? formatCents(unpaidCents) : dash}
          tone={overdueProformas > 0 ? 'danger' : 'default'}
          hint={o ? (overdueProformas ? `${plural(overdueProformas, 'scaduta', 'scadute')}` : `${count(o.proformas.length, LIMITS.proformas)} proforma in tutto`) : undefined}
          onClick={scrollToDocs}
        />
        <KpiTile
          label="Fatturato"
          value={o ? formatCents(invoicedCents) : dash}
          tone={rejected > 0 ? 'danger' : 'default'}
          hint={o ? (rejected ? `${plural(rejected, 'fattura scartata', 'fatture scartate')} dallo SDI` : drafts ? `${plural(drafts, 'bozza', 'bozze')} da emettere` : plural(issuedInvoices.length, 'fattura elettronica', 'fatture elettroniche')) : undefined}
          onClick={scrollToDocs}
        />
        <KpiTile
          label="Note"
          value={o ? count(o.notes.length, LIMITS.notes) : dash}
          hint={o ? (pinned ? `${pinned} in evidenza` : 'chiamate, incontri, appunti') : undefined}
          onClick={() => onTab('notes')}
        />
      </div>

      <div id="cliente-documenti" className="grid scroll-mt-20 grid-cols-1 gap-3 lg:grid-cols-2">
        <SectionCard icon={FileSignature} title="Preventivi">
          {loading ? <EmptyRow>Carico…</EmptyRow> : !o?.quotes.length ? (
            <EmptyRow>Nessun preventivo per questo cliente.</EmptyRow>
          ) : (
            <ul className="divide-y">
              {o.quotes.slice(0, 5).map((q) => {
                const s = QUOTE_STATUS[q.status] ?? { label: q.status, variant: 'neutral' as const };
                return (
                  <RowLink
                    key={q.id}
                    to={`/preventivi/${q.id}`}
                    title={<span className="truncate font-medium">{q.title || 'Preventivo senza titolo'}</span>}
                    meta={<span>{q.signed_at ? `Firmato il ${formatDate(q.signed_at)}` : q.sent_at ? `Inviato il ${formatDate(q.sent_at)}` : `Creato il ${formatDate(q.created_at)}`}</span>}
                    trailing={<><span className="text-sm font-medium tabular-nums">{formatEuro(q.total)}</span><Badge variant={s.variant}>{s.label}</Badge></>}
                  />
                );
              })}
            </ul>
          )}
          <CardFooterLink to="/preventivi">Tutti i preventivi</CardFooterLink>
        </SectionCard>

        <SectionCard icon={Wallet} title="Proforma">
          {loading ? <EmptyRow>Carico…</EmptyRow> : !o?.proformas.length ? (
            <EmptyRow>Nessuna proforma per questo cliente.</EmptyRow>
          ) : (
            <ul className="divide-y">
              {o.proformas.slice(0, 5).map((p) => {
                const s = PROFORMA_STATUS[p.status] ?? { label: p.status, variant: 'neutral' as const };
                const overdue = (p.status === 'issued' || p.status === 'sent') && !!p.due_date && p.due_date < today;
                return (
                  <RowLink
                    key={p.id}
                    to="/fatturazione?tab=proforma"
                    title={<span className="font-medium tabular-nums">{p.number ? `Proforma ${p.number}` : 'Proforma in bozza'}</span>}
                    meta={
                      <>
                        {p.issue_date && <span>Emessa il {formatDate(p.issue_date)}</span>}
                        {p.paid_at ? <span>Pagata il {formatDate(p.paid_at)}</span> : p.due_date && (
                          <span className={cn(overdue && 'text-status-danger-foreground')}>Scade il {formatDate(p.due_date)}</span>
                        )}
                      </>
                    }
                    trailing={<><span className="text-sm font-medium tabular-nums">{formatCents(p.total_cents)}</span><Badge variant={overdue ? 'danger' : s.variant}>{overdue ? 'Scaduta' : s.label}</Badge></>}
                  />
                );
              })}
            </ul>
          )}
          <CardFooterLink to="/fatturazione?tab=proforma">Tutte le proforma</CardFooterLink>
        </SectionCard>

        <SectionCard icon={ReceiptText} title="Fatture elettroniche">
          {loading ? <EmptyRow>Carico…</EmptyRow> : !o?.einvoices.length ? (
            <EmptyRow>Nessuna fattura elettronica per questo cliente.</EmptyRow>
          ) : (
            <ul className="divide-y">
              {o.einvoices.slice(0, 5).map((e) => {
                const s = STATUS_INFO[e.status] ?? { label: e.status, variant: 'neutral' as const };
                const signed = e.document_type === 'TD04' ? -e.total_cents : e.total_cents;
                return (
                  <RowLink
                    key={e.id}
                    to={`/fatture?id=${e.id}`}
                    title={<><span className="font-medium tabular-nums">{e.number ? `N. ${e.number}` : 'Bozza'}</span><DocTypeBadge type={e.document_type} /></>}
                    meta={<span>{e.issue_date ? formatDate(e.issue_date) : 'Senza data'}</span>}
                    trailing={<><span className="text-sm font-medium tabular-nums">{formatCents(signed)}</span><Badge variant={s.variant}>{s.label}</Badge></>}
                  />
                );
              })}
            </ul>
          )}
          <CardFooterLink to="/fatture">Tutte le fatture</CardFooterLink>
        </SectionCard>

        <SectionCard
          icon={StickyNote}
          title="Ultime note"
          actions={<Button size="sm" variant="ghost" className="h-7" onClick={() => onTab('notes')}>Scrivi una nota</Button>}
        >
          {loading ? <EmptyRow>Carico…</EmptyRow> : !o?.notes.length ? (
            <EmptyRow>Nessuna nota. Segna qui chiamate, incontri e accordi presi a voce.</EmptyRow>
          ) : (
            <ul className="divide-y">
              {o.notes.slice(0, 5).map((n) => (
                <RowLink
                  key={n.id}
                  to={`/notes/${n.id}`}
                  title={<>{n.is_pinned && <Pin className="h-3 w-3 text-muted-foreground" aria-label="In evidenza" />}<span className="truncate font-medium">{n.title || 'Nota'}</span></>}
                  meta={<span>{formatDateTime(n.created_at)}</span>}
                >
                  {noteBody(n) && <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{noteBody(n)}</p>}
                </RowLink>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>
    </div>
  );
}

// ─── Trattative ───────────────────────────────

/** Tab "Trattative": quelle aperte e quelle chiuse, anche vecchie, con il link alla pipeline. */
export function CustomerLeadsPanel({ overview, loading }: { overview: CustomerOverview | undefined; loading: boolean }) {
  const navigate = useNavigate();
  const people = new Map((overview?.people ?? []).map((p) => [p.id, p.full_name]));
  const leads = overview?.leads ?? [];
  const open = leads.filter(isOpenLead);
  const closed = leads.filter((l) => !isOpenLead(l));

  const renderLead = (l: OverviewLead) => {
    const source = getLeadSourceConfig(l.source);
    const person = people.get(l.person_id);
    return (
      <RowLink
        key={l.id}
        to={`/pipeline?lead=${l.id}`}
        title={
          <>
            <span className="truncate font-medium">{l.name}</span>
            <LeadStatusBadge status={l.status} />
            {!l.of_customer && (
              <Badge variant="neutral" title="Trattativa di una persona del cliente, non collegata a questo cliente">Non collegata al cliente</Badge>
            )}
          </>
        }
        meta={
          <>
            {person && person !== l.name && <span>{person}</span>}
            <span>{source.label}</span>
            <span>Aperta il {formatDate(l.created_at)}</span>
          </>
        }
        trailing={l.estimated_value != null && Number(l.estimated_value) > 0
          ? <span className="text-sm font-medium tabular-nums">{formatEuro(l.estimated_value)}</span>
          : undefined}
      />
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-[65ch] text-sm text-muted-foreground">
          Le trattative del cliente e delle sue persone, anche quelle chiuse. Un messaggio nuovo di chi ha già una trattativa aperta si aggiunge a quella.
        </p>
        <Button size="sm" variant="outline" onClick={() => navigate('/pipeline')}>
          <Handshake /> Apri la pipeline
        </Button>
      </div>
      <SectionCard icon={Handshake} title={`Aperte${overview ? ` (${open.length})` : ''}`}>
        {loading ? <EmptyRow>Carico…</EmptyRow> : open.length === 0 ? (
          <EmptyRow>Nessuna trattativa aperta.</EmptyRow>
        ) : (
          <ul className="divide-y">{open.map(renderLead)}</ul>
        )}
      </SectionCard>
      <SectionCard icon={Handshake} title={`Chiuse${overview ? ` (${closed.length})` : ''}`}>
        {loading ? <EmptyRow>Carico…</EmptyRow> : closed.length === 0 ? (
          <EmptyRow>Nessuna trattativa chiusa.</EmptyRow>
        ) : (
          <ul className="divide-y">{closed.map(renderLead)}</ul>
        )}
      </SectionCard>
      {leads.length >= LIMITS.leads && (
        <p className="text-xs text-muted-foreground">Mostrate le {LIMITS.leads} più recenti.</p>
      )}
    </div>
  );
}

// ─── Comunicazioni ───────────────────────────────

/** Tab "Comunicazioni": posta collegata al cliente e conversazioni WhatsApp delle sue persone. */
export function CustomerCommsPanel({ overview, loading }: { overview: CustomerOverview | undefined; loading: boolean }) {
  const people = new Map((overview?.people ?? []).map((p) => [p.id, p.full_name]));
  const emails = overview?.emails ?? [];
  const conversations = overview?.conversations ?? [];
  const total = overview?.emails_total ?? 0;

  return (
    <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
      <SectionCard
        icon={Mail}
        title={`Email${overview ? ` (${total})` : ''}`}
        actions={
          <Button size="sm" variant="ghost" className="h-7" asChild>
            <Link to="/posta"><ExternalLink /> Apri la posta</Link>
          </Button>
        }
      >
        {loading ? <EmptyRow>Carico…</EmptyRow> : emails.length === 0 ? (
          <EmptyRow>Nessuna email collegata. Le email delle persone del cliente si collegano da sole quando arrivano.</EmptyRow>
        ) : (
          <ul className="divide-y">
            {emails.map((m) => (
              <RowLink
                key={m.id}
                to={`/posta?msg=${m.id}`}
                title={<span className="truncate font-medium">{m.subject || '(senza oggetto)'}</span>}
                meta={<><span className="truncate">{m.from_name || m.from_addr || 'Mittente sconosciuto'}</span><span>{formatDateTime(m.received_at)}</span></>}
              >
                {m.snippet && <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{m.snippet}</p>}
              </RowLink>
            ))}
          </ul>
        )}
        {total > emails.length && (
          <div className="border-t px-4 py-2 text-xs text-muted-foreground">Le ultime {emails.length} di {total}: le altre sono nella posta.</div>
        )}
      </SectionCard>

      <SectionCard
        icon={MessageCircle}
        title={`WhatsApp${overview ? ` (${count(conversations.length, LIMITS.conversations)})` : ''}`}
        actions={
          <Button size="sm" variant="ghost" className="h-7" asChild>
            <Link to="/whatsapp"><ExternalLink /> Apri WhatsApp</Link>
          </Button>
        }
      >
        {loading ? <EmptyRow>Carico…</EmptyRow> : conversations.length === 0 ? (
          <EmptyRow>Nessuna conversazione WhatsApp con le persone del cliente.</EmptyRow>
        ) : (
          <ul className="divide-y">
            {conversations.map((c) => {
              const person = c.person_id ? people.get(c.person_id) : undefined;
              const status = c.status ? CONVERSATION_STATUS[c.status] : undefined;
              const unread = Number(c.unread_count) || 0;
              return (
                <RowLink
                  key={c.id}
                  to={`/whatsapp/${c.id}`}
                  title={
                    <>
                      <span className="truncate font-medium">{person || c.contact_name || c.phone}</span>
                      {status && <Badge variant={status.variant}>{status.label}</Badge>}
                    </>
                  }
                  meta={<><span className="tabular-nums">{c.phone}</span><span>{formatDateTime(c.last_message_at)}</span></>}
                  trailing={unread > 0 ? <Badge variant="warning">{unread} da leggere</Badge> : undefined}
                >
                  {c.last_message_preview && <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{c.last_message_preview}</p>}
                </RowLink>
              );
            })}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}

// ─── Destinatari amministrativi (sola lettura) ───────────────────────────────

/**
 * Chi riceve fatture, rinnovi e solleciti: le persone con il ruolo
 * "Amministrazione / fatture". Prima era un campo libero sul cliente; ora
 * si decide dalla tab Persone e qui si legge soltanto.
 */
export function BillingRecipients({
  people,
  billingEmails,
  fallbackEmail,
  onManage,
}: {
  people: CustomerPerson[] | undefined;
  /** customers.billing_emails: usato finché le persone non sono caricate. */
  billingEmails: string[];
  fallbackEmail: string | null;
  onManage: () => void;
}) {
  const billing = people?.filter((p) => p.roles.includes('billing') && p.email);
  const rows = billing
    ? billing.map((p) => ({ key: p.id, name: p.full_name, email: p.email as string }))
    : billingEmails.map((e) => ({ key: e, name: null as string | null, email: e }));

  return (
    <div className="space-y-1.5">
      <p className="text-sm font-medium">Email amministrative (fatture, rinnovi, solleciti)</p>
      {rows.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {rows.map((r) => (
            <li key={r.key} className="inline-flex max-w-full flex-wrap items-center gap-x-1.5 rounded-sm border bg-muted/30 px-2 py-1 text-xs">
              <Mail className="h-3 w-3 shrink-0 text-muted-foreground" />
              {r.name && <span className="font-medium">{r.name}</span>}
              <span className="break-all text-muted-foreground">{r.email}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          {fallbackEmail ? <>Nessuna persona con questo ruolo: vanno all&apos;email del referente ({fallbackEmail}).</> : 'Nessuna persona con questo ruolo e nessuna email del referente.'}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Sono le persone con il ruolo <span className="text-foreground">{ROLE_LABELS.billing}</span>.{' '}
        <button type="button" onClick={onManage} className="underline decoration-border-strong underline-offset-2 hover:text-foreground hover:decoration-primary">
          Si cambiano dalla tab Persone
        </button>
        .
      </p>
    </div>
  );
}
