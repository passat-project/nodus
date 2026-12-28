// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type DashboardGlobalFilterConfig } from '@nodus/contracts';

const mockApi = vi.fn();

vi.mock('../../api-client.js', () => ({
  api: (...args: unknown[]) => mockApi(...args),
}));

vi.mock('../../lib/use-mobile.js', () => ({
  useIsMobile: () => false,
}));

vi.mock('../model/dashboard-runtime.js', () => ({
  useDashboardRuntime: () => ({ scopeContext: { kind: 'company' } }),
}));

import { GlobalFilterViewChips } from './dashboard-global-filter-chips.js';

function createWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

const LONG_PROJECT_NAME =
  '08-25 «Возведение здания инновационного производственного цеха завода «Северный» с технологической линией переработки по адресу: ул. Промышленная 14, корпус 2»';

afterEach(() => {
  cleanup();
  mockApi.mockReset();
});

describe('GlobalFilterViewChips (#1939)', () => {
  it('открывает пикер проектов с поиском по названию/коду и раскладке и держит строки в одну линию', async () => {
    mockApi.mockImplementation((url: string) => {
      if (url.startsWith('/projects?')) {
        return Promise.resolve({
          items: [
            { id: 'p-1', name: LONG_PROJECT_NAME, code: '08-25', color: 'blue' },
            { id: 'p-2', name: 'Хозяйственный отдел', code: null, color: null },
          ],
          nextCursor: null,
        });
      }
      return Promise.resolve([]);
    });

    const onChange = vi.fn();
    const filters: DashboardGlobalFilterConfig[] = [
      { id: 'f-project', dimension: 'projectId', label: 'Проект' },
    ];

    render(<GlobalFilterViewChips globalFilters={filters} values={{}} onChange={onChange} />, {
      wrapper: createWrapper(),
    });

    const trigger = screen.getByRole('button', { name: 'Проект: Все' });
    fireEvent.click(trigger);

    const search = await screen.findByPlaceholderText(ui.common.searchPlaceholder);
    const longOptionText = await screen.findByText(LONG_PROJECT_NAME);
    expect(longOptionText.className).toContain('truncate');
    expect(longOptionText.getAttribute('title')).toBe(`08-25 — ${LONG_PROJECT_NAME}`);

    // Поиск по шифру без дефиса (`0825` → `08-25`) и с неправильной раскладкой.
    fireEvent.change(search, { target: { value: '0825' } });
    expect(screen.getByText(LONG_PROJECT_NAME)).toBeTruthy();
    expect(screen.queryByText('Хозяйственный отдел')).toBeNull();

    fireEvent.change(search, { target: { value: 'ctdthy' } });
    expect(screen.getByText(LONG_PROJECT_NAME)).toBeTruthy();
    expect(screen.queryByText('Хозяйственный отдел')).toBeNull();

    // Выбор проекта вызывает onChange и закрывает поповер.
    fireEvent.click(screen.getByRole('option', { name: new RegExp('08-25') }));
    expect(onChange).toHaveBeenCalledWith('projectId', 'p-1');
  });

  it('открывает пикер сотрудников с аватаром, должностью, поиском и сбросом через «Все» и крестик', async () => {
    mockApi.mockImplementation((url: string) => {
      if (url.startsWith('/directory/users')) {
        return Promise.resolve({
          items: [
            {
              id: 'u-1',
              displayName: 'Иванова Анна Петровна',
              positionName: 'Инженер-проектировщик 1 категории',
              avatarUrl: null,
              status: 'active',
            },
            {
              id: 'u-2',
              displayName: 'Семёнов Павел Сергеевич',
              positionName: 'Ведущий инженер',
              avatarUrl: null,
              status: 'active',
            },
          ],
          nextCursor: null,
        });
      }
      return Promise.resolve([]);
    });

    const onChange = vi.fn();
    const filters: DashboardGlobalFilterConfig[] = [
      { id: 'f-user', dimension: 'userId', label: 'Сотрудник' },
    ];

    const { rerender } = render(
      <GlobalFilterViewChips
        globalFilters={filters}
        values={{ userId: 'u-1' }}
        onChange={onChange}
      />,
      { wrapper: createWrapper() },
    );

    // Активный чип показывает ФИО без отчества и кнопку сброса.
    const trigger = await screen.findByRole('button', { name: 'Сотрудник: Иванова Анна' });
    fireEvent.click(trigger);

    const search = await screen.findByPlaceholderText(ui.common.searchPlaceholder);
    // Должность отображается второй строкой и участвует в поиске.
    expect(screen.getByText('Инженер-проектировщик 1 категории')).toBeTruthy();

    // Пустой результат показывает «Ничего не найдено».
    fireEvent.change(search, { target: { value: 'несуществующий' } });
    expect(screen.getByText(ui.filters.notFound)).toBeTruthy();

    // Очистка поиска возвращает пункт «Все» и позволяет сбросить фильтр.
    fireEvent.change(search, { target: { value: '' } });
    fireEvent.click(screen.getByRole('option', { name: ui.reports.filters.allValues }));
    expect(onChange).toHaveBeenCalledWith('userId', undefined);

    // Сброс через крестик рядом с чипом.
    rerender(
      <GlobalFilterViewChips
        globalFilters={filters}
        values={{ userId: 'u-1' }}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.clearFilter }));
    expect(onChange).toHaveBeenLastCalledWith('userId', undefined);
  });

  it('рендерит подразделения с иерархическим отступом и поддерживает поиск', async () => {
    mockApi.mockImplementation((url: string) => {
      if (url.startsWith('/directory/departments/tree')) {
        return Promise.resolve([
          {
            id: 'd-root',
            name: 'Проектное управление',
            isActive: true,
            headId: null,
            deputyIds: [],
            children: [
              {
                id: 'd-child',
                name: 'Внешние сотрудники',
                isActive: true,
                headId: null,
                deputyIds: [],
                children: [],
              },
            ],
          },
        ]);
      }
      return Promise.resolve([]);
    });

    const onChange = vi.fn();
    const filters: DashboardGlobalFilterConfig[] = [
      { id: 'f-dept', dimension: 'departmentId', label: 'Подразделение' },
    ];

    render(<GlobalFilterViewChips globalFilters={filters} values={{}} onChange={onChange} />, {
      wrapper: createWrapper(),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Подразделение: Все' }));
    const childSpan = await screen.findByText('Внешние сотрудники');
    expect(childSpan.style.paddingLeft).toBe('12px');

    const search = screen.getByPlaceholderText(ui.common.searchPlaceholder);
    fireEvent.change(search, { target: { value: 'Внешн' } });
    expect(screen.getByText('Внешние сотрудники').style.paddingLeft).toBe('');
    expect(screen.queryByText('Проектное управление')).toBeNull();

    fireEvent.click(screen.getByRole('option', { name: 'Внешние сотрудники' }));
    expect(onChange).toHaveBeenCalledWith('departmentId', 'd-child');
  });

  it('для короткого статического фильтра открывает компактный поповер без поля поиска и поддерживает клавиатуру', () => {
    const onChange = vi.fn();
    const filters: DashboardGlobalFilterConfig[] = [
      { id: 'f-dir', dimension: 'letterDirection', label: 'Направление' },
    ];

    render(<GlobalFilterViewChips globalFilters={filters} values={{}} onChange={onChange} />, {
      wrapper: createWrapper(),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Направление: Все' }));
    expect(screen.queryByPlaceholderText(ui.common.searchPlaceholder)).toBeNull();

    // Клавиатурная навигация: ArrowDown по listbox → фокус на опции → Enter выбирает пункт (#1939).
    const listbox = screen.getByRole('listbox');
    fireEvent.keyDown(listbox, { key: 'ArrowDown' });
    fireEvent.keyDown(listbox, { key: 'ArrowDown' });
    fireEvent.keyDown(listbox, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('letterDirection', 'incoming');
  });
});
