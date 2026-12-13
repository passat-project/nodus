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
import { resourcesHandlers } from '../../api/mocks/resources-handlers.js';
import { MOCK_RESOURCE_IDS } from '../../api/mocks/resources-mock-store.js';
import { slotAt } from '../../lib/meeting-calendar.js';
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

it('переговорные сразу в списке, автомобиль раскрывает водителя и обязательную форму; обе брони привязаны', async () => {
  const submit = form();
  fireEvent.click(await screen.findByLabelText(t.addResource));
  expect(screen.queryByRole('option', { name: /VW Transporter/ })).toBeNull();
  fireEvent.click(await screen.findByRole('option', { name: /Конференц-зал/ }));
  fireEvent.click(screen.getByLabelText(t.addResource));
  fireEvent.click(screen.getByRole('option', { name: 'Автомобили' }));
  fireEvent.click(screen.getByRole('option', { name: /VW Transporter/ }));
  const address = await screen.findByText(/Куда \(адрес\)/);
  expect(submit.disabled).toBe(true);
  fireEvent.change(within(address.parentElement!).getByRole('textbox'), {
    target: { value: 'ул. Инженерная, 1' },
  });
  expect(screen.getByText(t.anyFree)).toBeTruthy();
  fireEvent.click(screen.getByRole('switch', { name: /Со связанным ресурсом/ }));
  expect(screen.getByText(t.selfDrive)).toBeTruthy();
  fireEvent.click(screen.getByRole('switch', { name: /Со связанным ресурсом/ }));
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

it('проект выбирается только по желанию и попадает в сохранённую встречу', async () => {
  useAuthStore.setState({ user: { ...currentAuthUser, modules: ['calendar', 'projects'] } });
  const project = { id: crypto.randomUUID(), name: 'Проект корпуса', code: null, color: 'blue' };
  server.use(
    http.get('/api/v1/projects', () => HttpResponse.json({ items: [project], nextCursor: null })),
  );
  const submit = form();
  expect(submit.disabled).toBe(false);
  expect(screen.queryByLabelText(t.project)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: t.linkProject }));
  fireEvent.click(await screen.findByRole('option', { name: /Проект корпуса/ }));
  expect(screen.getByLabelText(t.project).textContent).toContain(project.name);
  fireEvent.click(submit);
  await waitFor(() => expect(onSaved.mock.calls[0]?.[0].projectId).toBe(project.id));
});

it('принимает ссылку в описании, взаимоисключает личное и общее, сохраняет день и напоминания', async () => {
  const submit = form();
  const description = 'Согласуем выезд\nhttps://meet.example.com/1';
  fireEvent.change(screen.getByLabelText(t.description), { target: { value: description } });
  fireEvent.click(screen.getByRole('switch', { name: /Личное/ }));
  fireEvent.click(screen.getByRole('switch', { name: /Событие компании/ }));
  expect(screen.getByRole('switch', { name: /Личное/ }).getAttribute('aria-checked')).toBe('false');
  fireEvent.click(screen.getByRole('switch', { name: t.allDay }));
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
