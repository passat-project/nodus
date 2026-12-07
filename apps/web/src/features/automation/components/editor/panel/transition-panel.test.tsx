// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { WorkflowDraftDocument, WorkflowDraftTransition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const { patchTransition, setTransitionPrimary } = vi.hoisted(() => ({
  patchTransition: vi.fn(),
  setTransitionPrimary: vi.fn(),
}));

vi.mock('../../../model/route-doc-store.js', () => ({
  useRouteDocStore: {
    getState: () => ({ patchTransition, setTransitionPrimary }),
  },
}));

import { TransitionPanel, sectionSummaries } from './transition-panel.js';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const document = {
  stages: [
    { id: 's1', name: 'В работе' },
    { id: 's2', name: 'Готово' },
  ],
  transitions: [],
} as unknown as WorkflowDraftDocument;

const transition = {
  id: 't1',
  code: null,
  name: 'Завершить',
  fromStageId: 's1',
  toStageId: 's2',
  display: 'primary',
  intent: 'action',
  sortOrder: 0,
  rules: {
    conditions: [],
    validators: [],
    steps: [{ kind: 'route_if', when: 'approver_is_actor', toStageId: 's2' }],
  },
  form: { enabled: false, sections: [] },
} as unknown as WorkflowDraftTransition;

describe('TransitionPanel: смысл кнопки и сводка шагов (#430, #634)', () => {
  it('сводка «Шаги» считает шаги кнопки, включая «до смены статуса»', () => {
    const summaries = sectionSummaries(transition, document);
    expect(summaries.steps).toBe(`1 ${ui.automation.steps.summary[0]}`);

    const noSteps = {
      ...transition,
      rules: { ...transition.rules, steps: [] },
    } as unknown as WorkflowDraftTransition;
    expect(sectionSummaries(noSteps, document).steps).toBe(ui.automation.steps.summaryEmpty);
  });

  it('в правой панели только два режима показа, строка «Дополнительно» — только у задач', () => {
    const onOpenSection = vi.fn();
    const { rerender } = render(
      <TransitionPanel
        transition={transition}
        document={document}
        readOnly={false}
        autoFocusName={false}
        onOpenSection={onOpenSection}
      />,
    );

    // Только 2 режима: «Главная» и «Обычная», без длинных подсказок и без блока «Смысл кнопки».
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    fireEvent.click(
      screen.getByRole('radio', { name: ui.automation.panel.displaySegments.button }),
    );
    expect(patchTransition).toHaveBeenCalledWith('t1', { display: 'button' });

    // Строка «Дополнительно» у задачи открывает центральное окно на разделе «Основное».
    fireEvent.click(screen.getByText(ui.automation.panel.advancedSection));
    expect(onOpenSection).toHaveBeenCalledWith('general');

    // У проекта строки «Дополнительно» нет.
    rerender(
      <TransitionPanel
        transition={transition}
        document={document}
        readOnly={false}
        autoFocusName={false}
        category="project"
        onOpenSection={onOpenSection}
      />,
    );
    expect(screen.queryByText(ui.automation.panel.advancedSection)).toBeNull();
  });

  it('сводка «Кто жмёт» перечисляет все источники (#433)', () => {
    const withDeciders = {
      ...transition,
      rules: {
        ...transition.rules,
        conditions: [
          { kind: 'decider_in', source: { kind: 'manager_of', of: 'creator' } },
          {
            kind: 'decider_in',
            source: { kind: 'employees', userIds: ['00000000-0000-4000-8000-0000000000b1'] },
          },
          {
            kind: 'decider_in',
            source: { kind: 'field', field: 'cf.00000000-0000-4000-8000-0000000000f1' },
          },
          { kind: 'decider_in', source: { kind: 'project_role', role: 'manager' } },
        ],
      },
    } as unknown as WorkflowDraftTransition;
    const summaries = sectionSummaries(withDeciders, document);
    expect(summaries.deciders).toContain(ui.automation.deciders.managerOf.creator);
    expect(summaries.deciders).toContain(ui.automation.deciders.sources.employees);
    expect(summaries.deciders).toContain(ui.automation.deciders.sources.field);
    expect(summaries.deciders).toContain(ui.automation.deciders.projectRole.manager);
    expect(summaries.roles).toBe(ui.automation.deciders.rolesOnlyDeciders);
  });
});
