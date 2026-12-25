// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cancelMeetingBodySchema,
  ui,
  updateMeetingBodySchema,
  type CancelMeetingBody,
  type Meeting,
  type UpdateMeetingBody,
} from '@nodus/contracts';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { useAuthStore } from '../../../../shared/auth-store.js';
import { registerCardBridge } from '../../../../shared/lib/card-bridge.js';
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
import { MOCK_RESOURCE_IDS, resourcesMockStore } from '../../api/mocks/resources-mock-store.js';
import { openMeeting, slotAt } from '../../lib/meeting-calendar.js';
import { meetingDraft } from '../../lib/meeting-draft.js';
import { MeetingCard } from '../card/meeting-card.js';
import { MeetingFormDialog } from './meeting-form-dialog.js';

vi.mock('../../../../shared/api/read-entity-notifications.js', () => ({
  useReadEntityNotifications: vi.fn(),
}));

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

const onSaved = vi.fn<(meeting: Meeting) => void>();
const onClose = vi.fn();
const openBridge = vi.fn();
const releaseBridge = registerCardBridge(openBridge);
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
  releaseBridge();
  useAuthStore.setState({ user: null });
});

it('добавление повтора к одиночной встрече отправляет recurrence и scope: all в PATCH', async () => {
  const period = slotAt('2032-07-05', 600);
  const single = store.create(currentActor(), {
    ...meetingDraft(period),
    title: 'Одиночный созвон',
    recurrence: null,
  });
  let patchBody: UpdateMeetingBody | undefined;
  server.use(
    http.patch('/api/v1/calendar/events/:id', async ({ request, params }) => {
      patchBody = updateMeetingBodySchema.parse(await request.json());
      return HttpResponse.json(store.update(currentActor(), String(params.id), patchBody));
    }),
  );

  render(
    <QueryClientProvider client={client}>
      <MeetingFormDialog meeting={single} interval={single} onClose={onClose} onSaved={onSaved} />
    </QueryClientProvider>,
  );

  fireEvent.click(screen.getByRole('combobox', { name: t.repeat }));
  fireEvent.click(await screen.findByRole('option', { name: t.frequency.weekly }));
  fireEvent.click(screen.getByRole('button', { name: t.save }));

  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(patchBody).toMatchObject({
    scope: 'all',
    occurrenceStart: single.occurrenceStart,
    recurrence: { frequency: 'weekly', interval: 1 },
  });
  expect(onSaved.mock.calls[0]?.[0]).toMatchObject({
    id: single.id,
    repeating: true,
    recurrence: { frequency: 'weekly', interval: 1 },
  });
});

it('архивный ресурс не блокирует форму намертво: показывает причину, кнопку удаления и разблокирует сохранение', async () => {
  const period = slotAt('2032-07-08', 600);
  const meeting = store.create(currentActor(), {
    ...meetingDraft(period),
    title: 'Встреча с архивным залом',
    resources: [
      {
        resourceId: MOCK_RESOURCE_IDS.confHall11,
        withLinked: false,
        linkedResourceId: null,
        customFields: {},
      },
    ],
  });
  const activeResources = resourcesMockStore
    .listResources(currentActor())
    .filter((r) => r.id !== MOCK_RESOURCE_IDS.confHall11);
  server.use(
    http.get('/api/v1/resources', () => HttpResponse.json({ items: activeResources })),
    http.post('/api/v1/calendar/availability', () =>
      HttpResponse.json({ users: [], resources: [], suggestedSlots: [] }),
    ),
  );

  render(
    <QueryClientProvider client={client}>
      <MeetingFormDialog meeting={meeting} interval={meeting} onClose={onClose} onSaved={onSaved} />
    </QueryClientProvider>,
  );

  const removeButton = await screen.findByRole('button', {
    name: t.removeResource(t.resourceUnavailable),
  });
  const saveButton = screen.getByRole('button', { name: t.save }) as HTMLButtonElement;
  expect(saveButton.disabled).toBe(true);
  expect(within(screen.getByRole('alert')).getByText(t.resourceUnavailableHint)).toBeTruthy();

  fireEvent.click(removeButton);

  await waitFor(() => expect(saveButton.disabled).toBe(false));
  expect(screen.queryByRole('alert')).toBeNull();

  fireEvent.click(saveButton);
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(onSaved.mock.calls[0]?.[0].resources).toEqual([]);
});

