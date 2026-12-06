import { Hono } from 'hono';
import { sql } from '../db';
import { getCapacityWeeks } from '../lib/calendar/capacity';

/**
 * Resta solo la capacità della settimana (widget della Home e contratto
 * capacity-and-slots). Gli altri endpoint della dashboard (counts, revenue,
 * activity, expiring-domains, collaborators-summary, task-stats,
 * entity-timeseries, quotes-summary) non li chiamava nessuna pagina: la Home
 * legge /api/home, i KPI dei soldi /api/money.
 */
export const dashboard = new Hono();

dashboard.get('/capacity-week', async (c) => {
  const nowIso = new Date().toISOString();
  const capacity = (await getCapacityWeeks(nowIso, nowIso))[0];
  const billableRows = await sql<Array<{ billable_minutes: number | string }>>`
    SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (
      LEAST(end_time, ${capacity.weekEndIso}::timestamptz) - GREATEST(start_time, ${capacity.weekStartIso}::timestamptz)
    )) / 60), 0)::int AS billable_minutes
    FROM time_entries
    WHERE is_billable = true
      AND end_time IS NOT NULL
      AND start_time < ${capacity.weekEndIso}::timestamptz
      AND end_time > ${capacity.weekStartIso}::timestamptz
  `;

  const hoursAvailable = capacity.hoursAvailable;
  const totalMinutes = capacity.minutesUsed;
  const hoursPlanned = Math.round((totalMinutes / 60) * 100) / 100;
  const ratio = hoursAvailable > 0 ? hoursPlanned / hoursAvailable : 0;

  let status: 'light' | 'optimal' | 'overbooked';
  if (ratio < 0.8) status = 'light';
  else if (ratio <= 1.0) status = 'optimal';
  else status = 'overbooked';

  const breakdown = [
    {
      source: 'time_entries',
      hours: Math.round((capacity.timeEntryMinutes / 60) * 100) / 100,
      count: capacity.timeEntryCount,
    },
    {
      source: 'calendar:booking',
      hours: Math.round((capacity.bookingMinutes / 60) * 100) / 100,
      count: capacity.bookingCount,
    },
    ...Object.entries(capacity.calendarBySource).map(([source, row]) => ({
      source: `calendar:${source}`,
      hours: Math.round((row.minutes / 60) * 100) / 100,
      count: row.count,
    })),
  ];

  return c.json({
    week_start: capacity.weekStartIso.slice(0, 10),
    week_end: new Date(new Date(capacity.weekEndIso).getTime() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    hours_planned: hoursPlanned,
    hours_available: hoursAvailable,
    ratio: Math.round(ratio * 100) / 100,
    status,
    billable_hours: Math.round((Number(billableRows[0]?.billable_minutes ?? 0) / 60) * 100) / 100,
    running_timers: capacity.runningTimers,
    breakdown,
  });
});
