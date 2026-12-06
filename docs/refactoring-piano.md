# Piano di refactoring completo — gestionale Calicchia Design

Stato: **PROPOSTA — da approvare per fasi.** Data: 03/12/2026.
Base: [audit dell'admin](./admin-audit-2026-12.md), mappatura dei domini clienti/progetti e incassi (codice + API live in sola lettura), esplorazione automatica dell'admin (66 pagine, 140 stati tra pagine e tab) e le tue risposte del 03/12.

Decisioni già prese con te:
- **Fatture elettroniche** emesse dal gestionale tramite un **provider SDI con API**. Desksite si elimina.
- **Canali di incasso:** bonifico, Stripe, PayPal, Revolut o altri link.
- **Acconti:** "dipende dal cliente". Il default resta fattura a ogni incasso; la "fattura unica a fine lavori" è un'opzione esplicita (vedi §3.4).
- **Clienti:** sia aziende con più referenti sia professionisti singoli.
- **Accesso:** Better Auth con passkey.
- **Progetti:** eliminabili davvero.
- **Incassi:** conteggio esatto di ogni euro, da qualunque origine (lead o no).

### Stato di avanzamento

| Fase | Stato | Dove |
|---|---|---|
| F0 Sicurezza e bug bloccanti | **completata** — upload S4, dati riservati, campi scrivibili, portale, CRM, FK fiscali (174), inbox, sidebar, brand sull'admin, KPI analytics, test del calendario indipendenti dalla data | PR #25 |
| F1 Test e notifiche | **completata** — `notify()` + catalogo eventi (175), campanella e pagina `/notifiche`, preferenze per evento, eventi collegati (portale, preventivi, firme, pagamenti, lead, GDPR, domini, dunning, job), registro dei job e pannello Sistema (176), orari dei job in ora di Roma con recupero all'avvio, timeline delle campagne (177), sweep di tutte le GET admin in CI (233 rotte), test di flusso con S3 finto, sidebar per attività | branch `fase-1-notifiche` |
| F1 — da decidere | cron interni per `domains/check-expiring` e la pubblicazione programmata del blog: in attesa di sapere se esiste un cron esterno su Portainer (rischio di doppi invii) | — |
| F2 Accesso | **completata** — Better Auth su `/api/identity` (178): passkey come accesso principale, password + TOTP come alternativa, sessioni scorrevoli di 90 giorni nel database, conferma d'identità per le operazioni sensibili (15 minuti), TOTP di prima migrato senza nuovo QR, Impostazioni → Accesso e dispositivi (passkey, sessioni, password, codice dell'app, codici di recupero); il cookie `auth_token` e il timeout di 30 minuti spariscono, il JWT resta solo per le chiamate interne | branch `fase-2-accesso` |
| F3 Soldi: registro | **completata** — registro `payments` in centesimi (179) con crediti, abbinamenti e stato calcolato; tutti i percorsi del denaro passano da `recordPayment()` (link, Stripe, rinnovi PayPal, proforma, rate, manuale, assistente); KPI, revenue cliente e tasse per cassa (INPS versato dedotto, acconti 40/60 e 40/40, F24 registrati) dal registro; area Incassi; import dello storico con anteprima e conferma; portale senza bozze. Fattura per acconto o unica: scelta per cliente, senza avvisi (confermato dal commercialista) | branch `fase-3-soldi` |
| F4 Fatturazione elettronica | **completata (da attivare)** — `e_invoices` (180): numerazione per anno senza buchi assegnata all'emissione, fatture e note di credito (TD04) immutabili dopo l'emissione (trigger), snapshot di cliente e fornitore, XML FatturaPA e PDF di cortesia con hash; bozza automatica a ogni incasso (o fattura unica a fine lavoro, per cliente) e dalla proforma pagata; provider Invoicetronic (invio con validazione, esiti SDI anche fuori ordine, scarto → correzione → rinvio con stesso numero, webhook firmato, giro orario) e provider manuale; fatture passive (anche .p7m) → spese; import dello storico Desksite (xml, p7m, zip con ricevute) che porta avanti la numerazione; area Fatture, iframe Desksite tolto. Attivazione: `docs/fatturazione-elettronica.md` | branch `fase-4-sdi` |
| F5 Anagrafiche | **completata** — `people` (181): una persona una volta sola, email e telefono normalizzati (E.164) in SQL; `customer_people` con ruoli (titolare, amministrazione/fatture, progetto, marketing) e referente principale; un accesso al portale **per persona** (`portal_identities`, revoca indipendente; i codici già dati passano al referente); ogni trattativa ha la sua persona e il cliente se è uno che torna; `upsertInbound()` per form, prenotazioni, GEO audit e form incorporato (niente doppioni: la trattativa aperta assorbe i nuovi messaggi); conversione che ritrova il cliente dalla persona e sposta WhatsApp e posta; WhatsApp collegato a ogni messaggio; posta collegata tramite le persone; scheda cliente 360°; note del cliente in `notes`; collaboratori v1 e portale legacy tolti. Differenze dal piano: il telefono non è unico (un centralino condiviso non deve fondere due persone); `billing_emails` e i campi di contatto del cliente restano come vista compatibile delle persone (si tolgono in F8) | branch `fase-5-anagrafiche` |
| F6 Vendita | **completata** — una sola tabella `quotes` (182): la v1 è eliminata con rotte (`/api/quotes` → 410), viste, funzioni e foreign key; `quotes_v2` resta come vista compatibile fino a F8. Stato con CHECK, token di firma unico, trattativa `ON DELETE SET NULL`. Piano dei pagamenti strutturato (`quote_payment_options` + `quote_installments`: sconto o importo fisso, rate in percentuale con scadenza alla firma, a N giorni, a data fissa o a una fase) ricavato dalla sezione "pagamento" dell'editor e modificabile come dati. Firma: solo preventivi inviati e validi (giorno di Roma), il cliente sceglie la modalità; in un'unica transazione nascono progetto (`approved`, fasi dalle tempistiche), rate del progetto e quindi crediti, e la trattativa passa a vinta. Dopo la firma contenuto, firma e piano sono immutabili (trigger). PDF firmato separato con SHA-256 del file, inviato al firmatario con rate e IBAN, ritentato dal job `quote-signed-copy`, visibile e reinviabile dalla scheda. Preventivi scaduti riattivabili con nuova validità, annullamento, invio bloccato se scaduto o con piano non valido. Messaggi (portale, commenti, WhatsApp): link, email e telefoni cliccabili, a capo rispettati. WhatsApp non scarica più i media da solo (183): solo per le chat con consenso esplicito o su richiesta del singolo media. Pagina di firma con il linguaggio del sito. Incorporate le PR #9 (`.env` facoltativo negli script) e #10 (audit del dunning, con test). Screenshot del README rifatti (gestionale su dati dimostrativi). Dettagli: `docs/vendita.md` | branch `fase-6-vendita` |
| F7 Progetti | **completata** — stati espliciti con CHECK (184): solo i passaggi ammessi, proposte del sistema mai applicate da sole, date di inizio e fine reali; `project_phases` al posto di passi, milestone e prefissi "M1:" (i progetti di prima ricevono una proposta di fasi da confermare); messaggi con canale `client`/`internal`, il portale legge solo `client`, niente più copia nella timeline; vista unica dei file e dei soldi del progetto; cestino con ripristino ed eliminazione definitiva (manuale o dopo 30 giorni, job `project-trash`) che non tocca incassi, crediti, fatture, spese e preventivi; il portale vede solo progetti in corso, in revisione o conclusi e mai il cestino; scheda progetto a 6 tab. Corretto il trigger di audit del soft delete (ogni `SET deleted_at` falliva). Dettagli: `docs/progetti.md` | branch `fase-7-progetti` |
| F8 Consolidamento | **completata** — admin solo in italiano con Home unica (oggi, cose da guardare, KPI di cassa, scadenze; via Dashboard, Oggi, my-work, inbox e gli endpoint dashboard inutilizzati), sidebar di 13 voci e command palette dalla stessa fonte, pagine caricate su richiesta (avvio da 6,9 MB a 780 kB); calendario solo v2 (via editor e rotte eventi/calendari v1; restano prenotazioni, disponibilità, tipi e iscrizioni) e via Cal.com (185, alias MCP `*_cal_booking` tolti); newsletter come lista dell'audience con regola stretta sul consenso (doppio opt-in con prova o cliente che ha comprato), una sola disiscrizione e sequenze dei lead che la rispettano (186); profilo aziendale unico con conti bancari, Nome/Cognome nell'XML e fornitore congelato sui preventivi firmati (187); portfolio → `case_studies` con viste compatibili e alias `/api/projects`, via `quotes_v2` (188); portale sulle fatture elettroniche con PDF di cortesia, fatture di prima in sola lettura, retention ed export GDPR sui documenti veri (190); formatter e mappa degli stati unici, niente gergo tecnico. Restano compatibili, da togliere in seguito: colonne di contatto di `customers` (sincronizzate con le persone), viste `projects*`, alias `/api/projects`, rotte 410 | branch `fase-8-consolidamento` |

