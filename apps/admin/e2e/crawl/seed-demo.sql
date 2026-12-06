-- Dati dimostrativi per l'esplorazione automatica dell'admin (e2e/crawl).
-- Tutti fittizi (domini .test / example.test). Riproducono le situazioni
-- emerse dall'audit di dicembre 2026: upload senza progetto, progetto con
-- tutti i task chiusi ma non completato, lead "won" senza cliente, cliente
-- che ritorna con la stessa email, task scaduti, proforma emessa, fattura
-- bozza da progetto annullato.
-- Progetti (fase 7, migrazione 184): stati draft/active/review/completed/
-- on_hold/cancelled; un progetto con le fasi, uno "di prima" con passi e
-- prefissi "M1:" da organizzare (banner della proposta), uno in corso con
-- tutti i task chiusi (proposta di passaggio in revisione), uno nel cestino;
-- messaggi sul canale del cliente e una nota interna.
-- Idempotente: cancella e reinserisce le righe con gli id fissi qui sotto.

BEGIN;

-- ─── Pulizia (ordine inverso delle FK) ─────────────────────────────
-- I crediti li creano i trigger di rate e proforma (registro dei soldi): senza
-- toglierli il secondo giro falliva sulla FK verso i clienti.
DELETE FROM payment_allocations WHERE receivable_id IN (
  SELECT id FROM receivables WHERE customer_id::text LIKE '10000000-%' OR project_id::text LIKE '20000000-%'
);
DELETE FROM receivables       WHERE customer_id::text LIKE '10000000-%' OR project_id::text LIKE '20000000-%';
DELETE FROM timeline_events   WHERE project_id::text LIKE '20000000-%';
DELETE FROM project_comments  WHERE project_id::text LIKE '20000000-%';
DELETE FROM client_uploads    WHERE customer_id::text LIKE '10000000-%';
DELETE FROM project_deliverables WHERE project_id::text LIKE '20000000-%';
DELETE FROM project_tasks     WHERE project_id::text LIKE '20000000-%';
DELETE FROM project_phases    WHERE project_id::text LIKE '20000000-%';
DELETE FROM project_phase_import WHERE project_id::text LIKE '20000000-%';
DELETE FROM payment_schedules WHERE project_id::text LIKE '20000000-%';
DELETE FROM payment_tracker   WHERE id::text LIKE '60000000-%';
DELETE FROM proformas         WHERE id::text LIKE '70000000-%';
DELETE FROM invoices          WHERE id::text LIKE '80000000-%';
DELETE FROM quotes         WHERE id::text LIKE '30000000-%';
DELETE FROM subscriptions     WHERE id::text LIKE '90000000-%';
DELETE FROM domains           WHERE customer_id::text LIKE '10000000-%';
DELETE FROM client_projects   WHERE id::text LIKE '20000000-%';
DELETE FROM leads             WHERE id::text LIKE '40000000-%';
DELETE FROM contacts          WHERE id::text LIKE '50000000-%';
DELETE FROM notes             WHERE id::text LIKE 'a0000000-%';
DELETE FROM expenses          WHERE id::text LIKE 'b0000000-%';
DELETE FROM services          WHERE id::text LIKE 'c0000000-%';
DELETE FROM blog_posts        WHERE id::text LIKE 'd0000000-%';
DELETE FROM case_studies      WHERE id::text LIKE 'e0000000-%';
DELETE FROM mkt_contacts      WHERE email LIKE '%@example.test' AND consent_source = 'newsletter';
DELETE FROM gdpr_requests     WHERE email LIKE '%@example.test';
DELETE FROM customers         WHERE id::text LIKE '10000000-%';

