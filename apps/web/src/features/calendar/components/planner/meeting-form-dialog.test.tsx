// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMeetingBodySchema,
  ui,
  type Meeting,
  type MeetingAvailabilityBody,
} from '@nodus/contracts';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { useAuthStore } from '../../../../shared/auth-store.js';
import { tripFields } from '../../../../shared/mocks/data/calendar.js';
import { demoCustomFieldDefinitions } from '../../../../shared/mocks/data/custom-fields.js';
import {
  currentAuthUser,
  demoUserListItems,
  userIds,
  userRef,
} from '../../../../shared/mocks/data/users.js';
import { meetingHandlers } from '../../api/mocks/meetings-handlers.js';
import { meetingsStore as store } from '../../api/mocks/meetings-mock-data.js';
import { currentActor, resourcesHandlers } from '../../api/mocks/resources-handlers.js';
import { MOCK_RESOURCE_IDS } from '../../api/mocks/resources-mock-store.js';
import { slotAt } from '../../lib/meeting-calendar.js';
import { meetingDraft, sameRecurrence } from '../../lib/meeting-draft.js';
import { MeetingFormDialog } from './meeting-form-dialog.js';

const t = ui.calendar.meetings;
const server = setupServer(
  ...meetingHandlers,
  ...resourcesHandlers,
  http.get('/api/v1/directory/users', () =>
    HttpResponse.json({ items: demoUserListItems, nextCursor: null }),
  ),
  http.get('/api/v1/custom-fields/definitions', () =>
    HttpResponse.json(demoCustomFieldDefinitions.filter((d) => d.bindings.resourceTypeIds.length)),
  ),
);
const interval = slotAt('2032-03-01', 600);
const first = userRef(userIds.voronina);
const onSaved = vi.fn<(meeting: Meeting) => void>();
let client: QueryClient;

beforeAll(() => {
  server.listen({ onUnhandledRequest: 'error' });
  globalThis.ResizeObserver ??= class {
    observe() {}
    disconnect() {}
    unobserve() {}
  };
  Element.prototype.scrollIntoView ??= () => undefined;
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => undefined;
  Element.prototype.releasePointerCapture ??= () => undefined;
});
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  useAuthStore.setState({ user: { ...currentAuthUser, modules: ['calendar'] } });
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  client.clear();
  server.resetHandlers();
});
afterAll(() => {
  server.close();
  useAuthStore.setState({ user: null });
});

function form(guest = false) {
  render(
    <QueryClientProvider client={client}>
      <MeetingFormDialog
        interval={interval}
        initialGuest={guest ? first : null}
        onClose={vi.fn()}
        onSaved={onSaved}
      />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByLabelText(t.meetingName), { target: { value: 'Рабочий выезд' } });
  return screen.getByRole('button', { name: t.create }) as HTMLButtonElement;
}

it('занятость учитывает подтверждённое отсутствие, выбранное окно переносит обе границы', async () => {
  const next = slotAt('2032-03-02', 540);
  server.use(
    http.post('/api/v1/calendar/availability', async ({ request }) => {
      const q = (await request.json()) as MeetingAvailabilityBody;
      return HttpResponse.json({
        users: [
          {
            userId: first.id,
            busy: [slotAt('2032-03-01', 480)],
            absences: [{ ...interval, type: 'vacation', endDate: '2032-03-01' }],
          },
        ],
        resources: [],
        suggestedSlots: q.startsAt === interval.startsAt ? [next] : [],
      });
    }),
  );
  const submit = form(true);
  expect(await screen.findByText(/В отпуске/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '09:00–10:00' }));
  await screen.findByText(t.noWindows);
  expect(screen.queryByText(/В отпуске/)).toBeNull();
  fireEvent.click(submit);
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0]?.[0]).toMatchObject({
    ...next,
    attendees: [{ user: { id: currentAuthUser.id } }, { user: { id: first.id } }],
  });
});

it('переговорные сразу в списке, автомобили открываются по типу; водитель, обязательная форма и обе брони привязаны', async () => {
  const submit = form();
  fireEvent.click(await screen.findByLabelText(t.addResource));
  expect(screen.queryByRole('option', { name: /VW Transporter/ })).toBeNull();
  fireEvent.click(await screen.findByRole('option', { name: /Конференц-зал/ }));
  fireEvent.click(screen.getByRole('option', { name: 'Автомобили' }));
  fireEvent.click(screen.getByRole('option', { name: /VW Transporter/ }));
  const address = await screen.findByText(/Куда \(адрес\)/);
  expect(submit.disabled).toBe(true);
  fireEvent.change(within(address.parentElement!).getByRole('textbox'), {
    target: { value: 'ул. Инженерная, 1' },
  });
  expect(screen.getByText(t.anyFree)).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox', { name: /Со связанным ресурсом/ }));
  expect(screen.getByText(t.selfDrive)).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox', { name: /Со связанным ресурсом/ }));
  await screen.findAllByText(t.resourceFree);
  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0]?.[0].resources).toMatchObject([
    { resourceId: MOCK_RESOURCE_IDS.confHall11, status: 'confirmed' },
    {
      resourceId: MOCK_RESOURCE_IDS.transporter,
      customFields: { [tripFields[0].id]: 'ул. Инженерная, 1' },
      linkedChildBooking: { resourceId: MOCK_RESOURCE_IDS.driverMain },
    },
  ]);
});

