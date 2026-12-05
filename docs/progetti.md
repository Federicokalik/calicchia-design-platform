# Progetti: stati, fasi, messaggi, file, cestino (fase 7)

## Modello

| Tabella / colonna | Cosa contiene |
|---|---|
| `client_projects.status` | `draft` Bozza, `active` In corso, `review` In revisione, `completed` Concluso, `on_hold` In pausa, `cancelled` Annullato (text + CHECK; l'enum `project_status` non esiste più). `status_changed_at` registra l'ultimo cambio. |
| `client_projects.deleted_at` | Cestino. Un progetto con `deleted_at` non compare in nessun elenco, vista (`client_projects_view`), conteggio, portale, task o messaggi. |
| `project_phases` | Le fasi: posizione, nome, stato (`pending`, `active`, `completed`), date di inizio e fine, visibilità al cliente. Sostituiscono `pipeline_steps`/`current_step`, le milestone e i prefissi "M1:" nei titoli. |
| `project_phases_translations` | Nome della fase in inglese per il portale (stesso schema campo/valore delle altre traduzioni). |
| `project_tasks.phase_id` | Fase del task (facoltativa; deve essere dello stesso progetto). Eliminare una fase lascia i task, senza fase. |
| `project_phase_import` | Passi e passo corrente dei progetti di prima, conservati per la proposta di fasi (vedi sotto). |
| `project_comments.channel` | `client` (conversazione con il cliente, l'unica che il portale legge) o `internal` (note interne; i commenti ai task sono sempre interni). |

Migrazione: `database/migrations/184_projects.sql` (down in `down/184_projects.down.sql`). Stati di prima: `proposal` → `draft`, `approved` e `in_progress` → `active`. Le milestone diventano fasi con gli stessi id (in produzione non ce n'erano). Le copie dei messaggi nella timeline (`type = 'message'`) sono cancellate: erano duplicati dei commenti.

## Stati

```
draft ──► active ──► review ──► completed
  │         │  ▲        │          │
  │         ▼  │        ▼          ▼ (riapri)
  │       on_hold ◄─────┘        active
  ▼
cancelled (da qualunque stato non concluso; si riapre in draft)
```

- Si cambia stato solo lungo le frecce: `POST /api/client-projects/:id/status {status}` oppure `PUT /:id` con `status` (stesse regole, nella stessa transazione degli altri campi). Un passaggio non ammesso è un 409 e non scrive nulla.
- All'avvio si imposta la data di inizio se manca; alla conclusione la data di fine reale; riaprendo un progetto concluso la data di fine si azzera.
- Il sistema **propone** e non applica mai: il dettaglio del progetto ha `status_suggestion` (`{to, reason}`) e `allowed_transitions`.
  - bozza con preventivo firmato → avviare;
  - in corso con tutte le fasi (o tutti i task) chiusi → in revisione;
  - in revisione con tutto chiuso → concludere.
- Alla firma del preventivo il progetto nasce **in corso** (il cliente lo vede subito nel portale) con le fasi delle tempistiche, la prima attiva. Una conversione manuale di un preventivo non firmato crea una **bozza**.
- Un progetto nuovo nasce in bozza o in corso, non in altri stati.

## Fasi

- `GET/POST /:id/phases`, `PATCH/DELETE /:id/phases/:phaseId`, `PUT /:id/phases/order {ids}` (tutte e sole le fasi del progetto).
- Una fase conclusa attiva la successiva in attesa, se nessuna è già attiva.
- Il portale mostra le fasi visibili con stato, scadenza e avanzamento dei task visibili; nell'elenco dei progetti, la fase corrente.

### Progetti di prima: proposta da confermare

I passi (`pipeline_steps`) e i prefissi dei task non combaciano (es. 6 passi e prefissi M0…M8), quindi non diventano fasi da soli.

1. `GET /:id/phases/proposal`: fasi proposte dai prefissi ("M1: …", "F2 - …"); se i gruppi di prefissi sono tanti quanti i passi, i nomi vengono dai passi, altrimenti dal prefisso. Senza prefissi, una fase per passo con lo stato da `current_step`. Indica anche i task senza prefisso.
2. L'admin rinomina, cambia stato, sposta i task e sceglie se togliere i prefissi dai titoli.
3. `POST /:id/phases/proposal/apply` crea le fasi, assegna i task, toglie i prefissi (default). Si applica una volta sola. `POST /:id/phases/proposal/dismiss` la ignora.

## Messaggi

- Conversazione con il cliente: `GET/POST /api/portal-admin/projects/:id/messages` (email al cliente) e, lato portale, `/api/portal/projects/:id/messages`. Canale `client`.
- Note interne: `GET /api/project-comments?project_id=…&channel=internal`, `POST /api/project-comments` (solo canale interno; per scrivere al cliente c'è la rotta sopra).
- Niente più evento di timeline per ogni messaggio: l'attività recente della dashboard del portale unisce eventi e messaggi.

## File e soldi del progetto

- `GET /:id/files`: caricamenti del cliente, consegne (versione corrente), anteprime, report e i file dello stesso cliente non ancora associati (si associano con `PATCH /api/portal-admin/uploads/:id {project_id}`).
- `GET /:id/money`: riepilogo (budget, incassato netto, da incassare, scaduto, fatturato, spese), crediti con residuo, incassi, fatture elettroniche, spese, preventivi. La redditività per ore resta su `/:id/profitability`.
- `POST /:id/create-invoice` (fattura "milestone" nella vecchia `invoices`) risponde 410: le fatture nascono dagli incassi.

## Cestino ed eliminazione definitiva

- "Elimina" (`DELETE /:id`) imposta `deleted_at`: lo stato non cambia, il progetto sparisce ovunque. `GET /trash` elenca il cestino con la data di eliminazione definitiva; `POST /:id/restore` lo riporta com'era.
- `DELETE /:id/purge` (solo dal cestino) e il job giornaliero `project-trash` (dopo 30 giorni, al massimo 20 per giro):
  - cancellano task e commenti dei task, fasi, messaggi, timeline, consegne, anteprime, ore, traduzioni, i file del cliente collegati (righe e oggetti su S4, dopo il commit);
  - scollegano appunti e lavagne;
  - **non toccano** incassi, crediti, fatture (anche emesse: `project_id` non è tra i campi immutabili), proforma, spese e preventivi: restano, con il progetto azzerato.
  - Un file che non si cancella da S4 finisce nel log; il progetto è comunque eliminato.
- Il soft delete scrive nel registro di audit un'azione `UPDATE` con `metadata.soft_delete` = `trash` / `restore` (prima il trigger scriveva un'azione rifiutata dal CHECK e ogni soft delete falliva).

## Portale: quali progetti vede chi entra

Una sola regola (`apps/api/src/routes/portal/project-access.ts`), usata da elenco, dettaglio, messaggi, timeline, consegne e dashboard:

- **cliente**: i propri progetti visibili, fuori dal cestino, in corso, in revisione o conclusi;
- **collaboratore**: i progetti assegnati, fuori dal cestino e non annullati (anche bozze e pause, perché ci lavora).

L'upload dal portale accetta anche un progetto in bozza o in pausa (un link "richiesta materiali" può puntarci), mai uno nel cestino o annullato. I file, i report e le campagne di un progetto nel cestino non compaiono.

## Assistente e MCP

`create_project` accetta `status` (`draft` o `active`) e `phases`; `update_project` cambia stato solo lungo i passaggi ammessi; `create_external_project` crea un progetto in corso e richiede il cliente (prima l'insert falliva senza cliente).
