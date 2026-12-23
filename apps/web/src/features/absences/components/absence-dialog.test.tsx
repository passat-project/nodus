// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui, type Absence, type AbsenceViewerScope, type UserListItem } from '@nodus/contracts';

import { AbsenceDialog } from './absence-dialog.js';

const mutate = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn(), remove: vi.fn() }));
vi.mock('../api/absences-api.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useCreateAbsence: () => ({ mutate: mutate.create, isPending: false }),
    useUpdateAbsence: () => ({ mutate: mutate.update, isPending: false }),
    useDeleteAbsence: () => ({ mutate: mutate.remove, isPending: false }),
    useEmployeeAbsences: () => ({
      data: { items: [], nextCursor: null },
      isLoading: false,
      isFetching: false,
    }),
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

  it('смена дат с одного дня на многодневный период не вызывает ошибку времени (#1171)', () => {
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
    // По умолчанию 1 день — Начало показывает 09:00, Окончание — 18:00 (не 09:00!).
    const fromBtn = screen.getByRole('button', { name: /^Начало:/ });
    const toBtn = screen.getByRole('button', { name: /^Окончание:/ });
    expect(fromBtn.textContent).toContain('09:00');
    expect(toBtn.textContent).toContain('18:00');

    // Меняем дату начала на 11 декабря — ошибок нет, время не записывается принудительно.
    fireEvent.click(fromBtn);
    fireEvent.click(screen.getByRole('button', { name: '11' }));
    expect(screen.queryByRole('alert')).toBeNull();

    // Меняем дату окончания на 25 декабря — период стал многодневным, время скрылось, ошибок нет.
    fireEvent.click(screen.getByRole('button', { name: /^Окончание:/ }));
    fireEvent.click(screen.getByRole('button', { name: '25' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: /^Начало:/ }).textContent).not.toContain('09:00');

    // Кнопка «Создать» активна и отправляет startTime: null, endTime: null.
    const submit = screen.getByRole('button', { name: 'Создать' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    expect(mutate.create).toHaveBeenCalledWith(
      expect.objectContaining({
        startDate: '2026-12-11',
        endDate: '2026-12-25',
        startTime: null,
        endTime: null,
      }),
    );
  });

  it('запись в режиме просмотра показывает время, статус «Запланировано» и комментарий', () => {
    render(
      wrap(
        <AbsenceDialog
          mode={{
            kind: 'edit',
            absence: absence({
              status: 'planned',
              startDate: '2026-12-10',
              endDate: '2026-12-10',
              startTime: '15:00',
              endTime: '17:00',
              comment: 'Поликлиника',
            }),
          }}
          users={users}
          scope={scope}
          today={TODAY}
          onClose={vi.fn()}
        />,
      ),
    );
    expect(screen.getByText(/15:00–17:00/)).toBeTruthy();
    expect(screen.getByText('Запланировано')).toBeTruthy();
    expect(screen.getByText('Поликлиника')).toBeTruthy();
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

  it('редактирование planned-заявки согласующим скрывает переключатель статуса (W9-22)', () => {
    render(
      wrap(
        <AbsenceDialog
          mode={{
            kind: 'edit',
            absence: absence({ status: 'planned', canEdit: true, canApprove: true }),
          }}
          users={users}
          scope={scope}
          today={TODAY}
          onClose={vi.fn()}
        />,
      ),
    );
    expect(screen.queryByRole('radiogroup', { name: ui.absences.fieldStatus })).toBeNull();
    expect(screen.getByRole('button', { name: ui.absences.requests.approve })).toBeTruthy();
  });

  it('редактирование planned-заявки админом без absence.approve скрывает переключатель статуса (W9-22)', () => {
    render(
      wrap(
        <AbsenceDialog
          mode={{
            kind: 'edit',
            absence: absence({ status: 'planned', canEdit: true, canApprove: false }),
          }}
          users={users}
          scope={scope}
          today={TODAY}
          onClose={vi.fn()}
        />,
      ),
    );
    expect(screen.queryByRole('radiogroup', { name: ui.absences.fieldStatus })).toBeNull();
    expect(screen.queryByRole('button', { name: ui.absences.requests.approve })).toBeNull();
  });

  it('создание и редактирование confirmed-записи показывает переключатель статуса (W9-22)', () => {
    const { unmount } = render(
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
    expect(screen.getByRole('radiogroup', { name: ui.absences.fieldStatus })).toBeTruthy();
    unmount();

    render(
      wrap(
        <AbsenceDialog
          mode={{ kind: 'edit', absence: absence({ status: 'confirmed', canEdit: true }) }}
          users={users}
          scope={scope}
          today={TODAY}
          onClose={vi.fn()}
        />,
      ),
    );
    expect(screen.getByRole('radiogroup', { name: ui.absences.fieldStatus })).toBeTruthy();
  });
});
