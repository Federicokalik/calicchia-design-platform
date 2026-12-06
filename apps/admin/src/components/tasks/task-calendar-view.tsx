import { useMemo } from 'react';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import interactionPlugin from '@fullcalendar/interaction';
import type { EventClickArg, EventInput } from '@fullcalendar/core';
import type { ProjectTask } from '@/types/projects';
import { statusCssColor, statusMeta } from '@/lib/status';

interface TaskCalendarViewProps {
  tasks: ProjectTask[];
  onItemClick?: (task: ProjectTask) => void;
}

export function TaskCalendarView({ tasks, onItemClick }: TaskCalendarViewProps) {
  const events: EventInput[] = useMemo(() => {
    return tasks
      .filter((t) => t.due_date)
      .map((t) => {
        const { variant } = statusMeta('task', t.status);
        return {
          id: t.id,
          title: t.title,
          start: t.due_date!,
          allDay: true,
          backgroundColor: statusCssColor(variant, 'soft'),
          borderColor: statusCssColor(variant),
          textColor: statusCssColor(variant, 'foreground'),
          extendedProps: { task: t },
        };
      });
  }, [tasks]);

  const handleEventClick = (info: EventClickArg) => {
    const task = info.event.extendedProps.task as ProjectTask | undefined;
    if (task && onItemClick) onItemClick(task);
  };

  return (
    <div className="rounded-md border bg-card p-3 fc-themed">
      <FullCalendar
        plugins={[dayGridPlugin, timeGridPlugin, interactionPlugin]}
        initialView="dayGridMonth"
        headerToolbar={{
          left: 'prev,next today',
          center: 'title',
          right: 'dayGridMonth,timeGridWeek',
        }}
        locale="it"
        firstDay={1}
        height="auto"
        events={events}
        eventClick={handleEventClick}
        eventDisplay="block"
        dayMaxEvents={4}
        buttonText={{
          today: 'Oggi',
          month: 'Mese',
          week: 'Settimana',
        }}
        noEventsText="Nessun task con scadenza"
      />
    </div>
  );
}
