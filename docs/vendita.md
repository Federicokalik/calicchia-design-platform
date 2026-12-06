# Vendita: preventivi, piano dei pagamenti, firma (fase 6)

## Modello

| Tabella | Cosa contiene |
|---|---|
| `quotes` | Il preventivo (ex `quotes_v2`; la v1 è eliminata). Stato: `draft`, `sent`, `viewed`, `signed`, `expired`, `rejected`, `cancelled` (CHECK). |
| `quote_payment_options` | Le modalità di pagamento proposte: nome, sconto % **oppure** importo complessivo fisso, metodo, nota, "consigliata". |
| `quote_installments` | Le rate di ogni modalità, in percentuale (somma 100), con la regola di scadenza: `on_sign` (alla firma), `days_after_sign` (N giorni dopo la firma), `date` (data fissa), `milestone` (a una fase del lavoro, senza data finché la fase non arriva). |
| `quotes.chosen_payment_option_id` | La modalità scelta dal cliente alla firma. |
| `payment_schedules.quote_installment_id` | La rata del preventivo da cui nasce la rata del progetto (al più una, vincolo unico). |
| `quotes.supplier_snapshot` | Il fornitore (profilo aziendale e conto predefinito) congelato alla firma: la copia firmata rigenerata e l'email della firma usano questo, non il profilo di oggi. Si scrive una volta e poi non cambia (trigger, migrazione 187). |

La vista di compatibilità `quotes_v2` è stata eliminata nella migrazione 188 (fase 8); la rotta `/api/quotes-v2` resta com'è.

Importi (centesimi): base = importo fisso, oppure totale scontato + bollo, oppure totale + bollo (bollo 2 € sopra 77,47 €, dalle impostazioni del preventivo); ogni rata è la sua percentuale della base, l'ultima assorbe l'arrotondamento. È la stessa formula del PDF.

## Piano dei pagamenti

- L'editor continua a scrivere la sezione **pagamento** del documento (`project_template`). A ogni salvataggio l'API ricava il piano strutturato da lì; se la sezione non cambia, il piano resta com'è (gli id delle modalità mostrati al cliente non cambiano mentre firma).
- Le rate possono portare la regola esplicita (`scadenza`, `giorni`, `data`, `fase`); senza, la regola si ricava dal testo del "momento" ("alla firma" → alla firma, "entro 30 giorni" → 30 giorni dopo la firma, "alla consegna" → fase).
- `PUT /api/quotes-v2/:id/payment-plan` salva il piano come dati (validato: percentuali a 100, sconto o importo fisso, al massimo 6 modalità e 12 rate) e riscrive la sezione del documento.
- Una modalità con rate che non fanno 100% resta senza rate: l'invio del preventivo è bloccato finché non si corregge.

## Firma

1. Si firmano solo preventivi **inviati e validi** (`sent`/`viewed`, validità non passata nel giorno di Roma). Bozze, annullati, rifiutati e scaduti rispondono 410, anche alla richiesta dell'OTP.
2. Con più modalità il cliente deve sceglierne una (`payment_option_id`); con una sola è implicita.
3. In un'unica transazione, con la riga del preventivo bloccata:
   - il preventivo passa a `signed` con firma, modalità scelta e hash probatorio (contenuto + piano scelto + firmatario + firma);
   - nasce il progetto (`active` dalla fase 7, prima `approved`; budget = totale, fasi dalle tempistiche del preventivo con la prima attiva), se il preventivo ha un cliente e la creazione automatica è attiva;
   - le rate della modalità scelta diventano rate del progetto e quindi crediti (`receivables`, con cliente, progetto e preventivo);
   - la trattativa d'origine passa a vinta, con cliente e progetto.

   Progetto e rate girano in savepoint: se falliscono la firma resta valida e la notifica lo segnala.
4. Dopo la firma contenuto, firma e piano **non cambiano più** (trigger `quotes_signed_guard` e `quote_plan_guard`); lo stato non torna indietro.

## Copia firmata

- Dopo il commit si genera il **PDF firmato** in `signed_pdf_path` (il documento letto prima della firma resta in `pdf_path`); `signed_pdf_sha256` è l'hash del file. Ogni copia generata lascia il suo hash nel registro della firma (`signed_pdf_generated`).
- Il PDF va al firmatario come allegato dell'email di conferma, con la modalità scelta, le rate (importi e scadenze) e l'IBAN dello snapshot del fornitore (Impostazioni → Conti bancari al momento della firma). Senza PDF l'email non parte.
- Ogni tentativo è nel registro (`signed_copy_sent` / `signed_copy_failed`). Il job **quote-signed-copy** (ogni 5 minuti) riprova le copie non consegnate degli ultimi 7 giorni, al massimo 3 volte.
- Scheda del preventivo → riquadro *Firmato*: PDF firmato, SHA-256 del file, hash della firma, ultimo invio o ultimo errore, **Rigenera e reinvia** (`POST /api/quotes-v2/:id/signed-copy`). "Genera PDF" su un preventivo firmato restituisce la copia già consegnata, non ne crea una nuova.

## Scaduti, annullati

- `POST /api/quotes-v2/:id/reactivate { valid_until, channels? }`: nuova validità futura, stesso link di firma, torna allo stato di prima (`draft`, `sent` o `viewed`); con `channels` lo reinvia subito. Registro: `reactivated`.
- `POST /api/quotes-v2/:id/cancel { reason? }`: ritira un preventivo non firmato, il link di firma smette di funzionare. Registro: `cancelled`.
- Portale: un preventivo con validità passata compare come scaduto e non è firmabile; gli annullati non compaiono.

## Progetto dal preventivo

Un preventivo ha al più un progetto, da qualunque strada arrivi (firma, "Crea progetto", materiali completi, tool MCP): `ensureProjectForQuote` blocca la riga e, se il progetto c'è già, restituisce quello. "Crea progetto" è ammesso per preventivi firmati o inviati; i materiali completi creano il progetto solo per un preventivo firmato che non l'ha ancora.

## Deploy

La migrazione 182 elimina la tabella `quotes` v1: in produzione è vuota; se non lo fosse, le righe vanno in `quotes_legacy_archive` e i riferimenti vengono azzerati (con avviso nel log della migrazione). Le foreign key di `invoices`, `payment_schedules`, `payment_links`, `project_deliverables`, `website_projects` e `marketing_campaigns` puntano ora alla tabella nuova. Il piano dei pagamenti dei preventivi esistenti si ricava dalla loro sezione "pagamento"; i firmati con una sola modalità la ricevono come scelta.

Da controllare dopo il deploy: in *Preventivi*, che ogni preventivo aperto abbia il piano completo (una modalità senza rate blocca l'invio).

## Attenzione: bollo e fatture per rata

Il piano mette **un** bollo da 2 € nella base, come il PDF. Se il cliente è fatturato per incasso e le rate superano 77,47 €, ogni fattura di rata porta il suo bollo: con tre rate il cliente paga 2 € e i bolli sono 6 €. Le fatture da incasso estraggono il bollo dall'importo pagato (modalità *inclusa*), quindi la differenza resta a tuo carico. Se vuoi evitarlo: fattura unica a fine lavoro per quel cliente, oppure un bollo per rata nel piano (da decidere).
