// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CustomFieldDefinition,
  ProcessType,
  ProjectSchemeCard,
  ProjectSchemeEdge,
  StepCondition,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { defaultCardForType } from './scheme-graph-helpers.js';
import { SchemeSimpleConditionField } from './scheme-condition-field.js';
import {
  normalizeEdgeModeChange,
  SchemeEdgeCardSourceFields,
  SchemeEdgeTargetFields,
} from './scheme-inspector-edge-source.js';
import type { SchemeSelectOption } from './scheme-select-field.js';

vi.mock('./scheme-select-field.js', () => ({
  SchemeSelectField: (p: {
    value: string | null;
    options: readonly SchemeSelectOption[];
    ariaLabel: string;
    disabled?: boolean;
    onChange: (value: string) => void;
  }) => (
    <select
      aria-label={p.ariaLabel}
      value={p.value ?? ''}
      disabled={p.disabled}
      onChange={(e) => p.onChange(e.target.value)}
    >
      <option value="" />
      {p.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({
    data: [
      { id: 'cf-bool', number: 1, name: 'Флаг', type: 'bool' },
      { id: 'cf-num', number: 2, name: 'Сумма', type: 'number' },
      { id: 'cf-enum', number: 3, name: 'Категория', type: 'enum', dictionary: { code: 'cats' } },
      { id: 'cf-text', number: 4, name: 'Текст', type: 'text' },
    ] as unknown as CustomFieldDefinition[],
  }),
}));
vi.mock('../../../../shared/dictionaries/queries.js', () => ({
  useDictionaryItems: () => ({ data: [{ id: 'opt-1', name: 'Опция 1', isActive: true }] }),
}));
vi.mock('../../../../shared/workflow/workflow-api.js', () => ({
  useWorkflowDetail: () => ({
    data: {
      document: {
        stages: [{ id: 'st-t1', name: 'Этап задачи' }],
        transitions: [{ id: 'tr-t1', name: 'Кнопка задачи' }],
        actions: [{ id: 'act-t1', name: 'Действие задачи' }],
      },
    },
  }),
}));

afterEach(() => cleanup());

/** Оборачивает элемент в QueryClientProvider без ретраев. */
const renderQ = (node: ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {node}
    </QueryClientProvider>,
  );

const TASK_TYPE = {
  id: 'tt-1',
  name: 'Работа',
  category: 'task',
  archivedAt: null,
  workflowId: 'wf-1',
} as ProcessType;
const CARD: ProjectSchemeCard = {
  ...defaultCardForType({ areaId: 'area-1', taskType: TASK_TYPE, existingCount: 0 }),
  id: 'c-1',
};

describe('Источники связей и редактор условий схемы — покрытие веток', () => {
  it('SchemeEdgeCardSourceFields, normalizeEdgeModeChange и SchemeEdgeTargetFields покрывают режимы', () => {
    const s = ui.projectScheme.scheme;
    const trOpts: SchemeSelectOption[] = [{ value: 'tr-1', label: 'Далее' }];
    const stOpts: SchemeSelectOption[] = [{ value: 'st-1', label: 'Старт' }];
    const msEdge: ProjectSchemeEdge = {
      id: 'e1',
      mode: 'auto',
      source: { kind: 'project_stage', stageId: 'st-1' },
      target: { kind: 'project_transition', transitionId: 'tr-1' },
      enabled: true,
    };

    expect(
      normalizeEdgeModeChange({
        edge: msEdge,
        nextMode: 'by_button',
        cards: [CARD],
        projectStageOptions: stOpts,
        projectTrOptions: trOpts,
      }),
    ).toMatchObject({
      mode: 'by_button',
      source: { kind: 'project_transition', transitionId: 'tr-1' },
      target: { kind: 'card', cardId: 'c-1' },
    });
    expect(
      normalizeEdgeModeChange({
        edge: { ...msEdge, mode: 'by_button', source: { kind: 'project_action', actionId: 'a1' } },
        nextMode: 'auto',
        cards: [CARD],
        projectStageOptions: [],
        projectTrOptions: [],
      }).source,
    ).toEqual({ kind: 'card', cardId: 'c-1', trigger: 'completed' });

    const onSrc = vi.fn();
    const srcEl = (
      mode: 'auto' | 'by_button',
      source: Extract<ProjectSchemeEdge['source'], { kind: 'card' }>,
    ) => (
      <SchemeEdgeCardSourceFields
        mode={mode}
        source={source}
        cards={[CARD]}
        taskTypes={[TASK_TYPE]}
        disabled={false}
        onChange={onSrc}
      />
    );
    const { rerender } = renderQ(
      srcEl('auto', { kind: 'card', cardId: 'c-1', trigger: 'completed' }),
    );
    fireEvent.change(screen.getByLabelText(s.edgeTriggerLabel), {
      target: { value: 'stage_reached' },
    });
    expect(onSrc).toHaveBeenLastCalledWith(
      expect.objectContaining({ trigger: 'stage_reached', stageId: 'st-t1' }),
    );
    fireEvent.change(screen.getByLabelText(s.edgeTriggerLabel), {
      target: { value: 'field_changed' },
    });
    expect(onSrc).toHaveBeenLastCalledWith(
      expect.objectContaining({ trigger: 'field_changed', fieldKey: 'cf.cf-bool' }),
    );

    rerender(
      srcEl('by_button', { kind: 'card', cardId: 'c-1', trigger: 'button', transitionId: 'tr-t1' }),
    );
    fireEvent.change(screen.getByLabelText(s.edgeTriggerLabel), { target: { value: 'action' } });
    expect(onSrc).toHaveBeenLastCalledWith(
      expect.objectContaining({ trigger: 'action', actionId: 'act-t1' }),
    );

    const onTgt = vi.fn();
    renderQ(
      <SchemeEdgeTargetFields
        edge={{ ...msEdge, target: { kind: 'card', cardId: 'c-1' } }}
        cards={[CARD]}
        cardOptions={[{ value: 'c-1', label: 'Работа 1' }]}
        projectTrOptions={trOpts}
        disabled={false}
        onChange={onTgt}
      />,
    );
    fireEvent.change(screen.getByLabelText(s.edgeTargetKindLabel), {
      target: { value: 'project_transition' },
    });
    expect(onTgt).toHaveBeenLastCalledWith(
      expect.objectContaining({ target: { kind: 'project_transition', transitionId: 'tr-1' } }),
    );
  });

  it('SchemeSimpleConditionField редактирует number, enum, text и сбрасывает сложное условие', () => {
    const onChange = vi.fn();
    const s = ui.projectScheme.scheme;
    const condEl = (c: StepCondition | null) => (
      <SchemeSimpleConditionField condition={c} disabled={false} onChange={onChange} />
    );
    const wrap = (field: string, value: string | number | boolean | null): StepCondition => ({
      kind: 'records',
      query: {
        subject: { kind: 'self' },
        where: [{ kind: 'field', field: field as `cf.${string}`, op: 'eq', value }],
        quantifier: 'any',
      },
    });

    const { rerender } = renderQ(condEl(null));
    fireEvent.change(screen.getByLabelText(s.conditionLabel), { target: { value: 'cf.cf-num' } });
    expect(onChange).toHaveBeenLastCalledWith(wrap('cf.cf-num', 0));

    rerender(condEl(wrap('cf.cf-num', 5)));
    fireEvent.change(screen.getByLabelText(s.conditionValuePlaceholder), {
      target: { value: '42' },
    });
    expect(onChange).toHaveBeenLastCalledWith(wrap('cf.cf-num', 42));

    rerender(condEl(wrap('cf.cf-enum', '')));
    fireEvent.change(screen.getByLabelText(s.conditionValuePlaceholder), {
      target: { value: 'opt-1' },
    });
    expect(onChange).toHaveBeenLastCalledWith(wrap('cf.cf-enum', 'opt-1'));

    rerender(condEl(wrap('cf.cf-text', 'а')));
    fireEvent.change(screen.getByLabelText(s.conditionValuePlaceholder), {
      target: { value: 'б' },
    });
    expect(onChange).toHaveBeenLastCalledWith(wrap('cf.cf-text', 'б'));

    rerender(condEl({ kind: 'formula', formula: { kind: 'literal', value: true } }));
    fireEvent.click(screen.getByRole('button', { name: s.conditionNone }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });
});
