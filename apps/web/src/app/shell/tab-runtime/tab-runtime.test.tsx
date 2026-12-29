// @vitest-environment jsdom
import { RouterProvider } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

// Лёгкие заглушки страниц для быстрого прогона без загрузки чанков всех модулей.
vi.mock('../../page-imports.js', () => {
  const Stub = () => null;
  const loader = () => Promise.resolve({ default: Stub });
  return {
    PAGE_IMPORTS: {
      login: loader,
      forgotPassword: loader,
      inviteAccept: loader,
      passwordReset: loader,
      home: loader,
      menu: loader,
      tasks: loader,
      letters: loader,
      crm: loader,
      projects: loader,
      calendar: loader,
      chat: loader,
      company: loader,
      reports: loader,
      automation: loader,
      settings: loader,
    },
    preloadPage: () => Promise.resolve(),
  };
});

import {
  canBack,
  canForward,
  usePortalTabsStore,
} from '../../../features/portal-tabs/model/tabs-store.js';
import { useJumpStore } from '../../../shared/chat/jump-store.js';
import {
  backActiveTab,
  forwardActiveTab,
  getActiveTabHref,
  registerActiveTabRouterAdapter,
} from '../../../shared/lib/active-tab-router.js';
import { isOfficeSessionQueryKey, officeKeys } from '../../../shared/files/api.js';
import { queryClient } from '../../../shared/lib/query-client.js';
import { TabContextProvider } from '../../../shared/lib/tab-context.js';
import { clearAllTabDirtyAndDispose, setTabDirty } from '../../../shared/lib/tab-dirty-registry.js';
import {
  clearAllTabRouters,
  createDesktopActiveTabAdapter,
  getOrCreateTabRouter,
  invalidateActiveTabQueries,
  openConversationFromPush,
  openExternalPortalUrl,
  registerDirtyConfirmHandler,
  requestCloseTab,
  requestReloadActiveTab,
  type DirtyTabConfirmRequest,
} from './desktop-tabs-runtime.js';
import { TabErrorScreen } from './tab-screens.js';

function DummyFrame() {
  return null;
}

let unsubAdapter: (() => void) | null = null;
let unsubConfirm: (() => void) | null = null;
const confirmCalls: DirtyTabConfirmRequest[] = [];

beforeEach(() => {
  window.localStorage.clear();
  clearAllTabRouters();
  clearAllTabDirtyAndDispose();
  useJumpStore.setState({ target: null });
  confirmCalls.length = 0;
  usePortalTabsStore.setState({
    tabs: [
      { id: 't1', url: '/tasks?view=kanban', pinned: false },
      { id: 't2', url: '/tasks?view=list&cards=letter:l-1', pinned: false },
    ],
    activeId: 't1',
    histories: {
      t1: { entries: ['/tasks?view=kanban'], index: 0 },
      t2: { entries: ['/tasks?view=list&cards=letter:l-1'], index: 0 },
    },
    mountedIds: ['t1'],
    lastActiveAt: { t1: 1000 },
    reloadNonce: {},
  });
  unsubAdapter = registerActiveTabRouterAdapter(createDesktopActiveTabAdapter(DummyFrame));
  unsubConfirm = registerDirtyConfirmHandler((req) => confirmCalls.push(req));
});

afterEach(() => {
  cleanup();
  unsubConfirm?.();
  unsubAdapter?.();
  clearAllTabRouters();
  clearAllTabDirtyAndDispose();
  useJumpStore.setState({ target: null });
});