-- ─── Clienti ───────────────────────────────────────────────────────
INSERT INTO customers (id, company_name, contact_name, email, phone, billing_address, billing_emails, notes, tags, status) VALUES
 ('10000000-0000-4000-8000-000000000001', 'Studio Rossi Architetti', 'Marco Rossi', 'marco@studiorossi.test', '+39 333 0000001',
  '{"street":"Via Roma 1","city":"Frosinone","province":"FR","postal_code":"03100","country":"IT"}', '{amministrazione@studiorossi.test}',
  'Azienda con amministrazione separata.', '["architetti"]', 'active'),
 ('10000000-0000-4000-8000-000000000002', 'Dott.ssa Laura Bianchi', 'Laura Bianchi', 'laura.bianchi@example.test', '+39 333 0000002',
  '{}', '{}', 'Psicoterapeuta, portale attivo.', '["psicoterapeuta"]', 'active'),
 ('10000000-0000-4000-8000-000000000003', 'Officina Verdi Srl', 'Paolo Verdi', 'info@officinaverdi.test', NULL,
  '{"street":"Via delle Industrie 6","city":"Sora","province":"FR","postal_code":"03039","country":"IT"}', '{}',
  'Solo gestione dominio e hosting.', '[]', 'active'),
 ('10000000-0000-4000-8000-000000000004', NULL, 'Giuseppe Esposito', NULL, '+39 333 0000004',
  '{}', '{}', 'Panificio, solo telefono.', '[]', 'active'),
 ('10000000-0000-4000-8000-000000000005', 'Hotel Belvedere', 'Anna Belvedere', 'booking@belvedere.test', '+39 333 0000005',
  '{}', '{}', NULL, '["hotel"]', 'active');

-- ─── Lead ──────────────────────────────────────────────────────────
INSERT INTO leads (id, name, email, phone, company, source, status, estimated_value, notes, created_at) VALUES
 ('40000000-0000-4000-8000-000000000001', 'Chiara Neri', 'chiara.neri@example.test', '+39 333 0000011', 'Neri Yoga', 'website', 'new', 1200, 'Richiesta dal form contatti.', now() - interval '1 day'),
 ('40000000-0000-4000-8000-000000000002', 'Fabio Galli', 'fabio.galli@example.test', NULL, 'Galli Impianti', 'referral', 'contacted', 2500, NULL, now() - interval '6 days'),
 ('40000000-0000-4000-8000-000000000003', 'Anna Belvedere', 'booking@belvedere.test', NULL, 'Hotel Belvedere', 'website', 'proposal', 4800, 'Preventivo inviato.', now() - interval '12 days'),
 ('40000000-0000-4000-8000-000000000004', 'Paolo Verdi', 'info@officinaverdi.test', NULL, 'Officina Verdi Srl', 'website', 'won', 2500, 'Vinto ma senza converted_customer_id (caso reale).', now() - interval '90 days'),
 ('40000000-0000-4000-8000-000000000005', 'Sara Fontana', 'sara.fontana@example.test', NULL, NULL, 'instagram', 'lost', 800, NULL, now() - interval '40 days'),
 ('40000000-0000-4000-8000-000000000006', 'Laura Bianchi', 'laura.bianchi@example.test', NULL, NULL, 'website', 'new', 500, 'Cliente esistente che riscrive dal form: conversione = conflitto email.', now() - interval '2 hours');

INSERT INTO contacts (id, name, email, subject, message, company, created_at) VALUES
 ('50000000-0000-4000-8000-000000000001', 'Chiara Neri', 'chiara.neri@example.test', 'Sito per centro yoga', 'Vorrei un sito con prenotazioni.', 'Neri Yoga', now() - interval '1 day'),
 ('50000000-0000-4000-8000-000000000002', 'Laura Bianchi', 'laura.bianchi@example.test', 'Nuova pagina', 'Vorrei aggiungere una pagina servizi.', NULL, now() - interval '2 hours');

