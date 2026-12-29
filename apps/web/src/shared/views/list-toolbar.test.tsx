// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { FilterFieldDef } from './list-filters.js';
import { ListToolbar } from './list-toolbar.js';
import { useListToolbar } from './use-list-toolbar.js';

/** Строка инструментов списка: чипы активных фильтров внутри поиска.
 *  `hiddenChips` — поле, чьё значение показывает свой контрол (журнал
 *  «Проекты»: имя папки носит кнопка «Портфели», 13.11.2026): фильтр остаётся
 *  в состоянии и в панели, но чипа в строке нет. */
interface Row {
  name: string;
}

const PORTFOLIO: FilterFieldDef<Row> = {
  id: 'portfolio',
  label: 'Портфели',
  type: 'select',
  options: [{ value: 'p-1', label: 'Нежин-Недра' }],
  match: () => true,
};

const STATUS: FilterFieldDef<Row> = {
  id: 'status',
  label: 'Статус',
  type: 'select',
  options: [{ value: 'active', label: 'Активен' }],
  match: () => true,
};

const ROLE: FilterFieldDef<Row> = {
  id: 'role',
  label: 'Роль',
  type: 'select',
  options: [{ value: 'gip', label: 'ГИП' }],
  match: () => true,
};

function Harness({
  hiddenChips,
  compactSearch,
}: {
  hiddenChips?: readonly string[];
  compactSearch?: boolean;
}) {
  const toolbar = useListToolbar('test.toolbar');
  return (
    <>
      <button type="button" onClick={() => toolbar.setFilter('portfolio', 'p-1')}>
        выбрать портфель
      </button>
      <button type="button" onClick={() => toolbar.setFilter('status', 'active')}>
        выбрать статус
      </button>
      <button type="button" onClick={() => toolbar.setFilter('role', 'gip')}>
        выбрать роль
      </button>
      <ListToolbar
        toolbar={toolbar}
        defs={[PORTFOLIO, STATUS, ROLE]}
        hiddenChips={hiddenChips}
        compactSearch={compactSearch}
      />
    </>
  );
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('ListToolbar: чипы активных фильтров (#559)', () => {
  it('обычный фильтр показывается чипом в строке поиска', () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole('button', { name: 'выбрать статус' }));

    expect(screen.getByText('Статус: Активен')).toBeTruthy();
  });

  it('скрытый чип: значение фильтра живёт в состоянии, но чипа нет', () => {
    render(<Harness hiddenChips={['portfolio']} />);

    fireEvent.click(screen.getByRole('button', { name: 'выбрать портфель' }));

    expect(screen.queryByText('Портфели: Нежин-Недра')).toBeNull();
    // Другой фильтр по-прежнему читается чипом — скрыт ровно указанный.
    fireEvent.click(screen.getByRole('button', { name: 'выбрать статус' }));
    expect(screen.getByText('Статус: Активен')).toBeTruthy();
  });

  it('панель фильтров скрывается при вводе текста запроса и снова открывается кликом (#1298)', () => {
    render(<Harness />);
    const input = screen.getByRole('textbox', { name: 'Поиск' });

    fireEvent.click(input);
    expect(screen.getByRole('button', { name: 'Сохранить фильтр' })).toBeTruthy();

    fireEvent.change(input, { target: { value: 'пассат' } });
    expect(screen.queryByRole('button', { name: 'Сохранить фильтр' })).toBeNull();

    // Повторный клик по строке поиска снова раскрывает фильтры/пресеты.
    fireEvent.click(input);
    expect(screen.getByRole('button', { name: 'Сохранить фильтр' })).toBeTruthy();
  });

  it('при 3 ручных условиях схлопывает лишние в чип +2 и сбрасывает их по крестику (#1873)', () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole('button', { name: 'выбрать портфель' }));
    fireEvent.click(screen.getByRole('button', { name: 'выбрать статус' }));
    fireEvent.click(screen.getByRole('button', { name: 'выбрать роль' }));

    expect(screen.getByText('Портфели: Нежин-Недра')).toBeTruthy();
    expect(screen.getByText('+2')).toBeTruthy();
    expect(screen.queryByText('Статус: Активен')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Сбросить: +2' }));
    expect(screen.queryByText('+2')).toBeNull();
    expect(screen.queryByText('Статус: Активен')).toBeNull();
    expect(screen.queryByText('Роль: ГИП')).toBeNull();
    expect(screen.getByText('Портфели: Нежин-Недра')).toBeTruthy();
  });

  it('compactSearch сворачивает поиск в кнопку с бейджем и открывает поле поиска внутри поповера без закрытия при вводе', () => {
    render(<Harness compactSearch />);

    // В шапке вместо инпута — компактная кнопка поиска.
    expect(screen.queryByRole('textbox', { name: 'Поиск' })).toBeNull();
    const trigger = screen.getByRole('button', { name: 'Поиск' });

    fireEvent.click(screen.getByRole('button', { name: 'выбрать статус' }));
    expect(trigger.textContent).toContain('1');

    // Клик по кнопке открывает поповер с полноразмерным полем поиска сверху.
    fireEvent.click(trigger);
    const input = screen.getByRole('textbox', { name: 'Поиск' });
    fireEvent.change(input, { target: { value: 'пассат' } });
    // Ввод текста внутри компактного поповера не закрывает его и увеличивает бейдж на кнопке до 2.
    expect(screen.getByRole('textbox', { name: 'Поиск' })).toBeTruthy();
    expect(trigger.textContent).toContain('2');

    // Нажатие Enter закрывает поповер.
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.queryByRole('textbox', { name: 'Поиск' })).toBeNull();
  });

  it('автоматически сворачивает поле поиска в безбордерный значок только при ширине слота <140px и возвращает с гистерезисом >=160px', () => {
    let observerCb: ResizeObserverCallback | null = null;
    const origRO = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class MockRO {
      constructor(cb: ResizeObserverCallback) {
        observerCb = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    try {
      render(<Harness />);
      expect(screen.getByRole('textbox', { name: 'Поиск' })).toBeTruthy();

      const emitWidth = (width: number) =>
        act(() => {
          observerCb?.(
            [{ contentRect: { width } as DOMRectReadOnly } as ResizeObserverEntry],
            {} as ResizeObserver,
          );
        });

      // 200px и 145px — ещё достаточно для строки поиска.
      emitWidth(200);
      expect(screen.getByRole('textbox', { name: 'Поиск' })).toBeTruthy();
      emitWidth(145);
      expect(screen.getByRole('textbox', { name: 'Поиск' })).toBeTruthy();

      // < 140px — сворачивается в безбордерный значок лупы.
      emitWidth(130);
      expect(screen.queryByRole('textbox', { name: 'Поиск' })).toBeNull();
      const iconBtn = screen.getByRole('button', { name: 'Поиск' });
      expect(iconBtn.className).not.toContain('border-input');

      // 150px — гистерезис (< 160px) держит значок без дрожания.
      emitWidth(150);
      expect(screen.queryByRole('textbox', { name: 'Поиск' })).toBeNull();

      // >= 160px — плавно возвращает полноценную строку поиска.
      emitWidth(165);
      expect(screen.getByRole('textbox', { name: 'Поиск' })).toBeTruthy();
    } finally {
      globalThis.ResizeObserver = origRO;
    }
  });
});
