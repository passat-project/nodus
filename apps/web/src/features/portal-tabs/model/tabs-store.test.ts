// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { setCurrentUserId } from '../../../shared/lib/current-user-id.js';
import { resetSessionState } from '../../../shared/session-reset.js';
import {
  PORTAL_TABS_STORE_NAME,
  canBack,
  canForward,
  portalTabsEnvelopeSchema,
  portalTabsStorageKey,
  rehydrateForUser,
  usePortalTabsStore,
} from './tabs-store.js';

/** Состав вкладок «id:url», pinned — с суффиксом *. */
function strip(): string {
  return usePortalTabsStore
    .getState()
    .tabs.map((t) => `${t.id}:${t.url}${t.pinned ? '*' : ''}`)
    .join(' | ');
}

function resetStore(): void {
  usePortalTabsStore.setState({
    tabs: [],
    activeId: null,
    histories: {},
    mountedIds: [],
    lastActiveAt: {},
    reloadNonce: {},
  });
}

function seedThree(): { a: string; b: string; c: string } {
  usePortalTabsStore.setState({
    tabs: [
      { id: 'a', url: '/home', pinned: false },
      { id: 'b', url: '/tasks?view=kanban', pinned: false },
      { id: 'c', url: '/letters', pinned: false },
    ],
    activeId: 'b',
    histories: {
      a: { entries: ['/home'], index: 0 },
      b: { entries: ['/home', '/tasks?view=kanban'], index: 1 },
      c: { entries: ['/letters'], index: 0 },
    },
    mountedIds: ['b'],
    lastActiveAt: { b: 1000 },
    reloadNonce: {},
  });
  return { a: 'a', b: 'b', c: 'c' };
}

beforeEach(() => {
  setCurrentUserId(null);
  window.localStorage.clear();
  resetStore();
});

afterEach(() => {
  setCurrentUserId(null);
  window.localStorage.clear();
  resetStore();
});

describe('tabs-store: зеркалирование истории роутера (#1038, #1992)', () => {
  it('syncHistoryFromRouter обновляет url, entries и index конкретной вкладки', () => {
    const { b } = seedThree();
    usePortalTabsStore
      .getState()
      .syncHistoryFromRouter(
        b,
        ['/home', '/tasks?view=kanban', '/tasks?view=list'],
        2,
        '/tasks?view=list',
      );
    const state = usePortalTabsStore.getState();
    expect(state.tabs.find((t) => t.id === b)?.url).toBe('/tasks?view=list');
    expect(state.histories[b]).toEqual({
      entries: ['/home', '/tasks?view=kanban', '/tasks?view=list'],
      index: 2,
    });
    expect(canBack(state, b)).toBe(true);
    expect(canForward(state, b)).toBe(false);
  });

  it('canBack и canForward отражают позицию в зеркале истории', () => {
    const { b } = seedThree();
    usePortalTabsStore
      .getState()
      .syncHistoryFromRouter(b, ['/home', '/tasks?view=kanban'], 0, '/home');
    const state = usePortalTabsStore.getState();
    expect(canBack(state, b)).toBe(false);
    expect(canForward(state, b)).toBe(true);
  });
});

