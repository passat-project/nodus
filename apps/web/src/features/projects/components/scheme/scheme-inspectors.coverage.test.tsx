// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CustomFieldDefinition,
  FolderTreeNode,
  ProcessType,
  ProjectSchemeArea,
  ProjectSchemeCard,
  ProjectSchemeDocument,
  WorkflowDocument,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { defaultCardForType } from './scheme-graph-helpers.js';
import { SchemeInspectorHost } from './scheme-inspector-area.js';
import { SchemeCardQuantityFields } from './scheme-inspector-card-quantity.js';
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
      { id: 'cf-text', number: 4, name: 'Текст', type: 'text' },
    ] as unknown as CustomFieldDefinition[],
  }),
}));
vi.mock('../../../../shared/dictionaries/queries.js', () => ({
  useDictionaryItems: () => ({ data: [] }),
}));
vi.mock('../../../../shared/api/departments-list.js', () => ({
  useDepartmentsList: () => [{ id: 'dept-1', name: 'Отдел ГИП', parentId: null }],
}));
vi.mock('../../../../shared/workflow/workflow-api.js', () => ({
  useWorkflowDetail: () => ({ data: undefined }),
}));

afterEach(cleanup);

/** Оборачивает элемент в QueryClientProvider без ретраев. */
const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const renderQ = (node: ReactNode) =>
  render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);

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
const AREA: ProjectSchemeArea = {
  id: 'area-1',
  treeNodeId: 'tn-1',
  condition: null,
  collapsed: false,
  position: { x: 0, y: 0 },
  width: 280,
  height: 200,
};
const TREE: FolderTreeNode[] = [
  {
    id: 'tn-1',
    parentId: null,
    kindId: 'nk-1',
    name: 'Папки',
    mode: 'rows',
    presetFields: {},
    sortOrder: 0,
  },
];

/** Создаёт копию карточки с типом количества `per_pick` для компактных кейсов. */
const perPick = (
  extra: Partial<Extract<ProjectSchemeCard['quantity'], { kind: 'per_pick' }>>,
): ProjectSchemeCard => ({
  ...CARD,
  quantity: {
    kind: 'per_pick',
    source: 'scheme_areas',
    untilClosed: true,
    assignToPicked: true,
    reusePreviousOnRepeat: false,
    ...extra,
  },
});

const WORKFLOW = {
  stages: [
    { id: 'st-1', name: 'В работе', systemState: 'active', isInitial: true, resultIssued: false },
  ],
  transitions: [
    {
      id: 'tr-1',
      name: 'Далее',
      fromStageId: 'st-1',
      toStageId: 'st-1',
      form: { enabled: false, sections: [] },
      press: false,
      rules: { conditions: [], validators: [], steps: [] },
    },
  ],
  actions: [],
} as unknown as WorkflowDocument;

