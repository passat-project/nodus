// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  isMobile: true,
  navigate: vi.fn(),
  chatEnabled: true,
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => h.navigate,
}));
vi.mock('../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => h.isMobile,
}));
vi.mock('../shared/api/module-available.js', () => ({
  useModuleEnabled: (mod: string) => (mod === 'chat' ? h.chatEnabled : true),
}));
vi.mock('../features/home/pages/home-dashboard-page.js', () => ({
  HomeDashboardPage: () => <div data-testid="desktop-home" />,
}));

import { HomeRoute } from './home-route.js';

/** Тесты маршрута `/home`: на телефоне перенаправляет в «Чаты», на десктопе рендерит дашборд (#1283). */
describe('HomeRoute', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.isMobile = true;
    h.chatEnabled = true;
  });
  afterEach(cleanup);

  it('на мобильном перенаправляет на /chat (и на /tasks если чат выключен) с сохранением search (W16-05)', () => {
    const { rerender } = render(<HomeRoute />);
    expect(screen.queryByTestId('desktop-home')).toBeNull();
    expect(h.navigate).toHaveBeenCalledWith({
      to: '/chat',
      search: expect.any(Function),
      replace: true,
    });
    const preserve = h.navigate.mock.calls[0]?.[0]?.search as (
      prev: Record<string, unknown>,
    ) => Record<string, unknown>;
    expect(preserve({ cards: 'task:1' })).toEqual({ cards: 'task:1' });

    h.chatEnabled = false;
    rerender(<HomeRoute />);
    expect(h.navigate).toHaveBeenLastCalledWith({
      to: '/tasks',
      search: expect.any(Function),
      replace: true,
    });
  });

  it('на десктопе рендерит штатный HomeDashboardPage без редиректа', () => {
    h.isMobile = false;
    render(<HomeRoute />);
    expect(screen.getByTestId('desktop-home')).toBeTruthy();
    expect(h.navigate).not.toHaveBeenCalled();
  });
});
