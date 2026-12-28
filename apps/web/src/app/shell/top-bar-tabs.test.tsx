// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NavModuleDef, NavTabDef } from './nav-registry.js';

const h = vi.hoisted(() => ({ width: 343 }));

vi.mock('../../shared/ui/use-element-width.js', () => ({
  useElementWidth: () => h.width,
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    search,
    children,
    ...props
  }: {
    to?: string;
    search?: Record<string, string>;
    children?: React.ReactNode;
  } & Record<string, unknown>) => (
    <a href={`${to ?? ''}?${new URLSearchParams(search).toString()}`} {...props}>
      {children}
    </a>
  ),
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
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() {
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
  delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
});

describe('TopBarTabs — компактное меню «Ещё» на узком экране (#1881)', () => {
  it('на 1024 px хвостовые вкладки сворачиваются в «Ещё», активная скрытая остаётся портом контура', async () => {
    render(<TopBarTabs module={moduleDef} items={items('access')} inShell={false} />);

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
    const more = await screen.findByRole('button', { name: 'Ещё' });
    expect(more.getAttribute('data-tab-port')).toBeNull();
    expect(more.getAttribute('data-active')).toBeNull();
    const navLinks = screen
      .getAllByRole('link')
      .filter((link) => !link.closest('[data-testid="more-menu"]'));
    expect(navLinks[0]?.getAttribute('data-active')).toBe('true');
  });
});
