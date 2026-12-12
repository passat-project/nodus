// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectDetail, WorkflowAction, WorkflowTransition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useProjectActionRunner, useProjectTransitionRunner } from './project-transition-runner.js';

const execMutate = vi.fn();
const pressMutate = vi.fn();

vi.mock('../api/project-transitions-api.js', () => ({
  useExecuteProjectTransition: () => ({
    mutate: execMutate,
    reset: vi.fn(),
    isPending: false,
    error: null,
    variables: undefined,
  }),
  usePressProjectAction: () => ({
    mutate: pressMutate,
    reset: vi.fn(),
    isPending: false,
    error: null,
    variables: undefined,
  }),
}));
vi.mock('../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [] }),
}));
vi.mock('./project-transition-composition.js', () => ({
  projectSectionRenderer: () => () => undefined,
}));
vi.mock('../../../shared/workflow/transition-window/transition-window.js', () => ({
  TransitionWindow: ({
    open,
    transition,
    onSubmit,
    onCancel,
  }: {
    open: boolean;
    transition: { name: string; canOverride?: boolean };
    onSubmit: (
      body: Record<string, unknown>,
      override?: { override: true; reason: string },
    ) => void;
    onCancel: () => void;
  }) =>
    open ? (
      <div data-testid="proj-tw" data-can-override={String(Boolean(transition.canOverride))}>
        <span>{transition.name}</span>
        <button
          type="button"
          onClick={() => onSubmit({ comment: 'Ок' }, { override: true, reason: 'Причина' })}
        >
          proj-tw-submit
        </button>
        <button type="button" onClick={onCancel}>
          proj-tw-cancel
        </button>
      </div>
    ) : null,
}));

const PROJECT = {
  id: 'p-1',
  name: 'Проект 1',
  description: '',
  endDate: null,
  archivedAt: null,
  stage: {
    id: 'st-1',
    name: 'Проектирование',
    systemState: 'active',
    color: 'info',
    outcome: null,
    order: 1,
  },
  customFields: {},
  customFieldRefs: [],
} as unknown as ProjectDetail;

function TransitionHarness({ transition }: { transition: WorkflowTransition }) {
  const runner = useProjectTransitionRunner(PROJECT);
  return (
    <div>
      <button type="button" onClick={() => runner.run(transition)}>
        run-proj-tr
      </button>
      {runner.dialog}
    </div>
  );
}

function ActionHarness({ action }: { action: WorkflowAction }) {
  const runner = useProjectActionRunner(PROJECT);
  return (
    <div>
      <button type="button" onClick={() => runner.run(action)}>
        run-proj-act
      </button>
      {runner.dialog}
    </div>
  );
}

describe('useProjectTransitionRunner и useProjectActionRunner (#1453)', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it('переход проекта с fields_required без формы открывает TransitionWindow, а внешний блокер — BlockedWorkflowTransitionDialog', () => {
    const client = new QueryClient();
    const fieldsTr: WorkflowTransition = {
      id: 'tr-1',
      name: 'Перевести',
      toStageId: 'st-2',
      toStageName: 'Экспертиза',
      toStageState: 'active',
      toStageColor: 'info',
      toStageOutcome: null,
      toStageOrder: 2,
      display: 'primary',
      intent: 'action',
      form: null,
      blockedBy: [{ kind: 'fields_required', fields: ['endDate'] }],
      validators: [],
      canOverride: false,
    };

    const { rerender } = render(
      <QueryClientProvider client={client}>
        <TransitionHarness transition={fieldsTr} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('run-proj-tr'));
    expect(screen.getByTestId('proj-tw')).toBeTruthy();
    fireEvent.click(screen.getByText('proj-tw-cancel'));

    const extTr: WorkflowTransition = {
      ...fieldsTr,
      id: 'tr-2',
      name: 'Завершить',
      blockedBy: [{ kind: 'formula', title: 'Не все комплекты выданы' }],
    };
    rerender(
      <QueryClientProvider client={client}>
        <TransitionHarness transition={extTr} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('run-proj-tr'));
    expect(screen.queryByTestId('proj-tw')).toBeNull();
    expect(screen.getByText('Не все комплекты выданы')).toBeTruthy();
  });

  it('действие проекта с fields_required открывает TransitionWindow с override, а внешний блокер — BlockedTransitionDialog с обходом', () => {
    const client = new QueryClient();
    const fieldsAct: WorkflowAction = {
      id: 'act-1',
      name: 'Обновить шифр',
      display: 'button',
      intent: 'action',
      form: null,
      blockedBy: [{ kind: 'fields_required', fields: ['endDate'] }],
      validators: [],
      canOverride: true,
    };

    const { rerender } = render(
      <QueryClientProvider client={client}>
        <ActionHarness action={fieldsAct} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('run-proj-act'));
    expect(screen.getByTestId('proj-tw').getAttribute('data-can-override')).toBe('true');
    fireEvent.click(screen.getByText('proj-tw-submit'));
    expect(pressMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        action: fieldsAct,
        body: { comment: 'Ок', override: true, reason: 'Причина' },
      }),
      expect.any(Object),
    );
    fireEvent.click(screen.getByText('proj-tw-cancel'));

    const extAct: WorkflowAction = {
      ...fieldsAct,
      id: 'act-2',
      name: 'Выпустить акт',
      blockedBy: [{ kind: 'formula', title: 'Нет согласования ГИП' }],
      canOverride: true,
    };
    rerender(
      <QueryClientProvider client={client}>
        <ActionHarness action={extAct} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('run-proj-act'));
    fireEvent.click(screen.getByRole('button', { name: extAct.name }));
    fireEvent.change(screen.getByLabelText(ui.tasks.overrideDialog.reasonLabel), {
      target: { value: 'Утверждено устно' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.overrideDialog.confirm }));
    expect(pressMutate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: extAct,
        body: { override: true, reason: 'Утверждено устно' },
      }),
      expect.any(Object),
    );
  });
});
