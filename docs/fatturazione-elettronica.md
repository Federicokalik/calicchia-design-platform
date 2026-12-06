# Fatturazione elettronica: attivazione e uso (fase 4)

## Come funziona

- **Bozza**: nasce da sola a ogni incasso del registro (clienti "una fattura per ogni incasso", il default) e dalla proforma pagata; a mano dall'area Fatture, anche da più incassi (clienti "fattura unica a fine lavoro"). Una bozza non ha numero e si modifica o si cancella liberamente.
- **Emissione**: numero definitivo (progressivo per anno, senza buchi anche con due emissioni insieme), data non futura e non anteriore all'ultima fattura dell'anno, dati di cliente e fornitore congelati, XML FatturaPA e PDF di cortesia salvati con hash. Da qui la fattura **non si modifica e non si cancella**: si storna con una nota di credito (TD04), che usa la stessa numerazione.
- **Invio allo SDI** tramite il provider. Esiti:
  - *Consegnata*: fatto; parte la copia di cortesia (PDF + XML) se attiva in Impostazioni.
  - *Nel cassetto fiscale* (impossibilità di recapito): la fattura è emessa; il cliente la trova nella sua area dell'Agenzia delle Entrate. Mandagli la copia di cortesia (automatica se attiva).
  - *Scartata*: la fattura non esiste ai fini fiscali. Correggi (righe nella fattura, oppure dati fiscali sul cliente) e **rinvia entro 5 giorni**: stesso numero e stessa data, file nuovo (lo SDI rifiuta i nomi già usati).
- **Fatture passive**: arrivano dal provider (giro orario e webhook), restano "da controllare" finché non le confermi come spesa (con categoria) o le ignori.
- **Incassi annullati o rimborsati**: la bozza collegata si rifà o sparisce; se la fattura è già emessa, l'annullamento è bloccato finché non emetti la nota di credito, e un rimborso manda un avviso.

## Attivazione (una volta)

1. **Account Invoicetronic** (`invoicetronic.com`): registra la tua azienda (P.IVA e codice fiscale come in Impostazioni → Profilo). Il provider la riconosce dal cedente nell'XML.
2. **Sandbox prima**: chiave `ik_test_…` in `INVOICETRONIC_API_KEY` su Portainer, redeploy. Nel sandbox il codice destinatario del cliente decide l'esito simulato (`SBXRC00` consegnata, `SBXMC00` mancata consegna, `SBXNS00` scartata); gli esiti arrivano entro un'ora. L'area Fatture mostra un avviso finché la chiave è di sandbox.
3. **Webhook**: in Invoicetronic aggiungi `https://<dominio API>/api/einvoice-webhook/invoicetronic` (eventi update e receive) e metti il segreto `wh_sec_…` in `INVOICETRONIC_WEBHOOK_SECRET`. Senza webhook funziona lo stesso: il giro orario rilegge esiti e passive.
4. **Import dello storico** da Desksite *prima* della prima fattura emessa dal gestionale: esporta da Desksite gli XML (anche zip, con le ricevute SDI) e caricali in Fatture → Importa storico. L'anteprima non scrive nulla; l'import porta la numerazione al numero più alto dell'anno e può adottare lo stesso formato del numero (es. `FPR {n}/{yyyy}`).
5. **Chiave live** `ik_live_…`, redeploy.
6. **Ricezione delle passive**: sul portale Fatture e Corrispettivi dell'Agenzia delle Entrate registra come indirizzo telematico il codice destinatario indicato da Invoicetronic. ⚠️ Da quel momento Desksite non riceve più le passive: fallo quando hai chiuso con Desksite.
7. **Conservazione a norma (10 anni)**: Invoicetronic tiene i documenti 2 anni, non è conservazione. Aderisci al servizio gratuito di conservazione dell'Agenzia delle Entrate (Fatture e Corrispettivi → Conservazione). Gli XML restano anche nei file privati del gestionale, inclusi nel backup.

Senza chiave il provider è **manuale**: emetti, scarica l'XML, caricalo sul portale dell'Agenzia e segna l'esito a mano.

## Serie di numerazione e fatture cartacee (migrazione 191)

- **Serie**: ogni fattura ha la serie del suo numero, cioè il formato con progressivo e anno come segnaposto (`1-2023` → `{n}-{yyyy}`, `1-2023-FE` → `{n}-{yyyy}-FE`). Il numero è univoco per **anno, serie e progressivo**: serie diverse coesistono nello stesso anno, ognuna con il suo progressivo e la sua sequenza. Le fatture emesse dal gestionale usano la serie del formato impostato in Impostazioni.
- **Import XML**: il progressivo si legge escludendo l'anno ovunque compaia (prima `1-2023-FE` dava 2023 e quindi "progressivo già usato"). Un progressivo ripetuto nella stessa serie e nello stesso caricamento è un conflitto in anteprima. Con **Crea i clienti mancanti** il cessionario che non è tra i clienti (P.IVA o codice fiscale) diventa cliente con i dati della fattura: nome, P.IVA/CF, indirizzo, codice destinatario, PEC. Email e telefono si aggiungono dopo dalla scheda.
- **Fatture cartacee** (Fatture → Importa → Cartacee): i PDF degli anni senza obbligo di fattura elettronica. Dal nome del file (`Fattura 7-2022 Nome Cliente.pdf`) vengono numero, anno e cliente, riconosciuto per nome o creato. Data, totale e bollo si confermano a mano guardando il PDF: il testo delle scansioni non è affidabile e non viene letto. Si importa tutto insieme o niente. La fattura entra come *importata*, `format = 'paper'`, con il PDF originale allegato: niente XML, niente SDI, niente nota di credito né PDF rigenerato. I due file con lo stesso numero vengono segnalati come copia.

## Impostazioni

`billing.einvoice` (Impostazioni → Fattura elettronica): formato del numero (`{n}`, `{nnn}`, `{yyyy}`, `{yy}`), modalità di pagamento di default (MP05 bonifico), giorni per la scadenza, copia di cortesia automatica. IBAN e banca dell'XML vengono dalle impostazioni dei preventivi (o dal conto predefinito).

## Variabili d'ambiente

| Variabile | Uso |
|---|---|
| `INVOICETRONIC_API_KEY` | `ik_test_…` o `ik_live_…`; vuota = provider manuale |
| `INVOICETRONIC_WEBHOOK_SECRET` | `wh_sec_…`, firma dei webhook (HMAC-SHA256, tolleranza 5 minuti) |
| `INVOICETRONIC_BASE_URL` | default `https://api.invoicetronic.com/v1` |
| `INVOICETRONIC_SIGNATURE` | `None` (default, B2B forfettario), `Apply`, `Force`, `Auto` |
| `EINVOICE_PROVIDER` | forza `manual` anche con la chiave impostata |
