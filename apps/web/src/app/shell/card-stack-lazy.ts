import { lazy } from 'react';

/** Ленивые тела карточек стека (`CardStackHost`): удерживают стартовый чанк SPA в бюджете (#1432). */
export const LazyKbProjectTab = lazy(() =>
  import('../../features/kb/components/kb-project-tab.js').then((m) => ({
    default: m.KbProjectTab,
  })),
);

export const LazyTaskCard = lazy(() =>
  import('../../features/tasks/components/task-card.js').then((m) => ({
    default: m.TaskCard,
  })),
);

export const LazyMeetingCard = lazy(() =>
  import('../../features/calendar/components/card/meeting-card.js').then((m) => ({
    default: m.MeetingCard,
  })),
);

export const LazyBookingCard = lazy(() =>
  import('../../features/calendar/components/card/booking-card.js').then((m) => ({
    default: m.BookingCard,
  })),
);

export const LazyEmployeeCard = lazy(() =>
  import('../../features/directory/components/employee-card.js').then((m) => ({
    default: m.EmployeeCard,
  })),
);

export const LazyCounterpartyCard = lazy(() =>
  import('../../features/crm/components/counterparty-card.js').then((m) => ({
    default: m.CounterpartyCard,
  })),
);
