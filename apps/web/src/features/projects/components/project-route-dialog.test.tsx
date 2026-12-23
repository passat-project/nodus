// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectDetail, WorkflowTransition } from '@nodus/contracts';
import { Permission, ui } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  workflowDetail: vi.fn(),
  navigate: vi.fn(),
  permissions: [] as string[],
}));

vi.mock('../../../shared/workflow/workflow-api.js', () => ({
  useWorkflowDetail: mocks.workflowDetail,
}));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mocks.navigate,
}));
vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: (selector: (s: { user: { permissions: string[] } }) => unknown) =>
    selector({ user: { permissions: mocks.permissions } }),
}));

import { ProjectRouteDialog } from './project-route-dialog.js';

/** Фабрика `ProjectDetail` для тестов окна локальной схемы маршрута. */
function makeProject(overrides: Partial<ProjectDetail> = {}): ProjectDetail {
  return {
    id: '10000000-0000-4000-8000-000000000001',
    code: '2026-01',
    name: 'Рабочий проект',
    color: 'blue',
    manager: null,
    assistants: [],
    myMembership: { manager: true, assistant: false, participant: false, observer: false },
    visibility: 'open',
    status: 'active',
    workflowId: '51000000-0000-4000-8000-000000000001',
    stage: {
      id: 'st-2',
      name: 'Проверка',
      order: 2,
      systemState: 'active',
      color: 'warning',
      outcome: null,
    },
    archivedAt: null,
    type: { id: '11111111-1111-4111-8111-111111111111', name: 'Базовый тип' },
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
    completedAt: null,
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
      canArchive: false,
      canUnarchive: false,
    },
    structureSummary: { nodeCount: 0, hasTaskNodes: false },
    createdAt: '2026-11-01T09:00:00.000Z',
    ...overrides,
  };
}

const LIVE_TRANSITIONS: WorkflowTransition[] = [
  {
    id: 'tr-finish',
    name: 'Завершить',
    toStageId: 'st-3',
    toStageName: 'Завершён',
    toStageState: 'closed',
    toStageColor: 'success',
    toStageOutcome: 'success',
    toStageOrder: 3,
    display: 'primary',
    intent: 'action',
    form: null,
    blockedBy: [{ kind: 'formula', title: 'Все комплекты выданы' }],
    validators: [],
    canOverride: true,
  },
  {
    id: 'tr-back',
    name: 'Вернуть в подготовку',
    toStageId: 'st-1',
    toStageName: 'Подготовка',
    toStageState: 'active',
    toStageColor: 'info',
    toStageOutcome: null,
    toStageOrder: 1,
    display: 'button',
    intent: 'action',
    form: null,
    blockedBy: [],
    validators: [],
    canOverride: false,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.permissions = [];
  mocks.workflowDetail.mockReturnValue({ data: undefined, isLoading: false });
});
afterEach(cleanup);

