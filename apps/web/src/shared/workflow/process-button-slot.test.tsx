// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Pause, X } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ActionBarCompactProvider } from '../ui/entity-card/action-bar-compact.js';
import {
  MobileSlotSheetRow,
  ProcessButtonSlot,
  type ProcessSlotItem,
} from './process-button-slot.js';

/** Unit-тесты геометрии выпадающего меню split-кнопки карточки (`ProcessButtonSlot`, #1360). */
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const makeItem = (
  id: string,
  name: string,
  over: Partial<ProcessSlotItem> = {},
): ProcessSlotItem => ({
  id,
  name,
  icon: id === 'pause' ? <Pause className="size-4 shrink-0" /> : <X className="size-4 shrink-0" />,
  onSelect: vi.fn(),
  ...over,
});

describe('ProcessButtonSlot: геометрия меню split-кнопки (#1360)', () => {
  it('кнопка сжимаема до иконки без поломки фона: min-w-9, overflow-hidden, подпись truncate (#1356, #2067)', () => {
    render(
      <ProcessButtonSlot
        items={[makeItem('issue', 'Выдать в печать'), makeItem('move', 'Перенести')]}
        slotLabel="Ещё действия"
      />,
    );
    const group = screen.getByRole('group', { name: 'Ещё действия' });
    expect(group.className).toContain('min-w-[4rem]');
    expect(group.className).toContain('overflow-hidden');
    const button = screen.getByRole('button', { name: 'Выдать в печать' });
    // Сжимаемость (#1356, #2067): текст ужимается через truncate, но сама кнопка
    // не сжимается ниже квадрата иконки `min-w-9`, сохраняя фон и геометрию.
    expect(button.className).toContain('min-w-9');
    expect(button.className).toContain('overflow-hidden');
    expect(button.className).not.toContain('shrink-0');
    const label = button.querySelector('span');
    expect(label?.className).toContain('min-w-0');
    expect(label?.className).toContain('truncate');
    // Ручка-стрелка слота — фиксированная.
    expect(screen.getByRole('button', { name: 'Ещё действия' }).className).toContain('shrink-0');
  });

  it('выравнивает minWidth поповера по ширине split-кнопки, убирает p-1/rounded-xl и держит высоту строк h-9', async () => {
    const items = [
      makeItem('pause', 'Отложить'),
      makeItem('hold', 'Перенести'),
      makeItem('cancel', 'Отменить', { rare: true }),
    ];

    render(<ProcessButtonSlot items={items} slotLabel="Ещё действия" />);

    const group = screen.getByRole('group', { name: 'Ещё действия' });
    vi.spyOn(group, 'getBoundingClientRect').mockReturnValue({
      width: 148,
      height: 45,
      top: 0,
      left: 0,
      right: 148,
      bottom: 45,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const trigger = screen.getByRole('button', { name: 'Ещё действия' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });

    const menu = await screen.findByRole('menu');
    expect(menu.style.minWidth).toBe('148px');
    expect(menu.style.borderRadius).toBe('var(--radius-md)');
    expect(menu.className).toContain('p-0');
    expect(menu.className).toContain('rounded-md');

    const rows = within(menu).getAllByRole('menuitem');
    expect(rows.map((row) => row.textContent)).toEqual(['Перенести', 'Отменить']);
    for (const row of rows) {
      expect(row.className).toContain('min-h-[calc(2.25rem-2px)]');
      expect(row.className).toContain('rounded-none');
      expect(row.className).toContain('p-0');
      expect(row.firstElementChild?.className).toContain('px-3');
    }
    // Между пунктами присутствует разделитель.
    expect(within(menu).getByRole('separator')).toBeTruthy();
  });

  it('заблокированный пункт меню не дописывает причину в строку и показывает её в Tooltip (#2089)', async () => {
    const blockedText = 'Не хватает: Есть незавершённые подзадачи, Чек-лист выполнен не полностью';
    render(
      <ProcessButtonSlot
        items={[
          makeItem('pause', 'Приостановить'),
          makeItem('manual-close', 'Закрыть вручную', {
            blocked: true,
            blockedText,
          }),
          makeItem('cancel', 'Отменить', { rare: true }),
        ]}
        slotLabel="Ещё действия"
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Ещё действия' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });

    const menu = await screen.findByRole('menu');
    const blockedRow = within(menu).getByRole('menuitem', { name: 'Закрыть вручную' });
    expect(blockedRow.getAttribute('data-blocked')).toBe('true');
    expect(blockedRow.querySelector('[data-slot-row-lock]')).toBeTruthy();
    // Причина не вписана в строку меню и не раздувает поповер.
    expect(blockedRow.textContent).toBe('Закрыть вручную');
    expect(blockedRow.textContent).not.toContain('Не хватает:');

    // Наведение на строку (включая область замочка) открывает дизайн-системный Tooltip с полным текстом.
    const tooltipTrigger = blockedRow.firstElementChild as HTMLElement;
    fireEvent.pointerMove(tooltipTrigger);
    expect(await screen.findByRole('tooltip')).toHaveProperty('textContent', blockedText);
  });

  it('в компактном режиме вторичный слот — иконка с подсказкой, главная кнопка остаётся с полной подписью (#1539)', () => {
    render(
      <ActionBarCompactProvider compact>
        <ProcessButtonSlot
          items={[makeItem('issue', 'Выдать в печать')]}
          slotLabel="Ещё действия"
        />
        <ProcessButtonSlot items={[makeItem('main', 'Согласовать')]} main slotLabel="Главное" />
      </ActionBarCompactProvider>,
    );
    const secondary = screen.getByRole('button', { name: 'Выдать в печать' });
    expect(secondary.textContent).toBe('');
    expect(secondary.getAttribute('title')).toBe('Выдать в печать');
    expect(secondary.className).toContain('w-9');
    expect(secondary.className).toContain('shrink-0');
    expect(secondary.className).toContain('px-0');

    const main = screen.getByRole('button', { name: 'Согласовать' });
    expect(main.textContent).toContain('Согласовать');
    expect(main.getAttribute('data-action-primary')).toBe('');
    expect(main.className).toContain('shrink-0');
    expect(main.className).not.toContain('min-w-0');
  });

  it('на мобильном main-кнопка слота усекается, а не выталкивает соседей (#1539)', () => {
    const prevMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: query.includes('767.98px'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    try {
      render(
        <ProcessButtonSlot
          items={[makeItem('main', 'Очень длинное главное действие')]}
          main
          slotLabel="Главное"
        />,
      );
      const main = screen.getByRole('button', { name: 'Очень длинное главное действие' });
      expect(main.className).toContain('min-w-0');
      expect(main.className).not.toContain('shrink-0');
      expect(main.querySelector('span')?.className).toContain('truncate');
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: prevMatchMedia,
      });
    }
  });

  it('MobileSlotSheetRow вызывает onClose и onSelect и отображает причину блокировки', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(
      <MobileSlotSheetRow
        item={makeItem('cancel', 'Отменить', {
          blocked: true,
          blockedText: 'Не хватает: время',
          onSelect,
        })}
        onClose={onClose}
      />,
    );

    const button = screen.getByRole('button', { name: /Отменить/ });
    expect(button.textContent).toContain('Не хватает: время');
    fireEvent.click(button);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('running=true блокирует повторный клик в SlotButton и MobileSlotSheetRow (W16-02)', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(
      <>
        <ProcessButtonSlot
          items={[makeItem('go', 'Отправить', { running: true, onSelect })]}
          slotLabel="Главная"
        />
        <MobileSlotSheetRow
          item={makeItem('go-m', 'Отправить мобил', { running: true, onSelect })}
          onClose={onClose}
        />
      </>,
    );
    const desktopBtn = screen.getByRole('button', { name: 'Отправить' }) as HTMLButtonElement;
    const mobileBtn = screen.getByRole('button', { name: /Отправить мобил/ }) as HTMLButtonElement;
    expect(desktopBtn.disabled).toBe(true);
    expect(mobileBtn.disabled).toBe(true);
    fireEvent.click(desktopBtn);
    fireEvent.click(mobileBtn);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
