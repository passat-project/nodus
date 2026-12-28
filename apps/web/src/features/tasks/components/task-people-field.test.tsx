// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const { addMock, removeMock, setAssigneeMock } = vi.hoisted(() => ({
  addMock: vi.fn(),
  removeMock: vi.fn(),
  setAssigneeMock: vi.fn(),
}));

vi.mock('../api/participants-api.js', () => ({
  useAddTaskParticipant: () => ({ mutate: addMock }),
  useRemoveTaskParticipant: () => ({ mutate: removeMock }),
  useSetTaskAssignee: () => ({ mutate: setAssigneeMock }),
}));

vi.mock('../../../shared/api/projects-list.js', () => ({
  useProjectMemberIds: () => ({
    memberIds: new Set(['u-member']),
    isLoading: false,
  }),
}));

vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: (selector: (s: { user: { id: string } }) => unknown) =>
    selector({ user: { id: 'u-member' } }),
}));

vi.mock('../../../shared/absences/absence-badge.js', () => ({
  AbsenceBadge: () => null,
}));

vi.mock('../../../shared/ui/people-picker.js', () => ({
  PeoplePicker: ({
    children,
    onToggle,
    footer,
  }: {
    children: React.ReactNode;
    onToggle: (id: string, user?: { displayName: string }) => void;
    footer?: React.ReactNode;
  }) => (
    <div>
      {children}
      {footer}
      <button
        type="button"
        onClick={() => onToggle('u-ext', { displayName: 'Климович Александр Сергеевич' })}
      >
        pick-ext
      </button>
      <button type="button" onClick={() => onToggle('u-member', { displayName: 'Иванова Анна' })}>
        pick-member
      </button>
    </div>
  ),
}));

import { TaskAssigneeField, TaskPeopleField } from './task-people-field.js';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const SECRET_TASK = {
  id: 't-1',
  project: {
    id: 'p-sec',
    name: 'Подбор персонала',
    code: 'HR-1',
    color: 'amber',
    visibility: 'secret',
    accessible: true,
  },
  assignee: { id: 'u-old', displayName: 'Петров Пётр', avatarUrl: null },
  participants: [],
  observers: [],
  access: {
    canEdit: true,
    canEditCustomFields: true,
    canDelegate: true,
    delegateAsObserver: false,
    canManageParticipants: true,
  },
} as unknown as TaskDetail;

/** Unit-тесты подтверждения привлечения внешних в полях людей карточки задачи (#1794). */
describe('TaskPeopleField & TaskAssigneeField (#1794)', () => {
  it('TaskPeopleField запрашивает подтверждение при добавлении внешнего и шлёт мутацию после подтверждения', () => {
    render(<TaskPeopleField task={SECRET_TASK} role="coexecutor" />);

    fireEvent.click(screen.getByRole('button', { name: 'pick-ext' }));
    expect(addMock).not.toHaveBeenCalled();
    expect(screen.getByText(ui.tasks.externalInviteTitle)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.tasks.externalInviteConfirm }));
    expect(addMock).toHaveBeenCalledWith({
      userId: 'u-ext',
      role: 'coexecutor',
      userName: 'Климович Александр Сергеевич',
    });
  });

  it('TaskPeopleField добавляет участника закрытого проекта сразу без диалога', () => {
    render(<TaskPeopleField task={SECRET_TASK} role="observer" />);

    fireEvent.click(screen.getByRole('button', { name: 'pick-member' }));
    expect(addMock).toHaveBeenCalledWith({
      userId: 'u-member',
      role: 'observer',
      userName: 'Иванова Анна',
    });
  });

  it('TaskAssigneeField запрашивает подтверждение при назначении внешнего ответственного', () => {
    render(<TaskAssigneeField task={SECRET_TASK} />);

    fireEvent.click(screen.getByRole('button', { name: 'pick-ext' }));
    expect(setAssigneeMock).not.toHaveBeenCalled();
    expect(screen.getByText(ui.tasks.externalInviteTitle)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.tasks.externalInviteConfirm }));
    expect(setAssigneeMock).toHaveBeenCalledWith({
      assigneeId: 'u-ext',
      userName: 'Климович Александр Сергеевич',
    });
  });

  it('двойной клик по крестику удаления участника отправляет один DELETE и блокирует кнопку (#1968)', () => {
    const taskWithParticipant = {
      ...SECRET_TASK,
      participants: [{ id: 'u-member', displayName: 'Иванова Анна', avatarUrl: null }],
    } as unknown as TaskDetail;
    let onSettled: (() => void) | undefined;
    removeMock.mockImplementation((_vars: unknown, opts?: { onSettled?: () => void }) => {
      onSettled = opts?.onSettled;
    });

    render(<TaskPeopleField task={taskWithParticipant} role="coexecutor" />);
    const removeBtn = screen.getByRole('button', { name: `${ui.common.remove}: Иванова Анна` });
    fireEvent.click(removeBtn);
    fireEvent.click(removeBtn);

    expect(removeMock).toHaveBeenCalledTimes(1);
    expect(removeBtn).toHaveProperty('disabled', true);

    onSettled?.();
  });

  it('TaskAssigneeField работает при canEdit=false, canDelegate=true и показывает подсказку делегирования (#1961)', () => {
    const delegatedTask = {
      ...SECRET_TASK,
      project: null,
      access: {
        ...SECRET_TASK.access,
        canEdit: false,
        canDelegate: true,
        delegateAsObserver: true,
      },
    } as unknown as TaskDetail;
    render(<TaskAssigneeField task={delegatedTask} />);
    expect(screen.getByText(ui.tasks.delegateObserverHint)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'pick-member' }));
    expect(setAssigneeMock).toHaveBeenCalledWith({
      assigneeId: 'u-member',
      userName: 'Иванова Анна',
    });
  });
});
