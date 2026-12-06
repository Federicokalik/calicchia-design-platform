/**
 * Fixture dello sweep delle GET admin (admin-sweep.test.ts): un dato
 * realistico per ogni entità che le route leggono, creato una volta per file.
 *
 * I segreti sono "piantati" con valori riconoscibili (hash bcrypt del portale,
 * hash degli OTP, password cifrata della casella, secret del webhook, MFA
 * dell'admin): lo sweep controlla che nessuna risposta li contenga.
 *
 * Pulizia per prefisso (deterministico, `tst-admin-sweep`): la stessa funzione
 * gira prima dei test (residui di un run interrotto) e dopo l'ultimo. Ogni
 * riga porta il prefisso in una colonna di testo oppure discende per cascata
 * da una riga che lo porta; fatture, pagamenti e proforma hanno FK RESTRICT
 * verso il cliente (migrazione 174) e vanno tolti prima.
 */

import '../helpers/env';
import { randomBytes, randomUUID } from 'node:crypto';
import { jsonb, sql } from '../../src/db';
import { encryptSecret } from '../../src/lib/crypto';
import { encryptSecret as encryptMailSecret } from '../../src/lib/mail/crypto';
import { createProformaDraft } from '../../src/lib/proforma/service';
import { savePrivateFile } from '../../src/lib/private-files';
import { onBeforeDatabaseClose, onDatabaseReady, testPrefix } from '../helpers/db';
import { ensureMailKey } from '../helpers/crm';
import { ensureTestAdmin, TEST_ADMIN } from '../helpers/http';
import { romeIso, useFixtures, type Fixtures } from '../helpers/fixtures';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Id (e pochi altri valori) delle fixture per nome logico: li usa PARAM_BY_RESOURCE di admin-sweep.test.ts. */
export type SweepIds = Record<string, string>;

/** Valori segreti piantati nelle fixture: non devono comparire in nessuna risposta. */
export interface PlantedSecrets {
  values: string[];
}

export interface SweepFixtures {
  prefix: string;
  ids: SweepIds;
  secrets: PlantedSecrets;
}

/** Hash con la forma di un bcrypt (60 caratteri), unico. */
function fakeBcrypt(): string {
  const alphabet = './ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = randomBytes(53);
  let body = '';
  for (const b of bytes) body += alphabet[b % alphabet.length];
  return `$2b$04$${body}`;
}

/** Valore segreto riconoscibile (esadecimale lungo, mai prodotto dal codice). */
function plantedSecret(tag: string): string {
  return `sweep${tag}${randomBytes(16).toString('hex')}`;
}

/**
 * Registra le fixture dello sweep sul ciclo di vita del file: le crea in
 * onDatabaseReady (dopo migrazioni e pulizia dei residui) e le rimuove in
 * onBeforeDatabaseClose. `state` è popolato prima del primo test.
 */
export function useSweepFixtures(): SweepFixtures {
  // Calendario con le fixture del dominio (prefisso proprio, pulizia propria).
  const cal = useFixtures('sweep-cal');
  const prefix = testPrefix('admin-sweep');
  const state: SweepFixtures = { prefix, ids: {}, secrets: { values: [] } };

  onDatabaseReady(async () => {
    await purgeSweepData(prefix);
    await createAll(state, cal);
  });
  onBeforeDatabaseClose(async () => {
    await purgeSweepData(prefix);
    await sql`UPDATE users SET mfa_secret = NULL, mfa_backup_codes = '[]'::jsonb WHERE id = ${TEST_ADMIN.id}`;
  });
  return state;
}

async function insert(table: string, row: Row): Promise<Row> {
  const [created] = await sql`INSERT INTO ${sql(table)} ${sql(row)} RETURNING *`;
  return created as Row;
}

