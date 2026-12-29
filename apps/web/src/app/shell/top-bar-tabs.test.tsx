// @vitest-environment jsdom
import { Profiler } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NavModuleDef, NavTabDef } from './nav-registry.js';

const h = vi.hoisted(() => ({
  width: 343,
  openInNewTab: vi.fn(),
  observers: [] as Array<{ callback: ResizeObserverCallback; targets: Element[] }>,
}));

class ResizeObserverMock {
  private readonly record: { callback: ResizeObserverCallback; targets: Element[] };

  constructor(callback: ResizeObserverCallback) {
    this.record = { callback, targets: [] };
    h.observers.push(this.record);
  }

  observe(target: Element) {
    this.record.targets.push(target);
  }

  unobserve(target: Element) {
    this.record.targets = this.record.targets.filter((item) => item !== target);
  }

  disconnect() {
    const index = h.observers.indexOf(this.record);
    if (index >= 0) h.observers.splice(index, 1);
  }
}

/** Эмулирует кадр изменения ширины полосы (анимация реек/ресайз окна). */
function resizeTabs(width: number) {
  act(() => {
    h.width = width;
    for (const observer of [...h.observers]) {
      observer.callback(
        observer.targets.map((target) => ({
          target,
          borderBoxSize: [{ inlineSize: width, blockSize: 0 }],
        })) as unknown as ResizeObserverEntry[],
        {} as ResizeObserver,
      );
    }
  });
}

vi.mock('../../shared/lib/tab-bridge.js', () => ({
  openInNewTab: (...args: unknown[]) => h.openInNewTab(...args),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    search,
    children,
    ...props
  }: {
    to?: string;
    search?: Record<string, string> | ((prev: Record<string, unknown>) => Record<string, unknown>);
    children?: React.ReactNode;
  } & Record<string, unknown>) => {
    const resolved = typeof search === 'function' ? search({ type: 't-1', q: 'abc' }) : search;
    const params = new URLSearchParams(
      Object.entries(resolved ?? {}).map(([k, v]) => [k, String(v)]),
    ).toString();
    return (
      <a href={params ? `${to ?? ''}?${params}` : (to ?? '')} {...props}>
        {children}
      </a>
    );
  },
}));
vi.mock('@nodus/ui/components/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="more-menu">{children}</div>
  ),
  DropdownMenuItem: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));

import { TopBarTabs, type TopBarTabItem } from './top-bar-tabs.js';

const makeTab = (id: string, label: string): NavTabDef => ({
  id,
  label,
  to: `/reports/${id === 'personal' ? 'my' : id}`,
  search: {},
  isActive: (_search, _permissions, pathname) =>
    pathname === `/reports/${id === 'personal' ? 'my' : id}`,
});

const moduleDef = {
  id: 'reports',
  to: '/reports/my',
  label: 'Отчёты',
} as unknown as NavModuleDef;

function items(activeId: string): TopBarTabItem[] {
  return ['personal', 'shared', 'templates', 'access'].map((id) => ({
    tab: makeTab(
      id,
      { personal: 'Мои отчёты', shared: 'Общие', templates: 'Шаблоны', access: 'Права доступа' }[
        id
      ]!,
    ),
    active: id === activeId,
  }));
}

