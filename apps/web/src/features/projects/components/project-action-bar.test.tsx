// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

const mocks = vi.hoisted(() => ({
  archiveMutate: vi.fn(),
  unarchiveMutate: vi.fn(),
  joinMutate: vi.fn(),
  leaveMutate: vi.fn(),
  pinMutate: vi.fn(),
  copy: vi.fn(async () => undefined),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock('../api/project-mutations.js', () => ({
  useArchiveProject: () => ({ mutate: mocks.archiveMutate, isPending: false }),
  useUnarchiveProject: () => ({ mutate: mocks.unarchiveMutate, isPending: false }),
}));
vi.mock('../api/project-pin-mutations.js', () => ({
  useTogglePinProject: () => ({ mutate: mocks.pinMutate, isPending: false }),
}));
vi.mock('../api/project-member-mutations.js', () => ({
  useJoinProject: () => ({ mutate: mocks.joinMutate, isPending: false }),
  useLeaveProject: () => ({ mutate: mocks.leaveMutate, isPending: false }),
}));
vi.mock('./project-edit-dialog.js', () => ({ ProjectEditDialog: () => null }));
vi.mock('./project-transfer-dialog.js', () => ({
  ProjectTransferDialog: () => <div data-testid="transfer-dialog" />,
}));

import { ProjectHeaderActions } from './project-action-bar.js';

/** Фабрика `ProjectDetail` для тестов минималистичной шапки карточки проекта (#856). */
function makeProject(overrides: Partial<ProjectDetail> = {}): ProjectDetail {
  return {
    id: '10000000-0000-4000-8000-000000000001',
    code: '2026-01',
    name: 'Проект А',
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
    type: { id: '11111111-1111-4111-8111-111111111111', name: 'Рабочий тип' },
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
      canMakeSecret: true,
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

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: mocks.copy },
  });
});
afterEach(cleanup);

describe('ProjectHeaderActions (#856)', () => {
  it('не дублирует статус и молнию в шапке и открывает «В архив» для завершённого проекта', async () => {
    const project = makeProject();
    render(<ProjectHeaderActions project={project} />);

    // В шапке нет ни дубля чипа статуса, ни молнии действий.
    expect(screen.queryByRole('button', { name: 'Завершён' })).toBeNull();
    expect(screen.queryByRole('button', { name: ui.projects.route.actionsTrigger })).toBeNull();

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
        canMakeSecret: false,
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

  it('меню «⋯» всегда доступно и копирует ссылку на проект без прав управления и в архиве (#2001)', async () => {
    const project = makeProject({
      archivedAt: '2026-11-10T10:00:00.000Z',
      access: {
        canManage: false,
        canManageMembers: false,
        canJoin: false,
        canLeave: false,
        canPostToChannel: false,
        canMakeSecret: false,
        canTransfer: false,
        canArchive: false,
        canUnarchive: false,
      },
    });
    render(<ProjectHeaderActions project={project} />);

    openActionsMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.common.copyLink }));
    await waitFor(() =>
      expect(mocks.copy).toHaveBeenCalledWith(
        `${window.location.origin}/projects?cards=project:${project.id}`,
      ),
    );
    expect(toast.success).toHaveBeenCalledWith(ui.common.linkCopied);
  });

  it('меню «⋯» открывает передачу руководства, вступление и выход из проекта (#2001)', async () => {
    const transferable = makeProject();
    render(<ProjectHeaderActions project={transferable} />);

    openActionsMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.projects.transfer }));
    expect(screen.getByTestId('transfer-dialog')).toBeTruthy();

    cleanup();
    const joinable = makeProject({
      access: { ...transferable.access, canJoin: true, canTransfer: false },
    });
    render(<ProjectHeaderActions project={joinable} />);
    openActionsMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.projects.join }));
    expect(mocks.joinMutate).toHaveBeenCalledTimes(1);

    cleanup();
    const leavable = makeProject({
      access: { ...transferable.access, canLeave: true, canTransfer: false },
    });
    render(<ProjectHeaderActions project={leavable} />);
    openActionsMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.projects.leave }));
    expect(mocks.leaveMutate).toHaveBeenCalledTimes(1);
  });

  it('кнопка скрепки в шапке переключает закрепление проекта', () => {
    const project = makeProject({ isPinned: false });
    render(<ProjectHeaderActions project={project} />);

    const pinButton = screen.getByRole('button', { name: ui.projects.pinProject });
    expect(pinButton.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(pinButton);
    expect(mocks.pinMutate).toHaveBeenCalledWith({ id: project.id, pinned: true });
  });
});
