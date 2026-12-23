// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  ConditionPredicate,
  StepCondition,
  WorkflowDraftDocument,
  WorkflowRule,
  WorkflowStep,
  WorkflowTransitionRules,
} from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Факты общей выборки в редакторе (#635, #448): type_is собирается из всех
 * владельцев документа — условий кнопок, условий правил и условий их шагов
 * (включая вложенные «для каждой записи»), иначе stage_is правила проверялся
 * бы без стадий своего типа.
 */

const TYPE_A = '00000000-0000-4000-8000-0000000000a1';
const TYPE_B = '00000000-0000-4000-8000-0000000000b1';
const TYPE_C = '00000000-0000-4000-8000-0000000000c1';
const TYPE_MISSING = '00000000-0000-4000-8000-0000000000d1';
const PROJECT_1 = '00000000-0000-4000-8000-0000000000e1';
const IND_LIVE = '00000000-0000-4000-8000-0000000000f1';
const IND_ARCHIVED = '00000000-0000-4000-8000-0000000000f2';

const state = vi.hoisted(() => ({
  types: [] as { id: string; workflowId: string }[],
  projectTypes: [] as { id: string; workflowId: string }[],
  nodeKinds: [] as { id: string; archivedAt: string | null; indicators?: { id: string }[] }[],
  projects: [] as { id: string; type?: { id: string } | null }[],
  projectsListEnabled: [] as boolean[],
  stages: new Map<string, string[]>(),
  detailRequests: [] as string[],
}));

vi.mock('./automation-api.js', () => ({
  useProcessTypes: () => ({ data: state.types }),
}));
vi.mock('../../../shared/api/node-kinds.js', () => ({
  useNodeKinds: () => ({ data: state.nodeKinds }),
}));
vi.mock('../../../shared/api/projects-available.js', () => ({
  projectsAvailable: () => true,
}));
vi.mock('../../../shared/api/projects-list.js', () => ({
  useProjectTypes: () => ({ data: state.projectTypes }),
  useProjectsList: (opts?: { enabled?: boolean }) => {
    state.projectsListEnabled.push(Boolean(opts?.enabled));
    return { data: opts?.enabled ? { items: state.projects } : undefined };
  },
}));
vi.mock('../../../shared/workflow/workflow-api.js', () => ({
  workflowDetailOptions: (workflowId: string) => ({
    queryKey: ['workflow-detail', workflowId],
    enabled: Boolean(workflowId),
    queryFn: async () => {
      state.detailRequests.push(workflowId);
      return {
        document: { stages: (state.stages.get(workflowId) ?? []).map((id) => ({ id })) },
      };
    },
  }),
}));

import { useConditionFacts } from './condition-facts.js';

const recordsCondition = (typeId: string): WorkflowRule['conditions'][number] => ({
  kind: 'records',
  query: {
    subject: { kind: 'self' },
    where: [{ kind: 'type_is', typeId } satisfies ConditionPredicate],
    quantifier: 'all',
  },
});

const message = (condition: StepCondition | null = null) => ({
  kind: 'post_message' as const,
  to: 'record_chat' as const,
  text: { kind: 'text' as const, text: 'Запись создана' },
  condition,
});

const rule = (extra: Partial<WorkflowRule> = {}): WorkflowRule => ({
  id: 'r1',
  name: 'Правило',
  enabled: true,
  ownerId: null,
  event: { kind: 'record_created' },
  conditions: [],
  steps: [message()],
  onAutomation: false,
  ...extra,
});

/** Документ без статусов и кнопок: хуку нужны только владельцы условий. */
const documentOf = (rules: WorkflowRule[]): WorkflowDraftDocument => ({
  stages: [],
  transitions: [],
  rules,
});

function setup(document: WorkflowDraftDocument) {
  const queryClient = new QueryClient();
  queryClient.mount();
  return renderHook(({ doc }: { doc: WorkflowDraftDocument }) => useConditionFacts(doc), {
    initialProps: { doc: document },
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

afterEach(() => {
  cleanup();
  state.types = [];
  state.projectTypes = [];
  state.nodeKinds = [];
  state.projects = [];
  state.projectsListEnabled.length = 0;
  state.stages.clear();
  state.detailRequests.length = 0;
});

describe('useConditionFacts: type_is правил (#448)', () => {
  it('условие правила собирает стадии своего типа', async () => {
    state.types = [{ id: TYPE_A, workflowId: 'wf-a' }];
    state.stages.set('wf-a', ['s1', 's2']);

    const { result } = setup(documentOf([rule({ conditions: [recordsCondition(TYPE_A)] })]));

    await waitFor(() => expect(result.current.conditionStageFacts?.get(TYPE_A)).toBeDefined());
    expect(result.current.conditionStageFacts?.get(TYPE_A)).toEqual(new Set(['s1', 's2']));
    expect(state.detailRequests).toEqual(['wf-a']);
  });

  it('условие шага правила и вложенного «для каждой записи» — тоже type_is', async () => {
    state.types = [
      { id: TYPE_A, workflowId: 'wf-a' },
      { id: TYPE_B, workflowId: 'wf-b' },
      { id: TYPE_C, workflowId: 'wf-c' },
    ];
    state.stages.set('wf-a', ['s1']);
    state.stages.set('wf-b', ['s2']);
    state.stages.set('wf-c', ['s3']);

    const nested: WorkflowStep = {
      kind: 'for_each',
      condition: null,
      target: { subject: { kind: 'self' }, where: [], excludeHost: false },
      steps: [message(recordsCondition(TYPE_C))],
    };
    const document = documentOf([
      rule({
        conditions: [recordsCondition(TYPE_A)],
        steps: [message(recordsCondition(TYPE_B)), nested],
      }),
    ]);

    const { result } = setup(document);

    await waitFor(() => expect(result.current.conditionStageFacts?.size).toBe(3));
    expect([...result.current.conditionStageFacts!.keys()].sort()).toEqual(
      [TYPE_A, TYPE_B, TYPE_C].sort(),
    );
    expect(result.current.conditionStageFacts?.get(TYPE_C)).toEqual(new Set(['s3']));
  });

  it('условия кнопки по-прежнему в наборе (условия и проверки перехода)', async () => {
    state.types = [{ id: TYPE_A, workflowId: 'wf-a' }];
    state.stages.set('wf-a', ['s1']);

    const transitionRules: WorkflowTransitionRules = {
      conditions: [recordsCondition(TYPE_A)],
      validators: [],
      steps: [],
    };
    const document: WorkflowDraftDocument = {
      stages: [],
      transitions: [
        {
          id: 't1',
          code: null,
          name: 'Взять',
          fromStageId: null,
          toStageId: 's1',
          display: 'button',
          intent: 'action',
          sortOrder: 0,
          rules: transitionRules,
          form: { enabled: false, sections: [] },
        },
      ],
    };

    const { result } = setup(document);

    await waitFor(() => expect(result.current.conditionStageFacts?.get(TYPE_A)).toBeDefined());
    expect(state.detailRequests).toEqual(['wf-a']);
  });

  it('в документе нет условий — фактов нет и маршруты не читаются', () => {
    const { result } = setup(documentOf([rule()]));
    expect(result.current.conditionStageFacts).toBeUndefined();
    expect(state.detailRequests).toEqual([]);
  });

  it('собирает type_is из target.where шага и возвращает conditionIndicatorFacts по живым видам папок', async () => {
    state.types = [{ id: TYPE_A, workflowId: 'wf-a' }];
    state.stages.set('wf-a', ['s1']);
    state.nodeKinds = [
      { id: 'nk-live', archivedAt: null, indicators: [{ id: IND_LIVE }] },
      { id: 'nk-arch', archivedAt: '2026-01-01T00:00:00Z', indicators: [{ id: IND_ARCHIVED }] },
    ];

    const stepWithTarget: WorkflowStep = {
      kind: 'set_fields',
      condition: null,
      target: {
        subject: { kind: 'project_tasks' },
        where: [{ kind: 'type_is', typeId: TYPE_A }],
        excludeHost: false,
      },
      writes: [],
    };
    const { result } = setup(documentOf([rule({ steps: [stepWithTarget] })]));

    await waitFor(() => expect(result.current.conditionStageFacts?.get(TYPE_A)).toBeDefined());
    expect(result.current.conditionStageFacts?.get(TYPE_A)).toEqual(new Set(['s1']));
    expect(result.current.conditionIndicatorFacts).toEqual(new Set([IND_LIVE]));
  });

  it('тип без маршрута при загруженных каталогах даёт пустой Set и не блокирует стадии остальных типов', async () => {
    state.types = [{ id: TYPE_A, workflowId: 'wf-a' }];
    state.stages.set('wf-a', ['s1']);

    const { result } = setup(
      documentOf([
        rule({
          conditions: [recordsCondition(TYPE_A), recordsCondition(TYPE_MISSING)],
        }),
      ]),
    );

    await waitFor(() => expect(result.current.conditionStageFacts?.size).toBe(2));
    expect(result.current.conditionStageFacts?.get(TYPE_A)).toEqual(new Set(['s1']));
    expect(result.current.conditionStageFacts?.get(TYPE_MISSING)).toEqual(new Set());
    expect(state.detailRequests).toEqual(['wf-a']);
  });

  it('грузит activeProjectIds для пресета «Проект» в кастомной форме ветки старта', () => {
    state.projects = [{ id: PROJECT_1, type: null }];
    const doc: WorkflowDraftDocument = {
      stages: [],
      transitions: [],
      startBranches: [
        {
          id: '00000000-0000-4000-8000-000000000099',
          name: 'Ветка',
          toStageId: '00000000-0000-4000-8000-000000000001',
          condition: { kind: 'literal', value: true },
          formMode: 'custom',
          form: {
            fields: [
              {
                key: 'project',
                label: null,
                required: false,
                preset: PROJECT_1,
              },
            ],
            chips: [],
          },
        },
      ],
    };

    const { result } = setup(doc);

    expect(state.projectsListEnabled).toContain(true);
    expect(result.current.activeProjectIds).toEqual(new Set([PROJECT_1]));
  });
});
