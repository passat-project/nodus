// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { filtersStrings, ui } from '@nodus/contracts';

const h = vi.hoisted(() => ({ isMobile: true }));
vi.mock('../lib/use-mobile.js', () => ({ useIsMobile: () => h.isMobile }));
vi.mock('../absences/absence-badge.js', () => ({
  AbsenceBadge: () => null,
  AbsenceStatusCompact: () => null,
}));

import type { FilterFieldDef } from './list-filters.js';
import { ListToolbar } from './list-toolbar.js';
import { useListToolbar } from './use-list-toolbar.js';
import { MobileJournalTools } from './mobile-journal-tools.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';

// Прогреваем ленивый импорт MobileFilterSheet до первого теста, чтобы под нагрузкой
// `test:coverage` он не упирался в 5-секундный таймаут `findByRole` (флаки-фикс, #1968).
beforeAll(async () => {
  await import('./mobile-filter-panel.js');
});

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
  { id: 'deadline', label: 'Крайний срок', type: 'dateRange', match: () => true },
  { id: 'amount', label: 'Сумма', type: 'numberRange', group: 'Атрибуты', match: () => true },
  { id: 'note', label: 'Примечание', type: 'text', group: 'Атрибуты', match: () => true },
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

/** Создаёт мок `FilterWorkspaceState` для мобильного тулбара. */
function makeMobileWorkspace(
  toolbar: ReturnType<typeof useListToolbar>,
  patch: Partial<FilterWorkspaceState> = {},
): FilterWorkspaceState {
  return {
    ...toolbar,
    viewKey: 'tasks.list',
    entity: 'task',
    views: [],
    effectivePin: null,
    activeViewId: null,
    activeBuiltinId: null,
    advancedTree: null,
    hasComplexTree: false,
    serverFilter: {
      fullTree: null,
      filterTree: null,
      viewId: undefined,
      closedSliceDays: null,
      exceedsUrlLimit: false,
    },
    visibleFieldIds: ['stage', 'assignee'],
    addVisibleField: vi.fn(),
    hideVisibleField: vi.fn(),
    setVisibleFields: vi.fn(),
    applySavedView: vi.fn(),
    applyBuiltin: vi.fn(),
    applyAdvancedTree: vi.fn(),
    togglePinRef: vi.fn(),
    saveFilter: vi.fn(),
    updateFilter: vi.fn(),
    deleteFilter: vi.fn(),
    applyDefaultsForAll: vi.fn(),
    canManageCompanyDefaults: true,
    advancedEnabled: true,
    isLoadingWorkspace: false,
    resetAll: vi.fn(),
    ...patch,
  };
}