it('правка повторяющейся встречи спрашивает охват при сохранении: «Эту и последующие» не трогает прошедшие', async () => {
  const day = (date: number) => slotAt(`2032-05-0${date}`, 600);
  const series = store.create(currentActor(), {
    ...meetingDraft(day(3)),
    title: 'Планёрка',
    recurrence: { frequency: 'daily', interval: 1, count: 3 },
  });
  const second = store.detail(currentActor(), series.id, day(4).startsAt) as Meeting;
  render(
    <QueryClientProvider client={client}>
      <MeetingFormDialog meeting={second} interval={second} onClose={vi.fn()} onSaved={onSaved} />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByLabelText(t.meetingName), { target: { value: 'Летучка' } });
  fireEvent.pointerDown(screen.getByRole('button', { name: t.save }));
  expect(await screen.findByText(t.seriesEdit)).toBeTruthy();
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
    t.scope.this,
    t.scope.following,
    t.scope.all,
  ]);
  expect(onSaved).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('menuitem', { name: t.scope.following }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  const titles = store
    .window({ from: day(3).startsAt, to: day(6).startsAt })
    .map((entry) => entry.body.title);
  expect(titles).toEqual(['Планёрка', 'Летучка', 'Летучка']);
  // Новое правило повтора к одной встрече не применить: «Только эту» тогда не предлагается.
  const rule = { frequency: 'weekly', interval: 1 } as const;
  expect(sameRecurrence({ interval: 1, frequency: 'weekly', until: undefined }, rule)).toBe(true);
  expect(sameRecurrence({ ...rule, until: day(9).startsAt }, rule)).toBe(false);
  expect(sameRecurrence(null, rule)).toBe(false);
});

it('перенос одного вхождения серии позже recurrence.until сохраняется в режиме «Только эту встречу»', async () => {
  const day = (date: number) => slotAt(`2032-05-0${date}`, 600);
  const series = store.create(currentActor(), {
    ...meetingDraft(day(3)),
    title: 'Ежедневка с границей',
    recurrence: { frequency: 'daily', interval: 1, until: day(5).endsAt },
  });
  const moved = day(8);
  render(
    <QueryClientProvider client={client}>
      <MeetingFormDialog meeting={series} interval={moved} onClose={vi.fn()} onSaved={onSaved} />
    </QueryClientProvider>,
  );
  fireEvent.pointerDown(screen.getByRole('button', { name: t.save }));
  expect(await screen.findByText(t.seriesEdit)).toBeTruthy();
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([t.scope.this]);
  fireEvent.click(screen.getByRole('menuitem', { name: t.scope.this }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0]?.[0]).toMatchObject({
    startsAt: moved.startsAt,
    endsAt: moved.endsAt,
  });
});

it('принимает ссылку в описании, взаимоисключает личное и общее, сохраняет день и напоминания', async () => {
  const submit = form();
  const description = 'Согласуем выезд\nhttps://meet.example.com/1';
  fireEvent.change(screen.getByLabelText(t.description), { target: { value: description } });
  fireEvent.click(screen.getByRole('checkbox', { name: /Личное/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /Событие компании/ }));
  expect(screen.getByRole('checkbox', { name: /Личное/ }).getAttribute('aria-checked')).toBe(
    'false',
  );
  fireEvent.click(screen.getByRole('checkbox', { name: t.allDay }));
  fireEvent.click(screen.getByLabelText(t.addReminder));
  fireEvent.click(submit);
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0]?.[0]).toMatchObject({
    title: 'Рабочий выезд',
    isCompanyEvent: true,
    visibility: 'default',
    allDay: true,
    startsAt: '2032-02-29T21:00:00.000Z',
    endsAt: '2032-03-01T21:00:00.000Z',
    description,
    reminderMinutes: [15, 60],
  });
});

it('пользователь без права публикации не видит переключатель, при отказе сервера форма не теряется', async () => {
  useAuthStore.setState({ user: { ...currentAuthUser, permissions: [], modules: ['calendar'] } });
  server.use(
    http.post('/api/v1/calendar/events', async ({ request }) => {
      const body = createMeetingBodySchema.parse(await request.json());
      return HttpResponse.json(
        { message: body.title, code: 'RESOURCE_BOOKING_CONFLICT' },
        { status: 409 },
      );
    }),
  );
  const submit = form();
  expect(screen.queryByText(t.companyEvent)).toBeNull();
  fireEvent.click(submit);
  expect(await screen.findByText(t.resourceConflict)).toBeTruthy();
  expect(screen.getByDisplayValue('Рабочий выезд')).toBeTruthy();
  expect(onSaved).not.toHaveBeenCalled();
});