describe('Инспекторы схемы — покрытие веток', () => {
  it('SchemeInspectorHost диспетчеризует card/edge/area/transition, удаление и автовехи', () => {
    const s = ui.projectScheme.scheme;
    const onChange = vi.fn();
    const onToggleCollapseArea = vi.fn();
    const onClose = vi.fn();
    const lastScheme = () => onChange.mock.lastCall?.[0] as ProjectSchemeDocument;
    const scheme: ProjectSchemeDocument = {
      areas: [AREA],
      cards: [CARD],
      edges: [
        {
          id: 'e-1',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c-1', trigger: 'completed' },
          target: { kind: 'project_transition', transitionId: 'tr-1' },
          enabled: true,
        },
      ],
      milestones: [],
    };
    const hostProps = {
      scheme,
      workflow: WORKFLOW,
      folderTree: TREE,
      nodeKinds: [],
      processTypes: [TASK_TYPE],
      roles: [],
      readOnly: false,
      completedCardIds: [],
      firedCardIds: [],
      firedEdgeIds: [],
      onChange,
      onToggleCollapseArea,
      onOpenTaskType: vi.fn(),
      onClose,
    };
    const { rerender } = renderQ(<SchemeInspectorHost selected={null} {...hostProps} />);
    expect(screen.queryByRole('complementary')).toBeNull();

    // Удаление карточки чистит карточку и её связи.
    rerender(<SchemeInspectorHost selected={{ kind: 'card', id: 'c-1' }} {...hostProps} />);
    fireEvent.click(screen.getByRole('button', { name: s.deleteCard }));
    expect(lastScheme().cards).toEqual([]);
    expect(lastScheme().edges).toEqual([]);
    expect(onClose).toHaveBeenCalled();

    // Удаление связи, сворачивание/условие области и переключение автовехи перехода.
    rerender(<SchemeInspectorHost selected={{ kind: 'edge', id: 'e-1' }} {...hostProps} />);
    fireEvent.click(screen.getByRole('button', { name: s.deleteEdge }));
    expect(lastScheme().edges).toEqual([]);

    rerender(<SchemeInspectorHost selected={{ kind: 'area', id: 'area-1' }} {...hostProps} />);
    fireEvent.click(screen.getByRole('switch', { name: s.collapseArea }));
    expect(onToggleCollapseArea).toHaveBeenCalledWith('area-1');
    fireEvent.change(screen.getByLabelText(s.conditionLabel), { target: { value: 'cf.cf-bool' } });
    expect(lastScheme().areas[0]?.condition).toBeTruthy();

    rerender(<SchemeInspectorHost selected={{ kind: 'transition', id: 'tr-1' }} {...hostProps} />);
    fireEvent.click(screen.getByRole('switch', { name: s.milestoneAutoApply }));
    expect(lastScheme().milestones).toEqual([{ transitionId: 'tr-1', autoApply: true }]);
  });

  it('SchemeCardQuantityFields переключает режим per_pick, источники и флаги', () => {
    const onChange = vi.fn();
    const s = ui.projectScheme.scheme;
    const lastQty = () => (onChange.mock.lastCall?.[0] as ProjectSchemeCard).quantity;
    const qtyEl = (card: ProjectSchemeCard) => (
      <SchemeCardQuantityFields
        card={card}
        areas={[AREA]}
        folderTree={TREE}
        disabled={false}
        onChange={onChange}
      />
    );
    const { rerender } = renderQ(qtyEl(CARD));
    fireEvent.change(screen.getByLabelText(s.cardQuantityLabel), { target: { value: 'per_pick' } });
    expect(lastQty()).toMatchObject({ kind: 'per_pick', areaIds: ['area-1'] });

    rerender(
      qtyEl(perPick({ source: 'scheme_areas', areaIds: ['area-1'], defaultAreaIds: ['area-1'] })),
    );
    const checkboxes = screen.getAllByRole('checkbox');
    fireEvent.click(checkboxes[1]!);
    expect(lastQty()).toMatchObject({ defaultAreaIds: [] });
    fireEvent.click(checkboxes[0]!);
    expect(lastQty()).toMatchObject({ areaIds: [], defaultAreaIds: [] });

    for (const name of [
      s.cardUntilClosedLabel,
      s.cardAssignToPickedLabel,
      s.cardReusePreviousLabel,
    ]) {
      fireEvent.click(screen.getByRole('switch', { name }));
    }
    expect(lastQty()).toMatchObject({ reusePreviousOnRepeat: true });

    rerender(qtyEl(perPick({ source: 'departments', departmentIds: [] })));
    fireEvent.click(screen.getByRole('checkbox'));
    expect(lastQty()).toMatchObject({ departmentIds: ['dept-1'] });

    rerender(qtyEl(perPick({ source: 'field' })));
    fireEvent.change(screen.getByLabelText(s.cardPickFieldLabel), {
      target: { value: 'cf.cf-text' },
    });
    expect(lastQty()).toMatchObject({ field: 'cf.cf-text' });
  });
});