describe('DesktopTabsRuntime: изоляция роутеров, история ◀ ▶ и пуши В2/В3 (#1992)', () => {
  it('две вкладки одного модуля имеют независимые MemoryRouter, search-фильтры и историю ◀ ▶', async () => {
    const r1 = getOrCreateTabRouter('t1', DummyFrame);
    const r2 = getOrCreateTabRouter('t2', DummyFrame);
    expect(r1).not.toBe(r2);

    render(
      <>
        <RouterProvider router={r1} />
        <RouterProvider router={r2} />
      </>,
    );

    await r1.navigate({ href: '/letters' } as never);
    await waitFor(() => {
      expect(usePortalTabsStore.getState().tabs.find((t) => t.id === 't1')?.url).toBe('/letters');
    });
    expect(
      decodeURIComponent(usePortalTabsStore.getState().tabs.find((t) => t.id === 't2')?.url ?? ''),
    ).toBe('/tasks?view=list&cards=letter:l-1');
    expect(canBack(usePortalTabsStore.getState(), 't1')).toBe(true);
    expect(canBack(usePortalTabsStore.getState(), 't2')).toBe(false);

    // Шаг «Назад» и «Вперёд» по активной вкладке через active-tab-router.
    backActiveTab();
    await waitFor(() => {
      expect(usePortalTabsStore.getState().tabs.find((t) => t.id === 't1')?.url).toBe(
        '/tasks?view=kanban',
      );
    });
    expect(canForward(usePortalTabsStore.getState(), 't1')).toBe(true);

    forwardActiveTab();
    await waitFor(() => {
      expect(usePortalTabsStore.getState().tabs.find((t) => t.id === 't1')?.url).toBe('/letters');
    });
  });

  it('В2: пуш чата фокусирует существующую (даже спящую!) вкладку этого чата без создания новой', () => {
    const chatTabId = usePortalTabsStore.getState().openTab('/chat/conv-42', { focus: false });
    expect(usePortalTabsStore.getState().mountedIds).not.toContain(chatTabId);
    const countBefore = usePortalTabsStore.getState().tabs.length;

    const messageUuid = '00000000-0000-4000-8000-000000000009';
    openConversationFromPush({
      conversationId: 'conv-42',
      url: '/chat/conv-42?thread=th-7',
      threadRootId: 'th-7',
      messageId: messageUuid,
    });

    const state = usePortalTabsStore.getState();
    expect(state.tabs).toHaveLength(countBefore);
    expect(state.activeId).toBe(chatTabId);
    expect(state.mountedIds).toContain(chatTabId);
    expect(state.tabs.find((t) => t.id === chatTabId)?.url).toBe('/chat/conv-42?thread=th-7');
    expect(useJumpStore.forTab(chatTabId).getState().target).toMatchObject({
      conversationId: 'conv-42',
      messageId: messageUuid,
      threadRootId: 'th-7',
    });
  });

  it('В2: если чат не открыт на вкладках и активная не /chat* — открывает слайдер messenger поверх текущей', async () => {
    const r1 = getOrCreateTabRouter('t1', DummyFrame);
    render(<RouterProvider router={r1} />);
    await r1.load();

    const convId = '00000000-0000-4000-8000-000000000099';
    const countBefore = usePortalTabsStore.getState().tabs.length;
    openConversationFromPush({
      conversationId: convId,
      url: `/chat/${convId}`,
      threadRootId: null,
      messageId: '00000000-0000-4000-8000-000000000001',
    });

    expect(usePortalTabsStore.getState().tabs).toHaveLength(countBefore);
    expect(usePortalTabsStore.getState().activeId).toBe('t1');
    await waitFor(() => {
      expect(decodeURIComponent(getActiveTabHref())).toContain(`cards=messenger:${convId}`);
    });
  });

  it('В3: nodus://open с /?cards=... открывает карточку поверх текущей вкладки, а /letters?cards=... навигирует текущую', async () => {
    const r1 = getOrCreateTabRouter('t1', DummyFrame);
    render(<RouterProvider router={r1} />);
    await r1.load();

    const taskId = '00000000-0000-4000-8000-000000000007';
    const letterId = '00000000-0000-4000-8000-000000000002';
    const countBefore = usePortalTabsStore.getState().tabs.length;

    openExternalPortalUrl(`/?cards=task:${taskId}`);
    expect(usePortalTabsStore.getState().tabs).toHaveLength(countBefore);
    await waitFor(() => {
      expect(getActiveTabHref()).toContain('/tasks');
      expect(decodeURIComponent(getActiveTabHref())).toContain(`task:${taskId}`);
    });

    openExternalPortalUrl(`/letters?cards=letter:${letterId}`);
    expect(usePortalTabsStore.getState().tabs).toHaveLength(countBefore);
    await waitFor(() => {
      expect(getActiveTabHref()).toContain('/letters');
      expect(decodeURIComponent(getActiveTabHref())).toContain(`letter:${letterId}`);
    });

    // Небезопасные внешние/протокольные URL на границе порта отбрасываются (AppSec defense-in-depth).
    openExternalPortalUrl('https://evil.example/phish');
    openExternalPortalUrl('//evil.example/phish');
    openExternalPortalUrl('javascript:alert(1)');
    openExternalPortalUrl('/api/v1/users');
    expect(getActiveTabHref()).toContain('/letters');
  });

  it('requestCloseTab и requestReloadActiveTab на dirty-вкладке запрашивают подтверждение и фокусируют вкладку', () => {
    setTabDirty('t2', 'kb-editor', true);

    requestCloseTab('t2');
    expect(usePortalTabsStore.getState().activeId).toBe('t2');
    expect(confirmCalls).toEqual([{ mode: 'close', tabId: 't2' }]);
    expect(usePortalTabsStore.getState().tabs).toHaveLength(2);

    requestReloadActiveTab();
    expect(confirmCalls).toEqual([
      { mode: 'close', tabId: 't2' },
      { mode: 'reload', tabId: 't2' },
    ]);
  });

  it('TabErrorScreen показывает кнопку «Обновить вкладку» и увеличивает reloadNonce своей вкладки', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(
        <TabContextProvider tabId="t1" isActive>
          <TabErrorScreen error={new Error('boom')} />
        </TabContextProvider>,
      );
      screen.getByRole('button', { name: ui.desktop.tabReloadAction }).click();
      expect(usePortalTabsStore.getState().reloadNonce['t1']).toBe(1);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('В2: если активная вкладка на /chat*, пуш другой беседы навигирует в ней, а повторный пуш с активным мессенджером подменяет карточку', async () => {
    const r1 = getOrCreateTabRouter('t1', DummyFrame);
    render(<RouterProvider router={r1} />);
    await r1.load();

    const c1 = '00000000-0000-4000-8000-000000000101';
    const c2 = '00000000-0000-4000-8000-000000000102';
    const msgId = '00000000-0000-4000-8000-000000000103';

    // Открываем карточку c1 поверх /tasks, затем подменяем её на c2.
    openConversationFromPush({
      conversationId: c1,
      url: `/chat/${c1}`,
      threadRootId: null,
      messageId: null,
    });
    await waitFor(() =>
      expect(decodeURIComponent(getActiveTabHref())).toContain(`messenger:${c1}`),
    );

    openConversationFromPush({
      conversationId: c2,
      url: `/chat/${c2}`,
      threadRootId: null,
      messageId: msgId,
    });
    await waitFor(() =>
      expect(decodeURIComponent(getActiveTabHref())).toContain(`messenger:${c2}`),
    );

    // Переводим t1 в /chat, затем шлём пуш c1 — t1 переходит прямо в /chat/c1 без слайдера.
    await r1.navigate({ to: '/chat' } as never);
    await waitFor(() => expect(getActiveTabHref()).toBe('/chat'));
    openConversationFromPush({
      conversationId: c1,
      url: `/chat/${c1}`,
      threadRootId: null,
      messageId: msgId,
    });
    await waitFor(() => expect(getActiveTabHref()).toBe(`/chat/${c1}`));

    // Повторный пуш по уже открытой ЖИВОЙ вкладке t1 с новым thread обновляет её URL.
    openConversationFromPush({
      conversationId: c1,
      url: `/chat/${c1}?thread=th-2`,
      threadRootId: 'th-2',
      messageId: msgId,
    });
    await waitFor(() => expect(getActiveTabHref()).toBe(`/chat/${c1}?thread=th-2`));
  });

  it('invalidateActiveTabQueries исключает officeKeys.session (key[2] === "office-session") фоновых вкладок', () => {
    const sessionKey = officeKeys.session('file-uuid-1', 'edit', 3);
    const otherKey = ['tasks', 'list'] as const;
    expect(isOfficeSessionQueryKey(sessionKey)).toBe(true);
    expect(isOfficeSessionQueryKey(otherKey)).toBe(false);

    const invSpy = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
    try {
      invalidateActiveTabQueries();
      expect(invSpy).toHaveBeenCalledTimes(1);
      const opts = invSpy.mock.calls[0]?.[0];
      expect(opts?.refetchType).toBe('active');
      expect(opts?.predicate?.({ queryKey: sessionKey } as never)).toBe(false);
      expect(opts?.predicate?.({ queryKey: otherKey } as never)).toBe(true);
    } finally {
      invSpy.mockRestore();
    }
  });
});
