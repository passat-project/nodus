import { describe, expect, it, vi } from 'vitest';
import {
  checkFolderTree,
  checkFormulaShape,
  checkProjectScheme,
  customFieldKey,
  listFilterSchema,
  projectFolderTreeSchema,
  projectSchemeDocumentSchema,
  projectTypeFormSchema,
  type FormulaNode,
  type SchemeTaskTypeFacts,
} from '@nodus/contracts';
import { evaluate, inferType, type FormulaRegistryMeta } from '@nodus/formula-engine';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { catalogUuid } from './catalog-ids.js';
import { createCatalogRefs, resolveCatalogRefs } from './catalog-refs.js';
import {
  computeExcludedProjectTypeIds,
  seedCatalogProjectTypes,
  seedCatalogProjectWorkflows,
  seedCatalogSavedViews,
} from './catalog-seed-project.js';
import { NEXT_VERSION_FORMULA, VERSION_LABEL_FORMULA } from './system-catalog-assignments.js';
import {
  ASSIGNMENT_SEED_FIELD_IDS as F,
  CONTRACT_SEED_EXISTING_IDS as E,
} from './system-catalog-assignments-ids.js';
import {
  CONTRACT_FOLDER_TREE_TEMPLATE,
  CONTRACT_PROJECT_TYPES,
  CONTRACT_SAVED_VIEWS,
  CONTRACT_TYPE_FORM,
  CONTRACT_WORKFLOW_PATCHES,
} from './system-catalog-contract.js';
import { CONTRACT_SCHEME_TEMPLATE } from './system-catalog-contract-scheme.js';
import { ASSIGNMENT_CATALOG_PROCESS_TYPES } from './system-catalog-estimates.js';
import { KIT_CATALOG_PROCESS_TYPES } from './system-catalog-kit.js';

const TYPE_IDS = new Map<string, string>([
  ['kit', '99990000-0000-4000-8000-000000000001'],
  ['chg', '99990000-0000-4000-8000-000000000002'],
  ['adjacent_assignment', '99990000-0000-4000-8000-000000000003'],
  ['estimator_assignment', '99990000-0000-4000-8000-000000000004'],
  ['estimate', '99990000-0000-4000-8000-000000000005'],
]);

const FIELD_NUMBERS = new Map<string, number>([
  [F.hasEstimates, 301],
  [F.version, 315],
  [F.rejectReason, 317],
]);

const FORMULA_META: FormulaRegistryMeta = {
  byNumber: new Map([[315, { number: 315, type: 'number', name: 'Версия' }]]),
};

