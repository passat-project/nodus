// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DataTable, type DataTableField } from './data-table.js';
import { useViewStore } from './view-store.js';

/**
 * A6-4 (#632): таблица-канон всех журналов — ОДНА компонента, и любой её
 * рендер (выбор строки, ховер, подвод курсора к краю) перерисовывал все
 * строки. На журнале в сотни писем/задач это дорого. Строка вынесена и
 * мемоизирована: счётчик рендеров ячейки — прямая мера.
 */

interface Row {
  id: string;
  title: string;
}

const ROWS: Row[] = [
  { id: 'a', title: 'Первая' },
  { id: 'b', title: 'Вторая' },
  { id: 'c', title: 'Третья' },
];

/** Счётчик рендеров строки: `render` ячейки зовётся ровно один раз на
 *  фактический рендер строки. */
function countingDefs(counts: Map<string, number>): DataTableField<Row>[] {
  return [
    {
      id: 'title',
      label: 'Название',
      defaultVisible: true,
      render: (row) => {
        counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
        return row.title;
      },
    },
  ];
}

/** Стабильные пропсы потребителя: новый колбэк на каждый рендер ломал бы
 *  memo честно (как и в реальном потребителе с useCallback). */
const openRow = () => {};
const rowKey = (row: Row) => row.id;

function table(defs: DataTableField<Row>[], rows: Row[] = ROWS) {
  return (
    <DataTable viewKey="test.rows" defs={defs} rows={rows} rowKey={rowKey} onOpenRow={openRow} />
  );
}

/** Чекбоксы: [0] — «выбрать все» в шапке, далее по строкам. */
const rowCheckbox = (index: number) => screen.getAllByRole('checkbox')[index + 1]!;

beforeEach(() => {
  // Таблица листает широкие списки ResizeObserver-ом — jsdom его не даёт.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DataTable: клавиши ведущей ячейки (#843)', () => {
  it('Esc из ведущей ячейки всплывает до карточки, Enter/Space — нет', () => {
    const onKeyDown = vi.fn();
    render(<div onKeyDown={onKeyDown}>{table(countingDefs(new Map()))}</div>);

    const checkbox = rowCheckbox(0);
    fireEvent.keyDown(checkbox, { key: 'Escape' });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    // Активация строки из ведущей ячейки не должна срабатывать (канон A6-4).
    fireEvent.keyDown(checkbox, { key: 'Enter' });
    fireEvent.keyDown(checkbox, { key: ' ' });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });
});

describe('DataTable: мемоизация строк (A6-4)', () => {
  it('выбор строки перерисовывает только её', () => {
    const counts = new Map<string, number>();
    const defs = countingDefs(counts);
    render(table(defs));
    expect(counts.size).toBe(3);
    const before = new Map(counts);

    fireEvent.click(rowCheckbox(0));

    expect(counts.get('a')).toBe((before.get('a') ?? 0) + 1);
    expect(counts.get('b')).toBe(before.get('b'));
    expect(counts.get('c')).toBe(before.get('c'));
    // Выбор применён (чекбокс отмечен) — поведение не изменилось.
    expect(rowCheckbox(0).getAttribute('aria-checked')).toBe('true');
  });

  it('повторный рендер таблицы с теми же данными строки не трогает', () => {
    const counts = new Map<string, number>();
    const defs = countingDefs(counts);
    const { rerender } = render(table(defs));
    // Первый рендер мог случиться до гидратации пресета вида — дальше
    // считаем от устойчивого состояния.
    rerender(table(defs));
    const before = new Map(counts);

    rerender(table(defs));

    expect(counts).toEqual(before);
  });

  it('смена данных строки перерисовывает именно её', () => {
    const counts = new Map<string, number>();
    const defs = countingDefs(counts);
    const { rerender } = render(table(defs));
    rerender(table(defs));
    const before = new Map(counts);

    const patched = ROWS.map((row) =>
      row.id === 'b' ? { ...row, title: 'Вторая (правка)' } : row,
    );
    rerender(table(defs, patched));

    expect(counts.get('b')).toBe((before.get('b') ?? 0) + 1);
    expect(counts.get('a')).toBe(before.get('a'));
    expect(counts.get('c')).toBe(before.get('c'));
    expect(screen.getByText('Вторая (правка)')).toBeTruthy();
  });
});