async function createAll(state: SweepFixtures, cal: Fixtures): Promise<void> {
  const { prefix, ids, secrets } = state;
  const p = (tag: string) => `${prefix} ${tag}`;
  const email = (tag: string) => `${prefix}-${tag}@example.test`;
  const plant = (value: string) => {
    secrets.values.push(value);
    return value;
  };

  await ensureTestAdmin();
  ensureMailKey();
  ids.searchTerm = prefix;

  // ─── Admin: MFA piantato (ripristinato a NULL in chiusura) ───
  await sql`
    UPDATE users SET mfa_secret = ${plant(plantedSecret('mfa'))}, mfa_backup_codes = ${jsonb([plant(plantedSecret('backup'))])}
    WHERE id = ${TEST_ADMIN.id}
  `;
  const [admin] = await sql<Array<{ password_hash: string }>>`SELECT password_hash FROM users WHERE id = ${TEST_ADMIN.id}`;
  plant(admin.password_hash);

  // ─── CRM ───
  const lead = await insert('leads', {
    name: p('lead'),
    email: email('lead'),
    company: 'Lead Sweep Srl',
    status: 'new',
    source: 'website',
    estimated_value: 1500,
  });
  ids.lead = lead.id;

  const customerHash = plant(fakeBcrypt());
  const customer = await insert('customers', {
    contact_name: p('cliente'),
    company_name: 'Sweep Srl',
    email: email('cliente'),
    phone: '+39 0775 000000',
    status: 'active',
    billing_address: jsonb({ street: 'Via dei Test 1', city: 'Ceccano', zip: '03023', province: 'FR', country: 'IT' }),
    vat_number: '12345678903',
    portal_access_code_hash: customerHash,
    portal_access_code_prefix: randomUUID().slice(0, 4),
    billing_emails: [email('fatture')],
  });
  ids.customer = customer.id;

  const collaboratorHash = plant(fakeBcrypt());
  const collaborator = await insert('collaborators', {
    name: p('collaboratore'),
    email: email('collab'),
    status: 'active',
    type: 'freelance',
    portal_access_code_hash: collaboratorHash,
    portal_access_code_prefix: randomUUID().slice(0, 4),
  });
  ids.collaborator = collaborator.id;

  // Note del cliente: nella tabella notes dalla fase 5 (collegate al cliente).
  ids.customerNote = (await insert('notes', { title: p('nota cliente'), raw_markdown: p('nota cliente'), source: 'customer_note', tags: ['note'], linked_type: 'customer', linked_id: customer.id })).id;

  const service = await insert('services', { name: p('servizio'), price: 149, category: 'hosting', is_active: true, billing_interval: 'year' });
  ids.service = service.id;

  const subscription = await insert('subscriptions', {
    customer_id: customer.id,
    service_id: service.id,
    name: p('hosting'),
    amount: 149,
    start_date: '2026-01-01',
    status: 'active',
    provider: 'stripe',
  });
  ids.subscription = subscription.id;

  const domain = await insert('domains', {
    customer_id: customer.id,
    domain_name: `${prefix}-dominio`,
    tld: 'it',
    registration_date: '2020-01-01',
    expiration_date: '2030-01-01',
    auto_renew: false,
  });
  ids.domain = domain.id;

  // ─── Progetto cliente con fasi, task, deliverable, commenti ───
  const project = await insert('client_projects', {
    customer_id: customer.id,
    collaborator_id: collaborator.id,
    name: p('progetto'),
    description: 'Sito vetrina',
    project_type: 'website',
    status: 'active',
    visible_to_client: true,
    budget_amount: 3000,
    hourly_rate: 50,
    start_date: '2026-11-01',
    target_end_date: '2027-02-01',
  });
  ids.project = project.id;

  const phase = await insert('project_phases', { project_id: project.id, position: 0, name: p('fase'), status: 'active', due_on: '2027-01-15' });
  ids.phase = phase.id;

  const task = await insert('project_tasks', {
    project_id: project.id,
    phase_id: phase.id,
    title: p('task'),
    status: 'todo',
    priority: 5,
    visible_to_client: true,
    due_date: '2027-01-10',
    assigned_to: TEST_ADMIN.id,
  });
  ids.task = task.id;
  ids.task2 = (await insert('project_tasks', { project_id: project.id, title: p('task 2'), status: 'done', priority: 3 })).id;

  const deliverable = await insert('project_deliverables', {
    project_id: project.id,
    title: p('deliverable'),
    deliverable_type: 'design',
    status: 'client_review',
  });
  ids.deliverable = deliverable.id;
  await insert('deliverable_feedback', { deliverable_id: deliverable.id, feedback_text: p('feedback'), author_type: 'client' });

  ids.comment = (await insert('project_comments', { project_id: project.id, task_id: task.id, user_id: TEST_ADMIN.id, content: p('commento'), sender_name: 'Admin' })).id;
  ids.clientComment = (await insert('project_comments', { project_id: project.id, customer_id: customer.id, content: p('messaggio cliente'), sender_name: 'Cliente', channel: 'client' })).id;
  ids.timelineEvent = (await insert('timeline_events', {
    project_id: project.id,
    customer_id: customer.id,
    type: 'note',
    title: p('evento timeline'),
    actor_type: 'admin',
  })).id;
  ids.timeEntry = (await insert('time_entries', {
    project_id: project.id,
    task_id: task.id,
    user_id: TEST_ADMIN.id,
    start_time: '2026-11-20T09:00:00Z',
    end_time: '2026-11-20T11:00:00Z',
    duration_minutes: 120,
    description: p('lavoro'),
  })).id;
  ids.preview = (await insert('project_previews', { project_id: project.id, title: p('anteprima'), url: 'https://staging.example.test' })).id;
  ids.portalReport = (await insert('portal_reports', { customer_id: customer.id, project_id: project.id, month: 11, year: 2026, title: p('report') })).id;

  // ─── Preventivi ───
  const signatureToken = randomUUID();
  const quoteV2 = await insert('quotes', {
    customer_id: customer.id,
    project_id: project.id,
    title: p('preventivo'),
    items: jsonb([{ description: 'Sito', quantity: 1, unit_price: 1000, total: 1000 }]),
    subtotal: 1000,
    total: 1000,
    status: 'signed',
    signature_token: signatureToken,
    otp_hash: plant(plantedSecret('otphash')),
    otp_code: plant(plantedSecret('otpcode')),
    // Immagine realistica (~40 KB), conta nel budget delle risposte.
    signature_image: `data:image/png;base64,${randomBytes(30_000).toString('base64')}`,
    signature_ip: '203.0.113.7',
    signer_name: 'Mario Rossi',
    signer_email: email('firmatario'),
    signed_at: '2026-11-25T10:00:00Z',
  });
  ids.quoteV2 = quoteV2.id;

  // Bozza con il piano dei pagamenti (sweep di /payment-plan e di /api/quotes v1, ora 410).
  const draftQuote = await insert('quotes', {
    customer_id: customer.id,
    title: p('preventivo bozza'),
    status: 'draft',
    items: jsonb([{ description: 'Logo', quantity: 1, unit_price: 500, total: 500 }]),
    subtotal: 500,
    total: 500,
  });
  ids.quote = draftQuote.id;
  const option = await insert('quote_payment_options', { quote_id: draftQuote.id, position: 0, label: '30/70' });
  await insert('quote_installments', { option_id: option.id, position: 0, label: 'Alla firma', percent: 30, due_rule: 'on_sign' });
  await insert('quote_installments', { option_id: option.id, position: 1, label: 'Alla consegna', percent: 70, due_rule: 'milestone', milestone: 'Consegna' });

  ids.paymentSchedule = (await insert('payment_schedules', {
    quote_id: quoteV2.id,
    project_id: project.id,
    schedule_type: 'deposit',
    title: p('acconto'),
    amount: 300,
    due_date: '2027-01-05',
  })).id;

  // ─── Fatturazione ───
  const proforma = await createProformaDraft({
    customer_id: customer.id,
    lines: [{ description: `${prefix} assistenza`, quantity: 1, unit_price_cents: 5000 }],
  });
  ids.proforma = proforma.id;

  const invoice = await insert('invoices', {
    customer_id: customer.id,
    project_id: project.id,
    subscription_id: subscription.id,
    invoice_number: `${prefix}-1`,
    subtotal: 100,
    total: 100,
    status: 'open',
    issue_date: '2026-11-30',
    due_date: '2026-12-30',
    line_items: jsonb([{ description: 'Hosting', quantity: 1, unit_price: 100 }]),
    notes: p('fattura'),
  });
  ids.invoice = invoice.id;

  // Persona del cliente (fase 5): il referente principale creato dal trigger.
  const [person] = await sql`SELECT person_id FROM customer_people WHERE customer_id = ${customer.id} AND is_primary`;
  ids.person = String(person.person_id);

  // Fattura elettronica (fase 4): una dello storico importato, con il suo XML.
  const xmlName = `sweep-${prefix.replace(/[^A-Za-z0-9_-]/g, '_')}.xml`;
  await savePrivateFile('einvoices', xmlName, Buffer.from('<?xml version="1.0"?><p:FatturaElettronica xmlns:p="x"/>'));
  ids.einvoice = (await insert('e_invoices', {
    document_type: 'TD01', status: 'imported', year: 2000, seq: 100_000 + Math.floor(Math.random() * 800_000),
    number: `${prefix}-FE`, issue_date: '2000-06-01', customer_id: customer.id,
    customer_snapshot: jsonb({ name: p('cliente fattura') }), supplier_snapshot: jsonb({}),
    line_items: jsonb([{ description: p('servizio'), quantity: 1, unit_price_cents: 5000, amount_cents: 5000, kind: 'service' }]),
    subtotal_cents: 5000, stamp_duty_cents: 0, total_cents: 5000, provider: 'desksite', imported_from: 'desksite',
    xml_filename: xmlName, xml_path: `einvoices/${xmlName}`, causale: p('fattura elettronica'),
  })).id;

  // Peperoni (192): un accordo gratuito del cliente.
  ids.specialAgreement = (await insert('special_agreements', {
    title: p('accordo'), kind: 'free', customer_id: customer.id, value_cents: 10_000, counterpart: p('in cambio'),
  })).id;

  // Registro dei soldi (fase 3): un incasso, un credito e il loro abbinamento.
  ids.payment = (await insert('payments', {
    customer_id: customer.id, project_id: project.id, amount_cents: 5000, received_on: '2026-11-20',
    method: 'bank_transfer', source: 'manual', description: p('incasso'),
  })).id;
  ids.receivable = (await insert('receivables', {
    customer_id: customer.id, project_id: project.id, description: p('credito'), amount_cents: 20000, due_on: '2026-12-31',
    kind: 'one_off', source: 'manual',
  })).id;
  await insert('payment_allocations', { payment_id: ids.payment, receivable_id: ids.receivable, amount_cents: 5000 });
  await insert('tax_payments', { kind: 'inps', installment: 'saldo', reference_year: 2025, paid_on: '2026-06-30', amount_cents: 10000, description: p('f24') });
  ids.paymentTracker = (await insert('payment_tracker', { customer_id: customer.id, project_id: project.id, description: p('rata'), amount: 200, status: 'pending' })).id;

  ids.expense = (await insert('expenses', {
    occurred_on: '2026-11-15',
    vendor: 'Fornitore Sweep',
    amount: 49.9,
    category: 'software',
    description: p('spesa'),
    customer_id: customer.id,
    project_id: project.id,
  })).id;

  // ─── Firme ───
  ids.signable = (await insert('signable_documents', {
    type: 'nda',
    title: p('nda'),
    content_md: '# NDA\n\nTesto di prova.',
    customer_id: customer.id,
    signer_name: 'Mario Rossi',
    signer_email: email('nda'),
    signature_method: 'email_otp',
    status: 'sent',
    otp_hash: plant(plantedSecret('signotp')),
    otp_code: plant(plantedSecret('signcode')),
  })).id;

  // ─── Portale: caricamento del cliente (solo la riga, niente S4) ───
  ids.clientUpload = (await insert('client_uploads', {
    customer_id: customer.id,
    project_id: project.id,
    storage_provider: 's4',
    bucket: 'client-uploads',
    key: `customers/${customer.id}/${randomUUID()}.pdf`,
    original_name: `${prefix}-brief.pdf`,
    content_type: 'application/pdf',
    size: 2048,
    status: 'completed',
  })).id;

  // ─── Contenuti ───
  const blogPost = await insert('blog_posts', {
    slug: `${prefix}-articolo`,
    title: p('articolo'),
    content: 'Testo dell\'articolo di prova. '.repeat(40),
    excerpt: 'Estratto',
    is_published: true,
    status: 'published',
    published_at: '2026-11-01T08:00:00Z',
    tags: ['sweep'],
  });
  ids.blogPost = blogPost.id;
  ids.blogLog = (await insert('blog_generation_logs', {
    blog_post_id: blogPost.id,
    status: 'completed',
    topic_used: p('argomento'),
    generated_title: 'Titolo generato',
  })).id;

  ids.portfolio = (await insert('case_studies', {
    slug: `${prefix}-lavoro`,
    title: p('lavoro'),
    description: 'Caso studio',
    content: 'Contenuto del caso studio.',
    is_published: true,
    technologies: ['astro'],
  })).id;

  ids.note = (await insert('notes', {
    title: p('nota'),
    raw_markdown: 'Appunto di prova',
    content: jsonb({ type: 'doc', content: [] }),
    source: 'manual',
    tags: ['sweep'],
    linked_type: 'customer',
    linked_id: customer.id,
  })).id;
  ids.board = (await insert('boards', { title: p('lavagna'), type: 'whiteboard', data: jsonb({ elements: [] }) })).id;

  ids.media = (await insert('media', {
    filename: `${prefix}-img.png`,
    original_name: `${prefix}-img.png`,
    mime_type: 'image/png',
    size: 1234,
    url: '/media/sweep.png',
  })).id;

  // ─── Marketing ───
  // Iscritto alla newsletter: un contatto dell'Audience con la prova del
  // double opt-in, nella lista di sistema Newsletter (migrazione 186).
  const newsletterSubscriber = await insert('mkt_contacts', {
    email: email('news'),
    first_name: p('iscritto'),
    email_consent: 'confirmed',
    consent_source: 'newsletter',
    optin_confirmed_at: new Date(),
    optin_confirmed_ip: '203.0.113.10',
    optin_user_agent: 'sweep',
  });
  ids.newsletterSubscriber = newsletterSubscriber.id;
  const [newsletterList] = await sql<Array<{ id: string }>>`SELECT id FROM mkt_lists WHERE system_key = 'newsletter'`;
  await insert('mkt_list_members', { list_id: newsletterList.id, contact_id: newsletterSubscriber.id });

  const mktList = await insert('mkt_lists', { name: p('lista') });
  ids.mktList = mktList.id;
  const mktContact = await insert('mkt_contacts', {
    email: email('mkt'),
    first_name: 'Sweep',
    email_consent: 'confirmed',
    wa_consent: 'none',
    audience_type: 'warm',
    status: 'active',
    customer_id: customer.id,
  });
  ids.mktContact = mktContact.id;
  await insert('mkt_list_members', { list_id: mktList.id, contact_id: mktContact.id });
  ids.mktSender = (await insert('mkt_sender_identities', { from_name: p('mittente'), from_email: email('mittente') })).id;
  ids.mktSegment = (await insert('mkt_segments', { name: p('segmento'), definition: jsonb({ all: [] }) })).id;
  ids.mktCampaign = (await insert('mkt_campaigns', {
    name: p('campagna'),
    channel: 'email',
    subject: 'Novità',
    content_mode: 'html',
    content_html: '<p>Ciao</p>',
    status: 'draft',
    audience_kind: 'list',
    list_id: mktList.id,
  })).id;
  ids.mktForm = (await insert('mkt_forms', { name: p('form'), slug: `${prefix}-form`, target_list_id: mktList.id })).id;
  ids.mktAutomation = (await insert('mkt_automations', { name: p('automazione'), trigger_type: 'list_joined' })).id;

  const campaign = await insert('marketing_campaigns', {
    customer_id: customer.id,
    project_id: project.id,
    campaign_name: p('campagna social'),
    campaign_type: 'social_media',
    channel: 'instagram',
    status: 'active',
  });
  ids.marketingCampaign = campaign.id;
  const asset = await insert('campaign_assets', { campaign_id: campaign.id, asset_type: 'image', asset_name: p('asset') });
  ids.campaignAsset = asset.id;
  await insert('campaign_asset_feedback', { asset_id: asset.id, feedback_text: p('feedback asset') });
  await insert('campaign_reports', { campaign_id: campaign.id, report_date: '2026-11-30', report_period: 'monthly', summary: p('report') });

  const website = await insert('website_projects', { project_id: project.id, website_type: 'brochure', status: 'development', notes: p('sito'), domain: `${prefix}.example.test` });
  ids.website = website.id;
  await insert('website_pages', { website_project_id: website.id, page_name: p('home'), page_slug: 'home' });

  // ─── Automazioni ───
  const workflow = await insert('workflows', {
    name: p('workflow'),
    status: 'active',
    trigger_type: 'webhook',
    trigger_config: jsonb({ webhook_id: randomUUID(), webhook_secret: plant(encryptSecret(plantedSecret('webhook'))) }),
    nodes: jsonb([]),
    edges: jsonb([]),
  });
  ids.workflow = workflow.id;
  const execution = await insert('workflow_executions', { workflow_id: workflow.id, status: 'completed', trigger_data: jsonb({ webhook: true }) });
  ids.workflowExecution = execution.id;
  await insert('workflow_step_logs', { execution_id: execution.id, node_id: 'n1', node_type: 'trigger', status: 'completed' });

  // ─── Posta (righe locali, niente IMAP) ───
  const mailBlob = encryptMailSecret(plantedSecret('mailpass'));
  const account = await insert('email_accounts', {
    user_id: TEST_ADMIN.id,
    email: email('casella'),
    display_name: p('casella'),
    imap_host: '127.0.0.1',
    imap_port: 1143,
    imap_secure: false,
    smtp_host: '127.0.0.1',
    smtp_port: 1025,
    smtp_secure: false,
    username: email('casella'),
    password_enc: mailBlob.cipher,
    password_iv: mailBlob.iv,
    password_tag: mailBlob.tag,
  });
  ids.mailAccount = account.id;
  const message = await insert('email_messages', {
    account_id: account.id,
    folder: 'INBOX',
    uid: 1,
    uidvalidity: 1,
    from_addr: email('mittente-mail'),
    from_name: 'Mittente',
    subject: p('oggetto'),
    snippet: 'Anteprima',
    body_text: 'Corpo del messaggio',
    has_attachments: true,
    received_at: '2026-11-28T10:00:00Z',
  });
  ids.mailMessage = message.id;
  ids.mailAttachment = (await insert('email_attachments', { message_id: message.id, filename: 'allegato.pdf', content_type: 'application/pdf', size_bytes: 1024 })).id;
  await insert('email_links', { message_id: message.id, entity_type: 'cliente', entity_id: customer.id });
  ids.mailDraft = (await insert('email_drafts', { user_id: TEST_ADMIN.id, account_id: account.id, subject: p('bozza'), body: 'Testo', to_addrs: jsonb([email('dest')]) })).id;
  ids.mailRule = (await insert('email_rules', { user_id: TEST_ADMIN.id, name: p('regola'), set_category: 'marketing', match_from: 'news@' })).id;

  // ─── WhatsApp (righe locali, niente GOWA) ───
  const conversation = await insert('whatsapp_conversations', {
    chat_id: `${randomUUID()}@s.whatsapp.net`,
    phone: '+390775000000',
    contact_name: p('chat'),
    customer_id: customer.id,
  });
  ids.waConversation = conversation.id;
  await insert('whatsapp_messages', { conversation_id: conversation.id, direction: 'inbound', type: 'text', body: 'Buongiorno', category: 'inbound' });
  await insert('whatsapp_scheduled_messages', { conversation_id: conversation.id, body: p('programmato'), send_at: '2027-01-10T09:00:00Z' });

  // ─── Brain ───
  ids.brainConversation = (await insert('brain_conversations', {
    channel: 'admin',
    summary: p('conversazione'),
    messages: jsonb([{ role: 'user', content: 'ciao' }]),
  })).id;
  ids.brainFact = (await insert('brain_facts', { entity_type: 'customer', entity_id: customer.id, fact: p('fatto') })).id;
  ids.brainPreference = (await insert('brain_preferences', { category: 'tone', rule: p('regola') })).id;

  // ─── Varie admin ───
  const gdpr = await insert('gdpr_requests', { email: email('gdpr'), name: p('gdpr'), request_type: 'access' });
  ids.gdprRequest = gdpr.id;
  ids.gdprEmail = gdpr.email;
  ids.cookieConsent = (await insert('cookie_consents', { preferences: jsonb({ analytics: true }), consent_version: `${prefix}-v1` })).id;
  ids.contact = (await insert('contacts', { name: p('contatto'), email: email('contatto'), message: 'Vorrei un preventivo' })).id;
  ids.notification = (await insert('notifications', { user_id: TEST_ADMIN.id, type: 'info', title: p('notifica') })).id;
  ids.analyticsGoal = (await insert('analytics_goals', {
    name: p('obiettivo'),
    type: 'funnel',
    conditions: jsonb({ steps: [{ type: 'pageview', path: '/' }, { type: 'pageview', path: '/contatti' }] }),
  })).id;
  ids.apiKey = (await insert('api_keys', {
    name: p('chiave'),
    key_hash: plant(plantedSecret('apikey')),
    key_prefix: 'sk_sweep',
    user_id: TEST_ADMIN.id,
  })).id;
  await insert('palette_searches', { query_norm: `${prefix} ristorante`, locale: 'it', hits: 1 });

  // ─── Calendario (fixture del dominio) ───
  const calendar = await cal.calendar({ key: 'lavoro' });
  ids.calendar = calendar.id;
  ids.calendarSlug = calendar.slug;
  const event = await cal.event({
    calendar,
    summary: 'Riunione sweep',
    start_time: romeIso('2027-01-11', '10:00'),
    end_time: romeIso('2027-01-11', '11:00'),
  });
  ids.calendarEvent = event.id;
  const eventType = await cal.eventType({});
  ids.eventType = eventType.id;
  ids.eventTypeSlug = eventType.slug;
  const booking = await cal.booking({ eventType, start: romeIso('2027-01-13', '10:00') });
  ids.booking = booking.booking.uid;
  await cal.subscription({
    calendar,
    name: 'feed sweep',
    events: [{
      remote_uid: `${prefix}-remoto@example.test`,
      summary: 'Evento esterno',
      description: null,
      location: null,
      url: null,
      start_time: '2027-01-14T10:00:00.000Z',
      end_time: '2027-01-14T11:00:00.000Z',
      all_day: false,
      rrule: null,
      exdates: [],
      recurrence_id: null,
      status: 'confirmed',
    }],
  });
  // Run concluso dello strumento di migrazione (inventario: nessun effetto sul wizard).
  ids.migrationRun = (await insert('cal_migration_runs', {
    kind: 'inventory',
    status: 'succeeded',
    trigger: 'admin',
    requested_by: prefix,
    params: jsonb({}),
    progress: jsonb({}),
    summary: jsonb({}),
    started_at: '2026-11-30T10:00:00Z',
    finished_at: '2026-11-30T10:01:00Z',
  })).id;
  // Token MCP e app-password CalDAV: gli hash salvati non devono uscire dagli elenchi.
  const mcp = await cal.mcpToken({ scope: 'read' });
  ids.mcpToken = mcp.id;
  const app = await cal.appPassword({ device: 'sweep' });
  ids.appPassword = app.row.id;
  const [mcpRow] = await sql<Array<{ token_hash: string }>>`SELECT token_hash FROM mcp_tokens WHERE id = ${mcp.id}`;
  const [appRow] = await sql<Array<{ token_hash: string }>>`SELECT token_hash FROM caldav_app_passwords WHERE id = ${app.row.id}`;
  plant(mcpRow.token_hash);
  plant(appRow.token_hash);
}

