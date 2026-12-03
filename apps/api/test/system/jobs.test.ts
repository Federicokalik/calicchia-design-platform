/**
 * Job in background: registro dei run (job_runs, migrazione 176), segnalazione
 * dei problemi dai job che intercettano gli errori, evento di fallimento,
 * pianificazione nel fuso di Roma, recupero all'avvio e API del pannello
 * Sistema (GET /api/system/jobs, /api/system/jobs/:name/runs).
 *
 * I job di prova hanno nomi `tst-jobs-*`; le righe scritte per job veri
 * (run via wrapper, storia del recupero nel 2031) si cancellano per id o per
 * data. Nessun timer del cron parte: lo scheduler non viene avviato.
 */

import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { onBeforeDatabaseClose, sql, useTestDatabase } from '../helpers/db';
import { api } from '../helpers/http';
import { romeIso } from '../helpers/fixtures';
import { catchUpPlan, listCronJobs, runCronJobNow } from '../../src/cron';
import {
  closeInterruptedRuns,
  countConsecutiveFailures,
  flushJobReports,
  onJobFailure,
  pruneJobRuns,
  recordJobRun,
  reportJobProblem,
  reportJobWarning,
  type JobFailureEvent,
} from '../../src/lib/jobs/report';
import {
  dailyAt,
  decideCatchUp,
  describeSchedule,
  every,
  nextSlotAfter,
  previousSlot,
  romeDate,
  weeklyAt,
  type SlotHistory,
} from '../../src/lib/jobs/schedule';
import { computeJobStatus, isJobLate } from '../../src/lib/jobs/status';

useTestDatabase();

const PREFIX = 'tst-jobs-';
/** Righe di job veri scritte dai test (cancellate alla fine). */
const realRunIds: number[] = [];

async function cleanup(): Promise<void> {
  await flushJobReports();
  await sql`DELETE FROM job_runs WHERE job_name LIKE ${`${PREFIX}%`}`;
  if (realRunIds.length) await sql`DELETE FROM job_runs WHERE id = ANY(${realRunIds}::bigint[])`;
  // Storia finta del recupero all'avvio (anno 2031).
  await sql`DELETE FROM job_runs WHERE started_at >= '2031-01-01' AND started_at < '2032-01-01'`;
}

before(cleanup);
onBeforeDatabaseClose(cleanup);

