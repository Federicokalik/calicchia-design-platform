# Audit pannello admin e piano di consolidamento — dicembre 2026

Stato: **PROPOSTA — da approvare prima di toccare codice.**

Fonti: lettura del codice (`apps/api`, `apps/admin`, `apps/sito-v3`, `database/migrations`) e chiamate **GET in sola lettura** all'API di produzione tramite il gateway MCP (≈105 endpoint). Nessuna scrittura in produzione.

Legenda:
- ✔ = verificato direttamente nel codice o sui dati live durante l'audit.
- Gli altri punti hanno riferimento `file:riga` e vanno ricontrollati quando si lavora sulla fase.
- Severità: **[B]** blocca un flusso o dà dati sbagliati, **[A]** fastidio o visibilità mancante, **[C]** cosmetico.

---

## 1. Sintesi

I problemi non sono bug isolati. Hanno quattro cause strutturali:

1. **Nessun canale di notifica unico.** Gli eventi del portale (upload, messaggi, approvazioni) e quelli economici (pagamenti, firme) notificano in modo diverso: a volte Telegram, a volte email, a volte niente. Nell'admin non esiste un centro notifiche: la tabella `notifications` esiste, ma nessuna schermata la legge.
2. **Moduli v1 e v2 convivono senza che la migrazione sia stata chiusa.** Riguarda preventivi, collaboratori, calendario, campagne e home/dashboard. Parti dell'admin leggono ancora le tabelle legacy vuote, per esempio i contatori dei preventivi in dashboard.
3. **Cinque registri di incassi paralleli**: tracker, piani di pagamento, link di pagamento, fatture e `payments` Stripe. Ogni KPI somma un sottoinsieme diverso, per cui fatturato, tasse e totale per cliente non tornano.
4. **Nessun test sui flussi di business.** I test esistenti coprono quasi solo il calendario. Nulla verifica che "upload del cliente → file visibile → notifica" funzioni.

---

## 2. Il caso segnalato: file caricati su S4 non visibili e notifica assente ✔

### Diagnosi sui dati reali

Il file di Nathalya Petruni del 02/12, `BOZZA CONTENUTI.docx`, è su S4 con stato `completed`. Ha però `project_id = null`. Lo stesso vale per 3 dei 4 file di Mauro Bruni.

**Perché non lo vedi.**
- Il form del portale (`apps/sito-v3/src/components/portal/UploadZone.tsx:60-75`) parte preselezionato su **"Archivio generale"**, quindi il cliente non sceglie il progetto.
- La scheda **Progetto → File cliente** filtra per `project_id` (`apps/api/src/routes/portal-admin.ts:447-480`), quindi il file non compare.
- Il file è visibile solo in **Cliente → File**.
- Anche l'email "richiesta materiali" porta a `/clienti/upload` senza indicare il progetto (`portal-admin.ts:213`).

**Perché non arriva la notifica.**
- `/done` (`apps/api/src/routes/portal/upload.ts:240-262`) invia **solo Telegram**. Se il bot è disattivato o il token è revocato, l'errore finisce soltanto nel log (`warn`).
- Non viene scritta nessuna notifica in-app.
- Non viene scritto nessun evento in timeline, perché manca il progetto.

### Fix proposto (Fase 0)

1. **Portale.** Se il cliente ha un solo progetto attivo, il form lo preseleziona. Se ne ha più di uno, la scelta diventa obbligatoria. "Archivio generale" resta un'opzione esplicita e smette di essere il default. Si aggiunge il parametro `?project=<id>`, usato dalla pagina progetto del portale e dall'email "richiesta materiali".
2. **API.** Nuovo endpoint `PATCH /api/portal-admin/uploads/:id` con `{ project_id }` per associare un file a un progetto. Quando avviene, si scrive l'evento in timeline.
3. **Admin.** La scheda **Progetto → File cliente** mostra anche i file del cliente **non associati**, in una sezione separata con il pulsante "Associa a questo progetto".
4. **Notifica.** L'upload passa dal nuovo `notify()` della Fase 1, quindi notifica in-app più Telegram, con link diretto al file.
5. **Dati esistenti.** I 4 file senza progetto li associ tu dal nuovo pulsante. Nessuno script tocca la produzione.

