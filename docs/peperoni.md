# Peperoni

Sezione dell'admin (Incassi → Peperoni, icona del peperoncino) per i lavori che non fatturi tu, ognuno con il suo accordo. Nel codice si chiama `special_agreements` (tabella, migrazione 192) e `/api/special-agreements` (rotte).

| Tipo | Codice | Cosa scrivere in "in cambio" |
|---|---|---|
| Gratuito / favore | `free` | per chi e perché |
| Permuta | `barter` | cosa ricevi e quanto vale (la permuta si fattura al valore normale) |
| Fatturato da terzi | `third_party` | chi fattura al cliente e il tuo compenso (che fatturi a chi ti paga) |
| Percentuale / futuro | `deferred` | condizioni: percentuale, risultati, scadenza |
| Pepperoni | `pepperoni` | accordo libero, condizioni scritte a mano |

Ogni accordo ha cliente e progetto facoltativi (il progetto deve essere del cliente), data del lavoro, valore stimato, promemoria e note; si chiude e si riapre. L'elenco mostra prima gli aperti, ordinati per promemoria; in alto i promemoria scaduti e il valore degli accordi aperti.

È un promemoria degli accordi, non un registro di soldi: non ha un campo "incassato". Gli incassi restano negli Incassi e, quando arrivano, si fatturano.