describe('DataTable: выбор строк (#962)', () => {
  it('без массовых действий чекбоксов нет, а строка по-прежнему открывается', () => {
    const openRow = vi.fn();
    render(
      <DataTable
        viewKey="test.rows"
        defs={countingDefs(new Map())}
        rows={ROWS}
        rowKey={rowKey}
        onOpenRow={openRow}
        selectable={false}
      />,
    );

    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    fireEvent.click(screen.getByText('Первая'));
    expect(openRow).toHaveBeenCalledTimes(1);
  });

  it('по умолчанию выбор предлагается (чекбоксы есть)', () => {
    render(table(countingDefs(new Map())));
    expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(0);
  });
});

describe('DataTable: перенос текста и ручка на последней колонке (#1836)', () => {
  it('рендерит ручку ресайза на всех видимых колонках, включая последнюю', () => {
    useViewStore.setState({ views: {}, sorts: {}, tablePrefs: {} });
    const defs: DataTableField<Row>[] = [
      {
        id: 'title',
        label: 'Название',
        defaultVisible: true,
        defaultWidth: 260,
        render: (r) => r.title,
      },
      { id: 'code', label: 'Шифр', defaultVisible: true, defaultWidth: 120, render: (r) => r.id },
    ];
    render(table(defs));
    const separators = screen.getAllByRole('separator');
    expect(separators).toHaveLength(2);
    expect(separators[1]?.className).toContain('right-0');
  });

  it('режим wrapText снимает жёсткую высоту h-12 и включает перенос текста в ячейках', () => {
    useViewStore.setState({
      views: {},
      sorts: {},
      tablePrefs: { 'test.rows': { wrapText: true } },
    });
    render(table(countingDefs(new Map())));
    const dataRows = screen.getAllByRole('row').slice(1);
    expect(dataRows[0]?.className).toContain('min-h-12');
    expect(dataRows[0]?.className).not.toContain('h-12 ');
    const cell = dataRows[0]?.querySelector('[data-cell-field="title"]');
    expect(cell?.className).toContain('[&_.truncate]:whitespace-normal');
  });

  it('закрепление колонки показывает синюю булавку в заголовке, клик по ней открепляет (#1836)', () => {
    useViewStore.setState({
      views: { 'test.rows': { title: { visible: true, pinned: true } } },
      sorts: {},
      tablePrefs: {},
    });
    render(table(countingDefs(new Map())));
    const unpinBtn = screen.getByRole('button', { name: 'Открепить: Название' });
    fireEvent.click(unpinBtn);
    expect(useViewStore.getState().views['test.rows']?.title?.pinned).toBeUndefined();
  });

  it('ПКМ по заголовку открывает меню колонки: закрепление, автоподбор и скрытие (#1836)', async () => {
    useViewStore.setState({ views: {}, sorts: {}, tablePrefs: {} });
    const defs: DataTableField<Row>[] = [
      {
        id: 'title',
        label: 'Название',
        defaultVisible: true,
        defaultWidth: 260,
        locked: true,
        render: (r) => r.title,
      },
      { id: 'code', label: 'Шифр', defaultVisible: true, defaultWidth: 120, render: (r) => r.id },
    ];
    render(table(defs));
    const codeHeader = screen.getByRole('columnheader', { name: /Шифр/ });

    // ПКМ → «Закрепить слева».
    fireEvent.contextMenu(codeHeader);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Закрепить слева' }));
    expect(useViewStore.getState().views['test.rows']?.code?.pinned).toBe(true);

    // ПКМ → «Подогнать ширину».
    fireEvent.contextMenu(screen.getByRole('columnheader', { name: /Шифр/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Подогнать ширину' }));

    // ПКМ → «Скрыть колонку».
    fireEvent.contextMenu(screen.getByRole('columnheader', { name: /Шифр/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Скрыть колонку' }));
    expect(useViewStore.getState().views['test.rows']?.code?.visible).toBe(false);
  });
});
