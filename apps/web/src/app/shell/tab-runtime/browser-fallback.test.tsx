// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { usePortalTabsStore } from '../../../features/portal-tabs/model/tabs-store.js';
import { useTabsController } from '../../../features/portal-tabs/model/use-tabs-controller.js';
import { isDesktopShell } from '../../../shared/desktop/desktop-bridge.js';
import {
  BROWSER_TAB_ID,
  isTabMounted,
  useIsTabActive,
  useTabId,
} from '../../../shared/lib/tab-context.js';
import { router } from '../../router.js';

beforeEach(() => {
  delete (window as { nodusDesktop?: object }).nodusDesktop;
  usePortalTabsStore.setState({
    tabs: [],
    activeId: null,
    histories: {},
    mountedIds: [],
    lastActiveAt: {},
    reloadNonce: {},
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Браузерный режим (!isDesktopShell): нулевая регрессия (И2 / К8 #1992)', () => {
  it('в обычном браузере корневой router содержит полные маршруты разделов, без заглушки /$', () => {
    expect(isDesktopShell()).toBe(false);
    const paths = Object.keys(router.routesByPath);
    expect(paths).toContain('/home');
    expect(paths).toContain('/tasks');
    expect(paths).toContain('/chat/$conversationId');
    expect(paths).toContain('/company/kb/pages/$pageId');
    expect(paths).not.toContain('/$');
  });

  it('useTabsController и TabContext в браузере не активируют стор вкладок и отдают дефолтный браузерный контекст', () => {
    renderHook(() => useTabsController());
    expect(usePortalTabsStore.getState().tabs).toEqual([]);
    expect(usePortalTabsStore.getState().activeId).toBeNull();

    const { result } = renderHook(() => ({
      tabId: useTabId(),
      isActive: useIsTabActive(),
      mounted: isTabMounted(BROWSER_TAB_ID),
    }));
    expect(result.current).toEqual({
      tabId: BROWSER_TAB_ID,
      isActive: true,
      mounted: false,
    });
  });
});
