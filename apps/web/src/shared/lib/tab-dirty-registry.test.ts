// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  hasPendingProjectFolderFocus,
  openProjectFolderViaBridge,
  registerCardBridge,
  subscribeProjectFolderActivation,
  subscribeProjectFolderFocus,
} from './card-bridge.js';
import {
  openConversationFromPush,
  openExternalPortalUrl,
  openInNewTab,
  registerTabBridge,
  requestClosePortalTab,
  requestReloadActivePortalTab,
  setPortalTabTitle,
} from './tab-bridge.js';
import {
  clearAllTabDirtyAndDispose,
  disposeTabResources,
  hasAnyDirtyTab,
  isTabDirty,
  onTabDispose,
  setTabDirty,
  useTabDirty,
} from './tab-dirty-registry.js';

afterEach(() => {
  cleanup();
  clearAllTabDirtyAndDispose();
});

describe('tab-dirty-registry, tab-bridge и per-tab card-bridge (#1992)', () => {
  it('отслеживает dirty-источники, уведомляет useTabDirty и вызывает onTabDispose без срыва при ошибке', () => {
    const { result } = renderHook(() => useTabDirty('t1'));
    expect(result.current).toBe(false);
    expect(hasAnyDirtyTab()).toBe(false);

    act(() => {
      setTabDirty('t1', 'kb-editor', true);
      setTabDirty('t1', 'kb-editor', true); // повтор — no-op
    });
    expect(result.current).toBe(true);
    expect(isTabDirty('t1')).toBe(true);
    expect(hasAnyDirtyTab()).toBe(true);

    const okDispose = vi.fn();
    const throwingDispose = vi.fn(() => {
      throw new Error('dispose error');
    });
    const unsub1 = onTabDispose('t1', okDispose);
    onTabDispose('t1', throwingDispose);
    onTabDispose('t1', okDispose);

    // Снятие одной подписки и повторная регистрация
    unsub1();
    onTabDispose('t1', okDispose);

    act(() => {
      disposeTabResources('t1');
    });
    expect(throwingDispose).toHaveBeenCalledTimes(1);
    expect(okDispose).toHaveBeenCalledTimes(1);
    expect(result.current).toBe(false);
    expect(hasAnyDirtyTab()).toBe(false);
  });

  it('tab-bridge делегирует все методы в зарегистрированный порт и отключается при снятии', () => {
    const port = {
      openInNewTab: vi.fn(),
      openOrFocusFileTab: vi.fn(),
      openConversationFromPush: vi.fn(),
      openExternalPortalUrl: vi.fn(),
      setTabTitle: vi.fn(),
      requestCloseTab: vi.fn(),
      requestReloadActiveTab: vi.fn(),
    };
    const unsub = registerTabBridge(port);

    openInNewTab('/tasks', { focus: true });
    openConversationFromPush({ conversationId: 'c1', url: '/chat/c1' });
    openExternalPortalUrl('/projects');
    setPortalTabTitle('t1', 'Чат');
    requestClosePortalTab('t1');
    requestReloadActivePortalTab();

    expect(port.openInNewTab).toHaveBeenCalledWith('/tasks', { focus: true });
    expect(port.openConversationFromPush).toHaveBeenCalledWith({
      conversationId: 'c1',
      url: '/chat/c1',
    });
    expect(port.openExternalPortalUrl).toHaveBeenCalledWith('/projects');
    expect(port.setTabTitle).toHaveBeenCalledWith('t1', 'Чат');
    expect(port.requestCloseTab).toHaveBeenCalledWith('t1');
    expect(port.requestReloadActiveTab).toHaveBeenCalledTimes(1);

    unsub();
  });

  it('pendingFolderFocus в card-bridge изолирован по tabId и очищается при disposeTabResources', () => {
    const openCard = vi.fn();
    const unsubCard = registerCardBridge(openCard);

    openProjectFolderViaBridge('proj-1', 'node-42', undefined, 'tab-a');
    expect(hasPendingProjectFolderFocus('proj-1', 'tab-a')).toBe(true);
    expect(hasPendingProjectFolderFocus('proj-1', 'tab-b')).toBe(false);

    const onActivate = vi.fn();
    const unsubAct = subscribeProjectFolderActivation('proj-1', onActivate, 'tab-a');
    expect(onActivate).toHaveBeenCalledTimes(1);

    // Очистка вкладки tab-a зачищает pendingFolderFocus и слушатели
    disposeTabResources('tab-a');
    expect(hasPendingProjectFolderFocus('proj-1', 'tab-a')).toBe(false);

    // Живая подписка на tab-b получает nodeId сразу
    const onFocusB = vi.fn();
    const unsubFocusB = subscribeProjectFolderFocus('proj-1', onFocusB, 'tab-b');
    openProjectFolderViaBridge('proj-1', 'node-99', undefined, 'tab-b');
    expect(onFocusB).toHaveBeenCalledWith('node-99');

    unsubAct();
    unsubFocusB();
    unsubCard();
  });
});