beforeEach(() => {
  h.width = 343;
  h.openInNewTab.mockReset();
  h.observers = [];
  vi.stubGlobal('ResizeObserver', ResizeObserverMock);
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() {
      if (this.tagName !== 'SPAN') return 0;
      const text = this.textContent ?? '';
      if (text.includes('Мои отчёты')) return 118;
      if (text === 'Общие') return 79;
      if (text === 'Шаблоны') return 95;
      if (text === 'Права доступа') return 134;
      if (text.startsWith('Ещё')) return 88;
      return 0;
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
});

describe('TopBarTabs — компактное меню «Ещё» на узком экране (#1881)', () => {
  it('на 1024 px хвостовые вкладки сворачиваются в «Ещё», активная скрытая остаётся портом контура', async () => {
    render(<TopBarTabs module={moduleDef} items={items('access')} inShell={false} />);
    resizeTabs(343);

    const more = await screen.findByRole('button', { name: 'Ещё: Права доступа' });
    expect(more.getAttribute('data-tab-port')).toBe('');
    expect(more.getAttribute('data-active')).toBe('true');
    expect(more.getAttribute('data-tab-label')).toBe('Права доступа');

    const navLinks = screen
      .getAllByRole('link')
      .filter((link) => !link.closest('[data-testid="more-menu"]'));
    expect(navLinks.map((link) => link.textContent)).toEqual(['Мои отчёты', 'Общие']);
    expect(screen.getByTestId('more-menu').textContent).toContain('Шаблоны');
    expect(
      screen.getByTestId('more-menu').querySelector('[aria-current="page"]')?.textContent,
    ).toBe('Права доступа');
  });

  it('когда активная вкладка видима, «Ещё» не притворяется портом активной', async () => {
    render(<TopBarTabs module={moduleDef} items={items('personal')} inShell={false} />);
    resizeTabs(343);
    const more = await screen.findByRole('button', { name: 'Ещё' });
    expect(more.getAttribute('data-tab-port')).toBeNull();
    expect(more.getAttribute('data-active')).toBeNull();
    const navLinks = screen
      .getAllByRole('link')
      .filter((link) => !link.closest('[data-testid="more-menu"]'));
    expect(navLinks[0]?.getAttribute('data-active')).toBe('true');
  });

  it('сохраняет preserveSearchKeys при переключении видимых/скрытых вкладок и открытии в новой вкладке (#1970)', async () => {
    const preservedItems: TopBarTabItem[] = items('personal').map((item, idx) => ({
      ...item,
      tab: {
        ...item.tab,
        search: { view: idx === 0 ? 'list' : 'board' },
        preserveSearchKeys: ['type'],
      },
    }));
    render(
      <TopBarTabs
        module={moduleDef}
        items={preservedItems}
        search={new URLSearchParams('type=t-1&ignored=1')}
        inShell
      />,
    );
    resizeTabs(343);

    const navLinks = (await screen.findAllByRole('link')).filter(
      (link) => !link.closest('[data-testid="more-menu"]'),
    );
    expect(navLinks[0]?.getAttribute('href')).toBe('/reports/my?type=t-1&view=list');
    // Средний клик в оболочке сохраняет разрешённый параметр `type` и отбрасывает `ignored`.
    fireEvent(navLinks[0]!, new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    expect(h.openInNewTab).toHaveBeenCalledWith('/reports/my?type=t-1&view=list', { focus: false });

    const moreLinks = Array.from(screen.getByTestId('more-menu').querySelectorAll('a'));
    expect(moreLinks[0]?.getAttribute('href')).toBe('/reports/templates?type=t-1&view=board');
  });

  it('не перерисовывается при изменении ширины в том же visibleCount и переключает вкладки на границе (#2002)', () => {
    const onRender = vi.fn();
    render(
      <Profiler id="top-bar-tabs" onRender={onRender}>
        <TopBarTabs module={moduleDef} items={items('personal')} inShell={false} />
      </Profiler>,
    );
    resizeTabs(343);
    const commits = onRender.mock.calls.length;
    const visibleLabels = () =>
      screen
        .getAllByRole('link')
        .filter((link) => !link.closest('[data-testid="more-menu"]'))
        .map((link) => link.textContent);
    expect(visibleLabels()).toEqual(['Мои отчёты', 'Общие']);
    expect(screen.getByTestId('more-menu').textContent).toContain('Шаблоны');

    // Ширина меняется в пределах того же visibleCount — новых коммитов нет.
    resizeTabs(360);
    expect(onRender.mock.calls.length).toBe(commits);
    expect(visibleLabels()).toEqual(['Мои отчёты', 'Общие']);

    // Пересечение границы: «Шаблоны» возвращаются из «Ещё» ровно один раз.
    resizeTabs(380);
    expect(onRender.mock.calls.length).toBe(commits + 1);
    expect(visibleLabels()).toEqual(['Мои отчёты', 'Общие', 'Шаблоны']);
    expect(screen.getByTestId('more-menu').textContent).toContain('Права доступа');

    // Все вкладки помещаются — меню «Ещё» исчезает.
    resizeTabs(450);
    expect(onRender.mock.calls.length).toBe(commits + 2);
    expect(visibleLabels()).toEqual(['Мои отчёты', 'Общие', 'Шаблоны', 'Права доступа']);
    expect(screen.queryByRole('button', { name: /Ещё/ })).toBeNull();
  });
});
