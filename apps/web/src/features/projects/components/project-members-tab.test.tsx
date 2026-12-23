// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const { openCardMock, removeMock } = vi.hoisted(() => ({
  openCardMock: vi.fn(),
  removeMock: vi.fn(),
}));

vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => openCardMock,
}));

vi.mock('../api/project-member-mutations.js', () => ({
  useRemoveProjectMember: () => ({ mutate: removeMock }),
  useAddProjectMember: () => ({ mutate: vi.fn() }),
}));

vi.mock('../api/projects-api.js', () => ({
  useProjectMembers: () => ({
    data: {
      pages: [
        {
          items: [
            {
              user: { id: 'u-mgr', displayName: 'Руководитель Иван', avatarUrl: null },
              source: 'manager',
              observerKind: null,
              joinedAt: '2026-12-01T00:00:00.000Z',
              activeTaskCount: 0,
            },
            {
              user: { id: 'u-mem', displayName: 'Анна Ночная', avatarUrl: null },
              source: 'member',
              observerKind: null,
              joinedAt: '2026-12-01T00:00:00.000Z',
              activeTaskCount: 2,
            },
          ],
          nextCursor: null,
        },
      ],
    },
    isLoading: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
  useProjectExternalTaskMembers: () => ({
    data: {
      items: [
        {
          user: { id: 'u-ext', displayName: 'Климович Александр', avatarUrl: null },
          tasks: [{ id: 't-1', number: 12, title: 'Согласовать кандидата' }],
        },
      ],
    },
  }),
}));

vi.mock('./project-add-member-button.js', () => ({
  AddProjectMemberButton: () => null,
}));

import { ProjectMembersTab } from './project-members-tab.js';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const SECRET_PROJECT = {
  id: 'p-sec',
  visibility: 'secret',
  access: { canManageMembers: true },
} as unknown as ProjectDetail;

/** Unit-тесты вкладки «Участники» закрытого проекта: секция «Только в задачах» и подтверждение снятия (#1794). */
describe('ProjectMembersTab (#1794)', () => {
  it('показывает секцию «Только в задачах» и подтверждение удаления участника с числом активных задач', () => {
    render(<ProjectMembersTab project={SECRET_PROJECT} />);

    expect(screen.getByText(ui.projects.externalTasksSection)).toBeTruthy();
    expect(screen.getByText('Климович Александр')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Убрать из состава: Анна Ночная/ }));
    expect(screen.getByText(ui.projects.removeMemberConfirmTitle)).toBeTruthy();
    expect(screen.getByText(/активным задачам \(2\)/)).toBeTruthy();
    expect(removeMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: ui.projects.removeMemberConfirmSubmit }));
    expect(removeMock).toHaveBeenCalledWith({ userId: 'u-mem', kind: 'member' });

    // Закрытие по «Отмена» не отправляет повторный запрос.
    fireEvent.click(screen.getByRole('button', { name: /Убрать из состава: Анна Ночная/ }));
    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));
    expect(removeMock).toHaveBeenCalledTimes(1);
  });

  it('в открытом проекте снимает участника сразу без диалога подтверждения', () => {
    render(
      <ProjectMembersTab
        project={{ ...SECRET_PROJECT, visibility: 'open' } as unknown as ProjectDetail}
      />,
    );

    expect(screen.queryByText(ui.projects.externalTasksSection)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Убрать из состава: Анна Ночная/ }));
    expect(removeMock).toHaveBeenCalledWith({ userId: 'u-mem', kind: 'member' });
  });
});
