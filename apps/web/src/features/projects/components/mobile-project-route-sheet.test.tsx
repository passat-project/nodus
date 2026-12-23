// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectDetail, WorkflowAction, WorkflowTransition } from '@nodus/contracts';
import { Permission, ui } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  isMobile: true,
  workflowDetail: vi.fn(),
  navigate: vi.fn(),
  permissions: [] as string[],
}));

vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => mocks.isMobile,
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
vi.mock('../../../shared/ui/adaptive-sheet.js', () => ({
  AdaptiveSheet: ({
    open,
    title,
    headerActions,
    children,
  }: {
    open: boolean;
    title: React.ReactNode;
    headerActions?: React.ReactNode;
    children: React.ReactNode;
  }) =>
    open ? (
      <div role="dialog" aria-label={String(title)}>
        <div data-testid="sheet-header-actions">{headerActions}</div>
        {children}
      </div>
    ) : null,
}));

import { ProjectRouteDialog } from './project-route-dialog.js';

/** Фабрика проекта для тестов мобильной шторки маршрута. */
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
      name: 'Проектирование',
      order: 2,
      systemState: 'active',
      color: 'info',
      outcome: null,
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

const TRANSITIONS: WorkflowTransition[] = [
  {
    id: 'tr-primary',
    name: 'Передать на экспертизу',
    toStageId: 'st-3',
    toStageName: 'Экспертиза',
    toStageState: 'active',
    toStageColor: 'violet',
    toStageOutcome: null,
    toStageOrder: 3,
    display: 'primary',
    intent: 'action',
    form: null,
    blockedBy: [],
    validators: [],
    canOverride: false,
  },
  {
    id: 'tr-blocked',
    name: 'Завершить',
    toStageId: 'st-4',
    toStageName: 'Завершён',
    toStageState: 'closed',
    toStageColor: 'success',
    toStageOutcome: 'success',
    toStageOrder: 4,
    display: 'button',
    intent: 'action',
    form: null,
    blockedBy: [{ kind: 'formula', title: 'Все комплекты выданы' }],
    validators: [],
    canOverride: false,
  },
  {
    id: 'tr-rare',
    name: 'Отменить проект',
    toStageId: 'st-5',
    toStageName: 'Отменён',
    toStageState: 'closed',
    toStageColor: 'danger',
    toStageOutcome: 'cancelled',
    toStageOrder: 5,
    display: 'menu',
    intent: 'action',
    form: null,
    blockedBy: [],
    validators: [],
    canOverride: false,
  },
];

const ACTIONS: WorkflowAction[] = [
  {
    id: 'act-note',
    name: 'Запросить уточнение',
    display: 'button',
    intent: 'action',
    form: { enabled: true, sections: [{ kind: 'comment', label: 'Комментарий', required: true }] },
    blockedBy: [],
    validators: [],
  },
  {
    id: 'act-blocked',
    name: 'Сформировать акт',
    display: 'menu',
    intent: 'action',
    form: null,
    blockedBy: [{ kind: 'formula', title: 'Нет подписанного акта' }],
    validators: [],
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isMobile = true;
  mocks.permissions = [Permission.PROJECT_SETUP_MANAGE, Permission.WORKFLOW_MANAGE];
  mocks.workflowDetail.mockReturnValue({
    data: {
      document: {
        rules: [
          {
            id: 'r1',
            name: 'Уведомить ГИПа',
            enabled: true,
            trigger: { kind: 'schedule' },
            steps: [
              {
                kind: 'transition',
                target: { subject: { kind: 'self' } },
                to: { kind: 'button', transitionId: 'tr-primary' },
              },
            ],
          },
        ],
      },
    },
    isLoading: false,
  });
});

afterEach(cleanup);

describe('MobileProjectRouteSheet — мобильная шторка переходов проекта', () => {
  it('не показывает граф и кнопку «Настроить схему», но выводит все кнопки с целевыми статусами и действиями', () => {
    const onSelectTransition = vi.fn((_tr, opts) => opts?.onInstantSuccess?.());
    const onSelectAction = vi.fn((_act, opts) => opts?.onDialogOpened?.());
    const onClose = vi.fn();

    render(
      <ProjectRouteDialog
        open
        onClose={onClose}
        project={makeProject()}
        transitions={TRANSITIONS}
        actions={ACTIONS}
        runningId={null}
        actionRunningId={null}
        onSelectTransition={onSelectTransition}
        onSelectAction={onSelectAction}
      />,
    );

    // Графа и кнопки «Настроить схему» на мобильном нет.
    expect(screen.queryByRole('region', { name: ui.projects.route.mapHeading })).toBeNull();
    expect(screen.queryByRole('button', { name: ui.projects.route.openEditor })).toBeNull();

    // В шапке показан текущий статус проекта.
    expect(screen.getByTestId('sheet-header-actions').textContent).toContain('Проектирование');

    // Все переходы и их целевые статусы видны без скрытых меню.
    const primaryBtn = document.querySelector('[data-mobile-transition="tr-primary"]')!;
    expect(primaryBtn.textContent).toContain('Передать на экспертизу');
    expect(primaryBtn.textContent).toContain('Экспертиза');
    expect(primaryBtn.textContent).toContain('Уведомить ГИПа');

    const blockedBtn = document.querySelector('[data-mobile-transition="tr-blocked"]')!;
    expect(blockedBtn.getAttribute('data-blocked')).toBe('true');
    expect(blockedBtn.querySelector('[data-slot-lock]')).toBeTruthy();
    expect(blockedBtn.className).not.toContain('opacity-65');
    expect(blockedBtn.className).not.toContain('opacity-70');
    expect(blockedBtn.textContent).toContain('Завершён');
    expect(blockedBtn.textContent).toContain(ui.tasks.processBlockedMissing);

    const rareBtn = document.querySelector('[data-mobile-transition="tr-rare"]')!;
    expect(rareBtn.textContent).toContain('Отменён');

    // Действия проекта отображаются отдельным блоком.
    const actionBtn = document.querySelector('[data-mobile-action="act-note"]')!;
    expect(actionBtn.textContent).toContain('Запросить уточнение');
    expect(
      document.querySelector('[data-mobile-action="act-blocked"]')?.getAttribute('data-blocked'),
    ).toBe('true');

    // Мгновенный переход на мобильном закрывает шторку сразу без задержки импульса.
    fireEvent.click(primaryBtn);
    expect(onSelectTransition).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(actionBtn);
    expect(onSelectAction).toHaveBeenCalledTimes(1);
  });

  it('показывает подсказки для архивного проекта и при отсутствии переходов', () => {
    const { rerender } = render(
      <ProjectRouteDialog
        open
        onClose={vi.fn()}
        project={makeProject({ archivedAt: '2026-12-01T00:00:00Z' })}
        transitions={TRANSITIONS}
        runningId={null}
        onSelectTransition={vi.fn()}
      />,
    );
    expect(screen.getByText(ui.projects.route.archivedHint)).toBeTruthy();

    rerender(
      <ProjectRouteDialog
        open
        onClose={vi.fn()}
        project={makeProject()}
        transitions={[]}
        actions={[]}
        runningId={null}
        onSelectTransition={vi.fn()}
      />,
    );
    expect(screen.getByText(ui.projects.route.noTransitions)).toBeTruthy();
  });
});