-- ─── Progetti ──────────────────────────────────────────────────────
INSERT INTO client_projects (id, customer_id, name, description, project_type, status, status_changed_at, priority, start_date, target_end_date, budget_amount, visible_to_client, client_notes, internal_notes, tags, deleted_at) VALUES
 ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', 'Sito web e SEO locale', 'Sito vetrina con blog e scheda Google.', 'website', 'active', now() - interval '10 days', 5,
  CURRENT_DATE - 10, CURRENT_DATE + 28, 1439, true, 'Benvenuta nella sua area riservata.', 'Rate 25/25/50.', '{astro,seo-locale}', NULL),
 ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 'Restyling sito studio', NULL, 'website', 'active', now() - interval '60 days', 5,
  CURRENT_DATE - 60, CURRENT_DATE - 5, 750, true, NULL, NULL, '{}', NULL),
 ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003', 'E-commerce ricambi', NULL, 'ecommerce', 'active', now() - interval '150 days', 5,
  CURRENT_DATE - 150, CURRENT_DATE - 30, 2500, true, NULL, 'Tutti i task chiusi ma ancora in corso (caso reale): il sistema propone la revisione.', '{}', NULL),
 ('20000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000001', 'Brochure istituzionale', NULL, 'other', 'on_hold', NULL, 5,
  NULL, NULL, 400, true, NULL, NULL, '{}', NULL),
 ('20000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000005', 'Sito hotel', NULL, 'website', 'cancelled', NULL, 5,
  NULL, NULL, NULL, true, NULL, NULL, '{}', NULL),
 ('20000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000004', 'Logo panificio', NULL, 'other', 'draft', NULL, 5,
  NULL, NULL, 300, true, NULL, NULL, '{}', NULL),
 ('20000000-0000-4000-8000-000000000007', '10000000-0000-4000-8000-000000000003', 'Volantino fiera (doppione)', NULL, 'other', 'draft', NULL, 5,
  NULL, NULL, NULL, false, NULL, 'Creato due volte per errore.', '{}', now() - interval '3 days');

-- Progetto di prima: passi e prefissi "M1:" restano da organizzare in fasi.
INSERT INTO project_phase_import (project_id, pipeline_steps, current_step) VALUES
 ('20000000-0000-4000-8000-000000000001', '["Raccolta materiali","Struttura e testi","Design","Sviluppo","SEO locale","Pubblicazione"]', 1);