describe('tabs-store: состав вкладок и ленивый старт (#1038, #1992)', () => {
  it('seedFromLocation — первый запуск: одна смонтированная вкладка текущим адресом', () => {
    usePortalTabsStore.getState().seedFromLocation('/tasks?view=kanban');
    const state = usePortalTabsStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]!.url).toBe('/tasks?view=kanban');
    expect(state.activeId).toBe(state.tabs[0]!.id);
    expect(state.mountedIds).toEqual([state.activeId]);
    expect(state.histories[state.activeId!]).toEqual({ entries: ['/tasks?view=kanban'], index: 0 });
  });

  it('seedFromLocation при непустом составе — no-op (restore победил)', () => {
    seedThree();
    usePortalTabsStore.getState().seedFromLocation('/home');
    expect(usePortalTabsStore.getState().tabs).toHaveLength(3);
  });

  it('openTab: справа, после закреплённых; focus активирует и монтирует вкладку', () => {
    seedThree();
    const store = usePortalTabsStore.getState();
    store.togglePin('a');
    const id = store.openTab('/letters?tab=incoming');
    expect(strip()).toBe(
      'a:/home* | b:/tasks?view=kanban | c:/letters | ' + id + ':/letters?tab=incoming',
    );
    expect(usePortalTabsStore.getState().activeId).toBe(id);
    expect(usePortalTabsStore.getState().mountedIds).toContain(id);
  });

  it('openTab focus:false — фоновая вкладка создаётся спящей (не попадает в mountedIds)', () => {
    seedThree();
    const id = usePortalTabsStore.getState().openTab('/crm', { focus: false });
    expect(usePortalTabsStore.getState().activeId).toBe('b');
    expect(usePortalTabsStore.getState().tabs.at(-1)?.id).toBe(id);
    expect(usePortalTabsStore.getState().mountedIds).not.toContain(id);
  });

  it('closeTab активной — сосед слева и он просыпается; закрытой первой — сосед справа', () => {
    seedThree();
    usePortalTabsStore.getState().closeTab('b');
    expect(usePortalTabsStore.getState().activeId).toBe('a');
    expect(usePortalTabsStore.getState().mountedIds).toContain('a');
    expect(usePortalTabsStore.getState().mountedIds).not.toContain('b');
    usePortalTabsStore.getState().closeTab('a');
    expect(usePortalTabsStore.getState().activeId).toBe('c');
    expect(usePortalTabsStore.getState().tabs.map((t) => t.id)).toEqual(['c']);
  });

  it('закрытие последней вкладки — новая «/home»', () => {
    seedThree();
    const store = usePortalTabsStore.getState();
    store.closeTab('a');
    store.closeTab('c');
    store.closeTab('b');
    const state = usePortalTabsStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]!.url).toBe('/home');
    expect(state.activeId).toBe(state.tabs[0]!.id);
    expect(state.mountedIds).toEqual([state.tabs[0]!.id]);
    expect(state.histories).not.toHaveProperty('b');
  });

  it('togglePin и moveTab соблюдают ведущую группу закреплённых', () => {
    seedThree();
    const store = usePortalTabsStore.getState();
    store.togglePin('c');
    expect(strip()).toBe('c:/letters* | a:/home | b:/tasks?view=kanban');
    store.moveTab('b', 1);
    expect(strip()).toBe('c:/letters* | b:/tasks?view=kanban | a:/home');
    store.moveTab('c', 2);
    expect(strip()).toBe('c:/letters* | b:/tasks?view=kanban | a:/home');
  });
});

describe('tabs-store: сессионный заголовок с привязкой к tabId (F4 / Р12)', () => {
  it('setTabTitle(tabId, title) меняет заголовок строго указанной вкладки', () => {
    seedThree();
    const store = usePortalTabsStore.getState();
    store.setTabTitle('b', 'Чат·Иван');
    store.setTabTitle('c', 'Чат·Ольга');
    const tabs = usePortalTabsStore.getState().tabs;
    expect(tabs.find((t) => t.id === 'b')?.title).toBe('Чат·Иван');
    expect(tabs.find((t) => t.id === 'c')?.title).toBe('Чат·Ольга');
    store.setTabTitle('c', undefined);
    expect(usePortalTabsStore.getState().tabs.find((t) => t.id === 'c')?.title).toBeUndefined();
  });

  it('syncHistoryFromRouter сохраняет title при смене query, но сбрасывает при смене pathname', () => {
    seedThree();
    const store = usePortalTabsStore.getState();
    store.syncHistoryFromRouter('b', ['/chat/c1'], 0, '/chat/c1');
    store.setTabTitle('b', 'Чат·Проект');
    store.syncHistoryFromRouter('b', ['/chat/c1', '/chat/c1?thread=t1'], 1, '/chat/c1?thread=t1');
    expect(usePortalTabsStore.getState().tabs.find((t) => t.id === 'b')?.title).toBe('Чат·Проект');
    store.syncHistoryFromRouter('b', ['/chat/c1', '/tasks'], 1, '/tasks');
    expect(usePortalTabsStore.getState().tabs.find((t) => t.id === 'b')?.title).toBeUndefined();
  });

  it('заголовок и сессионные поля не персистятся (только id/url/pinned + activeId)', () => {
    setCurrentUserId('u-1');
    seedThree();
    usePortalTabsStore.getState().setTabTitle('b', 'Чат·Иван');
    const raw = window.localStorage.getItem(portalTabsStorageKey('u-1'));
    expect(raw).toBeTruthy();
    const saved = JSON.parse(raw ?? '{}') as { state?: Record<string, unknown> };
    expect(Object.keys(saved.state ?? {}).sort()).toEqual(['activeId', 'tabs']);
    const tabs = saved.state?.tabs as Array<Record<string, unknown>>;
    expect(tabs[1]!).toEqual({ id: 'b', url: '/tasks?view=kanban', pinned: false });
  });
});

