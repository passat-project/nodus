// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ui, type CreateMeetingBody, type Meeting } from '@nodus/contracts';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { useReadEntityNotifications } from '../../../../shared/api/read-entity-notifications.js';
import { useAuthStore } from '../../../../shared/auth-store.js';
import { useChatDrafts } from '../../../../shared/chat/chat-drafts.js';
import { registerCardBridge } from '../../../../shared/lib/card-bridge.js';
import { demoConversations, demoMessages } from '../../../../shared/mocks/data/chat.js';
import { currentAuthUser, userIds, userRef } from '../../../../shared/mocks/data/users.js';
import { useTaskCreateStore } from '../../../../shared/tasks/task-create-store.js';
import { meetingHandlers } from '../../api/mocks/meetings-handlers.js';
import { meetingsStore as store } from '../../api/mocks/meetings-mock-data.js';
import { currentActor, resourcesHandlers } from '../../api/mocks/resources-handlers.js';
import { MOCK_RESOURCE_IDS } from '../../api/mocks/resources-mock-store.js';
import { meetingLink, slotAt } from '../../lib/meeting-calendar.js';
import { meetingDraft } from '../../lib/meeting-draft.js';
import { MeetingCard } from './meeting-card.js';

vi.mock('../../../../shared/api/read-entity-notifications.js', () => ({
  useReadEntityNotifications: vi.fn(),
}));
const server = setupServer(
  ...meetingHandlers,
  ...resourcesHandlers,
  http.patch('/api/v1/chat/conversations/:id', () => HttpResponse.json({})),
);
const owner = { ...userRef(userIds.polomar), canManageAll: false, canManageWorkflow: false };
const t = ui.calendar.meetings;
const open = vi.fn();
const onClose = vi.fn();
const release = registerCardBridge(open);
const base: CreateMeetingBody = {
  ...meetingDraft(slotAt('2032-04-21', 600)),
  title: 'Итоги совета',
  description: 'Согласовать чертежи\nhttps://meet.example.org/12\nfile:///test',
  attendeeIds: [currentAuthUser.id],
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
  useChatDrafts.getState().clear('conversation:direct-chat');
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
  expect(screen.getByRole('link').getAttribute('href')).toBe('https://meet.example.org/12');
  fireEvent.click(screen.getByText(t.answer.declined));
  fireEvent.change(screen.getByLabelText(t.declineReason), {
    target: { value: 'Совпадает с выездом' },
  });
  // Серия: перед отправкой ответа кнопка спрашивает, на что отвечать.
  fireEvent.pointerDown(screen.getByText(t.reply));
  expect(await screen.findByText(t.seriesReply)).toBeTruthy();
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
    t.scope.this,
    t.scope.all,
  ]);
  fireEvent.click(screen.getByRole('menuitem', { name: t.scope.this }));
  await waitFor(() =>
    expect(store.detail(owner, event.id, event.startsAt)).toMatchObject({
      attendees: [{}, { status: 'declined', comment: 'Совпадает с выездом' }],
    }),
  );
  expect(store.detail(owner, event.id, slotAt('2032-04-22', 600).startsAt)).toMatchObject({
    attendees: [{}, { status: 'pending', comment: null }],
  });
  fireEvent.pointerDown(await screen.findByText(t.answer.accepted));
  fireEvent.click(await screen.findByRole('menuitem', { name: t.scope.all }));
  await waitFor(() =>
    expect(store.detail(owner, event.id, slotAt('2032-04-22', 600).startsAt)).toMatchObject({
      attendees: [{}, { status: 'accepted', comment: null }],
    }),
  );
});

it('обсуждение от трёх человек — один чат встречи с первым сообщением-ссылкой, повторное нажатие открывает его же', async () => {
  const event = store.create(owner, {
    ...base,
    title: 'Т'.repeat(175),
    attendeeIds: [...base.attendeeIds, userIds.karpovich],
  });
  const before = demoConversations.length;
  await mount(event);
  fireEvent.click(screen.getByText(t.discuss));
  await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  const chat = demoConversations[0]!;
  expect(open).toHaveBeenCalledWith({ kind: 'messenger', id: chat.id }, undefined);
  expect(chat).toMatchObject({ type: 'group', title: 'Т'.repeat(128), membersCount: 3 });
  expect(chat.membersPreview.map((m) => m.id).sort()).toEqual(
    [owner.id, currentAuthUser.id, userIds.karpovich].sort(),
  );
  const first = demoMessages.filter((m) => m.conversationId === chat.id);
  expect(first).toHaveLength(1);
  expect(first[0]).toMatchObject({ author: { id: currentAuthUser.id } });
  expect(first[0]!.text).toBe(
    `${t.chatIntro(event.title, '21.04.2032, 10:00–11:00')}\n${meetingLink(event)}`,
  );
  fireEvent.click(screen.getByText(t.discuss));
  await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
  expect(open).toHaveBeenLastCalledWith({ kind: 'messenger', id: chat.id }, undefined);
  expect(demoConversations).toHaveLength(before + 1);
  expect(demoMessages.filter((m) => m.conversationId === chat.id)).toHaveLength(1);
});