---

## 3. Fase 0 — Sicurezza e bug bloccanti (1-2 giorni)

| # | Problema | Dove | Sev. |
|---|---|---|---|
| 0.1 ✔ | `GET /api/invoices/:id`, `/:id/sdi-xml` e `GET /api/subscriptions/:id` incorporano l'**intera riga cliente** con `to_jsonb(c.*)`. Questo espone `portal_access_code_hash` (bcrypt) e `search_vector`. Le risposte passano anche nel contesto dell'MCP e dell'agente AI. | `invoices.ts:56,306`, `subscriptions.ts:60` | B |
| 0.2 ✔ | L'elenco `GET /api/quotes-v2` usa `SELECT q.*`: restituisce `signature_token`, `otp_code`/`otp_hash`, `signature_ip` e `signature_image` (circa 32 KB di base64 per ogni preventivo firmato). Non ha paginazione. | `quotes-v2.ts:40-67` | B |
| 0.3 | **Mass assignment.** Alcune rotte passano il body della richiesta così com'è a `sql(body)`, quindi un client può scrivere qualsiasi colonna. | `client-projects.ts:432,441`, `invoices.ts:89`, `newsletter.ts` (PUT), `project-tasks.ts:90-117` | B |
| 0.4 | `search_vector` (tsvector interno) finisce negli elenchi clienti, blog e portfolio. Gli elenchi del blog contengono anche il `content` completo, oltre 50 KB. | `customers.ts:186-230`, `blog.ts:110-133`, `projects.ts` | A |
| 0.5 ✔ | **Upload S4**: vedi §2, punti 1-3. | — | B |
| 0.6 ✔ | **Conversione lead → cliente.** Fa sempre `INSERT`: se il cliente esiste già con la stessa email, l'indice unico fa fallire la richiesta con errore 500, quindi un cliente che torna non si converte. Non è nemmeno idempotente sul `converted_customer_id`. | `leads.ts:126-169,171-222` | B |
| 0.7 ✔ | **"Crea e collega cliente" nell'editor preventivi fallisce sempre.** La richiesta non invia email né telefono e l'API risponde 400. La P.IVA viene inviata dentro `billing_address`. | `preventivi/edit.tsx:93-105` ↔ `customers.ts:263` | B |
| 0.8 ✔ | **Tasse.** Il lordo somma fatture `draft` e `open` per data di emissione. In regime forfettario vale il **principio di cassa**, quindi vanno contate solo le fatture pagate, per data di incasso. Oggi €750 del lordo vengono da bozze di un progetto annullato. | `tax.ts:17-19,46-48` | B |
| 0.9 ✔ | I contatori della dashboard e `quotes-summary` leggono la tabella legacy `quotes`, che è vuota, e mostrano 0. | `dashboard.ts:68,303-330` | A |
| 0.10 ✔ | **Newsletter.** Il DELETE elimina solo `newsletter_subscribers`. Il contatto resta `confirmed` in `mkt_contacts` e continua a ricevere le campagne email. È un problema GDPR. | `newsletter.ts:186-190` | B |
| 0.11 | `GET /api/invoices/:id/sdi-xml` scrive sul database (`sdi_xml_generated_at`). Una GET non deve avere effetti collaterali: va spostata su POST, o la scrittura va separata. | `invoices.ts:374` | C |
| 0.12 | **Pageview a 0 ogni giorno da circa il 22/11**, mentre visitatori e web vitals arrivano regolarmente. Probabilmente il tracker del sito ha smesso di inviare l'evento `pageview`. | `apps/sito-v3` (tracker) | B (da verificare) |
| 0.13 ✔ | **Kanban progetti.** Mancano le colonne `on_hold` e `cancelled`, quindi quei progetti spariscono dalla board. | `progetti/index.tsx:36` | A |
| 0.14 ✔ | `/api/inbox` calcola i contatori sulla lunghezza di array limitati a 20: "20 task scaduti" quando in realtà sono 25. | `inbox.ts` | A |