it('недоступный ресурс в каталоге показывает своё название, пояснение и кнопку удаления', async () => {
  const period = slotAt('2032-07-09', 600);
  const meeting = store.create(currentActor(), {
    ...meetingDraft(period),
    title: 'Встреча с залом на ремонте',
    resources: [
      {
        resourceId: MOCK_RESOURCE_IDS.smallRoom,
        withLinked: false,
        linkedResourceId: null,
        customFields: {},
      },
    ],
  });
  const allResources = resourcesMockStore.listResources(currentActor());
  const target = allResources.find((r) => r.id === MOCK_RESOURCE_IDS.smallRoom)!;
  const catalogWithMaintenance = allResources.map((r) =>
    r.id === target.id ? { ...r, status: 'maintenance' as const } : r,
  );
  server.use(
    http.get('/api/v1/resources', () => HttpResponse.json({ items: catalogWithMaintenance })),
    http.post('/api/v1/calendar/availability', () =>
      HttpResponse.json({ users: [], resources: [], suggestedSlots: [] }),
    ),
  );

  render(
    <QueryClientProvider client={client}>
      <MeetingFormDialog meeting={meeting} interval={meeting} onClose={onClose} onSaved={onSaved} />
    </QueryClientProvider>,
  );

  const removeButton = await screen.findByRole('button', {
    name: t.removeResource(target.name),
  });
  const saveButton = screen.getByRole('button', { name: t.save }) as HTMLButtonElement;
  expect(saveButton.disabled).toBe(true);
  expect(within(screen.getByRole('alert')).getByText(t.resourceUnavailableHint)).toBeTruthy();

  fireEvent.click(removeButton);
  await waitFor(() => expect(saveButton.disabled).toBe(false));
});

it('openMeeting передаёт исходный occurrenceStart приватного слота, а MeetingCard даёт админу отменить серию', async () => {
  const owner = { ...userRef(userIds.polomar), canManageAll: false, canManageWorkflow: false };
  const firstDay = slotAt('2032-08-10', 600);
  const secondDay = slotAt('2032-08-11', 600);
  const movedSecond = slotAt('2032-08-11', 780);
  const series = store.create(owner, {
    ...meetingDraft(firstDay),
    title: 'Закрытое совещание',
    visibility: 'private',
    attendeeIds: [],
    recurrence: { frequency: 'daily', interval: 1, count: 3 },
  });
  store.update(owner, series.id, {
    scope: 'this',
    occurrenceStart: secondDay.startsAt,
    startsAt: movedSecond.startsAt,
    endsAt: movedSecond.endsAt,
  });

  openMeeting({
    opaqueBusy: true,
    id: series.id,
    occurrenceStart: secondDay.startsAt,
    repeating: true,
    startsAt: movedSecond.startsAt,
    endsAt: movedSecond.endsAt,
    canAdminCancel: true,
  });
  expect(openBridge).toHaveBeenCalledWith(
    { kind: 'meeting', id: series.id, occurrenceStart: secondDay.startsAt },
    undefined,
  );

  let cancelBody: CancelMeetingBody | undefined;
  server.use(
    http.post('/api/v1/calendar/events/:id/cancel', async ({ request, params }) => {
      cancelBody = cancelMeetingBodySchema.parse(await request.json());
      store.cancel(currentActor(), String(params.id), cancelBody);
      return HttpResponse.json({ ok: true });
    }),
  );

  render(
    <QueryClientProvider client={client}>
      <MeetingCard id={series.id} occurrenceStart={secondDay.startsAt} open onClose={onClose} />
    </QueryClientProvider>,
  );

  await screen.findByRole('heading', { name: t.privatePlaceholder });
  fireEvent.click(screen.getByRole('button', { name: t.cancelMeeting }));
  fireEvent.pointerDown(screen.getByRole('button', { name: t.cancelMeeting }));
  expect(await screen.findByText(t.seriesCancel)).toBeTruthy();
  fireEvent.click(screen.getByRole('menuitem', { name: t.scope.all }));

  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(cancelBody).toMatchObject({
    scope: 'all',
    occurrenceStart: secondDay.startsAt,
  });
});
