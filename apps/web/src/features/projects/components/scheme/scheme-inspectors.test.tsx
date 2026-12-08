// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  FolderTreeNode,
  NodeKind,
  ProcessType,
  ProjectSchemeArea,
  ProjectSchemeCard,
  ProjectSchemeEdge,
  WorkflowDocument,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { SchemeSimpleConditionField } from './scheme-condition-field.js';
import { SchemeEditorToolbar } from './scheme-editor-toolbar.js';
import { SchemeAreaOrMilestoneInspector } from './scheme-inspector-area.js';
import { SchemeCardInspector } from './scheme-inspector-card.js';
import { SchemeEdgeInspector } from './scheme-inspector-edge.js';

vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({
    data: [{ id: 'cf-1', number: 1, name: 'Дополнительная проверка', type: 'bool' }],
  }),
}));

vi.mock('../../../../shared/dictionaries/queries.js', () => ({
  useDictionaryItems: () => ({ data: [] }),
}));

vi.mock('../../../../shared/api/departments-list.js', () => ({
  useDepartmentsList: () => [{ id: 'dept-1', name: 'Отдел АР', parentId: null }],
}));

vi.mock('../../../../shared/workflow/workflow-api.js', () => ({
  useWorkflowDetail: () => ({
    data: {
      document: {
        stages: [{ id: 'st-t1', name: 'В работе', isInitial: true, color: 'blue', kind: 'active' }],
        transitions: [
          { id: 'tr-t1', name: 'Выдать задание', fromStageId: 'st-t1', toStageId: 'st-t1' },
        ],
        actions: [{ id: 'act-t1', name: 'Запросить правку' }],
      },
    },
  }),
}));

afterEach(() => cleanup());

