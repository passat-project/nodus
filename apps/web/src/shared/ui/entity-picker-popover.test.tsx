// @vitest-environment jsdom
import { readFileSync } from 'node:fs';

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
    const list = screen.getByRole('listbox');
    expect(list.className).toContain('h-[16rem]');
    expect(list.className).toContain('overflow-y-auto');
    expect(list.className).toContain('gap-0.5');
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

  it('строка: единый калибр и подсветка выбранного', () => {
    expect(entityPickerRowClass()).toContain('rounded-lg');
    expect(entityPickerRowClass()).toContain('px-2');
    expect(entityPickerRowClass(true)).toContain('text-port');
  });

  it('страж: пикеры не задают случайные фиксированные ширины (#1195)', () => {
    // Полный скан всех *picker / *combobox / *editor — отдельный тест
    // `entity-picker-width.guard.test.ts`; здесь — точечная проверка оболочки.
    const pickers = [
      './people-picker.tsx',
      './project-picker.tsx',
      '../custom-fields/editors/list-editor.tsx',
      '../custom-fields/editors/department-editor.tsx',
      '../custom-fields/editors/counterparty-editor.tsx',
      '../custom-fields/editors/project-editor.tsx',
      '../custom-fields/editors/record-editors.tsx',
    ];
    for (const picker of pickers) {
      const source = readFileSync(new URL(picker, import.meta.url), 'utf8');
      expect(source, picker).not.toMatch(/w-\[(?!22rem)[0-9.]+rem\]/);
      expect(source, picker).not.toMatch(/className="[^"]*\bw-(?:72|80)\b/);
    }
  });
});
