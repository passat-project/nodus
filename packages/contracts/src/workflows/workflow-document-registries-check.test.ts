import { describe, expect, it } from 'vitest';

import { checkFormulaShape } from '../custom-fields/formula-validation.js';
import type { FormulaNode } from '../custom-fields/formula.js';
import { checkWorkflowDocument, type WorkflowCheckOptions } from './workflow-document-check.js';
import { hasConditionRules } from './workflow-document-condition-check.js';
import type {
  WorkflowDraftAction,
  WorkflowDraftDocument,
  WorkflowDraftStage,
  WorkflowDraftTransition,
} from './workflow-document.schemas.js';
import { workflowStepSchema } from './workflow-steps.schemas.js';
import type { WorkflowActorRole, WorkflowTransitionRules } from './workflow.schemas.js';

const S1 = '00000000-0000-4000-8000-000000000701';
const S2 = '00000000-0000-4000-8000-000000000702';
const TR_ID = '00000000-0000-4000-8000-000000000704';
const ACT_ID = '00000000-0000-4000-8000-000000000705';
const REG_ID = '00000000-0000-4000-8000-000000000706';
const FIELD_ID = '11111111-1111-4111-8111-111111111111';
const MISSING_FIELD = '22222222-2222-4222-8222-222222222222';

const mkStage = (id: string, isInitial: boolean): WorkflowDraftStage => ({
  id,
  code: null,
  name: isInitial ? 'Начало' : 'Работа',
  color: 'neutral',
  systemState: isInitial ? 'backlog' : 'active',
  outcome: null,
  resultIssued: false,
  isInitial,
  sortOrder: isInitial ? 0 : 1,
});

const mkRules = (steps: readonly unknown[] = []): WorkflowTransitionRules => ({
  conditions: [{ kind: 'role_in', roles: ['assignee'] as WorkflowActorRole[] }],
  validators: [],
  steps: steps.map((step) => workflowStepSchema.parse(step)),
});

const mkTransition = (steps: readonly unknown[]): WorkflowDraftTransition => ({
  id: TR_ID,
  code: null,
  name: 'Переход',
  fromStageId: S1,
  toStageId: S2,
  display: 'button',
  intent: 'action',
  sortOrder: 0,
  rules: mkRules(steps),
  form: { enabled: false, sections: [] },
});

const mkDoc = (
  steps: readonly unknown[],
  actions: WorkflowDraftAction[] = [],
): WorkflowDraftDocument => ({
  stages: [mkStage(S1, true), mkStage(S2, false)],
  transitions: [mkTransition(steps)],
  actions,
  rules: [],
});

const OPTS: WorkflowCheckOptions = {
  category: 'task',
  definitions: [{ id: FIELD_ID, type: 'registry_row', settings: { registryId: REG_ID } }],
  customFields: { active: new Set([FIELD_ID]), inType: new Set([FIELD_ID]) },
};