/** Тесты системного посева #638 «Задания смежникам и сметчикам» и типа «Договор» (ADR-0021, ADR-0065). */
describe('Посев #638 и типа проекта «Договор»', () => {
  const refs = createCatalogRefs({
    workflowCode: 'project.contract',
    stages: new Map([['design', '51000000-0000-4000-8100-000000000002']]),
    transitions: new Map([['to_expertise', E.contractToExpertiseTransition]]),
    templates: new Map([['estimate/create', catalogUuid('estimate', 'template', 'create')]]),
    types: TYPE_IDS,
    fieldNumbers: FIELD_NUMBERS,
    foreignTransition: async (wf, code) => catalogUuid(wf, 'transition', code),
    foreignStage: async (wf, code) => catalogUuid(wf, 'stage', code),
    foreignAction: async (wf, code) => catalogUuid(wf, 'action', code),
    dictItem: async (dict, code) => catalogUuid('dict_item', dict, code),
  });

  it('типы заданий и «Смета» разрешены только в «Договоре» и несут закреплённые вкладки', () => {
    expect(ASSIGNMENT_CATALOG_PROCESS_TYPES.map((x) => x.type.code)).toEqual([
      'estimate',
      'adjacent_assignment',
      'estimator_assignment',
    ]);
    for (const { type } of [...ASSIGNMENT_CATALOG_PROCESS_TYPES, ...KIT_CATALOG_PROCESS_TYPES]) {
      expect(type.withoutProject).toBe(false);
      expect(type.allowedProjectTypeIds).toEqual([E.contractProjectType]);
      expect(type.defaultTabs?.length).toBeGreaterThan(0);
    }
    const estimate = ASSIGNMENT_CATALOG_PROCESS_TYPES.find((x) => x.type.code === 'estimate')!.type;
    expect(estimate.defaultTabs).toEqual([
      {
        id: 'assignment-chat',
        title: 'Чат задания',
        source: { kind: 'related_chat', relationKind: 'relates' },
      },
    ]);
    expect(
      computeExcludedProjectTypeIds(
        [E.contractProjectType],
        [E.contractProjectType, E.topicProjectType],
      ),
    ).toEqual([E.topicProjectType]);
  });

  it('формула инкремента «Версия» и метка версии для реестра валидны и лениво безопасны', async () => {
    const nextAst = (await resolveCatalogRefs(NEXT_VERSION_FORMULA, refs)) as FormulaNode;
    expect(checkFormulaShape(nextAst, 'task')).toEqual([]);
    expect(inferType(nextAst, FORMULA_META).issues).toEqual([]);

    expect(evaluate(nextAst, { single: () => ({ value: () => null }), select: () => [] })).toEqual({
      value: 1,
      error: null,
    });
    expect(
      evaluate(nextAst, {
        single: () => ({ value: (n) => (n === 315 ? 1 : null) }),
        select: () => [],
      }),
    ).toEqual({ value: 2, error: null });

    const labelAst = (await resolveCatalogRefs(VERSION_LABEL_FORMULA, refs)) as FormulaNode;
    expect(checkFormulaShape(labelAst, 'task')).toEqual([]);
    expect(
      evaluate(labelAst, {
        single: () => ({ value: (n) => (n === 315 ? 2 : null) }),
        select: () => [],
      }),
    ).toEqual({ value: 'Версия 2', error: null });
  });

  it('«Разработка комплекта» и «Изменение» имеют действие передачи заданий и проверку на «Выдать в печать»', () => {
    for (const { workflow } of KIT_CATALOG_PROCESS_TYPES) {
      expect(workflow.revision).toBe(4);
      expect(workflow.actions?.map((a) => a.code)).toContain('send_adjacent_assignments');
      const toPrint = workflow.transitions.find((t) => t.code === 'to_sent_to_print');
      expect(toPrint?.rules.validators).toHaveLength(1);
      expect(toPrint?.rules.validators?.[0]).toMatchObject({
        kind: 'records',
        query: { subject: { kind: 'subtasks' }, quantifier: 'none' },
      });
    }
  });

  it('дерево папок, форма, роли, схема работ и вкладки «Договора» проходят строгие контракты с 0 ошибок', async () => {
    const tree = projectFolderTreeSchema.parse(
      await resolveCatalogRefs(CONTRACT_FOLDER_TREE_TEMPLATE, refs),
    );
    expect(checkFolderTree(tree)).toEqual([]);
    expect(tree).toHaveLength(5);

    const form = projectTypeFormSchema.parse(CONTRACT_TYPE_FORM);
    expect(form.windowWidth).toBe('wide');

    const scheme = projectSchemeDocumentSchema.parse(
      await resolveCatalogRefs(CONTRACT_SCHEME_TEMPLATE, refs),
    );
    const taskTypes = new Map<string, SchemeTaskTypeFacts>([
      [
        TYPE_IDS.get('kit')!,
        {
          id: TYPE_IDS.get('kit')!,
          allowedInProjectType: true,
          folderKindId: E.kitNodeKind,
          stageIds: new Set([catalogUuid('task.kit', 'stage', 'sent_to_print')]),
          transitionIds: new Set(),
          actionIds: new Set([catalogUuid('task.kit', 'action', 'send_adjacent_assignments')]),
        },
      ],
      [
        TYPE_IDS.get('chg')!,
        {
          id: TYPE_IDS.get('chg')!,
          allowedInProjectType: true,
          folderKindId: E.kitNodeKind,
          stageIds: new Set([catalogUuid('task.chg', 'stage', 'sent_to_print')]),
          transitionIds: new Set(),
          actionIds: new Set([catalogUuid('task.chg', 'action', 'send_adjacent_assignments')]),
        },
      ],
      [
        TYPE_IDS.get('adjacent_assignment')!,
        {
          id: TYPE_IDS.get('adjacent_assignment')!,
          allowedInProjectType: true,
          folderKindId: E.kitNodeKind,
          stageIds: new Set(),
          transitionIds: new Set(),
          actionIds: new Set(),
        },
      ],
      [
        TYPE_IDS.get('estimator_assignment')!,
        {
          id: TYPE_IDS.get('estimator_assignment')!,
          allowedInProjectType: true,
          folderKindId: E.kitNodeKind,
          stageIds: new Set(),
          transitionIds: new Set(),
          actionIds: new Set(),
        },
      ],
    ]);
    const stPrep = '51000000-0000-4000-8100-000000000001';
    const stDesign = '51000000-0000-4000-8100-000000000002';
    const stExp = '51000000-0000-4000-8100-000000000003';
    const problems = checkProjectScheme(scheme, {
      folderTree: tree,
      roles: CONTRACT_PROJECT_TYPES[0]!.roles!,
      projectStages: [
        { id: stPrep, isInitial: true },
        { id: stDesign, isInitial: false },
        { id: stExp, isInitial: false },
      ],
      projectTransitions: [
        { id: '51000000-0000-4000-8200-000000000001', fromStageId: stPrep, toStageId: stDesign },
        { id: E.contractToExpertiseTransition, fromStageId: stDesign, toStageId: stExp },
      ],
      taskTypes,
      activeFieldIds: new Set(Object.values(F)),
    }).filter((p) => p.severity === 'error');
    expect(problems).toEqual([]);
    expect(scheme.areas).toHaveLength(3);
    expect(scheme.cards).toHaveLength(12);
    const designStartEdges = scheme.edges.filter(
      (e) => e.source.kind === 'project_stage' && e.source.stageId === stDesign,
    );
    expect(designStartEdges).toHaveLength(3);
    expect(designStartEdges.map((e) => e.sourceHandle)).toEqual(['b1', 'b2', 'b3']);
    expect(scheme.milestones).toEqual([
      { transitionId: E.contractToExpertiseTransition, autoApply: true },
    ]);

    const estCards = scheme.cards.filter((c) => c.typeId === TYPE_IDS.get('estimator_assignment'));
    expect(estCards).toHaveLength(3);
    for (const card of estCards) {
      expect(card.condition).toEqual({
        kind: 'records',
        query: {
          subject: { kind: 'self' },
          where: [{ kind: 'field', field: customFieldKey(F.hasEstimates), op: 'eq', value: true }],
          quantifier: 'all',
        },
      });
    }

    const resolvedFilter = listFilterSchema.parse(
      await resolveCatalogRefs(CONTRACT_SAVED_VIEWS[0]!.filter, refs),
    );
    expect(resolvedFilter).toEqual([
      {
        kind: 'type_in',
        typeIds: [TYPE_IDS.get('estimator_assignment'), TYPE_IDS.get('estimate')],
      },
    ]);
  });

  it('хелперы seedCatalogSavedViews, seedCatalogProjectWorkflows и seedCatalogProjectTypes вызывают порты с резолвом', async () => {
    const tx = {} as TransactionClient;
    const ensureTypeDefaultView = vi.fn(async () => true);
    await seedCatalogSavedViews(tx, { ensureTypeDefaultView }, CONTRACT_SAVED_VIEWS, refs);
    expect(ensureTypeDefaultView).toHaveBeenCalledTimes(2);

    const patchTransitionFormAndSteps = vi.fn(async () => undefined);
    const createAction = vi.fn(async () => undefined);
    const applyWorkflowRevision = vi.fn(async () => 2);
    const repo = {
      findWorkflowByCode: vi.fn(async () => ({
        id: 'wf-1',
        customizedAt: null,
        catalogRevision: 1,
      })),
      lockWorkflow: vi.fn(async () => undefined),
      seedState: vi.fn(async () => ({ customizedAt: null, catalogRevision: 1 })),
      findTransition: vi.fn(async () => ({
        id: 'tr-1',
        archivedAt: null,
        rules: { conditions: [], validators: [], steps: [] },
      })),
      patchTransitionFormAndSteps,
      findStage: vi.fn(async () => ({ id: 'st-design' })),
      liveActions: vi.fn(async () => []),
      findAction: vi.fn(async () => null),
      createAction,
      updateAction: vi.fn(async () => undefined),
      archiveAction: vi.fn(async () => undefined),
      applyWorkflowRevision,
    };
    await seedCatalogProjectWorkflows(tx, repo as never, CONTRACT_WORKFLOW_PATCHES, refs);
    expect(patchTransitionFormAndSteps).toHaveBeenCalledTimes(1);
    expect(createAction).toHaveBeenCalledTimes(1);
    expect(applyWorkflowRevision).toHaveBeenCalledWith(tx, 'wf-1', 4);

    const ptSeeder = {
      liveProjectTypeIds: vi.fn(async () => []),
      seedCatalogProjectType: vi.fn(async () => true),
    };
    await seedCatalogProjectTypes(tx, ptSeeder, CONTRACT_PROJECT_TYPES, refs);
    expect(ptSeeder.seedCatalogProjectType).toHaveBeenCalledTimes(1);
  });
});
