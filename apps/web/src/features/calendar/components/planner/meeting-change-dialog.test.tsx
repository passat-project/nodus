// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ui, type Meeting, type MeetingInterval } from '@nodus/contracts';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { api } from '../../../../shared/api-client.js';
import { useAuthStore } from '../../../../shared/auth-store.js';
import { currentAuthUser, userIds } from '../../../../shared/mocks/data/users.js';
import { meetingHandlers } from '../../api/mocks/meetings-handlers.js';
import { resourcesHandlers } from '../../api/mocks/resources-handlers.js';
import { MOCK_RESOURCE_IDS } from '../../api/mocks/resources-mock-store.js';
import { slotAt } from '../../lib/meeting-calendar.js';
import { meetingDraft } from '../../lib/meeting-draft.js';
import { MeetingChangeDialog } from './meeting-change-dialog.js';

const t = ui.calendar.meetings;
const server = setupServer(...meetingHandlers, ...resourcesHandlers);
const onClose = vi.fn();
const room = {
  resourceId: MOCK_RESOURCE_IDS.confHall11,
  withLinked: false,
  linkedResourceId: null,
  customFields: {},
};
let client: QueryClient;

beforeAll(() => {
  server.listen({ onUnhandledRequest: 'error' });
  globalThis.ResizeObserver ??= class {
    observe() {}
    disconnect() {}
    unobserve() {}
  };
});
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  useAuthStore.setState({ user: { ...currentAuthUser, modules: ['calendar'] } });
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  client.clear();
});
afterAll(() => {
  server.close();
  useAuthStore.setState({ user: null });
});

const create = (period: MeetingInterval, extra: object = {}) =>
  api<Meeting>('/calendar/events', {
    method: 'POST',
    body: { ...meetingDraft(period), title: 'Перенос', conflictPolicy: 'fail', ...extra },
  });
const saved = (id: string) => api<Meeting>(`/calendar/events/${id}`);

function dialog(item: Meeting, interval: MeetingInterval) {
  render(
    <QueryClientProvider client={client}>
      <MeetingChangeDialog change={{ item, interval }} onClose={onClose} />
    </QueryClientProvider>,
  );
  return screen.getByRole('button', { name: t.apply }) as HTMLButtonElement;
}

it('перенос показывает занятость участников на новое время и сохраняет его после подтверждения', async () => {
  const meeting = await create(slotAt('2032-04-05', 600), { attendeeIds: [userIds.voronina] });
  const target = slotAt('2032-04-07', 600);
  const apply = dialog(meeting, target);
  expect(await screen.findByText(t.availability)).toBeTruthy();
  expect(await screen.findByText(t.organizer)).toBeTruthy();
  expect(document.querySelectorAll('[data-availability-row]')).toHaveLength(2);
  fireEvent.click(apply);
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(await saved(meeting.id)).toMatchObject(target);
});

it('перенос повторяющейся встречи спрашивает охват: «Всю серию» сдвигает каждый день', async () => {
  const meeting = await create(slotAt('2032-04-19', 600), {
    recurrence: { frequency: 'daily', interval: 1, count: 3 },
  });
  const apply = dialog(meeting, slotAt('2032-04-19', 780));
  await screen.findByText(t.availability);
  fireEvent.pointerDown(apply);
  expect(await screen.findByText(t.seriesMove)).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('menuitem', { name: t.scope.all }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  const list = await api<{ items: Meeting[] }>(
    `/calendar/events?view=week&from=${slotAt('2032-04-19', 0).startsAt}&to=${slotAt('2032-04-23', 0).startsAt}`,
  );
  expect(list.items.filter((item) => item.id === meeting.id).map((item) => item.startsAt)).toEqual(
    ['2032-04-19', '2032-04-20', '2032-04-21'].map((date) => slotAt(date, 780).startsAt),
  );
});

it('занятый ресурс не даёт применить перенос, пока время не сдвинуто на свободное', async () => {
  await create(slotAt('2032-04-14', 600), { resources: [room] });
  const meeting = await create(slotAt('2032-04-12', 600), { resources: [room] });
  const apply = dialog(meeting, slotAt('2032-04-14', 600));
  // Под нагрузкой test:coverage проверка конфликта ресурса через MSW может превысить 1000 мс (флаки-фикс, #1968).
  expect(await screen.findByText(t.resourceConflict, {}, { timeout: 5000 })).toBeTruthy();
  expect(apply.disabled).toBe(true);
  const chip = screen.getByRole('button', { name: new RegExp(t.moveTime) });
  for (let step = 0; step < 4; step++) fireEvent.keyDown(chip, { key: 'ArrowRight' });
  await waitFor(() => expect(apply.disabled).toBe(false), { timeout: 5000 });
  expect(screen.queryByText(t.resourceConflict)).toBeNull();
  fireEvent.click(apply);
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(await saved(meeting.id)).toMatchObject(slotAt('2032-04-14', 660));
});
