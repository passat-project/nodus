// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { filtersStrings, listSystemFieldLabel, ui, type CreateMeetingBody } from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import { registerCardBridge } from '../../../shared/lib/card-bridge.js';
import { useUiPrefsStore } from '../../../shared/preferences/ui-prefs-store.js';
import { viewsHandlers } from '../../../shared/views/list-ext/mocks/views-handlers.js';
import {
  currentAuthUser,
  demoUserListItems,
  userIds,
  userRef,
} from '../../../shared/mocks/data/users.js';
import { meetingHandlers } from '../api/mocks/meetings-handlers.js';
import { meetingsStore } from '../api/mocks/meetings-mock-data.js';
import { resourcesHandlers } from '../api/mocks/resources-handlers.js';
import { workCalendarHandlers } from '../api/mocks/work-calendar-handlers.js';
import { meetingDraft } from '../lib/meeting-draft.js';
import { slotAt } from '../lib/meeting-calendar.js';
import { workdaysInterval } from '../lib/meeting-layout.js';
import { CalendarPage } from './calendar-page.js';

const t = ui.calendar.meetings;
const day = '2032-03-02';
const navigate = vi.fn();
const open = vi.fn();
let search: Record<string, unknown>;
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useSearch: () => search,
}));

const server = setupServer(
  ...meetingHandlers,
  ...resourcesHandlers,
  ...workCalendarHandlers,
  ...viewsHandlers,
  http.get('/api/v1/directory/users', ({ request }) => {
    const needle = new URL(request.url).searchParams.get('search') ?? '';
    return HttpResponse.json({
      items: demoUserListItems.filter((u) => u.displayName.includes(needle)),
      nextCursor: null,
    });
  }),
  http.get('/api/v1/directory/roles', () => HttpResponse.json([])),
  http.get('/api/v1/directory/departments/tree', () => HttpResponse.json([])),
);
const me = { ...currentAuthUser, modules: ['calendar', 'tasks'] };
const release = registerCardBridge(open);
const body: CreateMeetingBody = { ...meetingDraft(slotAt(day, 600)), title: 'Выпуск чертежей' };
const own = meetingsStore.create(
  { ...currentAuthUser, canManageAll: true, canManageWorkflow: true },
  body,
);
const other = userRef(userIds.polomar);
meetingsStore.create(
  { ...other, canManageAll: false, canManageWorkflow: false },
  { ...body, ...slotAt(day, 780), title: 'Не разглашать', visibility: 'private' },
);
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
  useAuthStore.setState({ user: me });
  useUiPrefsStore.setState({ personal: {}, company: {}, localRevision: 0 });
  search = { date: day };
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  client.clear();
  localStorage.clear();
  useUiPrefsStore.setState({ personal: {}, company: {}, localRevision: 0 });
  server.resetHandlers();
});
afterAll(() => {
  server.close();
  release();
  useAuthStore.setState({ user: null });
});

function mount() {
  const page = render(
    <QueryClientProvider client={client}>
      <CalendarPage />
    </QueryClientProvider>,
  );
  return within(page.container.querySelector<HTMLElement>('[data-meeting-toolbar]')!);
}
function lastSearch() {
  return navigate.mock.lastCall?.[0].search(search);
}

