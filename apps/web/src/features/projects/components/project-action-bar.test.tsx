// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  archiveMutate: vi.fn(),
  unarchiveMutate: vi.fn(),
  joinMutate: vi.fn(),
  leaveMutate: vi.fn(),
}));

vi.mock('../api/project-mutations.js', () => ({
  useArchiveProject: () => ({ mutate: mocks.archiveMutate, isPending: false }),
  useUnarchiveProject: () => ({ mutate: mocks.unarchiveMutate, isPending: false }),
}));
vi.mock('../api/project-member-mutations.js', () => ({
  useJoinProject: () => ({ mutate: mocks.joinMutate, isPending: false }),
  useLeaveProject: () => ({ mutate: mocks.leaveMutate, isPending: false }),
}));
vi.mock('../api/project-transitions-api.js', () => ({
  useProjectTransitions: () => ({ data: [] }),
}));
vi.mock('./project-edit-dialog.js', () => ({ ProjectEditDialog: () => null }));
vi.mock('./project-transfer-dialog.js', () => ({ ProjectTransferDialog: () => null }));
vi.mock('../../../shared/workflow/route-view-dialog.js', () => ({
  RouteViewDialog: ({ open }: { open: boolean }) =>
    open ? <div data-testid="route-view-dialog" /> : null,
}));

import { ProjectHeaderActions } from './project-action-bar.js';

/** Фабрика `ProjectDetail` для тестов шапки карточки проекта (#856). */
function makeProject(overrides: Partial<ProjectDetail> = {}): ProjectDetail {
  return {
    id: '10000000-0000-4000-8000-000000000001',
    code: '2026-01',
    name: 'Договор А',
    color: 'blue',
    manager: null,
    assistants: [],
    myMembership: { manager: true, assistant: false, participant: false, observer: false },
    visibility: 'open',
    status: 'completed',
    workflowId: '51000000-0000-4000-8000-000000000001',
    stage: {
      id: '51000000-0000-4000-8100-000000000005',
      name: 'Завершён',
      order: 4,
      systemState: 'closed',
      color: 'success',
      outcome: 'success',
    },
    archivedAt: null,
    type: { id: '11111111-1111-4111-8111-111111111111', name: 'Договор' },
    portfolio: null,
    client: null,
    membersCount: 1,
    membersPreview: [],
    endDate: null,
    activityAt: '2026-11-01T10:00:00.000Z',
    description: '',
    creator: { id: 'u1', displayName: 'Руководитель', avatarUrl: null },
    observers: [],
    startDate: null,
    completedAt: '2026-11-05T10:00:00.000Z',
    customFields: {},
    customFieldRefs: [],
    access: {
      canManage: true,
      canManageMembers: true,
      canJoin: false,
      canLeave: false,
      canPostToChannel: true,
      canTransfer: true,
      canArchive: true,
      canUnarchive: false,
    },
    structureSummary: { nodeCount: 0, hasTaskNodes: false },
    createdAt: '2026-11-01T09:00:00.000Z',
    ...overrides,
  };
}

/** Открыть меню «⋯» в шапке (Radix реагирует на pointerDown + click). */
function openActionsMenu() {
  const trigger = screen.getByRole('button', { name: ui.projects.actionsTitle });
  fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' });
  fireEvent.click(trigger);
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('ProjectHeaderActions (#856)', () => {
  it('показывает кликабельный чип статуса и открывает «В архив» для завершённого проекта', async () => {
    const project = makeProject();
    render(<ProjectHeaderActions project={project} />);

    // Чип статуса открывает просмотр схемы маршрута.
    const stageBtn = screen.getByRole('button', { name: 'Завершён' });
    fireEvent.click(stageBtn);
    expect(await screen.findByTestId('route-view-dialog')).toBeTruthy();

    // В меню «⋯» нет «Завершить»/«Вернуть в работу», но есть «В архив».
    openActionsMenu();
    expect(screen.queryByRole('menuitem', { name: ui.projects.statusComplete })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: ui.projects.statusReactivate })).toBeNull();
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.projects.statusArchive }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: ui.projects.statusArchive }));
    expect(mocks.archiveMutate).toHaveBeenCalledWith({ id: project.id });
  });

  it('для архивного проекта показывает бейдж «В архиве» и пункт «Вернуть из архива»', async () => {
    const project = makeProject({
      status: 'archived',
      archivedAt: '2026-11-10T10:00:00.000Z',
      access: {
        canManage: false,
        canManageMembers: false,
        canJoin: false,
        canLeave: false,
        canPostToChannel: true,
        canTransfer: false,
        canArchive: false,
        canUnarchive: true,
      },
    });
    render(<ProjectHeaderActions project={project} />);

    expect(screen.getByText(ui.projects.status.archived)).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.projects.editProject })).toBeNull();

    openActionsMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.projects.statusUnarchive }));
    expect(mocks.unarchiveMutate).toHaveBeenCalledWith({ id: project.id });
  });
});
