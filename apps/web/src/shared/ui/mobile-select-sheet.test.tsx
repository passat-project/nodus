// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';

/** Тест глобального перевода Select и DropdownMenu в мобильный Bottom Sheet (< 768px, #1283). */
describe('Mobile Bottom Sheet режим для @nodus/ui Select и DropdownMenu', () => {
  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute('data-desktop-shell');
    vi.restoreAllMocks();
  });

  function mockMobileMatchMedia(matches: boolean) {
    Element.prototype.scrollIntoView = vi.fn();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation(() => ({
        matches,
        media: '(max-width: 767.98px)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  }

  it('SelectContent на мобильном помечается data-mobile-sheet="true"', () => {
    mockMobileMatchMedia(true);
    render(
      <Select defaultOpen defaultValue="a">
        <SelectTrigger aria-label="Тип письма">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="a">Входящее письмо</SelectItem>
          <SelectItem value="b">Информационное письмо</SelectItem>
        </SelectContent>
      </Select>,
    );

    const content = document.querySelector('[data-slot="select-content"]');
    expect(content?.getAttribute('data-mobile-sheet')).toBe('true');
    expect(screen.getByText('Информационное письмо')).toBeTruthy();
  });

  it('в десктопной оболочке Tauri (data-desktop-shell) Select остаётся обычным поповером', () => {
    document.documentElement.setAttribute('data-desktop-shell', '');
    mockMobileMatchMedia(true);
    render(
      <Select defaultOpen defaultValue="a">
        <SelectTrigger aria-label="Тип письма">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="a">Входящее письмо</SelectItem>
        </SelectContent>
      </Select>,
    );

    const content = document.querySelector('[data-slot="select-content"]');
    expect(content?.getAttribute('data-mobile-sheet')).toBeNull();
  });

  it('DropdownMenuContent на мобильном помечается data-mobile-sheet="true"', () => {
    mockMobileMatchMedia(true);
    render(
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger asChild>
          <button type="button">Меню</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Действие 1</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    const content = document.querySelector('[data-slot="dropdown-menu-content"]');
    expect(content?.getAttribute('data-mobile-sheet')).toBe('true');
  });
});