-- Progetto organizzato in fasi (una conclusa, una in corso in ritardo, una da iniziare).
INSERT INTO project_phases (id, project_id, position, name, status, starts_on, due_on, completed_at, visible_to_client) VALUES
 ('21000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', 0, 'Analisi', 'completed', CURRENT_DATE - 60, CURRENT_DATE - 45, now() - interval '45 days', true),
 ('21000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 1, 'Design', 'active', CURRENT_DATE - 45, CURRENT_DATE - 5, NULL, true),
 ('21000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000002', 2, 'Sviluppo e collaudo', 'pending', NULL, CURRENT_DATE + 20, NULL, false);

INSERT INTO project_tasks (project_id, phase_id, title, status, priority, due_date, sort_order, visible_to_client) VALUES
 ('20000000-0000-4000-8000-000000000001', NULL, 'M1: Registrazione dominio', 'done', 5, CURRENT_DATE - 8, 1, true),
 ('20000000-0000-4000-8000-000000000001', NULL, 'M1: Raccolta testi e foto', 'in_progress', 5, CURRENT_DATE, 2, true),
 ('20000000-0000-4000-8000-000000000001', NULL, 'M2: Struttura del sito', 'todo', 5, CURRENT_DATE, 3, true),
 ('20000000-0000-4000-8000-000000000001', NULL, 'M3: Bozza homepage', 'todo', 5, CURRENT_DATE + 7, 4, true),
 ('20000000-0000-4000-8000-000000000001', NULL, 'M4: Scheda Google Business', 'todo', 5, CURRENT_DATE + 20, 5, false),
 ('20000000-0000-4000-8000-000000000001', NULL, 'Verifica accessi hosting', 'todo', 5, NULL, 6, false),
 ('20000000-0000-4000-8000-000000000002', '21000000-0000-4000-8000-000000000001', 'Analisi sito attuale', 'done', 5, CURRENT_DATE - 50, 1, true),
 ('20000000-0000-4000-8000-000000000002', '21000000-0000-4000-8000-000000000003', 'Mappa redirect', 'todo', 5, CURRENT_DATE - 20, 2, false),
 ('20000000-0000-4000-8000-000000000002', '21000000-0000-4000-8000-000000000002', 'Revisioni design', 'todo', 5, CURRENT_DATE - 12, 3, true),
 ('20000000-0000-4000-8000-000000000002', '21000000-0000-4000-8000-000000000003', 'Collaudo', 'blocked', 5, CURRENT_DATE - 3, 4, false),
 ('20000000-0000-4000-8000-000000000002', NULL, 'Chiedere i testi della pagina contatti', 'todo', 5, NULL, 5, false),
 ('20000000-0000-4000-8000-000000000003', NULL, 'Catalogo prodotti', 'done', 5, CURRENT_DATE - 100, 1, true),
 ('20000000-0000-4000-8000-000000000003', NULL, 'Pagamenti', 'done', 5, CURRENT_DATE - 60, 2, true),
 ('20000000-0000-4000-8000-000000000003', NULL, 'Go-live', 'done', 5, CURRENT_DATE - 30, 3, true);

INSERT INTO project_deliverables (project_id, title, description, deliverable_type, status, due_date) VALUES
 ('20000000-0000-4000-8000-000000000002', 'Mockup homepage', 'Prima proposta grafica.', 'design', 'client_review', CURRENT_DATE - 2),
 ('20000000-0000-4000-8000-000000000001', 'Logotipo', NULL, 'logo', 'pending', CURRENT_DATE + 10);

INSERT INTO client_uploads (customer_id, project_id, bucket, key, original_name, content_type, size, status, uploaded_at) VALUES
 ('10000000-0000-4000-8000-000000000002', NULL, 'client-uploads', 'clients/10000000-0000-4000-8000-000000000002/demo-bozza.docx', 'BOZZA CONTENUTI.docx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 34043, 'completed', now() - interval '1 day'),
 ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', 'client-uploads', 'clients/10000000-0000-4000-8000-000000000001/demo-foto.jpg', 'studio1.jpg',
  'image/jpeg', 783683, 'completed', now() - interval '20 days'),
 ('10000000-0000-4000-8000-000000000002', NULL, 'client-uploads', 'clients/10000000-0000-4000-8000-000000000002/demo-video.mp4', 'video-studio.mp4',
  'video/mp4', 84000000, 'uploading', now() - interval '3 hours');

-- Canale 'client': la conversazione del portale (il cliente con customer_id,
-- l'admin con sender_name). Canale 'internal': le note interne.
INSERT INTO project_comments (project_id, customer_id, content, channel, sender_name, is_read, created_at) VALUES
 ('20000000-0000-4000-8000-000000000002', NULL, 'Buongiorno Marco, mi mandi le foto dello studio dal portale?', 'client', 'Calicchia', true, now() - interval '2 days'),
 ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 'Buongiorno, ho caricato le foto dello studio. Quando vediamo la bozza?', 'client', 'Marco Rossi', false, now() - interval '5 hours'),
 ('20000000-0000-4000-8000-000000000002', NULL, 'Il cliente preferisce essere sentito al telefono dopo le 17.', 'internal', NULL, true, now() - interval '1 day');

-- I messaggi non vanno più nella timeline: il portale li legge dai commenti.
INSERT INTO timeline_events (project_id, customer_id, type, title, description, actor_type) VALUES
 ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 'file_uploaded', 'File caricato: studio1.jpg', 'Dimensione: 765.3 KB', 'client');

-- ─── Preventivi v2 ─────────────────────────────────────────────────
INSERT INTO quotes (id, customer_id, lead_id, title, description, items, subtotal, tax_rate, tax_amount, total, valid_until, status, sent_at, viewed_at, signed_at, signer_name, project_id, created_at) VALUES
 ('30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', NULL, 'Sito web e SEO locale', NULL,
  '[{"description":"Sito vetrina","quantity":1,"unit_price":1200},{"description":"SEO locale","quantity":1,"unit_price":239}]', 1439, 0, 0, 1439,
  CURRENT_DATE + 20, 'signed', now() - interval '12 days', now() - interval '11 days', now() - interval '10 days', 'Laura Bianchi', '20000000-0000-4000-8000-000000000001', now() - interval '13 days'),
 ('30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000005', '40000000-0000-4000-8000-000000000003', 'Sito hotel con prenotazioni', NULL,
  '[{"description":"Sito multilingua","quantity":1,"unit_price":4800}]', 4800, 0, 0, 4800, CURRENT_DATE + 10, 'sent', now() - interval '6 days', NULL, NULL, NULL, NULL, now() - interval '7 days'),
 ('30000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003', NULL, 'Manutenzione annuale', NULL,
  '[{"description":"Manutenzione","quantity":12,"unit_price":50}]', 600, 0, 0, 600, CURRENT_DATE + 5, 'viewed', now() - interval '4 days', now() - interval '3 days', NULL, NULL, NULL, now() - interval '5 days'),
 ('30000000-0000-4000-8000-000000000004', NULL, '40000000-0000-4000-8000-000000000001', 'Sito centro yoga', NULL,
  '[]', 0, 0, 0, 0, NULL, 'draft', NULL, NULL, NULL, NULL, NULL, now() - interval '1 day'),
 ('30000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000001', NULL, 'Campagna social', NULL,
  '[{"description":"Campagna","quantity":1,"unit_price":900}]', 900, 0, 0, 900, CURRENT_DATE - 15, 'expired', now() - interval '45 days', NULL, NULL, NULL, NULL, now() - interval '46 days');