function renderWithQuery(node: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

const sampleArea: ProjectSchemeArea = {
  id: 'area-1',
  treeNodeId: 'tn-1',
  condition: null,
  collapsed: false,
  position: { x: 0, y: 0 },
  width: 280,
  height: 200,
};

const sampleTree: FolderTreeNode[] = [
  {
    id: 'tn-1',
    parentId: null,
    kindId: 'nk-1',
    name: 'Папки группы А',
    mode: 'rows',
    presetFields: {},
    sortOrder: 0,
  },
];

const sampleKinds: NodeKind[] = [
  {
    id: 'nk-1',
    name: 'Папка типа А',
    actions: [{ id: 'fa-1', name: 'Передать дальше' }],
  } as unknown as NodeKind,
];

const sampleTaskTypes: ProcessType[] = [
  {
    id: 'tt-1',
    name: 'Разработка',
    category: 'task',
    archivedAt: null,
    workflowId: 'wf-t1',
  } as ProcessType,
];

const sampleWorkflow = {
  stages: [{ id: 'st-1', name: 'Проектирование', isInitial: true }],
  transitions: [
    {
      id: 'tr-1',
      name: 'На экспертизу',
      fromStageId: 'st-1',
      toStageId: 'st-1',
      rules: { conditions: [], validators: [], deciders: [], steps: [] },
      form: { enabled: false, sections: [] },
    },
  ],
  actions: [{ id: 'pa-1', name: 'Дополнить' }],
} as unknown as WorkflowDocument;

const baseCard: ProjectSchemeCard = {
  id: 'c-1',
  areaId: 'area-1',
  typeId: 'tt-1',
  name: 'Разработка',
  title: {
    kind: 'op',
    op: 'concat',
    args: [
      { kind: 'literal', value: 'К-' },
      { kind: 'system', source: { kind: 'self' }, entity: 'node', key: 'name' },
    ],
  },
  description: null,
  fields: [],
  deadline: { kind: 'workdays', days: 5 },
  assignee: { kind: 'project_role', role: 'manager' },
  createdBy: 'scheme',
  quantity: { kind: 'single' },
  place: 'area_folder',
  joinMode: 'all',
  condition: null,
  enabled: true,
  portsCollapsed: true,
  position: { x: 20, y: 60 },
};

describe('Инспекторы схемы проекта (#38)', () => {
  it('SchemeCardInspector не затирает сложную AST-формулу title и блокирует удаление при hasFiredEdges', () => {
    const onChange = vi.fn();
    renderWithQuery(
      <SchemeCardInspector
        card={baseCard}
        areas={[sampleArea]}
        folderTree={sampleTree}
        taskTypes={sampleTaskTypes}
        roles={[]}
        readOnly={false}
        locked={false}
        fired={false}
        hasFiredEdges
        onChange={onChange}
        onDelete={vi.fn()}
        onOpenTaskType={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText(ui.projectScheme.scheme.cardTitleFormulaBadge)).toBeTruthy();
    expect(screen.getByText(ui.projectScheme.scheme.disableInsteadOfDelete)).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.projectScheme.scheme.deleteCard })).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: ui.projectScheme.scheme.cardTitleResetToText }),
    );
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ title: { kind: 'literal', value: 'Разработка' } }),
    );
  });

  it('SchemeEdgeInspector отображает поля field_changed и folder_action без потерь', () => {
    const fieldEdge: ProjectSchemeEdge = {
      id: 'e-1',
      mode: 'auto',
      source: { kind: 'card', cardId: 'c-1', trigger: 'field_changed', fieldKey: 'cf.cf-1' },
      target: { kind: 'card', cardId: 'c-1' },
      enabled: true,
    };
    const { rerender } = renderWithQuery(
      <SchemeEdgeInspector
        edge={fieldEdge}
        cards={[baseCard]}
        areas={[sampleArea]}
        folderTree={sampleTree}
        nodeKinds={sampleKinds}
        workflow={sampleWorkflow}
        taskTypes={sampleTaskTypes}
        readOnly={false}
        fired={false}
        onChange={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('Дополнительная проверка')).toBeTruthy();

    const folderActionEdge: ProjectSchemeEdge = {
      id: 'e-2',
      mode: 'by_button',
      source: { kind: 'folder_action', areaId: 'area-1', actionId: 'fa-1' },
      target: { kind: 'card', cardId: 'c-1' },
      enabled: true,
    };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    rerender(
      <QueryClientProvider client={qc}>
        <SchemeEdgeInspector
          edge={folderActionEdge}
          cards={[baseCard]}
          areas={[sampleArea]}
          folderTree={sampleTree}
          nodeKinds={sampleKinds}
          workflow={sampleWorkflow}
          taskTypes={sampleTaskTypes}
          readOnly={false}
          fired={false}
          onChange={vi.fn()}
          onDelete={vi.fn()}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText('Папки группы А')).toBeTruthy();
    expect(screen.getByText('Передать дальше')).toBeTruthy();
  });

  it('SchemeAreaOrMilestoneInspector блокирует автовеху при canToggleMilestoneAuto=false и SchemeEditorToolbar показывает предупреждения', () => {
    renderWithQuery(
      <SchemeAreaOrMilestoneInspector
        transition={sampleWorkflow.transitions[0]}
        milestone={null}
        readOnly={false}
        canToggleMilestoneAuto={false}
        onToggleMilestoneAuto={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const sw = screen.getByRole<HTMLButtonElement>('switch', {
      name: ui.projectScheme.scheme.milestoneAutoApply,
    });
    expect(sw.disabled).toBe(true);

    render(
      <SchemeEditorToolbar
        readOnly={false}
        canAddCard
        canAddEdge
        canSyncAreas={false}
        errorProblems={[]}
        warningProblems={[
          { code: 'missing_option', severity: 'warning', elementKind: 'area', elementId: 'a1' },
        ]}
        showSaveButton
        dirty
        onAddCard={vi.fn()}
        onAddEdge={vi.fn()}
        onSyncAreas={vi.fn()}
        onSave={vi.fn()}
      />,
    );
    expect(
      screen.getByText(ui.projectScheme.scheme.warningsCount.replace('{count}', '1')),
    ).toBeTruthy();
  });

  it('SchemeSimpleConditionField сохраняет типизированное boolean-условие и защищает сложное AST бейджем', () => {
    const onChange = vi.fn();
    const { rerender } = renderWithQuery(
      <SchemeSimpleConditionField
        condition={{
          kind: 'records',
          query: {
            subject: { kind: 'self' },
            where: [{ kind: 'field', field: 'cf.cf-1', op: 'eq', value: true }],
            quantifier: 'any',
          },
        }}
        disabled={false}
        onChange={onChange}
      />,
    );
    expect(screen.getByText('Дополнительная проверка')).toBeTruthy();
    expect(screen.getByText(ui.customFields.value.yes)).toBeTruthy();

    // Сложное условие (формула) показывается бейджем `conditionComplexBadge` без перезаписи.
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    rerender(
      <QueryClientProvider client={qc}>
        <SchemeSimpleConditionField
          condition={{ kind: 'formula', formula: { kind: 'literal', value: true } }}
          disabled={false}
          onChange={onChange}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText(ui.projectScheme.scheme.conditionComplexBadge)).toBeTruthy();
  });
});
