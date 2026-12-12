// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LetterDetail, WorkflowAction, WorkflowTransition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useLetterActionRunner } from './letter-action-runner.js';
import { useLetterTransitionRunner } from './letter-transition-runner.js';

const pressMutate = vi.fn();
const execMutate = vi.fn();

vi.mock('../api/letters-mutations.js', () => ({
  usePressLetterAction: () => ({
    mutate: pressMutate,
    reset: vi.fn(),
    isPending: false,
    variables: undefined,
  }),
  useExecuteLetterTransition: () => ({
    mutate: execMutate,
    reset: vi.fn(),
    isPending: false,
    error: null,
    variables: undefined,
  }),
}));
vi.mock('../api/letters-queries.js', () => ({
  useLetterActions: () => ({ data: [] }),
}));
vi.mock('../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [] }),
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
      <div data-testid="letter-tw" data-can-override={String(Boolean(transition.canOverride))}>
        <span>{transition.name}</span>
        <button
          type="button"
          onClick={() => onSubmit({ comment: 'Ок' }, { override: true, reason: 'Причина' })}
        >
          tw-submit-override
        </button>
        <button type="button" onClick={onCancel}>
          tw-cancel
        </button>
      </div>
    ) : null,
}));

const LETTER = {
  id: 'l-1',
  direction: 'incoming',
  registeredAt: '2026-12-01T10:00:00.000Z',
  stage: { id: 'st-1', name: 'В работе', systemState: 'active', color: 'info', outcome: null },
  customFields: {},
  customFieldRefs: [],
  resolution: '',
  executor: null,
  addressee: null,
  project: null,
  observers: [],
  readers: [],
  responseDeadline: null,
} as unknown as LetterDetail;

function ActionHarness({ action }: { action: WorkflowAction }) {
  const runner = useLetterActionRunner(LETTER);
  return (
    <div>
      <button type="button" onClick={() => runner.run(action)}>
        run-letter-action
      </button>
      {runner.dialog}
    </div>
  );
}

function TransitionHarness({ transition }: { transition: WorkflowTransition }) {
  const runner = useLetterTransitionRunner(LETTER);
  return (
    <div>
      <button type="button" onClick={() => runner.run(transition)}>
        run-letter-tr
      </button>
      {runner.dialog}
    </div>
  );
}

describe('useLetterActionRunner и useLetterTransitionRunner (#1453)', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it('действие письма с fields_required без формы открывает TransitionWindow с canOverride, а внешний блокер — BlockedTransitionDialog', () => {
    const client = new QueryClient();
    const fieldsAction: WorkflowAction = {
      id: 'act-1',
      name: 'Уточнить резолюцию',
      display: 'button',
      intent: 'action',
      form: null,
      validators: [],
      blockedBy: [{ kind: 'fields_required', fields: ['resolution'] }],
      canOverride: true,
    };
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <ActionHarness action={fieldsAction} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByText('run-letter-action'));
    const tw = screen.getByTestId('letter-tw');
    expect(tw.getAttribute('data-can-override')).toBe('true');
    fireEvent.click(screen.getByText('tw-submit-override'));
    expect(pressMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        letterId: 'l-1',
        body: { comment: 'Ок', override: true, reason: 'Причина' },
      }),
      expect.any(Object),
    );
    fireEvent.click(screen.getByText('tw-cancel'));

    // Внешний блокер открывает диалог причин и позволяет админу обойти его.
    const extAction: WorkflowAction = {
      ...fieldsAction,
      id: 'act-2',
      name: 'Закрыть без ответа',
      blockedBy: [{ kind: 'formula', title: 'Нет исходящего ответа' }],
      canOverride: true,
    };
    rerender(
      <QueryClientProvider client={client}>
        <ActionHarness action={extAction} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('run-letter-action'));
    expect(screen.queryByTestId('letter-tw')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: extAction.name }));
    const reasonInput = screen.getByLabelText(ui.tasks.overrideDialog.reasonLabel);
    fireEvent.change(reasonInput, { target: { value: 'Решение директора' } });
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.overrideDialog.confirm }));
    expect(pressMutate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        letterId: 'l-1',
        body: { override: true, reason: 'Решение директора' },
      }),
      expect.any(Object),
    );
  });

  it('переход письма с fields_required без формы открывает TransitionWindow, а внешний блокер — диалог отказа', () => {
    const client = new QueryClient();
    const fieldsTr = {
      id: 'tr-1',
      name: 'Отправить',
      toStageId: 'st-2',
      toStageName: 'На подписи',
      toStageState: 'active',
      toStageColor: 'info',
      toStageOutcome: null,
      toStageOrder: 2,
      display: 'primary',
      intent: 'action',
      form: null,
      blockedBy: [{ kind: 'fields_required', fields: ['resolution'] }],
      validators: [],
      canOverride: false,
    } as WorkflowTransition;

    const { rerender } = render(
      <QueryClientProvider client={client}>
        <TransitionHarness transition={fieldsTr} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('run-letter-tr'));
    expect(screen.getByTestId('letter-tw')).toBeTruthy();
    fireEvent.click(screen.getByText('tw-cancel'));

    const extTr: WorkflowTransition = {
      ...fieldsTr,
      id: 'tr-2',
      name: 'Закрыть',
      blockedBy: [{ kind: 'formula', title: 'Нет ответа' }],
    };
    rerender(
      <QueryClientProvider client={client}>
        <TransitionHarness transition={extTr} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('run-letter-tr'));
    expect(screen.queryByTestId('letter-tw')).toBeNull();
    expect(screen.getByText('Нет ответа')).toBeTruthy();
  });
});