-- ─── Soldi ─────────────────────────────────────────────────────────
INSERT INTO invoices (id, customer_id, project_id, invoice_number, subtotal, tax, total, amount_paid, amount_due, status, payment_status, issue_date, due_date, paid_at, source, tax_rate, line_items) VALUES
 ('80000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000003', '1/2026', 2500, 0, 2500, 2500, 0, 'paid', 'paid', CURRENT_DATE - 40, CURRENT_DATE - 25, now() - interval '30 days', 'manual', 0,
  '[{"description":"E-commerce ricambi","quantity":1,"unit_price":2500,"amount":2500}]'),
 ('80000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', '2/2026', 375, 0, 375, 0, 375, 'open', 'unpaid', CURRENT_DATE - 30, CURRENT_DATE - 10, NULL, 'manual', 0,
  '[{"description":"Acconto restyling","quantity":1,"unit_price":375,"amount":375}]'),
 ('80000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000005', '20000000-0000-4000-8000-000000000005', NULL, 750, 0, 750, 0, 750, 'draft', 'unpaid', CURRENT_DATE - 20, NULL, NULL, 'stripe', 22,
  '[{"description":"Sito hotel (annullato)","quantity":1,"unit_price":750,"amount":750}]');

INSERT INTO proformas (id, year, seq, status, customer_id, issue_date, due_date, line_items, subtotal_cents, stamp_duty_cents, total_cents, currency, regime) VALUES
 ('70000000-0000-4000-8000-000000000001', EXTRACT(YEAR FROM CURRENT_DATE)::int, 1, 'issued', '10000000-0000-4000-8000-000000000002', CURRENT_DATE - 9, CURRENT_DATE + 5,
  '[{"description":"Acconto 25% sito web","quantity":1,"unit_price_cents":35975,"amount_cents":35975,"kind":"service"}]', 35975, 200, 36175, 'EUR', 'forfettario'),
 ('70000000-0000-4000-8000-000000000002', NULL, NULL, 'draft', '10000000-0000-4000-8000-000000000004', NULL, NULL,
  '[{"description":"Logo panificio","quantity":1,"unit_price_cents":30000,"amount_cents":30000,"kind":"service"}]', 30000, 0, 30000, 'EUR', 'forfettario');

INSERT INTO payment_tracker (id, customer_id, project_id, description, amount, status, due_date, paid_date, paid_amount, payment_method) VALUES
 ('60000000-0000-4000-8000-000000000001', NULL, '20000000-0000-4000-8000-000000000001', 'Acconto 25% sito web', 359.75, 'pagata', CURRENT_DATE - 9, CURRENT_DATE - 8, 359.75, 'bank_transfer'),
 ('60000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', 'Saldo restyling', 375, 'emessa', CURRENT_DATE - 10, NULL, NULL, NULL);

INSERT INTO payment_schedules (project_id, schedule_type, title, amount, currency, due_date, status, paid_amount, paid_at, sort_order) VALUES
 ('20000000-0000-4000-8000-000000000001', 'deposit', 'Acconto 25%', 359.75, 'EUR', CURRENT_DATE - 9, 'paid', 359.75, now() - interval '8 days', 1),
 ('20000000-0000-4000-8000-000000000001', 'installment', 'Seconda rata 25%', 359.75, 'EUR', CURRENT_DATE + 14, 'pending', 0, NULL, 2),
 ('20000000-0000-4000-8000-000000000001', 'balance', 'Saldo 50%', 719.50, 'EUR', CURRENT_DATE + 30, 'pending', 0, NULL, 3);