describe('проверки шагов, условий и формул реестров в контрактах (#636)', () => {
  it('checkStepProblems: валидирует add/update/delete_registry_row (пустые поля, формулы where, неизвестное cf)', () => {
    const badSteps = [
      // Пустой registryId у add_registry_row и неизвестное поле в writes.
      {
        kind: 'add_registry_row',
        id: 's1',
        condition: null,
        registryId: '',
        writes: [{ field: `cf.${MISSING_FIELD}`, value: { kind: 'value', value: 'x' } }],
      },
      // update_registry_row: пустые writes, ref_field без refField и невалидная формула в where.
      {
        kind: 'update_registry_row',
        id: 's2',
        condition: null,
        registryId: REG_ID,
        scope: 'ref_field',
        where: [
          {
            field: `cf.${FIELD_ID}`,
            op: 'eq',
            value: {
              kind: 'formula',
              formula: {
                kind: 'system',
                source: { kind: 'company' },
                entity: 'task',
                key: 'title',
              },
            },
          },
        ],
        match: 'latest',
        writes: [],
      },
      // delete_registry_row: ref_field без refField и формула в where.
      {
        kind: 'delete_registry_row',
        id: 's3',
        condition: null,
        registryId: REG_ID,
        scope: 'ref_field',
        where: [
          {
            field: `cf.${FIELD_ID}`,
            op: 'eq',
            value: {
              kind: 'formula',
              formula: { kind: 'literal', value: 'ok' },
            },
          },
        ],
        match: 'all',
      },
    ];
    // Передаём документ напрямую, т.к. схема отсекает пустой registryId до проверки документа.
    const doc: WorkflowDraftDocument = {
      stages: [mkStage(S1, true), mkStage(S2, false)],
      transitions: [
        {
          ...mkTransition([]),
          rules: {
            conditions: [{ kind: 'role_in', roles: ['assignee'] }],
            validators: [],
            steps: badSteps as never,
          },
        },
      ],
      actions: [],
      rules: [],
    };
    const codes = checkWorkflowDocument(doc, OPTS).map((p) => p.code);
    expect(codes).toEqual(
      expect.arrayContaining(['step_empty', 'custom_field_unknown', 'formula_invalid']),
    );

    // Системные поля задачи (`deadline`, `priority`) в шагах реестров недопустимы → step_field_unsupported.
    const sysFieldDoc = mkDoc([
      {
        kind: 'add_registry_row',
        id: 's-sys',
        condition: null,
        registryId: REG_ID,
        writes: [{ field: 'deadline', value: { kind: 'value', value: '2026-12-01' } }],
      },
    ]);
    expect(checkWorkflowDocument(sysFieldDoc, OPTS).map((p) => p.code)).toContain(
      'step_field_unsupported',
    );
  });

  it('checkConditionRules & hasConditionRules: шаги с condition/target в for_each, selectionHost(project/replies) и registry_rows', () => {
    const doc = mkDoc([
      {
        kind: 'for_each',
        id: 'fe1',
        condition: null,
        target: { subject: { kind: 'subtasks' }, where: [] },
        steps: [
          {
            kind: 'set_fields',
            id: 'sf1',
            condition: {
              kind: 'records',
              query: {
                subject: { kind: 'registry_rows', registryId: REG_ID, scope: 'project' },
                where: [{ kind: 'field', field: `cf.${FIELD_ID}`, op: 'eq', value: 'x' }],
                quantifier: 'any',
              },
            },
            target: { subject: { kind: 'project' }, where: [] },
            writes: [{ field: `cf.${FIELD_ID}`, value: { kind: 'value', value: 'x' } }],
          },
        ],
      },
    ]);
    expect(hasConditionRules(doc)).toBe(true);

    // Действие с невалидным валидатором и ref_field -> registry_row.
    const actionDoc = mkDoc(
      [],
      [
        {
          id: ACT_ID,
          code: null,
          name: 'Действие',
          stageId: S2,
          display: 'button',
          sortOrder: 0,
          form: { enabled: false, sections: [] },
          rules: {
            conditions: [
              {
                kind: 'records',
                query: {
                  subject: { kind: 'ref_field', field: `cf.${FIELD_ID}` },
                  where: [],
                  quantifier: 'any',
                },
              },
            ],
            validators: [
              {
                kind: 'formula',
                title: '   ',
                formula: null as never,
                override: { mode: 'default', extraUserIds: [] },
              },
            ],
            steps: [],
          },
        },
      ],
    );
    const problems = checkWorkflowDocument(actionDoc, OPTS).map((p) => p.code);
    expect(problems).toEqual(
      expect.arrayContaining(['condition_title_empty', 'condition_formula_missing']),
    );
  });

  it('checkFormulaShape: проверяет узел registry_lookup и его внутренний lookup', () => {
    const validLookup: FormulaNode = {
      kind: 'registry_lookup',
      registryId: REG_ID,
      mode: 'exact',
      lookup: { kind: 'literal', value: 'ключ' },
      matchAttr: 1,
      returnAttr: 2,
      scope: 'project',
    };
    expect(checkFormulaShape(validLookup, 'task')).toEqual([]);

    const invalidInnerLookup: FormulaNode = {
      kind: 'registry_lookup',
      registryId: REG_ID,
      mode: 'exact',
      lookup: { kind: 'field', source: { kind: 'parent_task' }, number: 1 },
      matchAttr: 1,
      returnAttr: 2,
      scope: 'all',
    };
    const issues = checkFormulaShape(invalidInnerLookup, 'letter');
    expect(issues).toEqual([
      expect.objectContaining({ code: 'source_forbidden', path: '.lookup' }),
    ]);
  });
});