it('обсуждение вдвоём открывает личную переписку и кладёт ссылку на встречу в поле ввода, не отправляя её', async () => {
  const event = store.create(owner, base);
  server.use(
    http.post(`/api/v1/chat/conversations/direct/${owner.id}`, () =>
      HttpResponse.json({ id: 'direct-chat', type: 'direct' }),
    ),
  );
  await mount(event);
  fireEvent.click(screen.getByText(t.discuss));
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith({ kind: 'messenger', id: 'direct-chat' }, undefined),
  );
  expect(useChatDrafts.getState().drafts['conversation:direct-chat']?.text).toBe(
    `${t.chatIntro(event.title, '21.04.2032, 10:00–11:00')}\n${meetingLink(event)}\n`,
  );
});

it('задача из встречи получает шапку, повестку цитатой и ссылку на встречу', async () => {
  const event = store.create(owner, base);
  await mount(event);
  fireEvent.click(screen.getByText(t.createTask));
  expect(useTaskCreateStore.getState().prefill).toEqual({
    title: event.title,
    description: `${t.taskHeader(event.title, '21.04.2032, 10:00–11:00')}\n\n> Согласовать чертежи\n> https://meet.example.org/12\n> file:///test`,
    source: { kind: 'meeting', url: meetingLink(event) },
    contextLabel: ui.taskCreate.contextFromMeeting,
  });
  expect(meetingLink(event)).toBe(
    `${window.location.origin}/calendar?cards=meeting:${event.id}&occ=${encodeURIComponent(event.occurrenceStart)}`,
  );
  expect(onClose).toHaveBeenCalled();
});

it('сохранение из полной формы закрывает и её, и карточку; отказ от правки возвращает в карточку', async () => {
  const event = store.create(currentActor(), { ...base, attendeeIds: [owner.id] });
  server.use(
    http.get('/api/v1/directory/users', () => HttpResponse.json({ items: [], nextCursor: null })),
    http.get('/api/v1/custom-fields/definitions', () => HttpResponse.json([])),
  );
  await mount(event);
  fireEvent.click(screen.getByText(t.edit));
  fireEvent.click(await screen.findByRole('button', { name: t.cancel }));
  expect(await screen.findByText(t.edit)).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(t.edit));
  fireEvent.change(await screen.findByLabelText(t.meetingName), {
    target: { value: 'Итоги совета — перенос' },
  });
  fireEvent.click(screen.getByRole('button', { name: t.save }));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(store.detail(currentActor(), event.id, event.startsAt)).toMatchObject({
    title: 'Итоги совета — перенос',
  });
});

it('отмена повторяющейся встречи спрашивает охват: «Эту и последующие» не трогает прошедшие', async () => {
  const event = store.create(currentActor(), {
    ...base,
    attendeeIds: [owner.id],
    recurrence: { frequency: 'daily', interval: 1, count: 3 },
  });
  const second = slotAt('2032-04-22', 600).startsAt;
  await mount({ ...event, occurrenceStart: second });
  fireEvent.click(screen.getByText(t.cancelMeeting));
  fireEvent.pointerDown(screen.getByRole('button', { name: t.cancelMeeting }));
  expect(await screen.findByText(t.seriesCancel)).toBeTruthy();
  fireEvent.click(screen.getByRole('menuitem', { name: t.scope.following }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  const range = { from: event.startsAt, to: slotAt('2032-04-25', 600).startsAt };
  expect(store.window(range).filter((e) => e.series.id === event.id)).toHaveLength(1);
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

it('скрывает «Обсудить в чате» при выключенном модуле чата (I10)', async () => {
  useAuthStore.setState({ user: { ...currentAuthUser, modules: ['calendar', 'tasks'] } });
  const event = store.create(owner, base);
  await mount(event);
  expect(screen.queryByText(t.discuss)).toBeNull();
  expect(screen.getByText(t.createTask)).toBeTruthy();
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

it('W2-10-1: при 404 (удалённая/недоступная встреча) всё равно гасит уведомления через useReadEntityNotifications (#1918)', async () => {
  const missingId = '99999999-9999-4999-8999-999999999999';
  server.use(
    http.get(`/api/v1/calendar/events/${missingId}`, () =>
      HttpResponse.json({ code: 'CALENDAR_EVENT_NOT_FOUND', message: t.missing }, { status: 404 }),
    ),
  );
  render(
    <QueryClientProvider client={client}>
      <MeetingCard id={missingId} open onClose={onClose} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { name: t.missing });
  expect(useReadEntityNotifications).toHaveBeenCalledWith('calendar_event', missingId);
});
