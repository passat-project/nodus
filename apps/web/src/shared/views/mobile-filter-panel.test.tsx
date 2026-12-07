// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const h = vi.hoisted(() => ({ isMobile: true }));

vi.mock('../lib/use-mobile.js', () => ({
  useIsMobile: () => h.isMobile,
}));

vi.mock('../absences/absence-badge.js', () => ({
  AbsenceBadge: () => null,
  AbsenceStatusCompact: () => null,
}));

import type { FilterFieldDef } from './list-filters.js';
import { ListToolbar } from './list-toolbar.js';
import { useListToolbar } from './use-list-toolbar.js';
import { MobileJournalTools } from './mobile-journal-tools.js';

interface TestItem {
  stage: string;
  assignee: string;
  deadline: string;
  amount: number;
  note: string;
}

const DEFS: FilterFieldDef<TestItem>[] = [
  {
    id: 'stage',
    label: 'Стадия',
    type: 'select',
    options: [
      { value: 'in_progress', label: 'В работе' },
      { value: 'done', label: 'Завершена' },
    ],
    match: () => true,
  },
  {
    id: 'assignee',
    label: 'Ответственный',
    type: 'person',
    options: [
      { value: 'u-1', label: 'Иванов Иван', avatarUrl: null },
      { value: 'u-2', label: 'Петров Пётр', avatarUrl: null },
    ],
    match: () => true,
  },
  {
    id: 'deadline',
    label: 'Крайний срок',
    type: 'dateRange',
    match: () => true,
  },
  {
    id: 'amount',
    label: 'Сумма',
    type: 'numberRange',
    group: 'Атрибуты',
    match: () => true,
  },
  {
    id: 'note',
    label: 'Примечание',
    type: 'text',
    group: 'Атрибуты',
    match: () => true,
  },
];

const PRESETS = [{ id: 'p-work', name: 'В работе', state: { stage: 'in_progress' } }];

function MobileHarness({ withSecondary = false }: { withSecondary?: boolean }) {
  const toolbar = useListToolbar('test.mobile.toolbar', PRESETS);
  return (
    <ListToolbar
      toolbar={toolbar}
      defs={DEFS}
      builtinPresets={PRESETS}
      mobileSecondary={withSecondary ? <button type="button">Все типы</button> : null}
      mobileCount="12"
    />
  );
}

/** Тесты мобильного тулбара и одноколоночной шторки фильтров с drill-down (#1283). */
describe('MobileListToolbar и MobileFilterSheet', () => {
  beforeEach(() => {
    h.isMobile = true;
    localStorage.clear();
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('в корневом журнале нет второй лупы, отмена не применяет черновик, применённое условие можно снять', () => {
    function Journal() {
      const toolbar = useListToolbar('draft-journal', PRESETS);
      return <MobileJournalTools toolbar={toolbar} defs={DEFS} builtinPresets={PRESETS} />;
    }
    render(<Journal />);
    expect(screen.queryByRole('textbox')).toBeNull();
    const open = () =>
      fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersTitle }));
    const work = () => fireEvent.click(screen.getByRole('button', { name: 'В работе' }));
    open();
    work();
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(screen.queryByText('Стадия: В работе')).toBeNull();
    open();
    work();
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersDone }));
    expect(screen.getByText('Стадия: В работе')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: `${ui.filters.reset}: Стадия` }));
    expect(screen.queryByText('Стадия: В работе')).toBeNull();
  });

  it('рендерит полноценную строку поиска с очисткой и кнопкой фильтра внутри справа', () => {
    render(<MobileHarness />);

    const input = screen.getByPlaceholderText(ui.common.search);
    fireEvent.change(input, { target: { value: 'смета' } });
    expect((input as HTMLInputElement).value).toBe('смета');

    fireEvent.click(screen.getByRole('button', { name: ui.filters.reset }));
    expect((input as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('button', { name: ui.mobile.sheet.filtersTitle })).toBeTruthy();
  });

  it('открывает одноколоночную шторку фильтров, применяет пресет и выбирает значение через drill-down', () => {
    render(<MobileHarness withSecondary />);

    // В режиме с пикерами строка пикеров не скрыта
    expect(screen.getByRole('button', { name: 'Все типы' })).toBeTruthy();

    // Открываем шторку фильтров
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersTitle }));
    expect(screen.getByText(ui.mobile.sheet.filtersPresetsTitle)).toBeTruthy();

    // Применяем быстрый пресет
    fireEvent.click(screen.getByRole('button', { name: 'В работе' }));

    // Переходим в drill-down выбора сотрудника, фильтруем и выбираем
    fireEvent.click(screen.getByRole('button', { name: 'Ответственный' }));
    const searchInput = within(screen.getByRole('dialog')).getByPlaceholderText(ui.common.search);
    fireEvent.change(searchInput, { target: { value: 'Петров' } });
    fireEvent.click(screen.getByRole('option', { name: 'Петров Пётр' }));

    // Заполняем текстовый, числовой (от/до) и диапазонный фильтр дат (с/по)
    fireEvent.change(screen.getByLabelText(`Сумма: ${ui.filters.numberFrom}`), {
      target: { value: '10' },
    });
    fireEvent.change(screen.getByLabelText(`Сумма: ${ui.filters.numberTo}`), {
      target: { value: '50' },
    });
    fireEvent.click(screen.getByRole('button', { name: `Крайний срок: ${ui.filters.dateFrom}` }));
    fireEvent.click(screen.getByRole('button', { name: ui.common.dateToday }));
    fireEvent.click(screen.getByRole('button', { name: `Крайний срок: ${ui.filters.dateTo}` }));
    fireEvent.click(screen.getByRole('button', { name: ui.common.dateTomorrow }));
    fireEvent.change(screen.getByLabelText('Примечание'), {
      target: { value: 'срочно' },
    });
    // Сбрасываем выбранное значение поля «Ответственный» крестиком внутри самой шторки
    fireEvent.click(screen.getByRole('button', { name: `${ui.filters.reset}: Ответственный` }));
    // Снова выбираем «Петров Пётр» через drill-down, чтобы проверить чип под строкой поиска
    fireEvent.click(screen.getByRole('button', { name: 'Ответственный' }));
    fireEvent.click(screen.getByRole('option', { name: 'Петров Пётр' }));

    // Закрываем шторку кнопкой «Готово» — активные фильтры видны чипами под строкой
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersDone }));
    expect(screen.getByText('Ответственный: Петров Пётр')).toBeTruthy();

    // Снимаем один фильтр прямо по крестику на чипе
    fireEvent.click(screen.getByRole('button', { name: `${ui.filters.reset}: Ответственный` }));
    expect(screen.queryByText('Ответственный: Петров Пётр')).toBeNull();

    // Снова открываем шторку и жмём «Сбросить» в липком футере
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersTitle }));
    fireEvent.click(within(screen.getByRole('dialog')).getByText(ui.filters.reset));
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersDone }));
    expect(screen.queryByText('Стадия: В работе')).toBeNull();
  });
});