---

## 4. Fase 1 — Notifiche unificate (2-3 giorni)

### Stato attuale ✔

- **`notifications`.** L'unico writer è `domain-cron.ts:130`. Il CHECK sul `type` (`011_notifications_scheduled.sql:15-24`) rifiuta qualsiasi tipo nuovo. `GET /api/notifications` in produzione restituisce `[]`.
- **Campanella.** È `inbox-dropdown.tsx` e mostra contatori di *stato* (task, preventivi, fatture, lead), non eventi non letti.
- **Unico "non letto" esistente**: Posta e WhatsApp.

### Cosa notifica oggi ogni evento del portale ed economico

| Evento | Telegram | Email | In-app | Timeline |
|---|---|---|---|---|
| Upload del cliente | sì | – | – | solo se c'è un progetto |
| Messaggio del cliente sul portale | sì | – | – (nessun non-letto) | sì |
| Consegna approvata o rifiutata | sì | – | – | sì |
| Preventivo visto | – | – | – | – |
| Preventivo firmato | sì | sì | – | – |
| Documento (Firme) firmato | – | – | – | – |
| **Pagamento ricevuto** | – | – (solo al cliente) | – | – |
| Pagamento fallito, rimborso, pagamento orfano | – | – | – | – |
| Accettazione legale | – | – | nessuna vista admin | – |
| Lead da embed, GEO audit o booking | parziale | parziale | – | – |
| Fallimento di un job cron o di un workflow | solo per alcuni job | – | – | – |

### Design

1. **Migrazione.** Si rimuove il CHECK su `type` e si aggiungono:
   - `event_key`
   - `severity` (info, success, warning, critical)
   - `entity_type` ed `entity_id`
   - `action_url`
   - `dedupe_key`, con indice unico parziale su `(user_id, dedupe_key)`
   - `channels` jsonb, con l'esito di ogni canale

   Si aggiunge anche la tabella `job_runs` (job, started_at, finished_at, ok, error) per i cron.
2. **`apps/api/src/lib/notify.ts`.** Firma: `notify(eventKey, { title, body, entity, url, severity, dedupeKey })`.
   - Scrive una riga per ogni admin.
   - Invia su Telegram e/o email secondo il catalogo eventi e le preferenze (`notification_preferences`). Se Telegram fallisce, usa l'email.
   - Chiama `fireEvent()` così i workflow usano lo stesso catalogo.
   - Emette l'evento su SSE.
   - **Non lancia mai eccezioni.**
3. **Catalogo eventi**, in un unico file condiviso con l'editor dei workflow:
   - lead.new, lead.converted
   - quote.sent, quote.viewed, quote.expiring, quote.expired, quote.signed
   - signable.signed
   - project.status_changed, project.all_tasks_done
   - portal.upload, portal.message
   - deliverable.reviewed
   - legal.accepted, gdpr.request
   - payment.received, payment.failed, payment.orphan, payment.refunded
   - invoice.overdue, proforma.overdue, subscription.suspended
   - domain.expiring
   - booking.created
   - workflow.failed, cron.failed
4. **Punti di chiamata.** Sono elencati nel report dell'audit flussi (circa 35). In ordine di priorità:
   1. `portal/upload.ts`, `portal/messages.ts`, `portal/deliverables.ts`
   2. `quote-public.ts`, `lib/payment-events.ts`, `stripe-webhook.ts`, `paypal-webhook.ts`
   3. tutte e sei le fonti dei lead
   4. `cron/index.ts` e `lib/workflow/engine.ts` per i fallimenti
5. **Admin.**
   - `NotificationBell` nella topbar, con badge da `/api/notifications/unread-count` (SSE, con polling ogni 60 s come fallback).
   - Lista delle ultime 20, con link diretti come `/progetti/:id?tab=file-cliente` o `/preventivi/:id`.
   - Pagina `/notifiche` con filtri e archivio.
   - Preferenze per canale in Impostazioni.
   - Contatore dei messaggi del portale non letti: nuovo campo `project_comments.admin_read_at`.