interface Row {
  id: string;
  job_name: string;
  started_at: Date;
  finished_at: Date | null;
  ok: boolean | null;
  error: string | null;
  duration_ms: number | null;
  details: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function runsOf(name: string): Promise<Row[]> {
  return Array.from(await sql<Row[]>`SELECT * FROM job_runs WHERE job_name = ${name} ORDER BY started_at DESC, id DESC`);
}

/** Raccoglie gli eventi di onJobFailure durante `fn`. */
async function captureFailures(fn: () => Promise<void>): Promise<JobFailureEvent[]> {
  const events: JobFailureEvent[] = [];
  const off = onJobFailure((e) => {
    events.push(e);
  });
  try {
    await fn();
    await flushJobReports();
  } finally {
    off();
  }
  return events;
}

// ─── Wrapper e registro ───────────────────────────────

describe('registro dei run', () => {
  test('un run riuscito diventa una riga chiusa con esito e durata', async () => {
    const name = `${PREFIX}ok`;
    const events = await captureFailures(async () => {
      const outcome = await recordJobRun(name, async () => {
        await new Promise((r) => setTimeout(r, 5));
      });
      assert.equal(outcome.ok, true);
      assert.equal(outcome.thrown, false);
      assert.ok(outcome.runId);
    });
    assert.equal(events.length, 0);
    const [row] = await runsOf(name);
    assert.equal(row.ok, true);
    assert.equal(row.error, null);
    assert.ok(row.finished_at && row.finished_at >= row.started_at);
    assert.ok(row.duration_ms !== null && row.duration_ms >= 0);
    assert.equal(row.details.trigger, 'schedule');
  });

  test('durante il run la riga è aperta (ok NULL), poi si chiude', async () => {
    const name = `${PREFIX}open`;
    let seen: Row | undefined;
    await recordJobRun(name, async () => {
      // L'inserimento all'avvio non blocca il job: si aspetta che arrivi.
      for (let i = 0; i < 50 && !seen; i++) {
        [seen] = await runsOf(name);
        if (!seen) await new Promise((r) => setTimeout(r, 10));
      }
    }, { trigger: 'catch-up' });
    assert.ok(seen, 'riga del run in corso');
    assert.equal(seen.ok, null);
    assert.equal(seen.finished_at, null);
    const [closed] = await runsOf(name);
    assert.equal(closed.id, seen.id);
    assert.equal(closed.ok, true);
    assert.equal(closed.details.trigger, 'catch-up');
  });

  test('un job che lancia: riga fallita, evento con fallimenti consecutivi', async () => {
    const name = `${PREFIX}throw`;
    const events = await captureFailures(async () => {
      const first = await recordJobRun(name, async () => {
        throw new Error('database non raggiungibile');
      });
      assert.equal(first.ok, false);
      assert.equal(first.thrown, true);
      assert.equal((first.error as Error).message, 'database non raggiungibile');
      await recordJobRun(name, async () => {
        throw new Error('ancora giù');
      });
    });
    const rows = await runsOf(name);
    assert.deepEqual(rows.map((r) => [r.ok, r.error]), [[false, 'ancora giù'], [false, 'database non raggiungibile']]);
    assert.equal(events.length, 2);
    assert.equal(events[0].thrown, true);
    assert.equal(events[0].consecutiveFailures, 1);
    assert.equal(events[1].consecutiveFailures, 2);
    assert.equal(events[1].runId, Number(rows[0].id));

    // Un successo azzera il conteggio.
    await recordJobRun(name, async () => {});
    assert.equal(await countConsecutiveFailures(name), 0);
  });

  test('il wrapper del cron registra i run dei job veri', async () => {
    const outcome = await runCronJobNow('analytics-partition-maintenance');
    assert.ok(outcome);
    assert.equal(outcome.ok, true, String(outcome.error));
    realRunIds.push(outcome.runId!);
    const [row] = await sql<Row[]>`SELECT * FROM job_runs WHERE id = ${outcome.runId}`;
    assert.equal(row.job_name, 'analytics-partition-maintenance');
    assert.equal(row.ok, true);
    assert.equal(row.details.trigger, 'manual');
    await assert.rejects(runCronJobNow('non-esiste'), /Job sconosciuto/);
  });
});

// ─── Segnalazione dei problemi ───────────────────────────────

describe('reportJobProblem', () => {
  test('marca il run corrente come fallito senza interromperlo', async () => {
    const name = `${PREFIX}problem`;
    let continued = false;
    const events = await captureFailures(async () => {
      const outcome = await recordJobRun(name, async () => {
        reportJobProblem(name, 'Email 2 della sequenza non inviata: SMTP 550', { contact_id: 'c-1', step: 2 });
        reportJobProblem(name, 'Email 3 della sequenza non inviata: timeout');
        continued = true;
      });
      assert.equal(outcome.ok, false);
      assert.equal(outcome.thrown, false);
      assert.equal(outcome.problems.length, 2);
    });
    assert.equal(continued, true);
    const [row] = await runsOf(name);
    assert.equal(row.ok, false);
    assert.equal(row.error, 'Email 2 della sequenza non inviata: SMTP 550 (e altri 1)');
    assert.equal(row.details.problem_count, 2);
    assert.equal(row.details.problems[0].message, 'Email 2 della sequenza non inviata: SMTP 550');
    assert.deepEqual(row.details.problems[0].details, { contact_id: 'c-1', step: 2 });
    assert.equal(events.length, 1);
    assert.equal(events[0].thrown, false);
    assert.equal(events[0].problems.length, 2);
  });

  test('gli avvisi non cambiano l\'esito', async () => {
    const name = `${PREFIX}warning`;
    const outcome = await recordJobRun(name, async () => {
      reportJobWarning(name, 'Download non riuscito (tentativo 1)');
    });
    assert.equal(outcome.ok, true);
    const [row] = await runsOf(name);
    assert.equal(row.ok, true);
    assert.equal(row.details.warning_count, 1);
    assert.equal(row.details.warnings[0].message, 'Download non riuscito (tentativo 1)');
  });

  test('un problema arrivato dopo la fine del run marca il run che lo ha lanciato', async () => {
    const name = `${PREFIX}late`;
    let fired: Promise<void> = Promise.resolve();
    const events = await captureFailures(async () => {
      const outcome = await recordJobRun(name, async () => {
        // Lavoro lanciato senza attenderlo (come i workflow dello scheduler).
        fired = new Promise<void>((resolve) => {
          setTimeout(() => {
            reportJobProblem(name, 'Workflow "Follow-up" fallito: nodo email');
            resolve();
          }, 20);
        });
      });
      assert.equal(outcome.ok, true);
      await fired;
    });
    const rows = await runsOf(name);
    assert.equal(rows.length, 1, 'nessuna riga in più');
    assert.equal(rows[0].ok, false);
    assert.equal(rows[0].error, 'Workflow "Follow-up" fallito: nodo email');
    assert.equal(rows[0].details.late_problems[0].message, 'Workflow "Follow-up" fallito: nodo email');
    assert.equal(events.length, 1);
    assert.equal(events[0].late, true);
  });

  test('senza nessun run crea una riga a sé, fallita', async () => {
    const name = `${PREFIX}standalone`;
    const events = await captureFailures(async () => {
      reportJobProblem(name, 'Promemoria non inviato fuori dal cron');
    });
    const [row] = await runsOf(name);
    assert.equal(row.ok, false);
    assert.equal(row.details.standalone, true);
    assert.equal(row.duration_ms, 0);
    assert.equal(events.length, 1);
    assert.equal(events[0].standalone, true);
  });

  test('un problema di un altro job dentro un run non sporca il run corrente', async () => {
    const name = `${PREFIX}host`;
    const other = `${PREFIX}other`;
    await recordJobRun(name, async () => {
      reportJobProblem(other, 'problema di un altro job');
    });
    await flushJobReports();
    assert.equal((await runsOf(name))[0].ok, true);
    assert.equal((await runsOf(other))[0].details.standalone, true);
  });

  test('non lancia mai: dettagli non serializzabili, ascoltatori che falliscono', async () => {
    const name = `${PREFIX}safe`;
    const circular: Record<string, unknown> = { a: 1 };
    circular.self = circular;
    const offThrow = onJobFailure(() => {
      throw new Error('ascoltatore rotto');
    });
    const offReject = onJobFailure(async () => {
      throw new Error('ascoltatore asincrono rotto');
    });
    let received = 0;
    const offOk = onJobFailure(() => {
      received++;
    });
    try {
      const outcome = await recordJobRun(name, async () => {
        assert.doesNotThrow(() => reportJobProblem(name, 'con dettagli circolari', circular));
        assert.doesNotThrow(() => reportJobProblem(name, ''));
      });
      assert.equal(outcome.ok, false);
      await flushJobReports();
    } finally {
      offThrow();
      offReject();
      offOk();
    }
    assert.equal(received, 1, 'gli altri ascoltatori ricevono l\'evento');
    const [row] = await runsOf(name);
    assert.deepEqual(row.details.problems[0].details, { unserializable: true });
    assert.equal(row.details.problems[1].message, 'Problema senza descrizione');
  });
});

// ─── Manutenzione del registro ───────────────────────────────

describe('manutenzione del registro', () => {
  test('al boot i run rimasti aperti si chiudono come interrotti', async () => {
    const name = `${PREFIX}interrupted`;
    await sql`INSERT INTO job_runs (job_name, started_at) VALUES (${name}, NOW() - INTERVAL '1 hour')`;
    const touched = await closeInterruptedRuns(new Date());
    assert.ok(touched.includes(name));
    const [row] = await runsOf(name);
    assert.equal(row.ok, false);
    assert.equal(row.details.interrupted, true);
    assert.match(row.error ?? '', /Interrotto/);
  });

  test('retention: ultime N righe più gli ultimi fallimenti, niente oltre 30 giorni salvo l\'ultima', async () => {
    const name = `${PREFIX}prune`;
    const old = `${PREFIX}prune-old`;
    // 8 run nelle ultime ore: dal più recente, ok, ko, ok, ko, ok, ko, ok, ko.
    for (let i = 0; i < 8; i++) {
      await sql`
        INSERT INTO job_runs (job_name, started_at, finished_at, ok, duration_ms)
        VALUES (${name}, NOW() - make_interval(mins => ${i * 10}), NOW() - make_interval(mins => ${i * 10}), ${i % 2 === 0}, 1)
      `;
    }
    // Job fermo da 40 giorni: resta solo l'ultima riga.
    for (const days of [40, 41, 42]) {
      await sql`
        INSERT INTO job_runs (job_name, started_at, finished_at, ok, duration_ms)
        VALUES (${old}, NOW() - make_interval(days => ${days}), NOW() - make_interval(days => ${days}), true, 1)
      `;
    }
    await pruneJobRuns({ keepPerJob: 3, keepFailures: 3 });
    const kept = await runsOf(name);
    // Le 3 più recenti (ok, ko, ok) più i fallimenti fino al terzo (ko a 30 e 50 minuti).
    assert.deepEqual(kept.map((r) => r.ok), [true, false, true, false, false]);
    const oldKept = await runsOf(old);
    assert.equal(oldKept.length, 1);
    assert.ok(Date.now() - oldKept[0].started_at.getTime() < 41 * 86_400_000);
  });
});

// ─── Pianificazione nel fuso di Roma ───────────────────────────────

describe('pianificazione Europe/Rome', () => {
  test('gli orari giornalieri sono ore di Roma, in ora solare e legale', () => {
    const nine = dailyAt(9);
    assert.equal(nextSlotAfter(nine, new Date('2026-12-03T05:00:00Z')).toISOString(), '2026-12-03T08:00:00.000Z');
    assert.equal(nextSlotAfter(nine, new Date('2026-07-03T05:00:00Z')).toISOString(), '2026-07-03T07:00:00.000Z');
    // Dopo l'ora di oggi: domani.
    assert.equal(nextSlotAfter(nine, new Date('2026-12-03T08:00:00Z')).toISOString(), '2026-12-04T08:00:00.000Z');
    assert.equal(previousSlot(nine, new Date('2026-12-03T07:59:00Z')).toISOString(), '2026-12-02T08:00:00.000Z');
  });

  test('cambio d\'ora: un solo slot al giorno anche per le 02:00', () => {
    const two = dailyAt(2);
    // Ora solare (25 ottobre 2026): le 02:00 esistono due volte.
    const autumn: string[] = [];
    let at = new Date('2026-10-23T12:00:00Z');
    for (let i = 0; i < 4; i++) {
      at = nextSlotAfter(two, at);
      autumn.push(`${romeDate(at)} ${at.toISOString()}`);
    }
    assert.deepEqual(autumn, [
      '2026-10-24 2026-10-24T00:00:00.000Z',
      '2026-10-25 2026-10-25T01:00:00.000Z',
      '2026-10-26 2026-10-26T01:00:00.000Z',
      '2026-10-27 2026-10-27T01:00:00.000Z',
    ]);
    // Ora legale (28 marzo 2027): le 02:00 non esistono, lo slot cade alle 01:00 CET.
    const spring: string[] = [];
    at = new Date('2027-03-26T12:00:00Z');
    for (let i = 0; i < 3; i++) {
      at = nextSlotAfter(two, at);
      spring.push(at.toISOString());
    }
    assert.deepEqual(spring, ['2027-03-27T01:00:00.000Z', '2027-03-28T00:00:00.000Z', '2027-03-29T00:00:00.000Z']);
  });

  test('settimanale nel giorno indicato e descrizioni in italiano', () => {
    const wed = weeklyAt(3, 4);
    // Giovedì 3 dicembre 2026 → mercoledì 9 dicembre alle 04:00 di Roma.
    assert.equal(nextSlotAfter(wed, new Date('2026-12-03T12:00:00Z')).toISOString(), '2026-12-09T03:00:00.000Z');
    assert.equal(previousSlot(wed, new Date('2026-12-03T12:00:00Z')).toISOString(), '2026-12-02T03:00:00.000Z');
    assert.equal(describeSchedule(wed), 'Ogni mercoledì alle 04:00');
    assert.equal(describeSchedule(dailyAt(9)), 'Ogni giorno alle 09:00');
    assert.equal(describeSchedule(every(30_000)), 'Ogni 30 secondi');
    assert.equal(describeSchedule(every(60_000)), 'Ogni minuto');
    assert.equal(describeSchedule(every(15 * 60_000)), 'Ogni 15 minuti');
    assert.equal(describeSchedule(every(6 * 3_600_000)), 'Ogni 6 ore');
    assert.equal(describeSchedule(every(7 * 86_400_000)), 'Ogni 7 giorni');
  });
});

// ─── Recupero all'avvio ───────────────────────────────

describe('recupero all\'avvio', () => {
  // Registro già attivo prima dello slot (run dei giorni precedenti).
  const none: SlotHistory = { ran: false, succeeded: false, recordedBefore: true };
  const failed: SlotHistory = { ran: true, succeeded: false, recordedBefore: true };
  const succeeded: SlotHistory = { ran: true, succeeded: true, recordedBefore: true };
  // Primo deploy del registro: nessuna riga, né prima né dopo lo slot.
  const firstDeploy: SlotHistory = { ran: false, succeeded: false, recordedBefore: false };
  const at = (time: string, date = '2026-12-03') => new Date(romeIso(date, time));
  const decide = (opts: {
    schedule?: Parameters<typeof decideCatchUp>[0]['schedule'];
    policy?: Parameters<typeof decideCatchUp>[0]['policy'];
    now: Date;
    history?: SlotHistory;
  }) => {
    const asked: Date[] = [];
    return decideCatchUp({
      schedule: opts.schedule ?? dailyAt(9),
      policy: opts.policy ?? { mode: 'if-no-success', note: '' },
      now: opts.now,
      history: async (since) => {
        asked.push(since);
        return opts.history ?? none;
      },
    }).then((d) => ({ ...d, asked }));
  };

  test('job idempotente: rifatto se oggi non è riuscito', async () => {
    const missed = await decide({ now: at('10:30') });
    assert.equal(missed.run, true);
    assert.equal(missed.reason, 'missed');
    assert.equal(missed.slot?.toISOString(), romeIso('2026-12-03', '09:00'));
    // La storia si legge dallo slot (meno un minuto di margine).
    assert.equal(missed.asked[0].toISOString(), new Date(Date.parse(romeIso('2026-12-03', '09:00')) - 60_000).toISOString());
    assert.equal((await decide({ now: at('10:30'), history: failed })).run, true);
    const done = await decide({ now: at('10:30'), history: succeeded });
    assert.deepEqual([done.run, done.reason], [false, 'already-succeeded']);
  });

  test('riavvio prima dell\'ora del job: ci pensa la pianificazione', async () => {
    const early = await decide({ now: at('08:59') });
    assert.deepEqual([early.run, early.reason], [false, 'slot-not-today']);
    assert.equal(early.asked.length, 0, 'nessuna lettura del registro');
  });

  test('job che inviano: rifatto solo se oggi non è mai partito', async () => {
    const policy = { mode: 'if-not-run' as const, withinHours: 10, note: '' };
    assert.equal((await decide({ policy, now: at('11:00') })).run, true);
    const partial = await decide({ policy, now: at('11:00'), history: failed });
    assert.deepEqual([partial.run, partial.reason], [false, 'already-ran']);
    const late = await decide({ policy, now: at('19:30') });
    assert.deepEqual([late.run, late.reason], [false, 'too-late']);
    // Primo deploy: lo scheduler di prima potrebbe averlo già eseguito, non si rischia un secondo invio.
    const unknown = await decide({ policy, now: at('11:00'), history: firstDeploy });
    assert.deepEqual([unknown.run, unknown.reason], [false, 'no-history']);
    // Per i job idempotenti invece si recupera comunque.
    assert.equal((await decide({ now: at('11:00'), history: firstDeploy })).run, true);
  });

  test('mai per i job esclusi e per quelli a intervallo', async () => {
    const never = await decide({ policy: { mode: 'never', note: '' }, now: at('10:00') });
    assert.deepEqual([never.run, never.reason], [false, 'policy-never']);
    const noPolicy = await decideCatchUp({ schedule: dailyAt(9), policy: undefined, now: at('10:00'), history: async () => none });
    assert.deepEqual([noPolicy.run, noPolicy.reason], [false, 'no-policy']);
    const interval = await decide({ schedule: every(60_000), now: at('10:00') });
    assert.deepEqual([interval.run, interval.reason], [false, 'not-calendar']);
  });

  test('settimanale: recupera l\'ultimo slot della settimana', async () => {
    // Venerdì 4 dicembre 2026, slot di mercoledì 2 alle 04:00.
    const weekly = await decide({ schedule: weeklyAt(3, 4), now: at('10:00', '2026-12-04') });
    assert.equal(weekly.run, true);
    assert.equal(weekly.slot?.toISOString(), romeIso('2026-12-02', '04:00'));
  });

  test('piano dello scheduler letto dal registro (job veri, giorno del 2031)', async () => {
    const day = '2031-03-12';
    const insert = async (job: string, time: string, ok: boolean, date = day) => {
      await sql`
        INSERT INTO job_runs (job_name, started_at, finished_at, ok, duration_ms, details)
        VALUES (${job}, ${romeIso(date, time)}, ${romeIso(date, time)}, ${ok}, 1, '{"trigger":"schedule"}'::jsonb)
      `;
    };
    // Run di ieri: il registro era già attivo per i job che inviano.
    for (const job of ['dunning-engine', 'kb-s4-sync', 'daily-digest']) await insert(job, '09:00', true, '2031-03-11');
    await insert('dunning-engine', '09:00', false); // partito e fallito: niente secondo giro di email
    await insert('quote-expiry', '00:00', false); // idempotente e fallito: si rifà
    await insert('data-retention', '05:00', true); // riuscito
    await insert('analytics-retention', '02:30', true); // riuscito ma prima dello slot delle 03:00
    // Riga a sé (problema fuori dal run): non conta come run.
    await sql`
      INSERT INTO job_runs (job_name, started_at, finished_at, ok, duration_ms, details)
      VALUES ('kb-s4-sync', ${romeIso(day, '07:30')}, ${romeIso(day, '07:30')}, false, 0, '{"standalone":true}'::jsonb)
    `;

    const plan = new Map((await catchUpPlan(new Date(romeIso(day, '10:00')))).map((p) => [p.name, p.decision]));
    const reason = (name: string) => `${plan.get(name)?.run}:${plan.get(name)?.reason}`;
    assert.equal(reason('dunning-engine'), 'false:already-ran');
    assert.equal(reason('quote-expiry'), 'true:missed');
    assert.equal(reason('data-retention'), 'false:already-succeeded');
    assert.equal(reason('analytics-retention'), 'true:missed');
    assert.equal(reason('kb-s4-sync'), 'true:missed');
    assert.equal(reason('daily-digest'), 'true:missed'); // 08:00 + 4 ore: ancora in tempo
    assert.equal(reason('domain-alerts'), 'false:no-history'); // mai registrato: non si sa se è già partito
    assert.equal(reason('marketing-audience-sync'), 'true:missed'); // idempotente: si recupera anche senza storia
    assert.equal(reason('calendar-audit'), 'false:policy-never');
    assert.equal(reason('calendar-shadow-nightly'), 'false:policy-never');
    // Ogni job a orario fisso ha una scelta esplicita e motivata.
    for (const job of listCronJobs()) {
      if (job.schedule.kind === 'daily' || job.schedule.kind === 'weekly') {
        assert.ok(job.catchUp?.note, `${job.name}: politica di recupero documentata`);
      }
    }
    // Alle 13 il riepilogo del mattino non si recupera più.
    const afternoon = new Map((await catchUpPlan(new Date(romeIso(day, '13:00')))).map((p) => [p.name, p.decision]));
    assert.equal(afternoon.get('daily-digest')?.reason, 'too-late');
  });
});

// ─── Stato ───────────────────────────────

describe('stato di un job', () => {
  const now = new Date(romeIso('2026-12-03', '10:00'));

  test('in ritardo: intervallo oltre due volte, orario fisso senza run dallo slot', () => {
    const fiveMin = every(5 * 60_000);
    assert.equal(isJobLate(fiveMin, new Date(now.getTime() - 14 * 60_000), now), false);
    assert.equal(isJobLate(fiveMin, new Date(now.getTime() - 16 * 60_000), now), true);
    // Slot delle 9: run di ieri → in ritardo; run di oggi → no; slot da meno di 30 minuti → no.
    assert.equal(isJobLate(dailyAt(9), new Date(romeIso('2026-12-02', '09:00')), now), true);
    assert.equal(isJobLate(dailyAt(9), new Date(romeIso('2026-12-03', '09:00')), now), false);
    assert.equal(isJobLate(dailyAt(9, 45), new Date(romeIso('2026-12-02', '09:45')), now), false);
  });

  test('priorità: in corso, mai eseguito, errore, in ritardo, ok', () => {
    const recent = { started_at: new Date(now.getTime() - 60_000), ok: true };
    const schedule = every(5 * 60_000);
    assert.equal(computeJobStatus({ schedule, running: true, lastRun: null, now }), 'running');
    assert.equal(computeJobStatus({ schedule, running: false, lastRun: null, now }), 'never');
    assert.equal(computeJobStatus({ schedule, running: false, lastRun: { ...recent, ok: false }, now }), 'error');
    assert.equal(computeJobStatus({ schedule, running: false, lastRun: { started_at: new Date(now.getTime() - 3_600_000), ok: true }, now }), 'late');
    assert.equal(computeJobStatus({ schedule, running: false, lastRun: recent, now }), 'ok');
  });
});

// ─── API ───────────────────────────────

describe('GET /api/system/jobs', () => {
  test('solo admin', async () => {
    assert.equal((await api.get('/api/system/jobs')).status, 401);
    assert.equal((await api.get('/api/system/jobs/mail-sync/runs')).status, 401);
  });

  test('un elemento per job con pianificazione, esito e prossimo avvio', async () => {
    const ok = await runCronJobNow('analytics-partition-maintenance');
    realRunIds.push(ok!.runId!);
    const failing = `${PREFIX}api-failing`;
    await recordJobRun(failing, async () => {
      reportJobProblem(failing, 'Email non inviata');
    });
    await recordJobRun(failing, async () => {
      throw new Error('IMAP: autenticazione rifiutata');
    });

    const res = await api.get('/api/system/jobs', { auth: 'admin' });
    assert.equal(res.status, 200, res.text);
    const body = res.json;
    assert.equal(body.timezone, 'Europe/Rome');
    assert.equal(typeof body.generated_at, 'string');
    assert.deepEqual(Object.keys(body.engine).sort(), ['running', 'started_at']);
    assert.equal(body.engine.running, false, 'nei test lo scheduler non è avviato');

    const byName = new Map<string, any>(body.jobs.map((j: any) => [j.name, j])); // eslint-disable-line @typescript-eslint/no-explicit-any
    for (const def of listCronJobs()) assert.ok(byName.has(def.name), `manca ${def.name}`);

    const expectedKeys = [
      'catch_up', 'consecutive_failures', 'enabled', 'label', 'last_failure', 'last_run', 'last_success',
      'name', 'next_run_at', 'running', 'schedule', 'status',
    ];
    for (const job of body.jobs) {
      assert.deepEqual(Object.keys(job).sort(), expectedKeys, job.name);
      assert.ok(['ok', 'error', 'never', 'late', 'running'].includes(job.status), `${job.name}: ${job.status}`);
      assert.equal(typeof job.schedule.description, 'string');
    }

    const partitions = byName.get('analytics-partition-maintenance');
    assert.equal(partitions.status, 'ok');
    assert.equal(partitions.last_run.ok, true);
    assert.equal(partitions.last_run.trigger, 'manual');
    assert.ok(partitions.last_success.started_at);
    assert.equal(partitions.consecutive_failures, 0);
    assert.deepEqual(partitions.schedule, {
      kind: 'daily', description: 'Ogni giorno alle 02:00', timezone: 'Europe/Rome', every_ms: null, hour: 2, minute: 0, weekday: null,
    });
    assert.equal(partitions.catch_up.mode, 'if-no-success');
    // Prossimo avvio: le 02:00 di Roma dopo adesso.
    const next = new Date(partitions.next_run_at);
    assert.ok(next.getTime() > Date.now());
    assert.equal(next.toISOString(), nextSlotAfter(dailyAt(2), new Date(Date.parse(body.generated_at))).toISOString());

    const dunning = byName.get('dunning-engine');
    assert.equal(dunning.schedule.hour, 9);
    assert.deepEqual([dunning.catch_up.mode, dunning.catch_up.within_hours], ['if-not-run', 10]);

    const events = byName.get('workflow-eventi');
    assert.equal(events.schedule.kind, 'event');
    assert.equal(events.schedule.description, 'Su evento');

    // Job con righe recenti ma fuori dallo scheduler: elencato, con l'errore e i fallimenti di fila.
    const bad = byName.get(failing);
    assert.equal(bad.status, 'error');
    assert.equal(bad.consecutive_failures, 2);
    assert.equal(bad.last_run.error, 'IMAP: autenticazione rifiutata');
    assert.equal(bad.last_failure.error, 'IMAP: autenticazione rifiutata');
    assert.equal(bad.last_success, null);
  });

  test('storico di un job: ordine, limite, errori di input', async () => {
    const name = `${PREFIX}history`;
    for (let i = 0; i < 3; i++) await recordJobRun(name, async () => {});
    const res = await api.get(`/api/system/jobs/${name}/runs`, { auth: 'admin', query: { limit: 2 } });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.job, name);
    assert.equal(res.json.runs.length, 2);
    const [a, b] = res.json.runs;
    assert.ok(a.started_at >= b.started_at);
    assert.deepEqual(Object.keys(a).sort(), ['details', 'duration_ms', 'error', 'finished_at', 'id', 'ok', 'started_at', 'trigger']);

    // Job registrato senza run: 200 con lista vuota; sconosciuto: 404.
    const empty = await api.get('/api/system/jobs/workflow-eventi/runs', { auth: 'admin' });
    assert.equal(empty.status, 200);
    assert.ok(Array.isArray(empty.json.runs));
    assert.equal((await api.get('/api/system/jobs/tst-jobs-mai-visto/runs', { auth: 'admin' })).status, 404);
    assert.equal((await api.get('/api/system/jobs/Nome%20Strano/runs', { auth: 'admin' })).status, 400);
    assert.equal((await api.get(`/api/system/jobs/${name}/runs`, { auth: 'admin', query: { limit: 0 } })).status, 400);
    const capped = await api.get(`/api/system/jobs/${name}/runs`, { auth: 'admin', query: { limit: 10_000 } });
    assert.equal(capped.json.limit, 200);
  });
});