/** Тесты мобильного тулбара и одноколоночной шторки фильтров с drill-down (#1283, #1319). */
describe('MobileListToolbar и MobileFilterSheet', () => {
  // Прогреваем lazy-чанк `MobileFilterSheet` до старта тестов: под нагрузкой
  // `test:coverage` первый динамический `import('./mobile-filter-panel.js')`
  // мог превышать таймаут `findByRole` и флакать.
  beforeAll(async () => {
    await import('./mobile-filter-panel.js');
  });

  beforeEach(() => {
    h.isMobile = true;
    localStorage.clear();
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('в корневом журнале отмена не применяет черновик, применённое условие можно снять', async () => {
    function Journal() {
      const toolbar = useListToolbar('draft-journal', PRESETS);
      return <MobileJournalTools toolbar={toolbar} defs={DEFS} builtinPresets={PRESETS} />;
    }
    render(<Journal />);
    expect(screen.queryByRole('textbox')).toBeNull();
    const open = () =>
      fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersTitle }));
    open();
    // Под нагрузкой test:coverage первый lazy-импорт MobileFilterSheet может превысить 5000 мс.
    fireEvent.click(await screen.findByRole('button', { name: 'В работе' }, { timeout: 10000 }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByText('Стадия: В работе')).toBeNull();
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'В работе' }, { timeout: 10000 }));
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersDone }));
    expect(screen.getByText('В работе')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: `${ui.filters.reset}: В работе` }));
    expect(screen.queryByText('В работе')).toBeNull();
  });

  it('рендерит строку поиска с очисткой, кнопкой фильтра и шторкой drill-down', async () => {
    render(<MobileHarness withSecondary />);
    expect(await screen.findByRole('button', { name: 'Все типы' })).toBeTruthy();

    const input = screen.getByPlaceholderText(ui.common.search);
    fireEvent.change(input, { target: { value: 'смета' } });
    expect((input as HTMLInputElement).value).toBe('смета');
    fireEvent.click(screen.getByRole('button', { name: ui.filters.reset }));
    expect((input as HTMLInputElement).value).toBe('');

    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersTitle }));
    expect(
      await screen.findByText(ui.mobile.sheet.filtersPresetsTitle, {}, { timeout: 5000 }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'В работе' }));

    fireEvent.click(screen.getByRole('button', { name: 'Ответственный' }));
    const searchInput = within(screen.getByRole('dialog')).getByPlaceholderText(ui.common.search);
    fireEvent.change(searchInput, { target: { value: 'Петров' } });
    fireEvent.click(screen.getByRole('option', { name: 'Петров Пётр' }));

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
    fireEvent.change(screen.getByLabelText('Примечание'), { target: { value: 'срочно' } });

    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersDone }));
    expect(screen.getByText('Ответственный: Петров Пётр')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: `${ui.filters.reset}: Ответственный` }));
    expect(screen.queryByText('Ответственный: Петров Пётр')).toBeNull();
  });

  it('workspace: условные подшторки, сброс draftBuiltinId, скрытие поля без затирания применённого', async () => {
    const addVisibleField = vi.fn();
    const hideVisibleField = vi.fn();
    const setVisibleFields = vi.fn();
    const togglePinRef = vi.fn();
    const applyBuiltin = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    function WorkspaceMobileHarness() {
      const toolbar = useListToolbar('test.mobile.workspace', PRESETS);
      const workspace = makeMobileWorkspace(toolbar, {
        activeBuiltinId: 'p-work',
        // «Сумма» — поле с прямым вводом (numberRange): им проверяем «правку поля».
        visibleFieldIds: ['stage', 'amount'],
        addVisibleField,
        hideVisibleField,
        setVisibleFields,
        togglePinRef,
        applyBuiltin,
      });
      return (
        <QueryClientProvider client={qc}>
          <ListToolbar
            toolbar={toolbar}
            workspace={workspace}
            defs={DEFS}
            builtinPresets={PRESETS}
          />
        </QueryClientProvider>
      );
    }

    render(<WorkspaceMobileHarness />);
    fireEvent.click(await screen.findByRole('button', { name: ui.mobile.sheet.filtersTitle }));

    // Подшторки не смонтированы до открытия.
    expect(
      await screen.findByRole('button', { name: `${ui.filters.pin}: В работе` }, { timeout: 5000 }),
    ).toBeTruthy();
    expect(screen.queryByPlaceholderText(filtersStrings.panel.addFieldSearch)).toBeNull();
    expect(screen.queryByRole('heading', { name: filtersStrings.advanced.title })).toBeNull();

    // Закрепление пресета скрепкой.
    fireEvent.click(screen.getByRole('button', { name: `${ui.filters.pin}: В работе` }));
    expect(togglePinRef).toHaveBeenCalledWith({ kind: 'builtin', builtinId: 'p-work' });

    // Скрытие ПУСТОГО поля не помечает черновик изменённым (#1746): только
    // обновляет setVisibleFields, НЕ вызывая hideVisibleField; выбранный builtin цел.
    fireEvent.click(
      screen.getByRole('button', { name: `${filtersStrings.panel.hideField}: Стадия` }),
    );
    expect(setVisibleFields).toHaveBeenCalledWith(['amount']);
    expect(hideVisibleField).not.toHaveBeenCalled();

    // Изменение активного поля («Сумма» — прямой ввод) помечает черновик
    // изменённым и сбрасывает draftBuiltinId.
    fireEvent.change(screen.getByLabelText(`Сумма: ${ui.filters.numberFrom}`), {
      target: { value: '10' },
    });

    // Открытие «+ Добавить поле» и включение «Примечание».
    fireEvent.click(screen.getByRole('button', { name: filtersStrings.panel.addField }));
    fireEvent.click(await screen.findByLabelText('Примечание', {}, { timeout: 5000 }));
    expect(addVisibleField).toHaveBeenCalledWith('note');
    const doneButtons = screen.getAllByRole('button', { name: ui.mobile.sheet.filtersDone });
    fireEvent.click(doneButtons[doneButtons.length - 1]!);

    // Черновик изменён → draftBuiltinId сброшен, «Готово» не вызывает applyBuiltin.
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersDone }));
    expect(applyBuiltin).not.toHaveBeenCalled();

    // Повторное открытие и переход в «Расширенный фильтр».
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersTitle }));
    fireEvent.click(screen.getByRole('button', { name: filtersStrings.panel.advancedFilterLink }));
    expect(
      await screen.findByRole(
        'heading',
        { name: filtersStrings.advanced.title },
        { timeout: 5000 },
      ),
    ).toBeTruthy();
  });
});
