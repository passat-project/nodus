// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useSearchStore } from '../../features/search/model/search-store.js';
import { useMobileSearchNavigation } from './mobile-search-navigation.js';

const routerMocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  marked: false,
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => routerMocks.navigate,
  useRouterState: ({
    select,
  }: {
    select: (s: { location: { search: { mobileSearch?: boolean } } }) => boolean;
  }) => select({ location: { search: { mobileSearch: routerMocks.marked } } }),
}));

/** Проверяет переходы полноэкранного мобильного поиска через URL и history.back(). */
describe('useMobileSearchNavigation', () => {
  beforeEach(() => {
    routerMocks.navigate.mockReset();
    routerMocks.marked = false;
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('open сбрасывает фильтры поиска и открывает слой через search.mobileSearch=true', () => {
    let api!: ReturnType<typeof useMobileSearchNavigation>;
    function Probe() {
      api = useMobileSearchNavigation(true, false);
      return null;
    }

    const resetSpy = vi.spyOn(useSearchStore.getState(), 'resetFilters');
    const closeSpy = vi.spyOn(useSearchStore.getState(), 'close');
    render(<Probe />);
    expect(api.layer).toBeUndefined();

    api.open();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(resetSpy).toHaveBeenCalledTimes(1);
    expect(routerMocks.navigate).toHaveBeenCalledTimes(1);
    const arg = routerMocks.navigate.mock.calls[0]![0] as {
      search: (p: Record<string, unknown>) => Record<string, unknown>;
      state: (p: Record<string, unknown>) => Record<string, unknown>;
    };
    expect(arg.search({ a: 1 })).toEqual({ a: 1, mobileSearch: true });
    expect(arg.state({})).toEqual({ nodusMobileSearch: true });
  });

  it('close вызывает history.back() при своей записи в истории и replace-навигацию при прямой ссылке', () => {
    routerMocks.marked = true;
    let api!: ReturnType<typeof useMobileSearchNavigation>;
    function Probe({ covered }: { covered: boolean }) {
      api = useMobileSearchNavigation(true, covered);
      return null;
    }

    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    const { rerender } = render(<Probe covered={false} />);
    expect(api.layer?.visible).toBe(true);

    // Без nodusMobileSearch (прямая ссылка) — чистит параметр через replace.
    api.layer?.close();
    expect(backSpy).not.toHaveBeenCalled();
    expect(routerMocks.navigate).toHaveBeenCalledWith(expect.objectContaining({ replace: true }));
    const replaceArg = routerMocks.navigate.mock.calls[0]![0] as {
      search: (p: Record<string, unknown>) => Record<string, unknown>;
    };
    expect(replaceArg.search({ mobileSearch: true, q: '1' })).toEqual({
      mobileSearch: undefined,
      q: '1',
    });

    // Со своей записью истории без чужого оверлея — откатывает через history.back().
    window.history.replaceState({ nodusMobileSearch: true }, '', '/');
    rerender(<Probe covered />);
    expect(api.layer?.visible).toBe(false);
    api.layer?.close();
    expect(backSpy).toHaveBeenCalledTimes(1);
  });
});
