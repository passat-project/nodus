// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ui, type CreateMeetingBody, type Meeting } from '@nodus/contracts';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { useAuthStore } from '../../../../shared/auth-store.js';
import { registerCardBridge } from '../../../../shared/lib/card-bridge.js';
import { currentAuthUser, userIds, userRef } from '../../../../shared/mocks/data/users.js';
import { useTaskCreateStore } from '../../../../shared/tasks/task-create-store.js';
import { meetingHandlers } from '../../api/mocks/meetings-handlers.js';
import { meetingsStore as store } from '../../api/mocks/meetings-mock-data.js';
import { currentActor, resourcesHandlers } from '../../api/mocks/resources-handlers.js';
import { MOCK_RESOURCE_IDS } from '../../api/mocks/resources-mock-store.js';
import { slotAt } from '../../lib/meeting-calendar.js';
import { meetingDraft } from '../../lib/meeting-draft.js';
import { MeetingCard } from './meeting-card.js';

vi.mock('../../../../app/shell/use-card-stack.js', () => ({ useReplaceTopCard: () => vi.fn() }));
vi.mock('../../../../shared/api/read-entity-notifications.js', () => ({
  useReadEntityNotifications: vi.fn(),
}));
const server = setupServer(...meetingHandlers, ...resourcesHandlers);
const owner = { ...userRef(userIds.polomar), canManageAll: false, canManageWorkflow: false };
const t = ui.calendar.meetings;
const open = vi.fn();
const onClose = vi.fn();
const release = registerCardBridge(open);
const base: CreateMeetingBody = {
  ...meetingDraft(slotAt('2032-04-21', 600)),
  title: 'Итоги совета',
  description: 'Согласовать чертежи',
  attendeeIds: [currentAuthUser.id],
  meetingUrl: 'https://meet.example.org/12',
};
let client: QueryClient;

beforeAll(() => {
  server.listen({ onUnhandledRequest: 'error' });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => undefined;
});
beforeEach(() => {
  vi.clearAllMocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  useAuthStore.setState({ user: { ...currentAuthUser, modules: ['calendar', 'tasks', 'chat'] } });
});
afterEach(() => {
  cleanup();
  client.clear();
  server.resetHandlers();
  useTaskCreateStore.getState().close();
});
afterAll(() => {
  server.close();
  release();
  useAuthStore.setState({ user: null });
});

async function mount(meeting: Meeting) {
  render(
    <QueryClientProvider client={client}>
      <MeetingCard
        id={meeting.id}
        occurrenceStart={meeting.occurrenceStart}
        open
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { name: meeting.title });
}

it('отвечает только за выбранный день, комментарий видит организатор, соседний день не меняется', async () => {
  const event = store.create(owner, {
    ...base,
    recurrence: { frequency: 'daily', interval: 1, count: 3 },
  });
  await mount(event);
  expect(screen.getByRole('link', { name: t.join }).getAttribute('href')).toBe(base.meetingUrl);
  fireEvent.click(screen.getByText(t.answer.declined));
  fireEvent.change(screen.getByLabelText(t.declineReason), {
    target: { value: 'Совпадает с выездом' },
  });
  fireEvent.click(screen.getByText(t.reply));
  await waitFor(() =>
    expect(store.detail(owner, event.id, event.startsAt)).toMatchObject({
      attendees: [{}, { status: 'declined', comment: 'Совпадает с выездом' }],
    }),
  );
  expect(store.detail(owner, event.id, slotAt('2032-04-22', 600).startsAt)).toMatchObject({
    attendees: [{}, { status: 'pending', comment: null }],
  });
  fireEvent.click(await screen.findByText(t.answer.accepted));
  await waitFor(() =>
    expect(store.detail(owner, event.id, event.startsAt)).toMatchObject({
      attendees: [{}, { status: 'accepted', comment: null }],
    }),
  );
});

it('создаёт групповой чат без повторного включения себя и передаёт тему в стандартное окно задачи', async () => {
  const event = store.create(owner, {
    ...base,
    title: 'Т'.repeat(175),
    attendeeIds: [...base.attendeeIds, userIds.karpovich],
  });
  const post = vi.fn();
  server.use(
    http.post('/api/v1/chat/conversations', async ({ request }) => {
      post(await request.json());
      return HttpResponse.json({ id: 'group' });
    }),
  );
  await mount(event);
  fireEvent.click(screen.getByText(t.discuss));
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith({ kind: 'messenger', id: 'group' }, undefined),
  );
  expect(post).toHaveBeenCalledWith({
    type: 'group',
    title: 'Т'.repeat(128),
    memberIds: [owner.id, userIds.karpovich],
  });
  fireEvent.click(screen.getByText(t.createTask));
  expect(useTaskCreateStore.getState().prefill).toMatchObject({
    title: event.title,
    description: base.description,
  });
  expect(onClose).toHaveBeenCalled();
});

it('переходит в бронь и при отмене встречи освобождает ресурс', async () => {
  const event = store.create(currentActor(), {
    ...base,
    attendeeIds: [owner.id],
    resources: [
      {
        resourceId: MOCK_RESOURCE_IDS.smallRoom,
        withLinked: false,
        linkedResourceId: null,
        customFields: {},
      },
    ],
  });
  const booking = event.resources[0]!;
  await mount(event);
  fireEvent.click(screen.getByText(booking.resourceName));
  expect(open).toHaveBeenCalledWith({ kind: 'booking', id: booking.bookingId }, undefined);
  fireEvent.click(screen.getByText(t.cancelMeeting));
  expect(store.resources.getBooking(currentActor(), booking.bookingId!).status).toBe('confirmed');
  fireEvent.change(screen.getByLabelText(t.cancelReason), { target: { value: 'Перенос' } });
  fireEvent.click(screen.getByText(t.cancelMeeting));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(store.resources.getBooking(currentActor(), booking.bookingId!).status).toBe('cancelled');
});

it('при открытии чужой личной встречи администратору доступна только отмена', async () => {
  const event = store.create(owner, { ...base, visibility: 'private', attendeeIds: [] });
  await mount({ ...event, title: t.privatePlaceholder });
  expect(screen.queryByText(base.title)).toBeNull();
  expect(screen.queryByText(t.createTask)).toBeNull();
  expect(screen.queryByText(t.edit)).toBeNull();
  expect(screen.queryByText(t.discuss)).toBeNull();
  expect(screen.getByText(t.cancelMeeting)).toBeTruthy();
});