INSERT INTO subscriptions (id, customer_id, name, amount, currency, billing_interval, start_date, next_billing_date, status, provider) VALUES
 ('90000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000003', 'Gestione annua hosting + dominio', 149, 'EUR', 'year', CURRENT_DATE - 340, CURRENT_DATE + 25, 'active', 'stripe');

INSERT INTO domains (customer_id, domain_name, tld, registration_date, expiration_date, status, auto_renew, renewal_cost) VALUES
 ('10000000-0000-4000-8000-000000000003', 'officinaverdi', 'it', CURRENT_DATE - 345, CURRENT_DATE + 20, 'active', false, 149),
 ('10000000-0000-4000-8000-000000000001', 'studiorossi', 'it', CURRENT_DATE - 200, CURRENT_DATE + 165, 'active', true, 30);

INSERT INTO expenses (id, occurred_on, amount, category, description, payment_method) VALUES
 ('b0000000-0000-4000-8000-000000000001', CURRENT_DATE - 12, 24.40, 'software', 'Abbonamento design tool', 'stripe'),
 ('b0000000-0000-4000-8000-000000000002', CURRENT_DATE - 30, 89.00, 'hardware', 'Disco esterno', 'bank_transfer'),
 ('b0000000-0000-4000-8000-000000000003', CURRENT_DATE - 3, 12.00, 'professional_services', 'Registrazione dominio cliente', 'paypal');

-- ─── Contenuti, note, catalogo ─────────────────────────────────────
INSERT INTO services (id, name, price, description) VALUES
 ('c0000000-0000-4000-8000-000000000001', 'Sito vetrina', 1200, 'Sito fino a 6 pagine.'),
 ('c0000000-0000-4000-8000-000000000002', 'SEO locale', 239, 'Scheda Google e on-page.'),
 ('c0000000-0000-4000-8000-000000000003', 'Hosting + dominio annuale', 149, 'Gestione annua.');

INSERT INTO notes (id, title, content, raw_markdown, tags, linked_type, linked_id) VALUES
 ('a0000000-0000-4000-8000-000000000001', 'Call kickoff Studio Rossi', '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Vogliono mantenere i colori attuali."}]}]}', 'Vogliono mantenere i colori attuali.', '{call}', 'customer', '10000000-0000-4000-8000-000000000001'),
 ('a0000000-0000-4000-8000-000000000002', 'Idee per offerta SEO', '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Pacchetto SEO locale per professionisti sanitari."}]}]}', 'Pacchetto SEO locale per professionisti sanitari.', '{idee}', NULL, NULL),
 ('a0000000-0000-4000-8000-000000000003', 'Restyling: palette e font', '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Tenere il blu dello studio, titoli in serif."}]}]}', 'Tenere il blu dello studio, titoli in serif.', '{design}', 'project', '20000000-0000-4000-8000-000000000002');

INSERT INTO blog_posts (id, slug, title, content, excerpt) VALUES
 ('d0000000-0000-4000-8000-000000000001', 'seo-locale-professionisti', 'SEO locale per professionisti', '# SEO locale\n\nTesto di prova.', 'Guida introduttiva.'),
 ('d0000000-0000-4000-8000-000000000002', 'quanto-costa-un-sito', 'Quanto costa un sito web', '# Prezzi\n\nTesto di prova.', 'Una guida ai costi.');

INSERT INTO case_studies (id, slug, title) VALUES
 ('e0000000-0000-4000-8000-000000000001', 'officina-verdi-ecommerce', 'E-commerce Officina Verdi');

-- Iscritti alla newsletter (dalla 186 sono contatti dell'Audience): richiesta senza conferma.
INSERT INTO mkt_contacts (email, consent_source) VALUES ('iscritto1@example.test', 'newsletter'), ('iscritto2@example.test', 'newsletter');
INSERT INTO gdpr_requests (email, request_type) VALUES ('sara.fontana@example.test', 'access');

COMMIT;