/**
 * Tabelle e colonne riconoscibili dal prefisso, in ordine di foreign key
 * (prima i figli con RESTRICT/NO ACTION, poi i padri con le loro cascate).
 */
async function purgeSweepData(prefix: string): Promise<void> {
  const like = `${prefix}%`;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tipo tx di postgres-js (stesso pattern di helpers/db.ts)
  await sql.begin(async (tx: any) => {
    const removed: string[] = [];
    const del = (rows: Array<{ id: string }>) => {
      for (const r of rows) removed.push(String(r.id));
    };

    const customers: Array<{ id: string }> = await tx`SELECT id FROM customers WHERE contact_name LIKE ${like}`;
    const customerIds = customers.map((c) => c.id);
    const projects: Array<{ id: string }> = await tx`SELECT id FROM client_projects WHERE customer_id = ANY(${customerIds}::uuid[])`;
    const projectIds = projects.map((r) => r.id);

    // Figli con FK RESTRICT / NO ACTION verso clienti, progetti, preventivi e fatture.
    del(await tx`DELETE FROM payment_schedules WHERE title LIKE ${like} OR project_id = ANY(${projectIds}::uuid[]) RETURNING id`);
    // Fatture elettroniche (180): le emesse non si cancellano (trigger), qui sì.
    await tx`ALTER TABLE e_invoices DISABLE TRIGGER e_invoices_immutable`;
    del(await tx`DELETE FROM special_agreements WHERE customer_id = ANY(${customerIds}::uuid[]) RETURNING id`);
    await tx`UPDATE proformas SET converted_einvoice_id = NULL WHERE customer_id = ANY(${customerIds}::uuid[])`;
    del(await tx`DELETE FROM e_invoices WHERE customer_id = ANY(${customerIds}::uuid[]) AND document_type = 'TD04' RETURNING id`);
    del(await tx`DELETE FROM e_invoices WHERE customer_id = ANY(${customerIds}::uuid[]) RETURNING id`);
    await tx`ALTER TABLE e_invoices ENABLE TRIGGER e_invoices_immutable`;
    del(await tx`DELETE FROM payments WHERE customer_id = ANY(${customerIds}::uuid[]) RETURNING id`);
    // Crediti (anche quelli nati dal trigger di rate e proforma): RESTRICT verso il cliente.
    del(await tx`DELETE FROM payment_allocations WHERE receivable_id IN (SELECT id FROM receivables WHERE customer_id = ANY(${customerIds}::uuid[]) OR project_id = ANY(${projectIds}::uuid[])) RETURNING id`);
    del(await tx`DELETE FROM receivables WHERE customer_id = ANY(${customerIds}::uuid[]) OR project_id = ANY(${projectIds}::uuid[]) RETURNING id`);
    del(await tx`DELETE FROM tax_payments WHERE description LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM payment_tracker WHERE customer_id = ANY(${customerIds}::uuid[]) RETURNING id`);
    del(await tx`DELETE FROM project_comments WHERE customer_id = ANY(${customerIds}::uuid[]) RETURNING id`);
    del(await tx`DELETE FROM proformas WHERE customer_id = ANY(${customerIds}::uuid[]) RETURNING id`);
    del(await tx`DELETE FROM signature_audit_log WHERE quote_id IN (SELECT id FROM quotes WHERE customer_id = ANY(${customerIds}::uuid[])) RETURNING id`);
    del(await tx`DELETE FROM quotes WHERE customer_id = ANY(${customerIds}::uuid[]) OR title LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM expenses WHERE description LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM time_entries WHERE project_id = ANY(${projectIds}::uuid[]) RETURNING id`);
    del(await tx`DELETE FROM invoices WHERE customer_id = ANY(${customerIds}::uuid[]) RETURNING id`);
    del(await tx`DELETE FROM signable_documents WHERE title LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM marketing_campaigns WHERE campaign_name LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM website_projects WHERE notes LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM whatsapp_conversations WHERE contact_name LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM mkt_contacts WHERE email LIKE ${like} RETURNING id`);
    // Clienti (cascata su progetti, task, domini, abbonamenti, note, caricamenti, report...).
    del(await tx`DELETE FROM customers WHERE id = ANY(${customerIds}::uuid[]) RETURNING id`);
    del(await tx`DELETE FROM services WHERE name LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM leads WHERE name LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM collaborators WHERE name LIKE ${like} RETURNING id`);

    // Entità senza legami con i clienti.
    del(await tx`DELETE FROM blog_generation_logs WHERE topic_used LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM blog_posts WHERE slug LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM case_studies WHERE slug LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM notes WHERE title LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM boards WHERE title LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM media WHERE original_name LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM mkt_campaigns WHERE name LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM mkt_forms WHERE name LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM mkt_lists WHERE name LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM mkt_segments WHERE name LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM mkt_sender_identities WHERE from_name LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM mkt_automations WHERE name LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM workflows WHERE name LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM email_rules WHERE name LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM email_accounts WHERE email LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM brain_conversations WHERE summary LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM brain_facts WHERE fact LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM brain_preferences WHERE rule LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM gdpr_requests WHERE email LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM cookie_consents WHERE consent_version LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM contacts WHERE email LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM notifications WHERE title LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM analytics_goals WHERE name LIKE ${like} RETURNING id`);
    del(await tx`DELETE FROM api_keys WHERE name LIKE ${like} RETURNING id`);
    await tx`DELETE FROM palette_searches WHERE query_norm LIKE ${like}`;
    del(await tx`DELETE FROM cal_migration_runs WHERE requested_by LIKE ${like} RETURNING id`);

    // Righe di audit scritte dai trigger: per id sulle righe tolte e, per quelle
    // tolte in cascata (progetti, domini, abbonamenti, messaggi programmati),
    // dal prefisso nella riga salvata.
    if (removed.length) await tx`DELETE FROM audit_logs WHERE record_id = ANY(${removed}::text[])`;
    await tx`
      DELETE FROM audit_logs
      WHERE strpos(coalesce(new_data::text, ''), ${prefix}) > 0 OR strpos(coalesce(old_data::text, ''), ${prefix}) > 0
    `;
  });
}