---

## 0. Principi (perché questo refactoring non diventi un altro v2 a metà)

Il disordine attuale nasce da migrazioni mai chiuse: preventivi v1/v2, collaboratori v1/v2, calendario v1/v2, il redesign "EntityView" usato in una sola tab. Regole:

1. **Una fase è chiusa solo quando il vecchio è eliminato.** Ogni fase ha una lista "Si elimina", che fa parte dei criteri di accettazione.
2. **Prima i test, poi il codice.** Per ogni fase si scrivono prima i test di flusso del comportamento atteso (livello B, §8). La fase è finita quando passano e il vecchio codice è rimosso.
3. **Niente big bang.** Ogni fase va in produzione da sola, con migrazione dei dati e verifica sui dati reali.
4. **Documenti fiscali intoccabili.** Proforma e fatture emesse restano immutabili: numerazione, snapshot, PDF e hash. Le correzioni si fanno con note di credito, mai con UPDATE o DELETE.
5. **Rinominare solo quando serve.** `customers` (25 foreign key, `sub` dei token del portale, tool MCP) e `client_projects` (20 foreign key) **mantengono il nome**. Cambia il modello attorno a loro. Si rinomina solo dove c'è una collisione reale: il portfolio `projects` diventa `case_studies`.
6. **Il dataset è piccolo**: 9 clienti, 5 progetti, 4 fatture, 3 righe tracker, 3 rate, 1 proforma. Ogni migrazione produce un report riga per riga che verifichi con me prima dell'applicazione definitiva (dry-run → revisione → apply).

