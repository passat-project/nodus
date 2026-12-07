// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  EntityPickerOption,
  EntityPickerPopover,
  entityPickerRowClass,
} from './entity-picker-popover.js';

afterEach(cleanup);

/** Оболочка пикеров (#1195): ширина по триггеру/инлайн, поиск, список, футер. */

function content(): HTMLElement | null {
  return document.querySelector('[data-slot="popover-content"]');
}

describe('EntityPickerPopover (#1195)', () => {
  it('форма: ширина списка строго по полю-триггеру', () => {
    render(
      <EntityPickerPopover
        open
        onOpenChange={() => undefined}
        trigger={<button type="button">Поле</button>}
      >
        <EntityPickerOption onSelect={() => undefined}>Строка</EntityPickerOption>
      </EntityPickerPopover>,
    );

    const panel = content();
    expect(panel?.className).toContain('w-(--radix-popover-trigger-width)');
    expect(panel?.className).toContain('min-w-0');
    expect(panel?.className).toContain('max-w-[calc(100vw-1rem)]');
    expect(panel?.className).not.toContain('w-[22rem]');
  });

  it('инлайн-триггер в карточке: единый стандарт 22rem', () => {
    render(
      <EntityPickerPopover
        open
        onOpenChange={() => undefined}
        width="inline"
        trigger={<button type="button">Чип</button>}
      >
        <EntityPickerOption onSelect={() => undefined}>Строка</EntityPickerOption>
      </EntityPickerPopover>,
    );

    const panel = content();
    expect(panel?.className).toContain('w-[22rem]');
    expect(panel?.className).not.toContain('w-(--radix-popover-trigger-width)');
  });

  it('поиск закреплён, фиксированная высота списка, футер действия снизу', () => {
    render(
      <EntityPickerPopover
        open
        onOpenChange={() => undefined}
        trigger={<button type="button">Поле</button>}
        searchValue=""
        onSearchChange={() => undefined}
        searchPlaceholder="Поиск"
        footer={<button type="button">Создать</button>}
      >
        <EntityPickerOption onSelect={() => undefined}>Строка</EntityPickerOption>
      </EntityPickerPopover>,
    );

    expect(screen.getByLabelText('Поиск')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Создать' })).not.toBeNull();
    const panel = content();
    // Поповер ужимается по доступной высоте, а не уходит за край экрана.
    expect(panel?.className).toContain('max-h-(--radix-popover-content-available-height)');
    expect(panel?.className).toContain('flex-col');
    expect(panel?.className).toContain('overflow-hidden');
    const list = screen.getByRole('listbox');
    expect(list.className).toContain('h-[16rem]');
    expect(list.className).toContain('min-h-0');
    expect(list.className).toContain('overflow-y-auto');
    expect(list.className).toContain('gap-0.5');
    // Tab из поиска доходит до списка, а не уходит мимо него.
    expect(list.tabIndex).toBe(0);
  });

  it('Home/End в поле поиска двигают каретку, а не фокус списка', () => {
    render(
      <EntityPickerPopover
        open
        onOpenChange={() => undefined}
        trigger={<button type="button">Поле</button>}
        searchValue=""
        onSearchChange={() => undefined}
        searchPlaceholder="Поиск"
      >
        <EntityPickerOption onSelect={() => undefined}>Первая</EntityPickerOption>
        <EntityPickerOption onSelect={() => undefined}>Вторая</EntityPickerOption>
      </EntityPickerPopover>,
    );

    const search = screen.getByLabelText('Поиск');
    const options = screen.getAllByRole('option');
    const [first, last] = options;
    if (!first || !last) throw new Error('options missing');
    search.focus();
    fireEvent.keyDown(search, { key: 'Home' });
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(search, { key: 'End' });
    expect(document.activeElement).toBe(search);

    first.focus();
    fireEvent.keyDown(first, { key: 'End' });
    expect(document.activeElement).toBe(last);
  });

  it('triggerAriaLabel даёт кнопке-триггеру доступное имя', () => {
    render(
      <EntityPickerPopover
        open={false}
        onOpenChange={() => undefined}
        triggerAriaLabel="Проект"
        trigger={<button type="button">Поле</button>}
      >
        <EntityPickerOption onSelect={() => undefined}>Строка</EntityPickerOption>
      </EntityPickerPopover>,
    );

    expect(screen.getByRole('button', { name: 'Проект' })).toBeTruthy();
  });

  it('клавиатура: ↑/↓ двигают фокус по строкам, Enter выбирает', () => {
    const first = vi.fn();
    const second = vi.fn();
    render(
      <EntityPickerPopover
        open
        onOpenChange={() => undefined}
        trigger={<button type="button">Поле</button>}
      >
        <EntityPickerOption onSelect={first}>Первая</EntityPickerOption>
        <EntityPickerOption onSelect={second}>Вторая</EntityPickerOption>
      </EntityPickerPopover>,
    );

    const options = screen.getAllByRole('option');
    options[0]?.focus();
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(options[1]);
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Enter' });
    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
  });

  it('клавиатура из поиска: ↓ ведёт в первую строку, ↑ — в последнюю', () => {
    render(
      <EntityPickerPopover
        open
        onOpenChange={() => undefined}
        trigger={<button type="button">Поле</button>}
        searchValue=""
        onSearchChange={() => undefined}
        searchPlaceholder="Поиск"
      >
        <EntityPickerOption onSelect={() => undefined}>Первая</EntityPickerOption>
        <EntityPickerOption onSelect={() => undefined}>Вторая</EntityPickerOption>
      </EntityPickerPopover>,
    );

    const search = screen.getByLabelText('Поиск');
    const options = screen.getAllByRole('option');
    search.focus();
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(options[0]);
    search.focus();
    fireEvent.keyDown(search, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(options[1]);
  });

  it('строка: единый калибр и подсветка выбранного', () => {
    expect(entityPickerRowClass()).toContain('rounded-lg');
    expect(entityPickerRowClass()).toContain('px-2');
    expect(entityPickerRowClass(true)).toContain('text-port');
  });
});
