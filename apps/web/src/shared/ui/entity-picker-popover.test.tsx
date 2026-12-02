// @vitest-environment jsdom
import { readFileSync } from 'node:fs';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { EntityPickerPopover, entityPickerRowClass } from './entity-picker-popover.js';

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
        <button type="button" className={entityPickerRowClass()}>
          Строка
        </button>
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
        <button type="button" className={entityPickerRowClass()}>
          Строка
        </button>
      </EntityPickerPopover>,
    );

    const panel = content();
    expect(panel?.className).toContain('w-[22rem]');
    expect(panel?.className).not.toContain('w-(--radix-popover-trigger-width)');
  });

  it('поиск закреплён, список прокручивается, футер действия снизу', () => {
    render(
      <EntityPickerPopover
        open
        onOpenChange={() => undefined}
        trigger={<button type="button">Поле</button>}
        search={<input aria-label="Поиск" />}
        footer={<button type="button">Создать</button>}
      >
        <button type="button" className={entityPickerRowClass()}>
          Строка
        </button>
      </EntityPickerPopover>,
    );

    expect(screen.getByLabelText('Поиск')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Создать' })).not.toBeNull();
    const list = screen.getByRole('button', { name: 'Строка' }).parentElement;
    expect(list?.className).toContain('max-h-[min(18rem');
    expect(list?.className).toContain('overflow-y-auto');
  });

  it('строка: единый калибр и подсветка выбранного', () => {
    expect(entityPickerRowClass()).toContain('rounded-lg');
    expect(entityPickerRowClass()).toContain('px-2');
    expect(entityPickerRowClass(true)).toContain('text-port');
  });

  it('страж: пикеры не задают случайные фиксированные ширины (#1195)', () => {
    // Новый пикер — добавь файл в список: ширина задаётся только оболочкой
    // (`field` по триггеру или `inline` 22rem), не руками.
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
