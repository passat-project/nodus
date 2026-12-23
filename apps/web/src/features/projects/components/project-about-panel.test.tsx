// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectDetail, WorkflowAction, WorkflowTransition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  transitions: vi.fn(),
  actions: vi.fn(),
  executeMutate: vi.fn(),
  executeReset: vi.fn(),
  pressMutate: vi.fn(),
  pressReset: vi.fn(),
}));

vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => vi.fn(),
}));
vi.mock('../../../shared/custom-fields/custom-fields-block.js', () => ({
  CustomFieldsBlock: () => null,
}));
vi.mock('../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [] }),
}));
vi.mock('../api/project-member-mutations.js', () => ({
  useUpdateProjectCustomField: () => ({ mutate: vi.fn() }),
}));
vi.mock('../api/project-transitions-api.js', () => ({
  useProjectTransitions: mocks.transitions,
  useProjectActions: mocks.actions,
  useExecuteProjectTransition: () => ({
    mutate: mocks.executeMutate,
    reset: mocks.executeReset,
    isPending: false,
    error: null,
    variables: undefined,
  }),
  usePressProjectAction: () => ({
    mutate: mocks.pressMutate,
    reset: mocks.pressReset,
    isPending: false,
    error: null,
    variables: undefined,
  }),
}));
vi.mock('./project-route-dialog.js', () => ({
  ProjectRouteDialog: ({
    open,
    onClose,
    transitions,
    actions,
    onSelectTransition,
    onSelectAction,
  }: {
    open: boolean;
    onClose: () => void;
    transitions: readonly WorkflowTransition[];
    actions?: readonly WorkflowAction[];
    onSelectTransition: (
      tr: WorkflowTransition,
      opts?: { onDialogOpened?: () => void; onInstantSuccess?: () => void },
    ) => void;
    onSelectAction?: (act: WorkflowAction, opts?: { onDialogOpened?: () => void }) => void;
  }) =>
    open ? (
      <div data-testid="project-route-dialog">
        {transitions.map((tr) => (
          <button
            key={tr.id}
            type="button"
            onClick={() =>
              onSelectTransition(tr, { onDialogOpened: onClose, onInstantSuccess: onClose })
            }
          >
            {tr.name}
          </button>
        ))}
        {(actions ?? []).map((act) => (
          <button
            key={act.id}
            type="button"
            onClick={() => onSelectAction?.(act, { onDialogOpened: onClose })}
          >
            {act.name}
          </button>
        ))}
      </div>
    ) : null,
}));

import { ProjectAboutPanel } from './project-about-panel.js';

/** Фабрика `ProjectDetail` для тестов вкладки «О проекте» (#856). */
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
    status: 'active',
    workflowId: '51000000-0000-4000-8000-000000000001',
    stage: {
      id: 'st-1',
      name: 'В работе',
      order: 1,
      systemState: 'active',
      color: 'info',
      outcome: null,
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

const SAMPLE_TRANSITION: WorkflowTransition = {
  id: 'tr-1',
  name: 'Завершить',
  toStageId: 'st-2',
  toStageName: 'Завершён',
  toStageState: 'closed',
  toStageColor: 'success',
  toStageOutcome: 'success',
  toStageOrder: 2,
  display: 'primary',
  intent: 'action',
  form: null,
  blockedBy: [],
  validators: [],
  canOverride: false,
};

const SAMPLE_ACTION: WorkflowAction = {
  id: 'act-1',
  name: 'Записать отметку',
  display: 'button',
  intent: 'service',
  form: null,
  blockedBy: [],
  validators: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.transitions.mockReturnValue({ data: [SAMPLE_TRANSITION] });
  mocks.actions.mockReturnValue({ data: [SAMPLE_ACTION] });
});
afterEach(cleanup);

describe('ProjectAboutPanel — системное поле «Статус» и окно маршрута (#856)', () => {
  it('открывает окно маршрута кликом по системному полю «Статус» и запускает переход и действие', () => {
    render(<ProjectAboutPanel project={makeProject()} />);

    const statusBtn = screen.getByRole('button', { name: 'В работе' });
    expect(statusBtn.getAttribute('title')).toBe(ui.projects.route.stageButtonHint);
    fireEvent.click(statusBtn);

    expect(screen.getByTestId('project-route-dialog')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Записать отметку' }));
    expect(mocks.pressMutate).toHaveBeenCalledWith({ action: SAMPLE_ACTION, body: {} });

    fireEvent.click(screen.getByRole('button', { name: 'Завершить' }));
    expect(mocks.executeMutate).toHaveBeenCalledWith(
      { transition: SAMPLE_TRANSITION, body: {} },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  it('для архивного проекта отключает запросы переходов и действий', () => {
    render(
      <ProjectAboutPanel
        project={makeProject({ status: 'archived', archivedAt: '2026-11-10T10:00:00.000Z' })}
      />,
    );
    expect(mocks.transitions).toHaveBeenCalledWith(expect.any(String), false);
    expect(mocks.actions).toHaveBeenCalledWith(expect.any(String), false);
  });
});