6. **Cron.**
   - `domains/check-expiring` e la pubblicazione programmata del blog dipendono da un **cron esterno che nel repo non esiste**. Vanno portati nello scheduler interno, salvo che il cron sia configurato in Portainer: **da verificare con te**.
   - Il pannello "Sistema" in Impostazioni mostra `job_runs` e l'ultimo esito di ogni job.
   - I job usano l'ora del container (UTC). I commenti che dicono "9:00 italiana" sono sbagliati di 1-2 ore: va impostato `TZ=Europe/Rome`, oppure va gestita esplicitamente la timezone in `runAtHour`.

---

## 5. Fase 2 — Struttura di test: cosa funziona e cosa no (3-4 giorni, in parallelo alla Fase 1)

Base esistente: `node:test` + `tsx`, app Hono in-process, Postgres di test dedicato e helper (`apps/api/test/helpers`). Oggi la copertura è quasi solo sul calendario. I livelli sono quattro, dal più economico al più completo.

### Livello A — Sweep API in CI (`apps/api/test/smoke/admin-sweep.test.ts`)

- Prende **tutte** le rotte dalla tabella reale di Hono, come fa già `buildCatalog()` in `lib/mcp/api-gateway.ts`.
- Popola le fixture (cliente, progetto, preventivo v2, proforma, fattura, upload) e sostituisce i parametri `:id` con id reali.
- Per ogni GET verifica:
  - nessun 5xx;
  - risposta JSON;
  - **nessun campo sensibile** (`search_vector`, `*_hash`, `otp*`, `*_token`, `signature_image`);
  - dimensione sotto una soglia per gli elenchi.
- **Gate di copertura**: uno snapshot delle rotte. Una rotta nuova fa fallire il test finché non viene classificata come "testata" o "esclusa (motivo)". Così ogni endpoint ha un proprietario.

### Livello B — Test dei flussi (`apps/api/test/flows/*.test.ts`)

Un file per flusso, con asserzioni sugli **effetti collaterali**, non solo sullo status HTTP. S4, Telegram e SMTP sono finti, come in `helpers/mail-servers.ts`.

- `portal-upload`: init → url → done ⇒ `client_uploads.completed` + evento in timeline + riga in `notifications` + chiamata Telegram. Varianti: senza progetto, magic byte non valido.
- `quote-lifecycle`: invio ⇒ vista ⇒ firma ⇒ progetto creato, lead passato a `won`, notifica, PDF firmato salvato.
- `lead-convert`: cliente nuovo, cliente esistente con la stessa email, doppia conversione.
- `proforma-paid`: segnata pagata ⇒ fattura `paid` ⇒ registro incassi aggiornato ⇒ KPI e tasse coerenti.
- `stripe-webhook`: pagamento riuscito, fallito e orfano ⇒ registro e notifica.
- `newsletter-delete`: cancellazione ⇒ soppressione in `mkt_contacts`.

Questa suite si aggiunge al job DB già presente in `.github/workflows/ci.yml`.

### Livello C — Controlli di coerenza sui dati live (cron interno `data-health`)

Il job lancia query SQL di **sola lettura** sulla produzione, una volta al giorno, e scrive in `job_runs`. Se un controllo fallisce, notifica con `notify('system.health')`. Controlli iniziali, tutti situazioni emerse oggi:

- upload completati senza progetto, da clienti con almeno un progetto attivo;
- progetti con tutti i task chiusi e stato diverso da `completed`, e progetti `draft` o `cancelled` visibili al cliente;
- lead `won` senza `converted_customer_id`;
- proforma convertite con fattura non pagata;
- pageview = 0 nelle ultime 24 ore con visitatori > 0;
- workflow con `last_error` nelle ultime 24 ore;
- job cron non eseguiti da più del doppio del loro intervallo;
- preventivi `sent` oltre `valid_until` non ancora scaduti.