describe('tabs-store: восстановление и per-user изоляция (W14-19, #1992)', () => {
  it('envelope: битый activeId вне состава вкладок отбрасывает хранилище', () => {
    expect(
      portalTabsEnvelopeSchema.safeParse({
        tabs: [{ id: 'a', url: '/home', pinned: false }],
        activeId: 'ghost',
      }).success,
    ).toBe(false);
    expect(
      portalTabsEnvelopeSchema.safeParse({
        tabs: [{ id: 'a', url: '/home', pinned: true }],
        activeId: 'a',
      }).success,
    ).toBe(true);
    expect(portalTabsEnvelopeSchema.safeParse({ tabs: [], activeId: null }).success).toBe(true);
  });

  it('без userId запись в localStorage является no-op', () => {
    setCurrentUserId(null);
    usePortalTabsStore.getState().seedFromLocation('/tasks');
    expect(window.localStorage.getItem(PORTAL_TABS_STORE_NAME)).toBeNull();
    expect(window.localStorage.length).toBe(0);
  });

  it('изолирует вкладки разных пользователей и монтирует при рестарт-рехидрации только активную', () => {
    setCurrentUserId('user-a');
    usePortalTabsStore.getState().seedFromLocation('/letters');
    usePortalTabsStore.getState().openTab('/tasks', { focus: false });
    const savedA = window.localStorage.getItem(portalTabsStorageKey('user-a'));
    expect(savedA).toBeTruthy();

    setCurrentUserId('user-b');
    rehydrateForUser('user-b');
    expect(usePortalTabsStore.getState().tabs).toEqual([]);
    usePortalTabsStore.getState().seedFromLocation('/crm');
    expect(window.localStorage.getItem(portalTabsStorageKey('user-a'))).toBe(savedA);

    setCurrentUserId('user-a');
    rehydrateForUser('user-a');
    const stateA = usePortalTabsStore.getState();
    expect(stateA.tabs.map((t) => t.url)).toEqual(['/letters', '/tasks']);
    expect(stateA.mountedIds).toEqual([stateA.activeId]);
  });

  it('resetSessionState очищает память, удаляет legacy-ключ и сохраняет данные userId в localStorage', () => {
    window.localStorage.setItem(
      PORTAL_TABS_STORE_NAME,
      JSON.stringify({
        state: { tabs: [{ id: 'old', url: '/legacy', pinned: false }], activeId: 'old' },
      }),
    );
    setCurrentUserId('user-a');
    usePortalTabsStore.getState().seedFromLocation('/projects');
    const savedA = window.localStorage.getItem(portalTabsStorageKey('user-a'));
    expect(savedA).toBeTruthy();

    resetSessionState('user-a');

    expect(usePortalTabsStore.getState()).toMatchObject({
      tabs: [],
      activeId: null,
      histories: {},
      mountedIds: [],
    });
    expect(window.localStorage.getItem(PORTAL_TABS_STORE_NAME)).toBeNull();
    expect(window.localStorage.getItem(portalTabsStorageKey('user-a'))).toBe(savedA);
  });

  it('openOrFocusTab фокусирует существующую вкладку документа без дубля и поддерживает фоновый режим (#2012)', () => {
    setCurrentUserId('user-a');
    usePortalTabsStore.getState().seedFromLocation('/chat/conv-1');
    const chatId = usePortalTabsStore.getState().activeId!;

    // Фоновое открытие сразу сохраняет заголовок и не уводит фокус с чата.
    const fileTabId = usePortalTabsStore.getState().openOrFocusTab('/files/f-42', {
      focus: false,
      title: 'Договор.pdf',
    });
    expect(usePortalTabsStore.getState().activeId).toBe(chatId);
    expect(usePortalTabsStore.getState().tabs).toHaveLength(2);
    expect(usePortalTabsStore.getState().tabs[1]?.title).toBe('Договор.pdf');
    expect(usePortalTabsStore.getState().mountedIds).not.toContain(fileTabId);

    // Повторное фоновое открытие того же файла не плодит дубль и не меняет активную вкладку.
    const sameBgId = usePortalTabsStore.getState().openOrFocusTab('/files/f-42', { focus: false });
    expect(sameBgId).toBe(fileTabId);
    expect(usePortalTabsStore.getState().tabs).toHaveLength(2);
    expect(usePortalTabsStore.getState().activeId).toBe(chatId);

    // Обычное открытие того же файла фокусирует и пробуждает существующую вкладку.
    const focusedId = usePortalTabsStore.getState().openOrFocusTab('/files/f-42?page=2', {
      focus: true,
    });
    expect(focusedId).toBe(fileTabId);
    expect(usePortalTabsStore.getState().tabs).toHaveLength(2);
    expect(usePortalTabsStore.getState().activeId).toBe(fileTabId);
    expect(usePortalTabsStore.getState().mountedIds).toContain(fileTabId);
  });
});