---

## 1. Modello di dominio di arrivo

```
            ┌────────────┐   ruoli    ┌──────────┐
  Persona ──┤customer_   ├────────────┤ Cliente  │ (customers: azienda | persona fisica, dati fiscali)
  (people)  │ people     │            └────┬─────┘
     │      └────────────┘                 │
     │ origine                             │
     ▼                                     ▼
 Trattativa (leads) ──► Preventivo ──► Progetto ──► Fasi ─► Task / Consegne / File / Messaggi
     │                  (piano rate)       │
     │                       │             │
     │                       ▼             ▼
     │                 Crediti (receivables): "cosa mi devono e quando"
     │                       │   ▲ rate, rinnovi domini, canoni, manuali
     │                       ▼   │
     │           Richieste di pagamento: proforma, link Stripe/PayPal/Revolut, IBAN
     │                       │
     │                       ▼
     └─(mai usata per i KPI)  Incassi (payments ledger) ──abbinamenti──► Crediti
                              │
                              ▼
                     Fatture elettroniche (provider SDI) ── Note di credito
```

### 1.1 Anagrafiche

| Concetto | Tabella | Note |
|---|---|---|
| **Cliente** | `customers` (resta) | + `kind` (`company` \| `individual`). Restano i dati fiscali già normalizzati (169). `contact_name` diventa un campo calcolato dal referente principale. |
| **Persona** | `people` (nuova) | `full_name`, `email_norm`, `phone_e164`, unici quando presenti. Una persona esiste **una volta sola** in tutto il sistema. |
| **Ruoli** | `customer_people` (nuova) | ruoli `{owner, billing, project, marketing}`, `is_primary`. I destinatari delle fatture sono le persone con ruolo `billing`: sostituisce `billing_emails`, con migrazione. |
| **Accesso portale** | `portal_identities` (nuova) | **Una per persona**, quindi più utenti per azienda. Restano hash e prefisso del codice e `session_version`. I codici già in mano ai clienti vengono migrati e restano validi. Il login verifica lo stato del cliente e `anonymized_at`. |
| **Trattativa** | `leads` (resta, cambia ruolo) | + `person_id` NOT NULL e `customer_id`, che è nullo per un contatto nuovo e valorizzato per **un cliente che torna**. Stati con CHECK. Diventa un'opportunità commerciale, non più un'anagrafica. |
| **Messaggi in entrata** | `contacts` → log grezzo | Ogni form, booking, GEO audit, embed o MCP passa da **`upsertInbound()`**, che cerca la persona per email o telefono, la crea se non c'è e apre o aggiorna la trattativa. Sostituisce i 6 punti di creazione dei lead. |
| **Collaboratori** | `collaborators` (resta) | + `person_id`. Si eliminano le colonne v1 (`contact_name`, `company_name`). |
| **Marketing** | `mkt_contacts` (resta) | + `person_id`. Il consenso resta qui. |
| **WhatsApp e posta** | conversazioni → `person_id` | Collegamento automatico per telefono o email **a ogni messaggio**, non solo alla creazione. Il cliente si ricava dalla persona. |

**Conversione.** "Vinta" su una trattativa crea o collega il cliente, in modo idempotente e senza mai duplicare. Il cliente esistente si riconosce da email, telefono o P.IVA. Questo risolve sia l'errore 500 sui clienti che tornano sia "lead vinto senza cliente".

### 1.2 Vendita

- `quotes_v2` → **`quotes`**, dopo l'eliminazione della tabella legacy vuota e il ripuntamento delle sue FK.
- **Piano di pagamento strutturato**: una tabella `quote_installments`, al posto del JSON libero in `project_template`. Ogni rata ha:
  - etichetta;
  - percentuale o importo;
  - scadenza: alla firma, a una data, a una fase, alla consegna;
  - modalità di fattura: `per_payment` (default) o `final`.
- Alla firma:
  1. si registra **l'opzione di pagamento scelta dal cliente** (oggi va persa);
  2. si generano i **crediti** del piano;
  3. si crea il progetto **dal template**, con fasi e task, e con lo stato iniziale definito unico;
  4. la trattativa passa a "vinta";
  5. si genera il PDF firmato (oggi `signed_pdf_path` non viene mai scritto) e si invia al cliente.

### 1.3 Lavoro

- **`client_projects`** (resta). Stati con macchina a stati esplicita: `draft → active → review → completed`, più `on_hold` e `cancelled`.
  - Il sistema **propone** il passaggio di stato, per esempio "tutti i task chiusi → completare il progetto?". Nessun cambio avviene da solo.
  - Il portale mostra solo `active`, `review` e `completed`.
- **Fasi** (`project_phases`, nuova). Sostituisce tre cose: `pipeline_steps`/`current_step`, le milestone (mai usate) e i prefissi "M1:" nei titoli dei task. I task hanno una `phase_id` facoltativa.
- **Messaggi e commenti.**
  - `project_comments` + `channel` (`client` \| `internal`), con default `internal` per i commenti ai task.
  - Il portale legge solo `client`.
  - Si elimina la doppia scrittura messaggio + evento di timeline.