Lo stesso report si consulta da **Impostazioni → Sistema**, e su richiesta tramite l'MCP, come è stato fatto per questo audit.

### Livello D — E2E dell'admin (Playwright, infrastruttura già in `apps/admin/e2e`)

- `smoke-nav.spec.ts` visita **ogni** voce della sidebar e delle tab. Fallisce se:
  - c'è un errore in console;
  - una risposta `/api` restituisce un codice ≥ 400;
  - la pagina resta vuota.

  Intercetta da sola i pulsanti che danno errore.
- 3-4 spec sui flussi critici:
  - crea e collega un cliente dal preventivo;
  - associa un upload a un progetto;
  - leggi una notifica ⇒ il link diretto apre l'entità giusta.

---

## 6. Fase 3 — Numeri coerenti (3-5 giorni)

| Problema | Dove | Sev. |
|---|---|---|
| `customers.total_revenue` e `lifetime_value` sono sempre 0. Li aggiorna solo il trigger su `payments` (Stripe), che di fatto non viene mai scritto. | `005_stripe_customers.sql:304-321`, `stripe-webhook.ts:246` | B |
| Il "Revenue mese" in dashboard somma tracker e link; Tasse somma le fatture; il totale cliente usa `payments`. Una proforma pagata compare in Tasse ma non in Revenue. | `dashboard.ts:90-150`, `widget-kpi.tsx:47` | B |
| Il MRR ignora `billing_interval`: un abbonamento da €149 l'anno risulta €149 al mese. | `dashboard.ts` | B |
| Una proforma segnata pagata genera una fattura **bozza non pagata**, a meno di non spuntare un flag. | `lib/proforma/service.ts:467-482` | B |
| Non si possono creare piani di pagamento da un preventivo v2: le FK `payment_schedules`, `payment_links` e `project_deliverables.quote_id` puntano alla tabella legacy `quotes`. | `030_payments_hub.sql:53,86`, `payments.ts:128-193` | B |
| Il tracker e i piani di pagamento hanno `customer` null: il join passa solo da `customer_id`, mentre le righe hanno solo `project_id`. | `payment-tracker.ts:20-35`, `payments.ts:102` | A |
| Le statistiche dei preventivi non contano lo stato `viewed`. | `quotes-v2.ts` (stats) | C |

**Proposta.**
- Creare un **unico registro degli incassi**, come tabella o vista `revenue_ledger`, alimentato da Stripe, PayPal, bonifico/proforma e tracker manuale.
- Calcolare dal registro, per `paid_at`, i KPI della dashboard, le Tasse e il totale per cliente.
- Aggiungere `quote_v2_id` a piani di pagamento, link e consegne.
- Creare un modulo unico in `packages/shared` con stati, etichette e colori per progetti, preventivi, fatture, proforma, tracker e lead. Oggi ce ne sono 5-6 versioni discordanti: per esempio "In corso" è ambra in un punto e verde smeraldo in un altro; `accepted`, `overdue` e `skipped` sono mostrati in modo errato.

---

## 7. Fase 4 — Consolidamento dei duplicati (incrementale)

