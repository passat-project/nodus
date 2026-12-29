// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui } from '@nodus/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { usePortalTabsStore } from '../../features/portal-tabs/model/tabs-store.js';
import {
  NotFoundScreen,
  RootNotFoundScreen,
  RootRouterErrorScreen,
  RouterErrorScreen,
} from './system-screens.js';

/**
 * Системные экраны роутера (#1290): выход «На главную» обязан сбрасывать
 * адрес активной вкладки оболочки на `/home` (разрыв петли 404/ошибки), а
 * корневые обёртки в десктопе — сохранять `ShellPanel` безрамочного окна.
 */

function renderWithRouter(node: () => ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute({ component: node as never });
  const testRouter = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={testRouter as never} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  usePortalTabsStore.setState({
    tabs: [{ id: 't1', url: '/employees', pinned: false }],
    activeId: 't1',
    histories: { t1: { entries: ['/employees'], index: 0 } },
    mountedIds: ['t1'],
  });
});

afterEach(() => {
  cleanup();
  delete (window as { nodusDesktop?: object }).nodusDesktop;
  usePortalTabsStore.setState({ tabs: [], activeId: null, histories: {}, mountedIds: [] });
  window.localStorage.clear();
});

describe('system-screens: выход из 404/ошибки и ShellPanel в оболочке (#1290)', () => {
  it('NotFoundScreen: клик «На главную» сбрасывает битый адрес активной вкладки на /home', async () => {
    renderWithRouter(() => <NotFoundScreen />);
    const link = await screen.findByRole('link', { name: ui.common.backHome });
    fireEvent.click(link);
    expect(usePortalTabsStore.getState().tabs[0]!.url).toBe('/home');
    expect(usePortalTabsStore.getState().histories['t1']).toEqual({ entries: ['/home'], index: 0 });
  });

  it('RouterErrorScreen: клик «На главную» сбрасывает падающий адрес активной вкладки на /home', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderWithRouter(() => <RouterErrorScreen error={new Error('boom')} />);
      const link = await screen.findByRole('link', { name: ui.common.backHome });
      fireEvent.click(link);
      expect(usePortalTabsStore.getState().tabs[0]!.url).toBe('/home');
    } finally {
      consoleError.mockRestore();
    }
  });

  it('RootNotFoundScreen и RootRouterErrorScreen в оболочке рендерят ShellPanel, в браузере — нет', async () => {
    const { unmount } = renderWithRouter(() => <RootNotFoundScreen />);
    await screen.findByRole('link', { name: ui.common.backHome });
    expect(document.querySelector('[data-shell-panel]')).toBeNull();
    unmount();

    (window as { nodusDesktop?: object }).nodusDesktop = {
      shellVersion: '1.0.0',
      platform: 'windows',
      getShellInfo: vi.fn(async () => ({ version: '1.0.0', platform: 'windows' })),
      getUpdateState: vi.fn(async () => ({ status: 'idle', version: null })),
      windowIsMaximized: vi.fn(async () => false),
      onEvent: vi.fn(() => () => undefined),
    };
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 404 }));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const first = renderWithRouter(() => <RootNotFoundScreen />);
      await screen.findByRole('link', { name: ui.common.backHome });
      expect(document.querySelector('[data-shell-panel]')).not.toBeNull();
      first.unmount();

      renderWithRouter(() => <RootRouterErrorScreen error={new Error('boom')} />);
      await screen.findByRole('link', { name: ui.common.backHome });
      expect(document.querySelector('[data-shell-panel]')).not.toBeNull();
    } finally {
      fetchSpy.mockRestore();
      consoleError.mockRestore();
    }
  });
});
