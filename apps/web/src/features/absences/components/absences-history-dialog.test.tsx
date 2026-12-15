// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AbsenceHistoryEntry, UserListItem } from '@nodus/contracts';

import { AbsencesHistoryDialog } from './absences-history-dialog.js';

const history = vi.hoisted(() => ({
  data: [] as AbsenceHistoryEntry[],
  isLoading: false,
  isError: false,
}));
vi.mock('../api/absences-api.js', () => ({ useAbsenceHistory: () => history }));

const TODAY = '2026-12-10';
const ref = (id: string, displayName: string) => ({ id, displayName, avatarUrl: null });

const entry = (patch: Partial<AbsenceHistoryEntry>): AbsenceHistoryEntry =>
  ({
    id: 'h1',
    absenceId: 'a1',
    action: 'create',
    actor: ref('u2', 'Ночная Анна Сергеевна'),
    employee: ref('u1', 'Воронич Алина Петровна'),
    createdAt: '2026-12-10T11:12:00.000Z',
    before: null,
    after: {
      type: 'vacation',
      status: 'confirmed',
      startDate: '2026-12-07',
      endDate: '2026-12-11',
      startTime: null,
      endTime: null,
    },
    otherChanges: [],
    ...patch,
  }) as AbsenceHistoryEntry;

const users = [
  { id: 'u1', displayName: 'Воронич Алина Петровна', avatarUrl: null, status: 'active' },
] as unknown as UserListItem[];

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderDialog(patch: Record<string, unknown> = {}) {
  return render(
    <QueryClientProvider client={queryClient}>
      <AbsencesHistoryDialog open users={users} today={TODAY} onClose={vi.fn()} {...patch} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  history.data = [];
  history.isLoading = false;
  history.isError = false;
});
afterEach(cleanup);

describe('история изменений отсутствий (#1097)', () => {
  it('создание: чья запись, что и кто сделал', () => {
    history.data = [entry({})];
    renderDialog();
    expect(screen.getByText('История изменений')).toBeTruthy();
    expect(screen.getByText('Воронич Алина')).toBeTruthy();
    expect(screen.getByText('Создано')).toBeTruthy();
    expect(screen.getByText(/Создал\(а\) · Ночная Анна/)).toBeTruthy();
    expect(screen.getByText(/7–11 декабря · Оформлен/)).toBeTruthy();
  });

  it('правка: пары «было → стало» по периоду, статусу и времени', () => {
    history.data = [
      entry({
        action: 'update',
        before: {
          type: 'vacation',
          status: 'planned',
          startDate: '2026-12-07',
          endDate: '2026-12-11',
          startTime: '10:00',
          endTime: '13:00',
          decisionComment: null,
        },
        after: {
          type: 'sick',
          status: 'confirmed',
          startDate: '2026-12-07',
          endDate: '2026-12-14',
          startTime: '11:00',
          endTime: '14:00',
          decisionComment: null,
        },
        otherChanges: ['comment', 'substitute'],
      }),
    ];
    renderDialog();
    expect(screen.getByText('Изменено')).toBeTruthy();
    expect(screen.getAllByText('Трудовой отпуск').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Больничный').length).toBeGreaterThan(0);
    expect(screen.getByText('7–11 декабря')).toBeTruthy();
    expect(screen.getByText('7–14 декабря')).toBeTruthy();
    expect(screen.getByText('Запланировано')).toBeTruthy();
    expect(screen.getByText('10:00–13:00')).toBeTruthy();
    expect(screen.getByText('Изменён комментарий')).toBeTruthy();
    expect(screen.getByText('Изменён заместитель')).toBeTruthy();
  });

  it('удаление: запись приглушена и подписана', () => {
    history.data = [entry({ action: 'delete', after: null })];
    renderDialog();
    expect(screen.getByText('Удалено')).toBeTruthy();
    expect(screen.getByText(/Удалил\(а\)/)).toBeTruthy();
  });

  it('пусто, загрузка и ошибка', () => {
    renderDialog();
    expect(screen.getByText('За выбранный период изменений нет')).toBeTruthy();
    cleanup();
    history.isLoading = true;
    renderDialog();
    expect(screen.getByText('Загружаем историю…')).toBeTruthy();
    cleanup();
    history.isLoading = false;
    history.isError = true;
    renderDialog();
    expect(screen.getByText('Не удалось загрузить историю')).toBeTruthy();
  });

  it('фильтры: действие переключается, сотрудник сбрасывается', () => {
    history.data = [entry({})];
    renderDialog();
    fireEvent.click(screen.getByRole('radio', { name: 'Правка' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Удаление' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Все' }));
    expect(screen.getByText('Записей: 1')).toBeTruthy();
  });

  it('видимость фильтра сотрудника зависит от scope (сотрудник / руководитель / кадры, #1171)', () => {
    const twoUsers = [
      { id: 'u1', displayName: 'Воронич Алина Петровна', avatarUrl: null, status: 'active' },
      { id: 'u2', displayName: 'Ночная Анна Сергеевна', avatarUrl: null, status: 'active' },
    ] as unknown as UserListItem[];
    // Обычный сотрудник без подчинённых: фильтр «Сотрудник» скрыт.
    renderDialog({
      users: twoUsers,
      scope: { actorId: 'u1', all: false, subordinateIds: new Set() },
    });
    expect(screen.queryByRole('combobox', { name: 'Сотрудник' })).toBeNull();
    expect(screen.queryByText('Все сотрудники')).toBeNull();
    cleanup();

    // Руководитель с подчинённым: выпадающий список только из себя и подчинённых.
    renderDialog({
      users: twoUsers,
      scope: { actorId: 'u1', all: false, subordinateIds: new Set(['u2']) },
    });
    const managerSelect = screen.getByRole('combobox', { name: 'Сотрудник' });
    expect(managerSelect).toBeTruthy();
    fireEvent.click(managerSelect);
    fireEvent.click(screen.getByRole('option', { name: 'Ночная Анна' }));
    expect(managerSelect.textContent).toContain('Ночная Анна');
    cleanup();

    // Повторное открытие актуализирует даты (в т.ч. «по сегодня»).
    const { rerender } = renderDialog({ open: false, users: twoUsers });
    rerender(
      <QueryClientProvider client={queryClient}>
        <AbsencesHistoryDialog open users={twoUsers} today="2026-12-15" onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.getByRole('button', { name: 'Начало' }).textContent).toBe('01.12.2026');
    expect(screen.getByRole('button', { name: 'Окончание' }).textContent).toBe('15.12.2026');
  });
});
