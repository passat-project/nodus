// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowDraftDocument } from '@nodus/contracts';
import { customFieldKey, ui } from '@nodus/contracts';

const state = vi.hoisted(() => ({
  definitions: [] as { id: string; name: string; bindings?: { nodeKindIds: string[] } }[],
  nodeDefinitions: [] as { id: string; name: string; bindings?: { nodeKindIds: string[] } }[],
  nodeKinds: [] as { id: string; name: string; archivedAt: string | null }[],
}));

vi.mock('../../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: (mod: string) => ({
    data: mod === 'node' ? state.nodeDefinitions : state.definitions,
  }),
}));
vi.mock('../../../../../shared/api/node-kinds.js', () => ({
  useNodeKinds: () => ({ data: state.nodeKinds }),
}));
vi.mock('../../../../../shared/registries/api/registries-api.js', () => ({
  useRegistries: () => ({ data: [] }),
}));

import { RuleEventEditor } from './rule-event-editor.js';

const FIELD_ID = '00000000-0000-4000-8000-0000000000f1';
const STAGE_ID = '00000000-0000-4000-8000-000000000001';

const emptyDoc: WorkflowDraftDocument = { stages: [], transitions: [] };
const docWithStage: WorkflowDraftDocument = {
  stages: [
    {
      id: STAGE_ID,
      code: null,
      name: 'В работе',
      color: 'neutral',
      systemState: 'active',
      outcome: null,
      resultIssued: false,
      isInitial: true,
      sortOrder: 0,
    },
  ],
  transitions: [],
};

beforeEach(() => {
  state.definitions = [];
  state.nodeDefinitions = [];
  state.nodeKinds = [];
});
afterEach(cleanup);

describe('RuleEventEditor — защита от пустых заготовок событий', () => {
  const r = ui.automation.rulesUi;

  it('дизейблит stage_reached при пустом списке стадий и field_changed при пустых атрибутах', () => {
    const onChange = vi.fn();
    render(
      <RuleEventEditor
        event={{ kind: 'record_created' }}
        document={emptyDoc}
        category="task"
        readOnly={false}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole('combobox', { name: r.rowEvent }));
    const stageOpt = screen
      .getAllByRole('option')
      .find((opt) => opt.textContent === r.events.stage_reached);
    const fieldOpt = screen
      .getAllByRole('option')
      .find((opt) => opt.textContent === r.events.field_changed);
    expect(stageOpt?.getAttribute('aria-disabled')).toBe('true');
    expect(fieldOpt?.getAttribute('aria-disabled')).toBe('true');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('при наличии стадий и атрибутов подставляет валидные stageId и customFieldKey', () => {
    state.definitions = [{ id: FIELD_ID, name: 'Шифр' }];
    const onChange = vi.fn();
    render(
      <RuleEventEditor
        event={{ kind: 'record_created' }}
        document={docWithStage}
        category="task"
        readOnly={false}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole('combobox', { name: r.rowEvent }));
    fireEvent.click(screen.getByRole('option', { name: r.events.stage_reached }));
    expect(onChange).toHaveBeenCalledWith({ kind: 'stage_reached', stageId: STAGE_ID });

    fireEvent.click(screen.getByRole('combobox', { name: r.rowEvent }));
    fireEvent.click(screen.getByRole('option', { name: r.events.field_changed }));
    expect(onChange).toHaveBeenCalledWith({
      kind: 'field_changed',
      field: customFieldKey(FIELD_ID),
    });
  });

  it('W1-08-6 (#1920): для проекта показывает node_created и node_field_changed и скрывает result_issued', () => {
    const KIND_ID = '00000000-0000-4000-8000-0000000000k1';
    const NODE_FIELD_ID = '00000000-0000-4000-8000-0000000000f9';
    state.nodeKinds = [{ id: KIND_ID, name: 'Комплект', archivedAt: null }];
    state.nodeDefinitions = [
      { id: NODE_FIELD_ID, name: 'Шифр комплекта', bindings: { nodeKindIds: [KIND_ID] } },
    ];
    const onChange = vi.fn();
    render(
      <RuleEventEditor
        event={{ kind: 'record_created' }}
        document={docWithStage}
        category="project"
        readOnly={false}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole('combobox', { name: r.rowEvent }));
    const optionTexts = screen.getAllByRole('option').map((opt) => opt.textContent);
    expect(optionTexts).toContain(r.events.node_created);
    expect(optionTexts).toContain(r.events.node_field_changed);
    expect(optionTexts).not.toContain(r.events.result_issued);

    fireEvent.click(screen.getByRole('option', { name: r.events.node_created }));
    expect(onChange).toHaveBeenCalledWith({ kind: 'node_created', kindId: KIND_ID });

    fireEvent.click(screen.getByRole('combobox', { name: r.rowEvent }));
    fireEvent.click(screen.getByRole('option', { name: r.events.node_field_changed }));
    expect(onChange).toHaveBeenLastCalledWith({
      kind: 'node_field_changed',
      kindId: KIND_ID,
      field: customFieldKey(NODE_FIELD_ID),
    });
  });
});
