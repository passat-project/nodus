// @vitest-environment jsdom
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filtersStrings } from '@nodus/contracts';

import { api } from '../api-client.js';
import { EntityRefFilterPicker } from './entity-ref-filter-picker.js';

const projectsAvailableState = vi.hoisted(() => ({ current: true }));

vi.mock('../api-client.js', () => ({
  api: vi.fn(),
}));
vi.mock('../api/projects-available.js', () => ({
  projectsAvailable: () => projectsAvailableState.current,
}));

const mockedApi = vi.mocked(api);

/** Оборачивает `EntityRefFilterPicker` в `QueryClientProvider` без ретраев. */
function renderRefPicker(props: Partial<Parameters<typeof EntityRefFilterPicker>[0]> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onChange = props.onChange ?? vi.fn();
  return {
    onChange,
    ...render(
      <QueryClientProvider client={client}>
        <EntityRefFilterPicker
          refKind="counterparty"
          selectedIds={[]}
          ariaLabel="Контрагент"
          onChange={onChange}
          {...props}
        />
      </QueryClientProvider>,
    ),
  };
}

beforeEach(() => {
  mockedApi.mockReset();
  projectsAvailableState.current = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => cleanup());

describe('EntityRefFilterPicker (#1319)', () => {
  it('открывает поповер, ищет контрагентов через api, выбирает и снимает записи и очищает выбор', async () => {
    mockedApi.mockResolvedValue({
      items: [
        { id: 'c1', shortName: 'ООО Альфа' },
        { id: 'c2', shortName: 'ОАО Бета' },
      ],
    });
    const onChange = vi.fn();
    const { rerender } = renderRefPicker({ onChange });

    // Открытие поповера запускает первичный запрос без search.
    fireEvent.click(screen.getByRole('button', { name: 'Контрагент' }));
    expect(await screen.findByText('ООО Альфа')).toBeDefined();
    expect(mockedApi).toHaveBeenCalledWith('/counterparties?limit=25');

    // Поиск с дебаунсом 250 мс передаёт параметр search.
    const searchInput = screen.getByPlaceholderText(filtersStrings.panel.addFieldSearch);
    fireEvent.change(searchInput, { target: { value: 'Бета' } });
    await waitFor(() =>
      expect(mockedApi).toHaveBeenCalledWith(
        '/counterparties?limit=25&search=%D0%91%D0%B5%D1%82%D0%B0',
      ),
    );

    // Выбор первой записи.
    fireEvent.click(screen.getByText('ООО Альфа'));
    expect(onChange).toHaveBeenLastCalledWith(['c1'], { c1: 'ООО Альфа' });

    // При уже выбранной c1 добавляем c2 и затем снимаем c1 через список и через крестик чипа.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    rerender(
      <QueryClientProvider client={client}>
        <EntityRefFilterPicker
          refKind="counterparty"
          selectedIds={['c1']}
          labels={{ c1: 'ООО Альфа' }}
          ariaLabel="Контрагент"
          onChange={onChange}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'ОАО Бета' }));
    expect(onChange).toHaveBeenLastCalledWith(['c1', 'c2'], { c1: 'ООО Альфа', c2: 'ОАО Бета' });

    fireEvent.click(screen.getByRole('button', { name: 'ООО Альфа' }));
    expect(onChange).toHaveBeenLastCalledWith([], { c1: 'ООО Альфа' });

    // Удаление через крестик токена в триггере (клик и клавиша Enter) и кнопка «Очистить».
    const removeBtn = screen.getByRole('button', {
      name: `${filtersStrings.subjectPicker.removeTokenAria} ООО Альфа`,
    });
    expect(removeBtn.closest('button')).toBeNull();
    fireEvent.click(removeBtn);
    expect(onChange).toHaveBeenLastCalledWith([], { c1: 'ООО Альфа' });
    fireEvent.keyDown(removeBtn, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith([], { c1: 'ООО Альфа' });

    fireEvent.click(screen.getByRole('button', { name: filtersStrings.subjectPicker.clear }));
    expect(onChange).toHaveBeenLastCalledWith([], {});
  });

  it('показывает пустое состояние при отсутствии результатов', async () => {
    mockedApi.mockResolvedValue({ items: [] });
    renderRefPicker({ refKind: 'counterparty' });

    fireEvent.click(screen.getByRole('button', { name: 'Контрагент' }));
    expect(await screen.findByText(filtersStrings.subjectPicker.emptySearch)).toBeDefined();
  });

  it('поддерживает форматы task, letter, registry_row и node', async () => {
    // 1. task
    mockedApi.mockResolvedValueOnce({
      items: [{ id: 't1', number: 42, title: 'Проверить смету' }],
    });
    renderRefPicker({ refKind: 'task', ariaLabel: 'Задача' });
    fireEvent.click(screen.getByRole('button', { name: 'Задача' }));
    expect(await screen.findByText('ПП-42 Проверить смету')).toBeDefined();
    expect(mockedApi).toHaveBeenLastCalledWith('/tasks?limit=25&scope=all');
    cleanup();

    // 2. letter (с regNumber и без него)
    mockedApi.mockResolvedValueOnce({
      items: [
        { id: 'l1', regNumber: 'ИСХ-10', subject: 'Ответ заказчику' },
        { id: 'l2', regNumber: null, subject: 'Черновик письма' },
      ],
    });
    renderRefPicker({ refKind: 'letter', ariaLabel: 'Письмо' });
    fireEvent.click(screen.getByRole('button', { name: 'Письмо' }));
    expect(await screen.findByText('ИСХ-10 · Ответ заказчику')).toBeDefined();
    expect(screen.getByText('Черновик письма')).toBeDefined();
    expect(mockedApi).toHaveBeenLastCalledWith('/letters?limit=25');
    cleanup();

    // 3. registry_row с registryId и без него
    mockedApi.mockResolvedValueOnce({
      items: [{ id: 'r1-abcdef12', displayTitle: 'Договор №1' }, { id: 'r2abcdef1234' }],
    });
    renderRefPicker({ refKind: 'registry_row', registryId: 'reg-1', ariaLabel: 'Запись реестра' });
    fireEvent.click(screen.getByRole('button', { name: 'Запись реестра' }));
    expect(await screen.findByText('Договор №1')).toBeDefined();
    expect(screen.getByText('r2abcdef')).toBeDefined();
    expect(mockedApi).toHaveBeenLastCalledWith('/registries/reg-1/rows?limit=25');
    cleanup();

    // 4. node: двухшаговый выбор (проект -> структура папок) и возврат к проектам
    mockedApi.mockReset();
    mockedApi
      .mockResolvedValueOnce({ items: [{ id: 'p-1', code: 'PRJ-1', name: 'Жилой дом' }] })
      .mockResolvedValueOnce({
        nodes: [
          { id: 'n-1', parentId: null, name: 'Здание 1' },
          { id: 'n-2', parentId: 'n-1', name: 'Раздел АР' },
        ],
      })
      .mockResolvedValueOnce({ items: [{ id: 'p-1', code: 'PRJ-1', name: 'Жилой дом' }] });
    const onNodeChange = vi.fn();
    renderRefPicker({ refKind: 'node', ariaLabel: 'Папка', onChange: onNodeChange });
    fireEvent.click(screen.getByRole('button', { name: 'Папка' }));
    expect(screen.getByText(filtersStrings.panel.pickProjectForNode)).toBeDefined();
    expect(await screen.findByText('PRJ-1 Жилой дом')).toBeDefined();
    expect(mockedApi).toHaveBeenCalledWith('/projects?limit=30');

    fireEvent.click(screen.getByText('PRJ-1 Жилой дом'));
    expect(await screen.findByText('Здание 1 / Раздел АР')).toBeDefined();
    expect(mockedApi).toHaveBeenCalledWith('/projects/p-1/structure');

    fireEvent.click(screen.getByText('Здание 1 / Раздел АР'));
    expect(onNodeChange).toHaveBeenLastCalledWith(['n-2'], { 'n-2': 'Здание 1 / Раздел АР' });

    fireEvent.click(screen.getByRole('button', { name: filtersStrings.panel.backToProjects }));
    expect(await screen.findByText('PRJ-1 Жилой дом')).toBeDefined();
    cleanup();

    // 5. node при выключенном модуле проектов не дергает API
    projectsAvailableState.current = false;
    mockedApi.mockClear();
    renderRefPicker({ refKind: 'node', ariaLabel: 'Узел' });
    fireEvent.click(screen.getByRole('button', { name: 'Узел' }));
    expect(await screen.findByText(filtersStrings.subjectPicker.emptySearch)).toBeDefined();
    expect(mockedApi).not.toHaveBeenCalled();
  });

  it('показывает имя выбранного объекта в чипе без переданного labels (сценарий AdvancedFilterDialog)', async () => {
    mockedApi.mockResolvedValue({
      items: [{ id: 'c1', shortName: 'ООО Альфа' }],
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function ControlledWithoutLabels() {
      const [ids, setIds] = useState<string[]>([]);
      return (
        <EntityRefFilterPicker
          refKind="counterparty"
          selectedIds={ids}
          ariaLabel="Контрагент"
          onChange={(nextIds) => setIds(nextIds)}
        />
      );
    }
    render(
      <QueryClientProvider client={client}>
        <ControlledWithoutLabels />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Контрагент' }));
    fireEvent.click(await screen.findByText('ООО Альфа'));
    expect(screen.queryByText(filtersStrings.panel.inaccessibleRef)).toBeNull();
    expect(
      screen.getByRole('button', {
        name: `${filtersStrings.subjectPicker.removeTokenAria} ООО Альфа`,
      }),
    ).toBeDefined();
  });
});
