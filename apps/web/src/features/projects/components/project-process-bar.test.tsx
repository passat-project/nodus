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

vi.mock('../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [] }),
}));

import { ProjectProcessBar } from './project-process-bar.js';

/** Минимальный `ProjectDetail` для тестов нижней полосы кнопок маршрута (#856). */
function makeProject(overrides: Partial<ProjectDetail> = {}): ProjectDetail {
  return {
    id: '10000000-0000-4000-8000-000000000001',
    code: '2026-01',
    name: 'Договор на проектирование',
    color: 'blue',
    manager: null,
    assistants: [],
    myMembership: { manager: true, assistant: false, participant: false, observer: false },
    visibility: 'open',
    status: 'active',
    workflowId: '51000000-0000-4000-8000-000000000001',
    stage: {
      id: '51000000-0000-4000-8100-000000000001',
      name: 'Подготовка',
      order: 0,
      systemState: 'active',
      color: 'neutral',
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
      canTransfer: true,
      canArchive: false,
      canUnarchive: false,
    },
    structureSummary: { nodeCount: 0, hasTaskNodes: false },
    createdAt: '2026-11-01T09:00:00.000Z',
    ...overrides,
  };
}

const PRIMARY_TRANSITION: WorkflowTransition = {
  id: '51000000-0000-4000-8200-000000000001',
  name: 'Начать проектирование',
  toStageId: '51000000-0000-4000-8100-000000000002',
  toStageName: 'Проектирование',
  toStageState: 'active',
  toStageColor: 'info',
  toStageOutcome: null,
  toStageOrder: 1,
  display: 'primary',
  intent: 'action',
  form: null,
  blockedBy: [],
  validators: [],
  canOverride: false,
};

const BLOCKED_TRANSITION: WorkflowTransition = {
  ...PRIMARY_TRANSITION,
  id: '51000000-0000-4000-8200-000000000002',
  name: 'Сдать заказчику',
  display: 'button',
  blockedBy: [{ kind: 'fields_required', fields: ['endDate'] }],
  canOverride: true,
};

const ACTION_BTN: WorkflowAction = {
  id: '51000000-0000-4000-8300-000000000001',
  name: 'Записать отметку',
  display: 'button',
  intent: 'service',
  form: null,
  blockedBy: [],
  validators: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.transitions.mockReturnValue({ data: [] });
  mocks.actions.mockReturnValue({ data: [] });
});

afterEach(cleanup);

describe('ProjectProcessBar (#856)', () => {
  it('при нуле кнопок полоса не рендерится (0 px)', () => {
    render(<ProjectProcessBar project={makeProject()} />);
    expect(screen.queryByRole('toolbar', { name: ui.projects.processBarAria })).toBeNull();
  });

  it('в архивном проекте запросы кнопок выключены и полосы нет', () => {
    render(
      <ProjectProcessBar
        project={makeProject({ status: 'archived', archivedAt: '2026-11-10T10:00:00.000Z' })}
      />,
    );
    expect(mocks.transitions).toHaveBeenCalledWith(expect.any(String), false);
    expect(mocks.actions).toHaveBeenCalledWith(expect.any(String), false);
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('рендерит 3 слота слева (главная, второстепенная, действие) и выполняет переходы/обход', () => {
    mocks.transitions.mockReturnValue({ data: [PRIMARY_TRANSITION, BLOCKED_TRANSITION] });
    mocks.actions.mockReturnValue({ data: [ACTION_BTN] });

    render(<ProjectProcessBar project={makeProject()} />);
    const toolbar = screen.getByRole('toolbar', { name: ui.projects.processBarAria });
    expect(toolbar).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Начать проектирование' }));
    expect(mocks.executeMutate).toHaveBeenCalledWith({
      transition: PRIMARY_TRANSITION,
      body: {},
    });

    fireEvent.click(screen.getByRole('button', { name: 'Записать отметку' }));
    expect(mocks.pressMutate).toHaveBeenCalledWith({
      action: ACTION_BTN,
      body: {},
    });

    // Клик по заблокированной кнопке открывает диалог причин с полем обхода.
    fireEvent.click(screen.getByRole('button', { name: /Сдать заказчику/ }));
    const reasonInput = screen.getByRole('textbox', { name: ui.tasks.overrideReason });
    fireEvent.change(reasonInput, { target: { value: 'Согласовано директором' } });
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.overrideGate }));
    expect(mocks.executeMutate).toHaveBeenCalledWith(
      {
        transition: BLOCKED_TRANSITION,
        body: { override: true, reason: 'Согласовано директором' },
      },
      expect.anything(),
    );
  });
});
