// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Absence, AbsenceViewerScope, UserListItem } from '@nodus/contracts';

import { AbsenceDialog } from './absence-dialog.js';

const mutate = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn(), remove: vi.fn() }));
vi.mock('../api/absences-api.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useCreateAbsence: () => ({ mutate: mutate.create, isPending: false }),
    useUpdateAbsence: () => ({ mutate: mutate.update, isPending: false }),
    useDeleteAbsence: () => ({ mutate: mutate.remove, isPending: false }),
    useEmployeeAbsences: () => ({ data: [], isLoading: false }),
  };
});

const TODAY = '2026-12-10';
const users = [
  { id: 'u1', displayName: 'Воронич Алина Петровна', avatarUrl: null, status: 'active' },
] as unknown as UserListItem[];
const scope: AbsenceViewerScope = { actorId: 'u1', all: true, subordinateIds: new Set() };

const absence = (patch: Partial<Absence> = {}): Absence =>
  ({
    id: 'a1',
    userId: 'u1',
    type: 'vacation',
    status: 'confirmed',
    startDate: '2026-12-07',
    endDate: '2026-12-11',
    startTime: null,
    endTime: null,
    comment: null,
    substitute: { id: 'u2', displayName: 'Ночная Анна Сергеевна', avatarUrl: null },
    createdBy: { id: 'u2', displayName: 'Ночная Анна Сергеевна', avatarUrl: null },
    canEdit: false,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...patch,
  }) as Absence;

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const wrap = (node: React.ReactNode) => (
  <QueryClientProvider client={client}>{node}</QueryClientProvider>
);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('окно отсутствия (#1097)', () => {
  it('новая запись: форма сотрудника и причины', () => {
    render(
      wrap(
        <AbsenceDialog
          mode={{ kind: 'create', prefill: { userId: 'u1' } }}
          users={users}
          scope={scope}
          today={TODAY}
          onClose={vi.fn()}
        />,
      ),
    );
    expect(screen.getByText('Новое отсутствие')).toBeTruthy();
    expect(screen.getByText('Причина')).toBeTruthy();
    expect(screen.getByText('Начало')).toBeTruthy();
  });

  it('создание: выбор причины и отправка формы', () => {
    const onClose = vi.fn();
    render(
      wrap(
        <AbsenceDialog
          mode={{ kind: 'create', prefill: { userId: 'u1' } }}
          users={users}
          scope={scope}
          today={TODAY}
          onClose={onClose}
        />,
      ),
    );
    fireEvent.click(screen.getByText('Причина'));
    const buttons = screen.getAllByRole('button');
    const submit = buttons[buttons.length - 1];
    if (submit) fireEvent.click(submit);
    expect(mutate.create).toHaveBeenCalled();
  });

  it('запись, которую нельзя менять: просмотр с автором и подсказкой', () => {
    render(
      wrap(
        <AbsenceDialog
          mode={{ kind: 'edit', absence: absence() }}
          users={users}
          scope={scope}
          today={TODAY}
          onClose={vi.fn()}
        />,
      ),
    );
    expect(screen.getByText('Воронич Алина')).toBeTruthy();
    expect(screen.getByText('Трудовой отпуск')).toBeTruthy();
    expect(screen.getByText(/Замещает/)).toBeTruthy();
    expect(screen.getByText(/Добавил/)).toBeTruthy();
    expect(screen.getByText(/Изменять эту запись могут/)).toBeTruthy();
  });

  it('своя запись: правка и удаление с подтверждением', () => {
    render(
      wrap(
        <AbsenceDialog
          mode={{ kind: 'edit', absence: absence({ canEdit: true }) }}
          users={users}
          scope={scope}
          today={TODAY}
          onClose={vi.fn()}
        />,
      ),
    );
    expect(screen.getByText('Отсутствие')).toBeTruthy();
    const deleteButton = screen
      .getAllByRole('button')
      .find((button) => /Удалить/.test(button.textContent ?? ''));
    expect(deleteButton).toBeTruthy();
    if (deleteButton) fireEvent.click(deleteButton);
    expect(screen.getByText('Удалить отсутствие?')).toBeTruthy();
    const confirm = screen
      .getAllByRole('button')
      .find((button) => button.textContent === 'Удалить');
    if (confirm) fireEvent.click(confirm);
    expect(mutate.remove).toHaveBeenCalledWith('a1');
  });
});
