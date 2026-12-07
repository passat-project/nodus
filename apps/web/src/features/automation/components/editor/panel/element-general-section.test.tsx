// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type {
  WorkflowDraftAction,
  WorkflowDraftDocument,
  WorkflowDraftTransition,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

const store = vi.hoisted(() => ({
  patchAction: vi.fn(),
  setActionPrimary: vi.fn(),
  patchTransition: vi.fn(),
  setTransitionPrimary: vi.fn(),
}));

vi.mock('../../../model/route-doc-store.js', () => ({
  useRouteDocStore: { getState: () => store },
}));

import { ElementGeneralSection } from './element-general-section.js';

const doc = {
  stages: [
    { id: 's1', name: 'В работе' },
    { id: 's2', name: 'Готово' },
  ],
  transitions: [],
  actions: [],
} as unknown as WorkflowDraftDocument;

const makeAction = (overrides: Partial<WorkflowDraftAction> = {}): WorkflowDraftAction => ({
  id: 'a1',
  code: null,
  name: 'Отметить проверку',
  stageId: 's1',
  display: 'button',
  intent: 'service',
  sortOrder: 0,
  rules: { conditions: [], validators: [], steps: [] },
  form: { enabled: true, sections: [] },
  ...overrides,
});

const makeTransition = (
  overrides: Partial<WorkflowDraftTransition> = {},
): WorkflowDraftTransition =>
  ({
    id: 't1',
    code: null,
    name: 'Завершить',
    fromStageId: 's1',
    toStageId: 's2',
    display: 'button',
    intent: 'action',
    sortOrder: 0,
    rules: { conditions: [], validators: [], steps: [] },
    form: { enabled: false, sections: [] },
    ...overrides,
  }) as unknown as WorkflowDraftTransition;

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('ElementGeneralSection (#856)', () => {
  it('для действия задачи даёт менять имя, показ и рабочую кнопку; предупреждает о пустом окне', () => {
    render(
      <TooltipProvider>
        <ElementGeneralSection
          target={{ kind: 'action', action: makeAction() }}
          document={doc}
          readOnly={false}
          category="task"
        />
      </TooltipProvider>,
    );

    const p = ui.automation.panel;
    expect(screen.getByRole('alert').textContent).toBe(ui.automation.problems.action_window_empty);
    expect(screen.getAllByRole('radio')).toHaveLength(2);

    fireEvent.change(screen.getByDisplayValue('Отметить проверку'), {
      target: { value: 'Новое имя' },
    });
    expect(store.patchAction).toHaveBeenCalledWith('a1', { name: 'Новое имя' });

    fireEvent.click(screen.getByRole('radio', { name: p.displaySegments.primary }));
    expect(store.setActionPrimary).toHaveBeenCalledWith('a1');

    fireEvent.click(screen.getByRole('switch', { name: p.intent }));
    expect(store.patchAction).toHaveBeenCalledWith('a1', { intent: 'action' });
  });

  it('для проекта скрывает «Рабочую кнопку» и показывает предупреждение без окна/шагов', () => {
    render(
      <TooltipProvider>
        <ElementGeneralSection
          target={{
            kind: 'action',
            action: makeAction({ stageId: null, form: { enabled: false, sections: [] } }),
          }}
          document={doc}
          readOnly={false}
          category="project"
        />
      </TooltipProvider>,
    );

    const p = ui.automation.panel;
    expect(screen.queryByRole('switch', { name: p.intent })).toBeNull();
    expect(screen.getByText(p.actionNeedsFormOrSteps)).toBeTruthy();
  });

  it('для перехода задачи меняет имя, показ и рабочую кнопку', () => {
    render(
      <TooltipProvider>
        <ElementGeneralSection
          target={{ kind: 'transition', transition: makeTransition() }}
          document={doc}
          readOnly={false}
          category="task"
        />
      </TooltipProvider>,
    );

    const p = ui.automation.panel;
    fireEvent.change(screen.getByDisplayValue('Завершить'), { target: { value: 'Закрыть' } });
    expect(store.patchTransition).toHaveBeenCalledWith('t1', { name: 'Закрыть' });

    fireEvent.click(screen.getByRole('radio', { name: p.displaySegments.primary }));
    expect(store.setTransitionPrimary).toHaveBeenCalledWith('t1');

    fireEvent.click(screen.getByRole('switch', { name: p.intent }));
    expect(store.patchTransition).toHaveBeenCalledWith('t1', { intent: 'service' });
  });
});