- **File.** Un'unica vista "File" del progetto che riunisce caricamenti del cliente e consegne. I file senza progetto si possono associare. Il form del portale preseleziona il progetto.
- **Eliminazione** (richiesta tua):
  - "Elimina" sposta nel **cestino**: `deleted_at`, invisibile ovunque, ripristinabile per 30 giorni.
  - **Eliminazione definitiva** dal cestino, o automatica dopo 30 giorni: cancella task, fasi, commenti, timeline, file su S4 e anteprime.
  - **Non tocca mai incassi e documenti fiscali**: restano con il collegamento al progetto azzerato.
  - Prima migrazione delle foreign key: `invoices.customer_id` passa da CASCADE a RESTRICT (oggi eliminare davvero un cliente **cancellerebbe le sue fatture**); `invoices.project_id`, `payment_*` e `expenses.project_id` passano a SET NULL.
- **Portfolio** `projects` → **`case_studies`**, con alias temporaneo `/api/projects` per il sito.

### 1.4 Soldi (il cuore del refactoring)

Le domande sono tre e ognuna ha una sola risposta:

| Domanda | Tabella unica | Sostituisce |
|---|---|---|
| Cosa mi devono e quando? | **`receivables`** (crediti) | `payment_schedules`, `payment_tracker` (righe "emessa"), `invoices` open usate come scadenzario, la scadenza delle proforma |
| Come chiedo di essere pagato? | `proformas` (resta, numerata e immutabile) + `payment_links` (resta), entrambe legate ai **crediti** | i collegamenti a `quotes` legacy e agli schedule |
| Cosa ho incassato davvero? | **`payments`** (registro incassi, schema nuovo) + `payment_allocations` | `payment_tracker` (righe "pagata"), `payment_schedules.paid_amount`, `proformas.paid_*`, `payments` Stripe, `invoices.amount_paid` |

**`payments` (registro incassi)**
- Campi: importo **in centesimi**, data di accredito, metodo (`bank_transfer`, `stripe`, `paypal`, `revolut`, `cash`, `other`), `provider` + `provider_ref` UNIQUE (idempotenza dei webhook), pagatore, cliente, rimborsi.
- Ogni euro entrato è **una riga**, qualunque ne sia l'origine: trattativa, cliente inserito direttamente, rinnovo, abbonamento PayPal (oggi questi rinnovi si perdono), Stripe, bonifico.
- Gli incassi senza cliente finiscono nella coda **"Da abbinare"** invece di sparire, com'è successo alle 3 righe del tracker senza cliente.

**Abbinamenti.** `payment_allocations` (incasso → credito, importo). Un incasso può pagare più rate e una rata più incassi. Lo stato del credito (`open`, `partial`, `paid`, `cancelled`) è **calcolato**, mai scritto a mano.

**Fatture (`invoices`)**
- Si ricostruisce come documento fiscale vero:
  - numerazione annuale **senza buchi**, `UNIQUE(year, seq)`, che continua dall'ultimo numero emesso su Desksite;
  - TD01, e TD04 per le note di credito;
  - snapshot di cliente e fornitore;
  - righe e bollo in centesimi;
  - XML e PDF salvati con hash;
  - stato SDI aggiornato dai webhook del provider.
- **Immutabile dopo l'emissione**, con un trigger DB che blocca UPDATE e DELETE sui campi fiscali.
- **Momento di emissione:**
  - `per_payment` (default): alla registrazione dell'incasso si genera la bozza, che emetti con un clic.
  - `final`: un'unica fattura alla chiusura, collegata a tutti gli incassi, con un avviso (§3.4).
- Le 4 righe attuali (bozze e import Stripe, nessuna mai numerata) vanno in `invoices_legacy`, in sola lettura.

**Indicatori: tutti dallo stesso registro, per data di incasso.**
- Incassato nel mese e nell'anno, per cliente, per progetto, per canale.
- Crediti aperti e scaduti.
- MRR **normalizzato sull'intervallo** (oggi €149 l'anno risulta €149 al mese).
- **Tasse forfettario per cassa**:
  - imponibile = incassi × coefficiente;
  - si deducono i **contributi INPS versati** nell'anno (oggi non vengono dedotti);
  - nuova tabella `tax_payments` per gli F24 versati.
- Il "Revenue" cliente diventa una vista: si eliminano `total_revenue` e `lifetime_value`.
- Garanzia scritta nei test: **somma dei KPI = somma del registro**, con proprietà verificate in CI.

**Ricorrenti.** Abbonamenti e domini generano un **credito** a ogni rinnovo, con cron e notifica. Al credito si associa la richiesta di pagamento (proforma o link). Si elimina la doppia gestione "dominio via proforma" contro "abbonamento Stripe" per lo stesso servizio.

**Spese.** `expenses` resta. Le **fatture passive** ricevute dal provider SDI diventano spese in bozza, da confermare.

### 1.5 Fatturazione elettronica: provider

Serve un adattatore `EInvoicingProvider` con queste operazioni: `send`, `status`, `webhook`, `fetchReceived`, `archive`. Il gestionale non si lega al fornitore.