describe('ProjectRouteDialog (#856)', () => {
  it('строит локальную схему вокруг текущего этапа, подсвечивает цель и импульс при наведении на кнопки', () => {
    const onSelect = vi.fn();
    render(
      <ProjectRouteDialog
        open
        onClose={vi.fn()}
        project={makeProject()}
        transitions={LIVE_TRANSITIONS}
        runningId={null}
        onSelectTransition={onSelect}
      />,
    );

    const graph = screen.getByRole('region', { name: ui.projects.route.mapHeading });
    const toolbar = screen.getByRole('toolbar', { name: ui.projects.processBarAria });

    // В области графа нет кликабельных кнопок — только текущий, возврат слева и следующий справа.
    expect(within(graph).queryAllByRole('button')).toHaveLength(0);
    expect(graph.querySelector('[data-route-stage="st-2"]')?.getAttribute('data-route-role')).toBe(
      'current',
    );
    expect(graph.querySelector('[data-route-stage="st-1"]')?.getAttribute('data-route-role')).toBe(
      'back',
    );
    expect(graph.querySelector('[data-route-stage="st-3"]')?.getAttribute('data-route-role')).toBe(
      'forward',
    );

    // Наведение на кнопку возврата подсвечивает левый узел и запускает импульс влево.
    const backBtn = within(toolbar).getByRole('button', { name: 'Вернуть в подготовку' });
    fireEvent.mouseEnter(backBtn);
    expect(graph.querySelector('[data-route-stage="st-1"]')?.getAttribute('data-target')).toBe(
      'true',
    );
    expect(graph.querySelector('[data-route-pulse="st-2->st-1"]')).toBeTruthy();

    // Наведение на заблокированную primary-кнопку показывает причину блокировки под схемой.
    const finishBtn = within(toolbar).getByRole('button', { name: 'Завершить' });
    fireEvent.mouseEnter(finishBtn);
    expect(screen.getByText(new RegExp(ui.tasks.processBlockedMissing))).toBeTruthy();

    // Клик по открытой кнопке вызывает обработчик перехода.
    fireEvent.click(backBtn);
    expect(onSelect).toHaveBeenCalledWith(LIVE_TRANSITIONS[1], expect.any(Object));
  });

  it('показывает компактную молнию действий внутри нижней полосы и запускает выбранное действие', async () => {
    const onSelectAction = vi.fn();
    const action = {
      id: 'act-1',
      name: 'Зафиксировать отметку',
      display: 'button' as const,
      intent: 'service' as const,
      form: null,
      blockedBy: [],
      validators: [],
    };
    render(
      <ProjectRouteDialog
        open
        onClose={vi.fn()}
        project={makeProject()}
        transitions={LIVE_TRANSITIONS}
        actions={[action]}
        runningId={null}
        onSelectTransition={vi.fn()}
        onSelectAction={onSelectAction}
      />,
    );

    const bolt = screen.getByRole('button', { name: ui.projects.route.actionsTrigger });
    fireEvent.pointerDown(bolt, { button: 0, pointerType: 'mouse' });
    fireEvent.click(bolt);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Зафиксировать отметку' }));
    expect(onSelectAction).toHaveBeenCalledWith(action, expect.any(Object));
  });

  it('показывает ссылку в конструктор схемы с правом настройки и заглушку в архиве', () => {
    mocks.permissions = [Permission.PROJECT_SETUP_MANAGE];
    const onClose = vi.fn();
    render(
      <ProjectRouteDialog
        open
        onClose={onClose}
        project={makeProject({ status: 'archived', archivedAt: '2026-11-10T10:00:00.000Z' })}
        transitions={[]}
        runningId={null}
        onSelectTransition={vi.fn()}
      />,
    );

    expect(screen.getByText(ui.projects.route.archivedHint)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.projects.route.openEditor }));
    expect(onClose).toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/automation',
      search: { tab: 'processes', ptype: '11111111-1111-4111-8111-111111111111' },
    });
  });

  it('откладывает закрытие мгновенного перехода до конца импульса и защищает от двойного клика', () => {
    vi.useFakeTimers();
    try {
      const onClose = vi.fn();
      let capturedOpts:
        | {
            onDialogOpened?: () => void;
            onInstantSuccess?: () => void;
            onInstantError?: () => void;
          }
        | undefined;
      const onSelect = vi.fn((_t, opts) => {
        capturedOpts = opts;
      });
      render(
        <ProjectRouteDialog
          open
          onClose={onClose}
          project={makeProject()}
          transitions={LIVE_TRANSITIONS}
          runningId={null}
          onSelectTransition={onSelect}
        />,
      );

      const backBtn = screen.getByRole('button', { name: 'Вернуть в подготовку' });
      fireEvent.click(backBtn);
      // Повторный клик во время импульса/запроса игнорируется.
      fireEvent.click(backBtn);
      expect(onSelect).toHaveBeenCalledTimes(1);

      act(() => {
        capturedOpts?.onInstantSuccess?.();
      });
      expect(onClose).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(400);
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('сбрасывает состояние при ошибке и не вызывает onClose после раннего unmount', () => {
    vi.useFakeTimers();
    try {
      const onClose = vi.fn();
      const callbacks: Array<{ onInstantSuccess?: () => void; onInstantError?: () => void }> = [];
      const onSelect = vi.fn((_t, opts) => callbacks.push(opts ?? {}));
      const { unmount } = render(
        <ProjectRouteDialog
          open
          onClose={onClose}
          project={makeProject()}
          transitions={LIVE_TRANSITIONS}
          runningId={null}
          onSelectTransition={onSelect}
        />,
      );

      // Заблокированный переход передаёт onDialogOpened без запуска таймера.
      fireEvent.click(screen.getByRole('button', { name: 'Завершить' }));
      expect(onSelect).toHaveBeenLastCalledWith(
        LIVE_TRANSITIONS[0],
        expect.objectContaining({ onDialogOpened: onClose }),
      );

      // Ошибка мгновенного перехода разблокирует повторный клик.
      const backBtn = screen.getByRole('button', { name: 'Вернуть в подготовку' });
      fireEvent.click(backBtn);
      act(() => {
        callbacks.at(-1)?.onInstantError?.();
      });
      fireEvent.click(backBtn);
      expect(onSelect).toHaveBeenCalledTimes(3);

      // При закрытии окна до ответа сервера onInstantSuccess не запускает onClose.
      unmount();
      act(() => {
        callbacks.at(-1)?.onInstantSuccess?.();
        vi.advanceTimersByTime(500);
      });
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
