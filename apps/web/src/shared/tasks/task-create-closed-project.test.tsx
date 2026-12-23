// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const { submitMock } = vi.hoisted(() => ({ submitMock: vi.fn() }));

vi.mock('../api/projects-list.js', () => ({
  useProjectsList: () => ({
    data: {
      items: [{ id: 'p-sec', name: 'Подбор персонала', visibility: 'secret' }],
    },
  }),
  useProjectMemberIds: () => ({
    memberIds: new Set(['u-member']),
    isLoading: false,
  }),
}));

vi.mock('../api/users-list.js', () => ({
  useActiveUsersList: () => ({
    data: {
      items: [
        { id: 'u-member', displayName: 'Иванова Анна', avatarUrl: null },
        { id: 'u-ext', displayName: 'Климович Александр Сергеевич', avatarUrl: null },
      ],
    },
  }),
}));

vi.mock('./task-create-submit.js', () => ({
  taskCreateSubmit: () => ({
    submit: submitMock,
    retryCreate: vi.fn(),
    editDraft: vi.fn(),
  }),
}));

vi.mock('./task-create-secret-fix.js', () => ({
  useTaskCreateSecretFix: () => ({}),
}));

vi.mock('../ui/people-picker.js', () => ({
  PeoplePicker: ({
    children,
    onToggle,
  }: {
    children: React.ReactNode;
    onToggle: (id: string) => void;
  }) => (
    <div>
      {children}
      <button type="button" onClick={() => onToggle('u-ext')}>
        pick-ext
      </button>
    </div>
  ),
}));

vi.mock('../custom-fields/value-editor.js', () => ({
  CustomFieldEditor: ({
    onCommit,
  }: {
    onCommit: (next: unknown, refs?: { kind: string; id: string; label: string }[]) => void;
  }) => (
    <button
      type="button"
      onClick={() => onCommit('val-1', [{ kind: 'user', id: 'u-1', label: 'Анна' }])}
    >
      commit-cf
    </button>
  ),
}));

import {
  ClosedProjectAssigneePicker,
  CustomFieldSlotEditor,
  useTaskCreateGuards,
} from './task-create-closed-project.js';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** Тестовая обёртка для проверки `useTaskCreateGuards`. */
function GuardsHarness({
  values,
  canSubmit = true,
}: {
  values: Record<string, unknown>;
  canSubmit?: boolean;
}) {
  const guards = useTaskCreateGuards({
    projectId: 'p-sec',
    failure: null,
    closeConfirm: false,
    setCloseConfirm: vi.fn(),
    draft: { values } as never,
    canSubmit,
    create: {} as never,
    onClose: vi.fn(),
  } as never);
  return (
    <form onSubmit={guards.guardedSubmit}>
      <button type="submit">Создать</button>
      {guards.dialogs}
    </form>
  );
}

/** Unit-тесты защиты окна создания задачи при привлечении внешнего в закрытый проект (#1794). */
describe('task-create-closed-project (#1794)', () => {
  it('перехватывает submit при выборе внешнего сотрудника, открывает диалог и создаёт после подтверждения', () => {
    render(
      <GuardsHarness values={{ assignee: 'u-ext', coexecutors: ['u-member'], observers: [] }} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    expect(submitMock).not.toHaveBeenCalled();
    expect(screen.getByText(ui.tasks.externalInviteTitle)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.tasks.externalInviteCreateConfirm }));
    expect(submitMock).toHaveBeenCalledTimes(1);
  });

  it('если все выбранные сотрудники в проекте — отправляет без диалога подтверждения', () => {
    render(<GuardsHarness values={{ assignee: 'u-member' }} />);

    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    expect(submitMock).toHaveBeenCalledTimes(1);
  });

  it('ClosedProjectAssigneePicker показывает текущего исполнителя и передаёт выбор', () => {
    const onChange = vi.fn();
    render(
      <ClosedProjectAssigneePicker
        currentId="u-member"
        invalid={false}
        label="Ответственный"
        projectContext={{ visibility: 'secret', memberIds: new Set(['u-member']) }}
        onChange={onChange}
      />,
    );

    expect(screen.getByText('Иванова Анна')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'pick-ext' }));
    expect(onChange).toHaveBeenCalledWith('u-ext');
  });

  it('CustomFieldSlotEditor передаёт новое значение и аккумулирует ссылки', () => {
    const onChange = vi.fn();
    render(
      <CustomFieldSlotEditor
        definition={{ id: 'cf-1', defaultRefs: [] } as never}
        value={null}
        invalid={true}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'commit-cf' }));
    expect(onChange).toHaveBeenCalledWith('val-1');
  });
});
