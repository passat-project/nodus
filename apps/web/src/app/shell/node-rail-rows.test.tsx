// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MessageSquare } from 'lucide-react';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { ui } from '@nodus/contracts';

import type { NavModuleDef } from './nav-registry.js';
import { RailRowLink } from './node-rail-rows.js';
import { useShellStore } from './shell-store.js';
import { UrgentRailGradient } from './urgent-rail-gradient.js';
import { openInNewTab } from '../../shared/lib/tab-bridge.js';

vi.mock('../../shared/lib/tab-bridge.js', () => ({
  openInNewTab: vi.fn(),
  openOrFocusTab: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, ...props }: { to: string; children: ReactNode; [k: string]: unknown }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

const sampleModule: NavModuleDef = {
  id: 'chat',
  to: '/chat',
  label: 'Мессенджер',
  icon: MessageSquare,
  page: 'chat',
  badge: 'chat',
  tabs: [],
};

afterEach(() => {
  cleanup();
  useShellStore.setState({ theme: 'light', backdrop: 'default' });
  delete window.nodusDesktop;
  vi.mocked(openInNewTab).mockReset();
});

describe('RailRowLink и UrgentRailGradient (#1566)', () => {
  it('не показывает тихую точку и не падает в голую цифру badge при одном только quiet', () => {
    const { container } = render(
      <RailRowLink
        module={sampleModule}
        collapsed={false}
        active={false}
        badge={1}
        unread={{ urgent: 0, important: 0, normal: 0, quiet: 1 }}
      />,
    );
    expect(container.querySelector('[data-slot="quiet-unread-dot"]')).toBeNull();
    expect(container.querySelector('[data-slot="count-badge"]')).toBeNull();
    expect(container.textContent).toBe('Мессенджер');
  });

  it('при urgent > 0 помечает ссылку data-rail-urgent и рендерит молнию', () => {
    const { container } = render(
      <RailRowLink
        module={sampleModule}
        collapsed={false}
        active={false}
        unread={{ urgent: 2, important: 0, normal: 0, quiet: 0 }}
      />,
    );
    const link = container.querySelector('a');
    expect(link?.getAttribute('data-rail-urgent')).toBe('true');
    expect(container.querySelector('[data-rail-icon]')).toBeTruthy();
    expect(container.querySelector('[data-slot="urgent-unread-badge"]')).toBeTruthy();
  });

  it('при normal > 0 рендерит единый CountBadge size="sm" с графитовым тоном muted', () => {
    const { container } = render(
      <RailRowLink
        module={sampleModule}
        collapsed={false}
        active={false}
        unread={{ urgent: 0, important: 0, normal: 4, quiet: 0 }}
      />,
    );
    const badges = container.querySelectorAll('[data-slot="count-badge"]');
    expect(badges.length).toBeGreaterThan(0);
    expect(badges[0]?.className).toContain('h-[17px]');
    expect(badges[0]?.className).toContain('bg-badge-muted');
  });

  it('UrgentRailGradient монтирует линейный градиент и уважает prefers-reduced-motion', () => {
    const matchMediaMock = vi.fn().mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('matchMedia', matchMediaMock);
    try {
      const { container } = render(<UrgentRailGradient />);
      expect(container.querySelector('#nodus-urgent-rail-grad')).toBeTruthy();
      expect(container.querySelectorAll('animate').length).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('RailRowLink — ПКМ по модулю в десктоп-оболочке (#1821)', () => {
  const setDesktop = () => {
    window.nodusDesktop = { shellVersion: '1.0.26', platform: 'windows' } as never;
  };

  it('в десктопе ПКМ показывает «Открыть в новой вкладке» и открывает фоновую вкладку', () => {
    setDesktop();
    const { container } = render(
      <RailRowLink module={sampleModule} collapsed={false} active={false} />,
    );
    const link = container.querySelector('a');
    expect(link).toBeTruthy();
    fireEvent.contextMenu(link!, { button: 2, clientX: 10, clientY: 10 });
    const item = screen.getByText(ui.desktop.tabOpenInNew);
    fireEvent.click(item);
    expect(openInNewTab).toHaveBeenCalledWith('/chat', { focus: false });
  });

  it('в свёрнутой рейке (с тултипом) ПКМ-меню тоже работает', () => {
    setDesktop();
    const { container } = render(
      <TooltipProvider>
        <RailRowLink module={sampleModule} collapsed active={false} />
      </TooltipProvider>,
    );
    fireEvent.contextMenu(container.querySelector('a')!, { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByText(ui.desktop.tabOpenInNew));
    expect(openInNewTab).toHaveBeenCalledWith('/chat', { focus: false });
  });

  it('в браузере своё меню не появляется — остаётся штатное меню браузера', () => {
    const { container } = render(
      <RailRowLink module={sampleModule} collapsed={false} active={false} />,
    );
    fireEvent.contextMenu(container.querySelector('a')!, { button: 2, clientX: 10, clientY: 10 });
    expect(screen.queryByText(ui.desktop.tabOpenInNew)).toBeNull();
    expect(openInNewTab).not.toHaveBeenCalled();
  });
});
