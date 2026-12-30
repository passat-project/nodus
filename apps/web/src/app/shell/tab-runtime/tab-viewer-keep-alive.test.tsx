// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Лёгкий мок FileViewerBody для проверки keep-alive слотов без сети и pdf.js.
vi.mock('../../../shared/files/file-viewer-body.jsx', () => ({
  useViewerRoute: (target: { fileId: string; name?: string } | null) =>
    target
      ? { kind: target.name?.endsWith('.docx') ? ('office' as const) : ('pdf' as const) }
      : null,
  FileViewerBody: ({
    target,
    isTabActive,
  }: {
    target: { fileId: string; name: string };
    isTabActive?: boolean;
  }) => (
    <div data-testid={`viewer-body-${target.fileId}`} data-active={String(isTabActive)}>
      {target.name}
    </div>
  ),
}));

vi.mock('../../../shared/files/api.js', () => ({
  useOfficeSession: () => ({ data: { canEdit: true } }),
}));

import { useRouteDocStore } from '../../../features/automation/model/route-doc-store.js';
import type { PortalTab } from '../../../features/portal-tabs/model/tabs-store.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useJumpStore } from '../../../shared/chat/jump-store.js';
import { useMediaLightboxStore } from '../../../shared/chat/media-lightbox-store.js';
import { useSelectionStore } from '../../../shared/chat/selection-store.js';
import { useVoicePlayerStore } from '../../../shared/chat/voice/voice-player-store.js';
import { closeAllTabViewers, useViewerStore } from '../../../shared/files/viewer-store.js';
import { registerActiveTabRouterAdapter } from '../../../shared/lib/active-tab-router.js';
import { clearAllTabDirtyAndDispose, isTabDirty } from '../../../shared/lib/tab-dirty-registry.js';
import { registerActiveTabIdSource } from '../../../shared/lib/tab-scoped-store.js';
import { resetSessionState } from '../../../shared/session-reset.js';
import { useCardMotionStore } from '../card-motion-store.js';
import { GlobalVoiceMiniPlayer } from './global-voice-mini-player.js';
import { TabViewerKeepAliveHost } from './tab-viewer-keep-alive-host.js';

const TABS: PortalTab[] = [
  { id: 't1', url: '/chat/c1', pinned: false },
  { id: 't2', url: '/tasks?view=kanban', pinned: false },
];

let activeTabId: string | null = 't1';
const tabListeners = new Set<() => void>();
let unsubTabId: (() => void) | null = null;

function switchActive(id: string) {
  activeTabId = id;
  for (const fn of tabListeners) fn();
}

beforeEach(() => {
  (window as { nodusDesktop?: object }).nodusDesktop = {};
  activeTabId = 't1';
  tabListeners.clear();
  clearAllTabDirtyAndDispose();
  useAuthStore.setState({
    status: 'authenticated',
    accessToken: 'tok',
    user: { id: 'u1', email: 'u1@n.by', displayName: 'U1', permissions: ['files.read'] },
  });
  unsubTabId = registerActiveTabIdSource({
    getActiveTabId: () => activeTabId,
    subscribe: (listener) => {
      tabListeners.add(listener);
      return () => tabListeners.delete(listener);
    },
  });
});

afterEach(() => {
  cleanup();
  unsubTabId?.();
  resetSessionState();
  clearAllTabDirtyAndDispose();
  delete (window as { nodusDesktop?: object }).nodusDesktop;
});