| Provider | Prezzo indicativo (dalle pagine dei fornitori, da riverificare) | Note |
|---|---|---|
| [Openapi SDI](https://console.openapi.com/apis/sdi/pricing) | ~0,07 € per fattura; ~0,125 € con firma e conservazione | Wallet a consumo; conservazione disponibile come opzione |
| [Invoicetronic](https://invoicetronic.com/en/pricing/) | 0,10 € per transazione fino a 1.000 transazioni | Webhook e storico degli eventi gratuiti; API pulita |
| [CloudFinance Free Invoice API](https://www.cloudfinance.it/free-invoice-api) | 99 € di attivazione + ~0,06 € per fattura | Firma inclusa |

Con i tuoi volumi la spesa è di pochi euro l'anno. Requisiti per scegliere:
1. ricezione delle fatture passive;
2. webhook sugli esiti SDI;
3. **conservazione a norma per 10 anni** (dal provider, oppure col servizio gratuito dell'Agenzia delle Entrate);
4. ambiente di test.

---

## 2. Accesso: Better Auth + passkey

**Oggi:**
- JWT di 12 ore con scadenza assoluta e inattività di 30 minuti;
- sessione "ricordami" di 30 giorni, attivabile solo con TOTP attivo;
- rotazione del refresh token con rilevamento del riuso, che **revoca tutta la sessione**;
- tutto scritto a mano (`lib/jwt.ts`, `lib/admin-sessions.ts`, `lib/totp.ts`, `routes/auth.ts`).

**Cause probabili del logout dopo pochi giorni**, da confermare con i log di `admin_sessions`:
1. "Ricordami" non selezionato: la sessione muore dopo 12 ore.
2. Revoca per falso riuso del token di refresh (più schede, più dispositivi o PWA).
3. Safari/iOS, che limita la durata dei cookie.

**Arrivo:**
- [Better Auth](https://www.better-auth.com) solo per l'admin, sullo stesso dominio dell'API, con:
  - plugin **passkey**: Face ID, Touch ID o Windows Hello, ed è già un secondo fattore;
  - **two-factor** TOTP come alternativa, con codici di recupero;
  - **captcha** Turnstile.
- **Sessioni scorrevoli di 90 giorni** sui dispositivi fidati: ogni uso le rinnova (`expiresIn` 90 giorni, `updateAge` 1 giorno). Finché usi il pannello almeno una volta ogni 3 mesi non ti butta mai fuori.
- **Sessione fresca** (`freshAge` 15 minuti) per le azioni sensibili: emissione fatture SDI, rimborsi, eliminazioni definitive, export, impostazioni di pagamento. In questi casi ti chiede la passkey, non la password.
- **Impostazioni → Sicurezza**: elenco di dispositivi e sessioni con revoca, passkey registrate.

**Note tecniche:**
- Adattatore DB: Better Auth usa `pg`/Kysely, l'app usa `postgres.js`. Pool `pg` dedicato e piccolo per l'auth.
- Mappatura delle tabelle sull'attuale `users` con UUID, perché le foreign key verso l'utente restano valide.
- Il TOTP si ri-registra: un solo utente, due minuti.
- Le API key, l'autenticazione MCP e quella del portale clienti restano invariate. Il portale potrà adottare in seguito magic link e passkey con lo stesso framework.

---

## 3. Flussi di arrivo (cosa succede, chi viene avvisato)

### 3.1 Contatto → cliente
Form, booking, embed, GEO audit o MCP → `upsertInbound()` (persona + trattativa) → notifica `lead.new` → pipeline. Alla conversione ("vinta") si crea o si collega il cliente e si spostano i collegamenti di WhatsApp e posta.

### 3.2 Preventivo → progetto → crediti
Invio (`quote.sent`) → visualizzazione (`quote.viewed`, con notifica) → firma:
1. PDF firmato al cliente;
2. crediti generati dal piano;
3. progetto creato dal template con le fasi;
4. trattativa "vinta";
5. `quote.signed`.

Un preventivo scaduto si riattiva cambiando la validità.

### 3.3 Incasso
- **Stripe, PayPal (anche i rinnovi), Revolut**: webhook o polling → `recordPayment()`. In sequenza:
  1. registro;
  2. abbinamento automatico tramite i metadati del credito;
  3. bozza di fattura se `per_payment`;
  4. notifica `payment.received`;
  5. ricevuta al cliente.
- **Bonifico**: da "Incassi" → **Registra incasso**, con suggerimenti di abbinamento per importo e cliente. In una fase successiva, se lo vorrai, l'abbinamento può diventare automatico leggendo i movimenti del conto (Revolut Business o open banking).
- **Proforma**: "segna pagata" crea l'incasso nel registro, quindi niente più "fattura bozza non pagata".

### 3.4 Acconti e momento della fattura — da verificare con il commercialista

Per le prestazioni di servizi l'operazione si considera effettuata **al pagamento** (art. 6 DPR 633/72), anche in regime forfettario. Ogni acconto incassato richiede quindi una fattura, che va emessa entro 12 giorni; la proforma non basta.

Il default è `per_payment`. La modalità `final` resta selezionabile. **Verificato con il commercialista (3/12/2026): resta una scelta per cliente, senza avvisi.**

### 3.5 Portale cliente → admin
Upload, messaggi, approvazioni, accettazione legale e richieste GDPR passano da `notify()`, il canale unico definito nell'audit §4: notifica in-app + Telegram + email secondo le preferenze. Ogni notifica ha un link diretto all'elemento.

---

## 4. Informazione e navigazione dell'admin (proposta)

Dalle ~47 voci di oggi a circa 12:

```
Home                — Oggi + KPI di cassa + scadenze (sostituisce Dashboard, Oggi, widget sparsi)
Notifiche           — campanella + pagina (nuove)
Clienti             — scheda cliente "360°"
Trattative          — pipeline (ex Pipeline + Contatti)
Preventivi & Firme  — preventivi e documenti da firmare insieme
Progetti            — elenco, fasi, task; Calendario come vista
Incassi             — Da incassare · Incassati · Da abbinare · Fatture · Proforma · Spese · Tasse
Comunicazioni       — Posta · WhatsApp · Messaggi portale (con contatori non letti)
Calendario
Contenuti           — Blog · Case study · CMS sito
Marketing           — Audience · Campagne email · Form · Automazioni (Newsletter diventa un filtro)
Impostazioni        — Profilo aziendale (unica fonte) · Sicurezza · Notifiche · Integrazioni · Sistema (job, salute dati)
```

**Scheda cliente 360°:**
- **Panoramica**, con timeline unificata di messaggi, email, WhatsApp, preventivi, incassi e file;
- **Persone**;
- **Trattative & preventivi**;
- **Progetti**;
- **Soldi** (crediti, incassi, fatture, proforma, abbonamenti, domini);
- **File**;
- **Note** (quelle del Second Brain collegate; si elimina `customer_notes`);
- **Portale** (accessi, accettazioni legali, anteprima).

**Scheda progetto**, da 12 tab a 6: Lavoro (fasi + task) · Messaggi · File · Soldi · Note · Portale.

**Brand.** L'aggiornamento dei token del design system al brand Calicchia Design è in corso su un branch separato e si applica prima della Fase 2.

---

## 5. Fasi

Stime per una persona, giorni di lavoro effettivo. Ogni fase include i test di flusso, la migrazione dei dati con dry-run e la voce "Si elimina".

| # | Fase | Contenuto | Si elimina | Stima |
|---|---|---|---|---|
| **F0** | Sicurezza e bug bloccanti | Audit §3. In più: commenti dei task visibili al cliente, tool MCP `update_lead_status` che aggiorna più lead (`ILIKE`), login portale che non verifica stato/anonimizzazione, erase GDPR che non invalida le sessioni, CASCADE fatture → cliente, upload S4 associabili | `to_jsonb(c.*)`, `SELECT q.*` | 2 |
| **F1** | Test e notifiche | Livelli A+B dei test (§8), `notify()` + campanella, `job_runs` + pannello Sistema, cron interni per domini e blog | `notifications` CHECK, Telegram inline sparso | 4 |
| **F2** | Accesso | Better Auth + passkey + TOTP + sessioni 90 giorni + pagina Sicurezza | `lib/jwt.ts`, `lib/admin-sessions.ts`, `lib/totp.ts`, `use-session-warning`, rotte auth attuali | 3 |
| **F3** | Soldi: registro | `payments` + `receivables` + abbinamenti + KPI e tasse dal registro + area Incassi + migrazione di tracker, rate e proforma pagate (con il tuo controllo) | `payment_tracker`, `payment_records`, `payments` Stripe, `total_revenue`/`lifetime_value`, KPI e `tax.ts` attuali, `monthly_invoices_report` e viste inutilizzate | 7 |
| **F4** | Fatturazione elettronica | Adattatore provider, numerazione senza buchi, immutabilità, note di credito, webhook SDI, fatture passive → spese, conservazione | iframe Desksite, `invoice_numbering`, `generate_document_number`, `invoice_settings`, XML scaricabile a mano | 5 + attivazione provider |
| **F5** | Anagrafiche | `people`, `customer_people`, `portal_identities` multi-utente, `upsertInbound`, deduplicazione, collegamento WhatsApp/posta, scheda cliente 360° | promozione a lead in Contatti, `customer_notes`, `billing_emails`, collaboratori v1, colonne v1 dei collaboratori | 6 |
| **F6** | Vendita | `quotes` + `quote_installments`, firma → crediti + progetto da template + PDF firmato, trattative con CHECK, riattivazione dei preventivi scaduti | tabella e rotte `quotes` legacy, FK verso di essa, `project_template` usato come piano | 5 |
| **F7** | Progetti | Fasi, macchina a stati, canali dei messaggi, file unificati, cestino + eliminazione definitiva, filtri del portale, 6 tab | `project_milestones`, `pipeline_steps`/`current_step`, doppia scrittura nella timeline, 3 componenti morti | 5 |
| **F8** | Consolidamento | Navigazione nuova, Home unica, calendario solo v2, Marketing unificato, unica fonte del profilo aziendale, eliminazione URL inglesi, code splitting (oggi un bundle da 4,1 MB), `case_studies` | Dashboard/Oggi/my-work doppi, calendario v1 + Cal.com, `/api/analytics` stub, `automation.rules`, alias EN | 5 |

**Totale: circa 42 giorni di lavoro.** È un impegno importante per un freelance da solo. L'ordine sopra segue il **dolore quotidiano**:
- prima sicurezza, notifiche e accesso, che si sentono subito;
- poi i soldi, dove oggi i numeri sono sbagliati;
- poi il resto.

Ogni fase si può fermare senza lasciare il sistema a metà.

---

## 6. Migrazione dei dati (cosa succede ai dati reali)

| Dato reale | Destinazione | Verifica |
|---|---|---|
| 3 righe tracker "pagata" (Σ 1.249 / pagato 1.299, nessun cliente) | `payments`, con cliente risolto dal progetto; la riga con pagato > importo va in "Da abbinare" | report riga per riga |
| 3 rate (25/25/50, 1 pagata da 359,75) | `receivables` + abbinamento all'incasso corrispondente, senza doppio conteggio con il tracker | report |
| 1 proforma convertita (151 € incassati) | resta così; nuovo incasso nel registro; la sua fattura bozza va in `invoices_legacy` | report |
| 4 fatture (3 bozze, 1 aperta Stripe con IVA 22%) | `invoices_legacy` in sola lettura; le fatture vere 2026 di Desksite si possono importare via XML dal provider o dal cassetto fiscale | decidi tu |
| 9 clienti, 4 lead, 3 collaboratori, 265 chat WhatsApp | `people` + `customer_people` + abbinamento delle chat per telefono | elenco dei collegamenti proposti da approvare |
| 5 progetti, 81 task con prefissi "M1:" | `project_phases` ricavate dai prefissi e dai `pipeline_steps` (passi e prefissi conservati in `project_phase_import`) | proposta per progetto, confermata dall'admin |
| Codici del portale | `portal_identities` (stesso hash), nessun cliente deve ri-accedere | test di login sul codice migrato |

---

## 7. Notifiche
Come nell'[audit §4](./admin-audit-2026-12.md): `notify()` unico, catalogo eventi condiviso con i workflow, campanella con non letti, link diretti, preferenze per canale, `job_runs` per i cron.

## 8. Test
Come nell'[audit §5](./admin-audit-2026-12.md), con queste aggiunte per i soldi:
- **proprietà verificate in CI**:
  - somma degli abbinamenti ≤ importo dell'incasso;
  - stato del credito coerente con gli abbinamenti;
  - KPI = registro;
  - numerazione delle fatture senza buchi e unica;
  - nessun UPDATE sui documenti emessi;
- **test con il provider SDI in ambiente di test**;
- **esplorazione automatica dell'admin** (`apps/admin/e2e/crawl`, già funzionante: stack locale + dati dimostrativi + crawler di pagine e tab con report e screenshot) da portare in CI come E2E di navigazione.

---

## 9. Esplorazione dell'admin: cosa si vede davvero

**Metodo.**
- Stack locale con dati dimostrativi fittizi (`apps/admin/e2e/crawl/seed-demo.sql`) che riproducono i casi reali.
- Crawler su 66 pagine e 140 stati tra pagine e tab.
- Revisione visiva di tutti gli screenshot confrontandoli con i valori attesi dai dati (oggi = 03/12/2026).

**Esito tecnico.** Zero errori API, zero eccezioni JS, zero toast di errore. Il pannello non "si rompe": i problemi sono di **logica, numeri e coerenza**.

### 9.1 Perché "non trovo le cose"

- **La sidebar sembra finire a "Calendario"** (`components/layout/sidebar-nav.tsx`). Ha 47 voci, ma a 900 px di altezza se ne vedono 14. "Impostazioni" è fissata subito sotto e non c'è alcun indicatore di scroll. Restano invisibili Finanze, Domini, Servizi, Contenuti, Second Brain, Workflow, Marketing, Email Marketing e Privacy.
- **La voce attiva non viene portata in vista.** Su quelle pagine nessuna voce risulta evidenziata.
- **Etichette duplicate**: "Contatti" ×2, "Clienti" ×2 (CRM e loghi CMS), "Analytics" ×2, "Campagne" ×2, "Servizi" contro "Servizi & Prodotti", "Workflow" contro "Automazioni". Ci sono anche icone ripetute.
- **Ogni sezione usa una gerarchia diversa**: voce + tab, 7 voci senza tab, 4 voci + 4 tab interni, sotto-sidebar di 16 sezioni.

### 9.2 Numeri sbagliati: tutti riconducibili ai registri paralleli (risolti dalla Fase 3)

| Schermata | Mostra | Atteso (dai dati) | Causa |
|---|---|---|---|
| Tasse (pagina + widget) | ricavi 3.625 €, tasse ~878 € | 2.859,75 € incassati, tasse ~693 € | `tax.ts` conta bozze e fatture aperte per data di emissione, ignora l'acconto incassato, non deduce l'INPS |
| Grafico Revenue (home) e "Revenue mese" | novembre ~360 € | novembre 2.859,75 € | legge solo `payment_tracker`; il grafico "Ricavi" in Tasse dice altro (per emissione) |
| KPI "Progetti attivi" contro widget nella stessa home | 1 e 5 | 3 | uno conta solo `in_progress`, l'altro anche bozze e pausa |
| Clienti → Revenue | 0 € per tutti | 2.500 € e 359,75 € | colonna `total_revenue` mai aggiornata |
| Cliente → Pagamenti | "Nessun pagamento" | 3 rate (visibili solo in "Anteprima portale") | il tracker filtra per `customer_id`, nullo |
| Tracker / Pagamenti → "Scaduto" | 0 € | 375 € (scaduto il 23/11) | "scaduto" letto dallo stato salvato, non dalla data |
| Stesso acconto | "Pagato" (rate), "pagata" (tracker), "Emessa – da incassare" (proforma) | un incasso, proforma chiusa | tre registri non collegati |
| Progetto concluso → Incassi | 0 € | 2.500 € (fattura pagata collegata) | il pannello non legge le fatture |
| Oggi → "In ritardo" | 2 ("Hai 4 cose", ma le colonne sommano 5) | 3 | esclude i task bloccati; somma parziale |
| Pipeline → intestazione | 6 lead · 11.500 € | 4 aperti · 9.000 € | include vinti e persi |
| Scadenze F24 | importi sull'imposta dell'anno corrente, scadenze passate senza stato | acconti sull'anno precedente, stato pagata/scaduta | `tax.ts:31-42` |
| Spese | "Totale deducibile" | in forfettario le spese non si deducono | concetto sbagliato per il regime |

### 9.3 Cose che non compaiono dove le cerchi (risolte da Fasi 1, 5 e 7)

- **Home e Oggi non mostrano:**
  - fattura scaduta;
  - messaggio del cliente non letto;
  - file caricati;
  - contatti dal sito non letti;
  - consegna scaduta;
  - progetto oltre la data di fine;
  - preventivo visto in scadenza.

  "Scadenze" mostra solo i domini.
- **La scheda cliente non mostra:** preventivi, fatture, proforma, messaggi, email, WhatsApp, lead, note collegate (legge `customer_notes`), indirizzo di fatturazione, tag.
- **Il progetto non mostra:** file del cliente senza progetto, non letti nei messaggi, fattura pagata negli incassi.
- **Firme** non elenca i preventivi firmati.
- **Abbonamento "hosting + dominio"** addebitato il 28/12, mentre il dominio scade il 23/12 con rinnovo manuale: i due oggetti non sono collegati.

### 9.4 Incoerenze di interfaccia (risolte da F8 + brand)

- **Stati grezzi o tradotti in modi diversi:** `approved`, `in_progress` = "Attivo"/"In corso", `paid`/"Pagato"/"pagata", `Signed`/"Firmato", `file_uploaded`, `on_hold`. Compaiono anche nell'anteprima di ciò che vede il cliente.
- **Formati.**
  - Valute in 5 forme: "€0.00", "0,00 €", "€ 750,00", "€375", "€7739".
  - Date in 4 forme, campi data in mm/dd/yyyy.
  - Accordi sbagliati: "1 progetti", "1 richieste", "Nessun mappe".
- **Dove stanno le cose:**
  - bottone principale in 5 posizioni diverse;
  - 4 stili di tab;
  - 5 stili di box KPI;
  - 4 forme di stato vuoto;
  - larghezza del contenuto variabile tra 770 e 1.308 px;
  - 4 modi di salvare.
- **Gergo da sviluppatore visibile:** `deductible_percent`, `GOWA_URL`, "Fallback hardcoded", percorsi di file nei sottotitoli CMS, "append-only/ottetto/cron" nella privacy, la tab Calendario → Migrazione sempre visibile.
- **Pagine e componenti rotti o con funzioni mancanti:**
  - **Progetto:** la pagina è larga 1.625 px su 1.440 e 2 delle 12 tab e la colonna "Bloccato" finiscono fuori schermo.
  - **Gantt:** linea di oggi nel mese sbagliato e progetti senza date disegnati come barre.
  - **Etichette dell'asse del grafico tagliate:** la regex del formatter toglie lo "0" (`widget-revenue.tsx:77`).
  - **Glossario e Zone SEO** non hanno ricerca, e le pagine sono alte 21.000 e 9.000 px.
  - **"Genera ora" nel blog** parte con un clic, senza conferma.
- **Avviso Knowledge Base** ripetuto come banner su tutte le pagine e come modale all'apertura della home.

### 9.5 Aggiunte alle fasi

- **F0 (quick win):**
  - sidebar con indicatore di scroll, voce attiva portata in vista e gruppi comprimibili;
  - stato `approved` tradotto;
  - regex dell'asse corretta;
  - "scaduto" calcolato dalla data;
  - conferma su "Genera ora";
  - avviso KB solo nei preventivi.
- **F1:** **sidebar ridisegnata a circa 15 voci sulle pagine esistenti** (§4). Costa poco e risolve subito la ricerca delle cose. Il consolidamento delle pagine segue in F8.
- **F8:** modulo unico `formatters` (valute, date, plurali) e mappa unica degli stati con etichette e colori sui token del brand; un solo pattern per pagina (intestazione, azione principale, stato vuoto, tabella); rimozione del gergo tecnico.

---

## 10. Decisioni che servono da te

1. **Provider SDI**: Openapi o Invoicetronic? Propongo di provarli in ambiente di test con 2-3 fatture prima di scegliere. La conservazione la gestisce il provider o il servizio gratuito dell'Agenzia delle Entrate?
2. **Ultimo numero di fattura emesso su Desksite** nel 2026, e se importare le fatture 2026 nel gestionale.
3. **Commercialista**: conferma su acconti e fattura per incasso (§3.4) e su come calcolare imposta e contributi.
4. **Navigazione proposta (§4)**: va bene come base?
5. **Eliminazione progetti**: cestino di 30 giorni + eliminazione definitiva, mai su incassi e fatture. Va bene?
6. **Accesso**: su quali dispositivi usi l'admin (Mac, iPhone, Windows)? Serve per testare le passkey. Sessione di 90 giorni va bene?
7. **Ordine delle fasi**: confermi F0 → F1 → F2 → F3…?
