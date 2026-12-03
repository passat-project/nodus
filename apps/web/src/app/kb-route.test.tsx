// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from '../shared/auth-store.js';
import { KbRoute } from './kb-route.js';

/**
 * Тесты маршрута `/kb` (`KbRoute`): гейт фичефлага `kb` (I10) и переключение на `?tab=access` (#1208).
 */
const searchState = vi.hoisted(() => ({ tab: undefined as string | undefined }));

vi.mock('@tanstack/react-router', () => ({
  useSearch: () => ({ tab: searchState.tab }),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock('../features/kb/pages/kb-page.js', () => ({
  KbPage: () => <div data-testid="kb-page-stub">KB</div>,
}));
vi.mock('../shared/access/module-access-matrix.js', () => ({
  ModuleAccessMatrix: ({ module }: { module: string }) => (
    <div data-testid="kb-access-stub">{module}</div>
  ),
}));
vi.mock('./shell/system-screens.js', () => ({
  NotFoundScreen: () => <div data-testid="not-found-stub">404</div>,
}));

describe('KbRoute (#1208)', () => {
  afterEach(() => {
    cleanup();
    searchState.tab = undefined;
  });

  it('при выключенном флаге kb рендерит NotFoundScreen, при включённом — KbPage или матрицу прав', () => {
    useAuthStore.setState({ user: { id: 'u1', modules: ['tasks'] } as never });
    render(<KbRoute />);
    expect(screen.getByTestId('not-found-stub')).toBeTruthy();

    cleanup();
    useAuthStore.setState({ user: { id: 'u1', modules: ['tasks', 'kb'] } as never });
    render(<KbRoute />);
    expect(screen.getByTestId('kb-page-stub')).toBeTruthy();

    cleanup();
    searchState.tab = 'access';
    render(<KbRoute />);
    expect(screen.getByTestId('kb-access-stub').textContent).toBe('kb');
  });
});