describe('Пакет 2: изоляция per-tab сторов и TabViewerKeepAliveHost (#1992)', () => {
  it('экранные сторы (viewer, lightbox, selection, jump, routeDoc, cardMotion) изолированы по вкладкам', () => {
    useViewerStore.forTab('t1').getState().open({
      fileId: 'f1',
      name: 'doc-1.pdf',
      mime: 'application/pdf',
      size: 100,
      url: '/files/f1',
    });
    expect(useViewerStore.forTab('t1').getState().target?.fileId).toBe('f1');
    expect(useViewerStore.forTab('t2').getState().target).toBeNull();

    useSelectionStore.forTab('t1').getState().enter('conv:c1', 'm1');
    expect(useSelectionStore.forTab('t1').getState().ids).toEqual(['m1']);
    expect(useSelectionStore.forTab('t2').getState().ids).toEqual([]);

    useJumpStore.forTab('t2').getState().request('c2', 'm2', null);
    expect(useJumpStore.forTab('t1').getState().target).toBeNull();
    expect(useJumpStore.forTab('t2').getState().target?.messageId).toBe('m2');

    useCardMotionStore.forTab('t1').getState().setCardClosing(true);
    expect(useCardMotionStore.forTab('t1').getState().cardClosing).toBe(true);
    expect(useCardMotionStore.forTab('t2').getState().cardClosing).toBe(false);

    useMediaLightboxStore
      .forTab('t1')
      .getState()
      .open({
        initialAttachmentId: 'a1',
        initialItems: [],
        context: { mode: 'static', items: [] },
      });
    expect(useMediaLightboxStore.forTab('t1').getState().request?.initialAttachmentId).toBe('a1');
    expect(useMediaLightboxStore.forTab('t2').getState().request).toBeNull();

    // Два разных редактора маршрута (Review Focus #6) не затирают друг друга.
    expect(useRouteDocStore.forTab('t1')).not.toBe(useRouteDocStore.forTab('t2'));
  });

  it('TabViewerKeepAliveHost скрывает вьюер T1 через visibility:hidden + inert без размонтирования и изолирует Esc', () => {
    const client = new QueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <TabViewerKeepAliveHost warmTabs={TABS} activeId="t1" reloadNonce={{}} />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    act(() => {
      useViewerStore.forTab('t1').getState().open({
        fileId: 'f1',
        name: 'Договор.pdf',
        mime: 'application/pdf',
        size: 1200,
        url: '/files/f1',
      });
    });

    const slot1 = document.querySelector<HTMLElement>('[data-tab-viewer-slot="t1"]')!;
    const slot2 = document.querySelector<HTMLElement>('[data-tab-viewer-slot="t2"]')!;
    expect(slot1.style.visibility).toBe('visible');
    expect(slot1.style.getPropertyValue('--tab-portal-top')).toBe('40px');
    expect(slot1.getAttribute('data-tab-hidden')).toBeNull();
    expect(slot1.querySelector('[data-testid="viewer-body-f1"]')).toBeTruthy();
    expect(slot2.querySelector('[data-testid="viewer-body-f1"]')).toBeNull();

    // Переключение T1 -> T2: слот T1 скрыт (visibility: hidden + inert), но DOM вьюера ЖИВОЙ (0 мс возврат).
    act(() => switchActive('t2'));
    rerender(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <TabViewerKeepAliveHost warmTabs={TABS} activeId="t2" reloadNonce={{}} />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    expect(slot1.style.visibility).toBe('hidden');
    expect(slot1.getAttribute('data-tab-hidden')).toBe('true');
    expect(slot1.hasAttribute('inert')).toBe(true);
    const body = screen.getByTestId('viewer-body-f1');
    expect(body.getAttribute('data-active')).toBe('false');

    // Нажатие Esc на T2 НЕ закрывает скрытый файл T1!
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(useViewerStore.forTab('t1').getState().target?.fileId).toBe('f1');

    // Смена permissions пользователя закрывает просмотрщики во всех вкладках (включая скрытую T1, И1).
    act(() => {
      useAuthStore.setState((s) => ({
        ...s,
        user: s.user ? { ...s.user, permissions: [] } : null,
      }));
    });
    expect(useViewerStore.forTab('t1').getState().target).toBeNull();
  });

  it('GlobalVoiceMiniPlayer виден вне /chat при активном голосовом и скрыт на /chat и поверх карточки messenger (В1)', () => {
    const client = new QueryClient();
    let loc = {
      pathname: '/tasks',
      searchStr: '',
      search: {} as Record<string, unknown>,
      hash: '',
    };
    const listeners = new Set<() => void>();
    const unsub = registerActiveTabRouterAdapter({
      getRouter: () => null,
      getLocation: () => loc,
      subscribe: (fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      navigate: () => {},
      openCard: () => {},
      openCards: () => {},
      replaceTopCard: () => {},
      openMessengerCard: () => {},
      back: () => {},
      forward: () => {},
    });

    try {
      useVoicePlayerStore.setState({
        active: {
          attachmentId: 'v1',
          conversationId: 'c1',
          messageId: 'm1',
          threadRootId: null,
          authorName: 'Иван Петров',
          durationMs: 12_000,
          url: '/files/v1.ogg',
          waveform: [0.5],
        },
        playing: true,
      });

      const { container } = render(
        <QueryClientProvider client={client}>
          <GlobalVoiceMiniPlayer />
        </QueryClientProvider>,
      );

      // На /tasks мини-плеер виден.
      expect(container.querySelector('[data-global-voice-player]')).not.toBeNull();

      // На /chat мини-плеер скрывается (там свой VoiceMiniPlayer).
      act(() => {
        loc = { pathname: '/chat/c1', searchStr: '', search: {}, hash: '' };
        for (const fn of listeners) fn();
      });
      expect(container.querySelector('[data-global-voice-player]')).toBeNull();

      // На /tasks с карточкой messenger поверх — тоже скрывается.
      act(() => {
        loc = {
          pathname: '/tasks',
          searchStr: '?cards=messenger:00000000-0000-4000-8000-000000000001',
          search: { cards: 'messenger:00000000-0000-4000-8000-000000000001' },
          hash: '',
        };
        for (const fn of listeners) fn();
      });
      expect(container.querySelector('[data-global-voice-player]')).toBeNull();
    } finally {
      useVoicePlayerStore.setState({ active: null, playing: false });
      unsub();
    }
  });

  it('фоновое closeAllTabViewers() размонтирует скрытый AttachmentViewer и безусловно снимает office-edit dirty', () => {
    const client = new QueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <TabViewerKeepAliveHost warmTabs={TABS} activeId="t1" reloadNonce={{}} />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    act(() => {
      useViewerStore.forTab('t1').getState().open({
        fileId: 'f-oo',
        name: 'Смета.docx',
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        size: 500,
        url: '/files/f-oo',
      });
    });
    // Переходим в режим редактирования ONLYOFFICE кликом по штатной кнопке.
    fireEvent.click(screen.getByRole('button', { name: /Редактировать/i }));
    expect(isTabDirty('t1')).toBe(true);

    // Переключаемся на t2 (t1 теперь скрыта в фоне), затем срабатывает closeAllTabViewers().
    act(() => {
      rerender(
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <TabViewerKeepAliveHost warmTabs={TABS} activeId="t2" reloadNonce={{}} />
          </TooltipProvider>
        </QueryClientProvider>,
      );
    });
    act(() => {
      closeAllTabViewers();
    });

    expect(useViewerStore.forTab('t1').getState().target).toBeNull();
    expect(isTabDirty('t1')).toBe(false);
  });
});