it('неделя без постоянной боковой колонки: стрелки листают период, клик по нему открывает календарь, «Сегодня» возвращает', async () => {
  const bar = mount();
  await screen.findByText(body.title);
  expect(document.querySelectorAll('[data-meeting-track]')).toHaveLength(7);
  expect(screen.queryByRole('checkbox', { name: t.mine })).toBeNull();
  const create = bar.getByRole('button', { name: ui.common.create });
  const field = bar.getByRole('combobox', { name: t.search });
  expect(create.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(bar.getByLabelText(ui.absences.prevPeriod));
  expect(lastSearch().date).toBe('2032-02-24');
  fireEvent.click(bar.getByLabelText(ui.absences.nextPeriod));
  expect(lastSearch().date).toBe('2032-03-09');
  fireEvent.click(bar.getByRole('button', { name: /Перейти к дате/ }));
  const popover = document.querySelector<HTMLElement>('[data-slot="popover-content"]')!;
  fireEvent.click(within(popover).getByText('15'));
  expect(lastSearch().date).toBe('2032-03-15');
  fireEvent.click(bar.getByLabelText(t.today));
  expect(lastSearch().date).toBeUndefined();
});

it('в месяце выбор периода не сбрасывает масштаб, а переход в день использует выбранную дату', async () => {
  search.view = 'month';
  const bar = mount();
  fireEvent.click(bar.getByLabelText(ui.absences.prevPeriod));
  expect(lastSearch()).toMatchObject({ date: '2032-02-01', view: 'month' });
  fireEvent.click(bar.getByRole('button', { name: /Перейти к дате/ }));
  fireEvent.click(screen.getByRole('button', { name: /^апр/i }));
  expect(lastSearch()).toMatchObject({ date: '2032-04-01', view: 'month' });
  fireEvent.click((await screen.findAllByRole('button', { name: /^2 марта 2032/ }))[0]!);
  expect(lastSearch()).toMatchObject({ date: day, view: 'day' });
});

it('ищет встречу и сотрудника одним полем, накладывает только занятость и снимает её крестиком', async () => {
  search.view = 'day';
  const bar = mount();
  const input = bar.getByRole('combobox', { name: t.search });
  await screen.findByText(body.title);
  fireEvent.change(input, { target: { value: 'Выпуск' } });
  await screen.findByRole('option', { name: /Выпуск чертежей/ });
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(open).toHaveBeenCalledWith(
    { kind: 'meeting', id: own.id, occurrenceStart: body.startsAt },
    undefined,
  );
  fireEvent.change(input, { target: { value: 'Поломар' } });
  fireEvent.click(await screen.findByRole('option', { name: /Екатерина Поломар/ }));
  expect((input as HTMLInputElement).value).toBe('');
  await screen.findByText(t.colleagueBusy(other.displayName));
  expect(screen.queryByText('Не разглашать')).toBeNull();
  expect(screen.getByText(body.title)).toBeTruthy();
  fireEvent.click(bar.getByLabelText(t.clearColleague(other.displayName)));
  await waitFor(() => expect(screen.queryByText(t.colleagueBusy(other.displayName))).toBeNull());
});

it('поиск открывает стандартные фильтры: свой набор сохраняется, закрепляется и сбрасывается', async () => {
  search.view = 'day';
  const bar = mount();
  await screen.findByText(body.title);
  const input = bar.getByRole('combobox', { name: t.search });
  fireEvent.click(input);
  const field = (name: string) => screen.getByRole('checkbox', { name });
  expect(field(t.mine).getAttribute('aria-checked')).toBe('true');
  expect(field(t.deadlines).getAttribute('aria-checked')).toBe('false');
  fireEvent.click(screen.getByRole('button', { name: t.presets.company }));
  await waitFor(() => expect(screen.queryByText(body.title)).toBeNull());
  fireEvent.click(field(t.birthdays));
  expect(field(t.birthdays).getAttribute('aria-checked')).toBe('true');
  // Выбираем серверное условие «Мой ответ = Придёт» для сохранения в SavedView через views-handlers.ts.
  const rsvpField = () =>
    screen.getByRole('button', { name: listSystemFieldLabel('meeting', 'rsvpStatus') });
  fireEvent.click(rsvpField());
  fireEvent.click(await screen.findByRole('option', { name: t.rsvp.accepted }));
  fireEvent.click(screen.getByRole('button', { name: filtersStrings.panel.saveFilter }));
  const name = screen.getByPlaceholderText(filtersStrings.panel.saveFilterPlaceholder);
  fireEvent.change(name, { target: { value: 'Отдел' } });
  fireEvent.keyDown(name, { key: 'Enter' });
  const preset = await screen.findByRole('button', { name: 'Отдел' });
  fireEvent.click(within(preset.parentElement!).getByLabelText(ui.filters.pin));
  fireEvent.click(screen.getByRole('button', { name: filtersStrings.panel.resetAll }));
  expect(field(t.mine).getAttribute('aria-checked')).toBe('true');
  expect(rsvpField().textContent).toContain(ui.filters.any);
  await screen.findByText(body.title);
  fireEvent.click(preset);
  expect(rsvpField().textContent).toContain(t.rsvp.accepted);
  fireEvent.click(screen.getByRole('button', { name: t.presets.standard }));
  cleanup();
  fireEvent.click(mount().getByRole('combobox', { name: t.search }));
  await waitFor(() => expect(rsvpField().textContent).toContain(t.rsvp.accepted));
  fireEvent.click(screen.getByLabelText(ui.filters.unpin));
  fireEvent.click(screen.getByLabelText(ui.filters.deletePreset));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Отдел' })).toBeNull());
});

it('встреча на несколько дней в неделе и дне стоит полосой в шапке, а не блоками в сетке часов', async () => {
  const actor = { ...currentAuthUser, canManageAll: true, canManageWorkflow: true };
  const trip = meetingsStore.create(actor, {
    ...body,
    ...workdaysInterval('2032-03-03', '2032-03-05'),
    title: 'Выезд на объект',
  });
  try {
    mount();
    const bar = await screen.findByRole('button', { name: /Выезд на объект/ });
    expect(bar.closest('[data-meeting-head]')).toBeTruthy();
    expect(bar.parentElement!.dataset.laneSpan).toBe('3');
    expect(bar.textContent).toBe('09:00Выезд на объект');
    expect(document.querySelector(`[data-timed-meeting="${trip.id}"]`)).toBeNull();
    expect(document.querySelector(`[data-timed-meeting="${own.id}"]`)).toBeTruthy();
    cleanup();
    // В одном дне соседних дней не видно: полоса во всю колонку подписана сроком встречи.
    search = { date: '2032-03-04', view: 'day' };
    mount();
    const single = await screen.findByRole('button', { name: /Выезд на объект/ });
    expect(single.textContent).toBe('03.03.2032 09:00 – 05.03.2032 18:00Выезд на объект');
    expect(single.className).not.toContain('rounded-l-none');
  } finally {
    meetingsStore.cancel(actor, trip.id, { scope: 'all', occurrenceStart: trip.occurrenceStart });
  }
});

it('в режиме дня шапка подписана полной датой без сокращения дня недели', async () => {
  search = { date: '2026-12-13', view: 'day' };
  mount();
  expect(await screen.findByRole('heading', { name: 'Воскресенье, 13 декабря 2026' })).toBeTruthy();
});

it('в списке клик по строке открывает то же вхождение', async () => {
  search.view = 'list';
  mount();
  fireEvent.click(await screen.findByText(body.title));
  expect(open).toHaveBeenCalledWith(
    { kind: 'meeting', id: own.id, occurrenceStart: body.startsAt },
    undefined,
  );
});

it('переключает месяц вместе с записями, не мигает пустой сеткой и не откатывается от позднего ответа', async () => {
  search.view = 'month';
  let finishApril!: () => void;
  const april = new Promise<void>((done) => {
    finishApril = done;
  });
  const requested = vi.fn();
  const may = slotAt('2032-05-14', 600);
  server.use(
    http.get('/api/v1/calendar/events', async ({ request }) => {
      const start = new URL(request.url).searchParams.get('from')!;
      if (start.startsWith('2032-03-28')) {
        requested();
        await april;
        return HttpResponse.json({ items: [], nextCursor: null });
      }
      if (start.startsWith('2032-04-25'))
        return HttpResponse.json({
          items: [{ ...own, ...may, title: 'Майский совет', occurrenceStart: may.startsAt }],
          nextCursor: null,
        });
      return HttpResponse.json({ items: [own], nextCursor: null });
    }),
  );
  const page = () => (
    <QueryClientProvider client={client}>
      <CalendarPage />
    </QueryClientProvider>
  );
  const { rerender } = render(page());
  const previous = await screen.findByText(body.title);
  search = { view: 'month', date: '2032-04-01' };
  rerender(page());
  await waitFor(() => expect(requested).toHaveBeenCalled());
  expect(screen.getByText(body.title)).toBe(previous);
  expect(screen.getByText('Март 2032')).toBeTruthy();
  fireEvent.click(screen.getByLabelText(ui.absences.nextPeriod));
  search = lastSearch();
  expect(search.date).toBe('2032-05-01');
  rerender(page());
  await screen.findByText('Майский совет');
  await act(async () => {
    finishApril();
    await april;
  });
  expect(screen.getByText('Май 2032')).toBeTruthy();
  expect(screen.getByText('Майский совет')).toBeTruthy();
  expect(screen.queryByText(body.title)).toBeNull();
});

it('запоминает выбранный в тулбаре режим календаря, а переход в день по клику на число его не перезаписывает (#1520)', async () => {
  const bar = mount();
  await screen.findByText(body.title);
  // По умолчанию открыта неделя (7 колонок).
  expect(document.querySelectorAll('[data-meeting-track]')).toHaveLength(7);

  // Выбираем «Месяц» в выпадающем списке тулбара.
  fireEvent.click(bar.getByRole('combobox', { name: t.viewLabel }));
  fireEvent.click(await screen.findByRole('option', { name: t.views.month }));
  expect(useUiPrefsStore.getState().personal.calendarView).toBe('month');
  expect(lastSearch().view).toBeUndefined();

  // Повторный вход без `?view=` открывает сохранённый «Месяц».
  cleanup();
  search = { date: day };
  mount();
  await screen.findByText(body.title);
  expect(document.querySelector('[data-month-day="2032-03-15"]')).toBeTruthy();

  // Клик по числу дня переводит в `?view=day`, но не затирает сохранённый «Месяц».
  const dayButton = document
    .querySelector('[data-month-day="2032-03-15"]')!
    .querySelectorAll('button')[2]!;
  fireEvent.click(dayButton);
  expect(lastSearch()).toMatchObject({ date: '2032-03-15', view: 'day' });
  expect(useUiPrefsStore.getState().personal.calendarView).toBe('month');
});