| Area | Oggi | Proposta | Serve una tua decisione? |
|---|---|---|---|
| **Home** | Ci sono 5 superfici "da fare": Dashboard, Oggi, dropdown Inbox, `notifications` e Second Brain. Ognuna conta i "task di oggi" in modo diverso. | Un'unica home: la Dashboard con il blocco "Oggi" in alto. La campanella mostra le notifiche, l'Inbox gli elementi da gestire. Si eliminano `my-work.ts` e 8 endpoint `dashboard/*` inutilizzati. | sì |
| **Preventivi** | La v1 (912 righe, tabella vuota) è ancora montata e usata da dashboard e pagamenti. | Smontare `/api/quotes` e lasciare la tabella in sola lettura per lo storico. | no |
| **Collaboratori** | La v1 ha la ricerca rotta; la v2 non ha `project_count`; la vista restituisce sempre nomi null. | Portare `payment-link` e `sync-stripe` nella v2, se servono, poi smontare la v1. | sì (servono?) |
| **Calendario** | Ci sono due percorsi dati (v1 postgres e v2 Radicale) e due editor, da 590 e 905 righe. La tab Migrazione è sempre visibile. Ci sono ancora query Cal.com legacy. | Chiudere il passaggio a Radicale, poi eliminare l'editor v1, `/events`, la tab Migrazione e Cal.com. | sì (cutover finito?) |
| **Campagne** | "Marketing → Campagne" (campagne per i clienti) e "Email Marketing → Campagne" hanno lo stesso titolo. La Newsletter è un sottoinsieme di Audience. | Rinominare in "Campagne clienti" e spostarle sotto Progetti; Newsletter diventa un filtro di Audience; eliminare il gruppo Marketing. | sì |
| **Fatturazione** | Ci sono 7 tab con 7 fonti dati; le fatture nascono in 4 punti (Desksite in iframe, progetto, proforma, Stripe). La tab "XML SDI" è l'unico elenco fatture. | Scegliere **un** sistema di fatturazione e rinominare la tab in "Fatture". Nella scheda cliente, una tab "Documenti & pagamenti". | **sì: Desksite o fatture interne?** |
| **Lead** | Ci sono 6 punti di creazione senza deduplica. "Promuovi a lead" dice sempre "già esistente". La stessa richiesta compare 3 volte (Contatti, Pipeline, Audience). Trascinare un lead su "won" non crea il cliente. | Un unico `upsertLead` con match sull'email. Contatti diventa un log grezzo. "Won" propone la conversione. | no |
| **Progetto** | La scheda ha 12 tab. Le milestone non hanno una UI di creazione e sono sempre vuote. Lo stato non avanza mai da solo. I progetti `draft` e `cancelled` sono visibili sul portale. | Unire le milestone ai `pipeline_steps`. Quando tutti i task sono chiusi, proporre "Completa progetto". Il portale filtra per stato. Ridurre e raggruppare le tab. | sì (milestone) |
| **Note** | Ci sono 4 archivi: `notes` del Second Brain, `customer_notes`, `internal_notes` e `leads.notes`. | Mostrare nelle schede cliente e progetto le note del Second Brain collegate, e dismettere `customer_notes`. | no |
| **Impostazioni** | I dati aziendali e l'IBAN sono salvati in 4 posti, letti in ordini diversi. Il regime IVA è salvato due volte. Il toggle `automation.rules` non è usato. `default_tax_rate` vale 22 in regime forfettario. | Usare `business.profile` come unica fonte, con migrazione dei dati. Aggiungere in Impostazioni le sezioni Mittenti e Account posta. | no |
| **Firme** | Firme (`signables`) e la firma dei preventivi sono due sistemi separati. Non esiste una copia firmata in PDF del preventivo (`signed_pdf_path` non viene mai scritto). | Elencare i preventivi firmati in Firme e generare il PDF firmato da inviare al cliente. | no |
| **Posta** | Viene usato solo `accounts[0]`. Un account non si può modificare né eliminare. L'elenco mostra 100 messaggi senza paginazione. | Gestione degli account in Impostazioni e paginazione. | no |
| **Elenchi** | Clienti e Progetti si fermano a 50 elementi; i menu a tendina dei clienti a 100. Non c'è paginazione. | Paginazione, oppure ricerca lato server nei selettori. | no |
| **Command palette** | Il palette ha un elenco suo di 18 pagine. Cerca i lead con `?search=`, che l'API ignora, e non mostra i risultati. | Generare il palette dalla stessa configurazione della sidebar e usare `/api/search` esteso. | no |
| **URL IT/EN** | Ci sono 75 `navigate()` verso percorsi italiani, corretti dopo il render. Mancano coppie di traduzione (tasse, spese, firme e altre). | L'admin è monoutente: eliminare la localizzazione degli URL e tenere solo i percorsi italiani. | sì |
| **Codice morto** | `milestones-timeline.tsx`, `project-stats-bar.tsx`, `task-filters.tsx`, la radice di `/api/analytics` (stub con tutti zeri), `GET /api/contacts/cal-slots` e `routes/portal.ts`. | Eliminare. | no |

---

## 8. Altri bug emersi (backlog)

- **Preventivi.**
  - Un preventivo scaduto non si può riattivare: cambiare `valid_until` non resetta lo stato `expired`.
  - Togliere il cliente da un preventivo non ha effetto (`COALESCE` in `quotes-v2.ts:410`).
  - Il progetto creato dalla firma è vuoto: nessun task, step o consegna dal template.
- **Consegne.** Quando una consegna passa a `client_review`, il cliente non riceve né email né evento in timeline.
- **Daily digest.**
  - "Nuovi lead" conta solo quelli di oggi alle 08:00 UTC, quindi quasi sempre 0.
  - I workflow predefiniti cercano `payments.status='completed'`, ma il CHECK consente solo `succeeded`.
- **Workflow.**
  - L'editor propone eventi che non scattano mai (`lead_convertito`, `task_completato`) e non propone eventi che scattano (`dominio_scadenza`, gli eventi booking).
  - Lo scheduler ignora il campo `time`.
  - Il workflow "[default] Dominio scadenza → WhatsApp" è fallito all'ultima esecuzione (GOWA 502).
- **Audit log.** Circa il 97% delle righe sono UPDATE su `whatsapp_conversations`, con la riga intera prima e dopo ogni modifica: il feed attività è inutilizzabile e il database cresce. Va escluso dal trigger, oppure vanno registrati solo i campi cambiati.
- **Analytics.** `/overview` non torna: pageviews 54 < visitatori 429 < sessioni 476, e la durata media è 0.
- **Brain.** I riassunti delle conversazioni salvano JSON racchiuso tra ``` e troncato, quindi tag e fatti vanno persi (`lib/agent/memory.ts:23-35`).
- **Event type "consulenza gratuita".** Ha `location_type: google_meet`, che non si genera più: chi prenota riceve un segnaposto al posto del link.
- **Email admin.** Se `ADMIN_EMAIL` non è impostata, il codice usa tre fallback diversi in tre punti.
- **Documentazione del catalogo MCP.** Alcune descrizioni sono sbagliate: per esempio `/api/inbox` viene descritto come "email/WhatsApp/form". Mancano anche diversi parametri obbligatori non documentati: `customer-notes` richiede `customer_id`, `mail/messages` `account_id`, `calendar/events` `from`/`to`, `timer/active` `user_id`.

---

## 9. Ordine proposto

1. **Fase 0**: sicurezza, upload e bug bloccanti. 1 PR, rischio basso.
2. **Fase 2, livello A + B**: lo sweep e i test di flusso, in modo che le fasi successive siano protette.
3. **Fase 1**: notifiche unificate e stato dei cron.
4. **Fase 2, livello C + D**: controllo `data-health` ed E2E di navigazione.
5. **Fase 3**: registro incassi e stati condivisi.
6. **Fase 4**: un'area per PR, dopo le tue decisioni.

## 10. Decisioni che servono da te

1. **Fatturazione.** Desksite (esterno, in iframe) o fatture interne con XML SDI? Da questo dipende la Fase 3.
2. **Calendario.** Il passaggio a Radicale è concluso? Posso eliminare la v1, la tab Migrazione e Cal.com?
3. **Cron esterno.** Su Portainer esiste un cron che chiama `/api/cron/domains/check-expiring` e la pubblicazione programmata del blog? Se no, li porto nello scheduler interno.
4. **Telegram.** È attivo in produzione? Se la notifica degli upload non ti arriva neanche lì, il bot potrebbe essere rotto. È un altro motivo per avere la notifica in-app.
5. **Home.** Va bene unire Dashboard e Oggi in un'unica pagina?
6. **URL inglesi** dell'admin: li possiamo eliminare?
7. **Milestone.** Le unisco ai `pipeline_steps` o le elimino?
