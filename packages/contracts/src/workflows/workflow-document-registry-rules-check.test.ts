import { describe, expect, it } from 'vitest';

import { checkWorkflowDocument, type WorkflowCheckOptions } from './workflow-document-check.js';
import type {
  WorkflowDraftDocument,
  WorkflowDraftStage,
  WorkflowDraftTransition,
} from './workflow-document.schemas.js';
import { workflowStepSchema } from './workflow-steps.schemas.js';
import type { WorkflowActorRole } from './workflow.schemas.js';

const S1 = '00000000-0000-4000-8000-000000000701';
const S2 = '00000000-0000-4000-8000-000000000702';
const TR_ID = '00000000-0000-4000-8000-000000000704';
const REG_ID = '00000000-0000-4000-8000-000000000706';
const OTHER_REG = '00000000-0000-4000-8000-000000000799';
const FIELD_ID = '11111111-1111-4111-8111-111111111111';
const MISSING_FIELD = '22222222-2222-4222-8222-222222222222';
const TEXT_FIELD = '33333333-3333-4333-8333-333333333333';
const OTHER_LINK = '44444444-4444-4444-8444-444444444444';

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

const mkTransition = (steps: readonly unknown[]): WorkflowDraftTransition => ({
  id: TR_ID,
  code: null,
  name: 'Переход',
  fromStageId: S1,
  toStageId: S2,
  display: 'button',
  intent: 'action',
  sortOrder: 0,
  rules: {
    conditions: [{ kind: 'role_in', roles: ['assignee'] as WorkflowActorRole[] }],
    validators: [],
    steps: steps.map((step) => workflowStepSchema.parse(step)),
  },
  form: { enabled: false, sections: [] },
});

describe('проверки правил и ссылочных полей реестров в контрактах (#636)', () => {
  it('checkRegistryLinkField и checkRegistryWhere: чужой тип/реестр, системный ключ и неизвестный cf', () => {
    const opts: WorkflowCheckOptions = {
      category: 'task',
      definitions: [
        { id: FIELD_ID, type: 'registry_row', settings: { registryId: REG_ID } },
        { id: TEXT_FIELD, type: 'text', settings: {} },
        { id: OTHER_LINK, type: 'registry_row', settings: { registryId: OTHER_REG } },
      ],
      customFields: {
        active: new Set([FIELD_ID, TEXT_FIELD, OTHER_LINK]),
        inType: new Set([FIELD_ID, TEXT_FIELD, OTHER_LINK]),
      },
    };
    const doc: WorkflowDraftDocument = {
      stages: [mkStage(S1, true), mkStage(S2, false)],
      transitions: [
        {
          ...mkTransition([]),
          rules: {
            conditions: [{ kind: 'role_in', roles: ['assignee'] }],
            validators: [],
            steps: [
              {
                kind: 'add_registry_row',
                id: 's-link-text',
                condition: null,
                registryId: REG_ID,
                writes: [{ field: `cf.${TEXT_FIELD}`, value: { kind: 'value', value: 'x' } }],
                saveToField: `cf.${TEXT_FIELD}`,
              },
              {
                kind: 'add_registry_row',
                id: 's-link-other',
                condition: null,
                registryId: REG_ID,
                writes: [{ field: `cf.${TEXT_FIELD}`, value: { kind: 'value', value: 'x' } }],
                saveToField: `cf.${OTHER_LINK}`,
              },
              {
                kind: 'update_registry_row',
                id: 's-where-bad',
                condition: null,
                registryId: REG_ID,
                scope: 'all',
                where: [
                  { field: 'deadline', op: 'filled' },
                  { field: `cf.${MISSING_FIELD}`, op: 'filled' },
                ],
                match: 'latest',
                writes: [{ field: `cf.${TEXT_FIELD}`, value: { kind: 'value', value: 'y' } }],
              },
              {
                kind: 'delete_registry_row',
                id: 's-ref-sys',
                condition: null,
                registryId: REG_ID,
                scope: 'ref_field',
                refField: 'deadline',
                where: [],
                match: 'latest',
              },
            ] as never,
          },
        },
      ],
      actions: [],
      rules: [],
    };
    const problems = checkWorkflowDocument(doc, opts);
    expect(problems.map((p) => p.code)).toEqual(
      expect.arrayContaining(['step_field_unsupported', 'custom_field_unknown']),
    );
    const okDoc: WorkflowDraftDocument = {
      stages: [mkStage(S1, true), mkStage(S2, false)],
      transitions: [
        mkTransition([
          {
            kind: 'add_registry_row',
            id: 's-ok',
            condition: null,
            registryId: REG_ID,
            writes: [{ field: `cf.${TEXT_FIELD}`, value: { kind: 'value', value: 'ok' } }],
            saveToField: `cf.${FIELD_ID}`,
          },
        ]),
      ],
      actions: [],
      rules: [],
    };
    const okCodes = checkWorkflowDocument(okDoc, opts)
      .map((p) => p.code)
      .filter((c) => c.startsWith('step_') || c === 'custom_field_unknown');
    expect(okCodes).toEqual([]);
  });

  it('правила registry_row_*: пустой registryId блокирует публикацию, шаги notify/self запрещены на хосте registry_row', () => {
    const opts: WorkflowCheckOptions = {
      category: 'task',
      definitions: [{ id: FIELD_ID, type: 'registry_row', settings: { registryId: REG_ID } }],
      customFields: { active: new Set([FIELD_ID]), inType: new Set([FIELD_ID]) },
    };
    const doc: WorkflowDraftDocument = {
      stages: [mkStage(S1, true), mkStage(S2, false)],
      transitions: [mkTransition([])],
      actions: [],
      rules: [
        {
          id: '00000000-0000-4000-8000-000000000750',
          name: 'Правило без реестра',
          enabled: true,
          ownerId: null,
          onAutomation: false,
          event: { kind: 'registry_row_created', registryId: '' },
          conditions: [
            {
              kind: 'records',
              query: {
                subject: { kind: 'registry_rows', registryId: '', scope: 'all' },
                where: [],
                quantifier: 'any',
              },
            },
          ],
          steps: [
            {
              kind: 'notify',
              id: 'n1',
              condition: null,
              recipients: [{ kind: 'users', userIds: [S1] }],
              text: { kind: 'text', text: 'hi' },
            },
            {
              kind: 'link_records',
              id: 'lr1',
              condition: null,
              target: { subject: { kind: 'project_tasks' }, where: [] },
              relation: 'relates',
              direction: 'out',
            },
            {
              kind: 'set_participants',
              id: 'sp1',
              condition: null,
              target: { subject: { kind: 'project_tasks' }, where: [] },
              assignee: { kind: 'users', userIds: [S1] },
              coexecutors: null,
              observers: null,
            },
            {
              kind: 'set_fields',
              id: 'sf1',
              condition: null,
              target: { subject: { kind: 'self' }, where: [] },
              writes: [{ field: `cf.${FIELD_ID}`, value: { kind: 'value', value: 'x' } }],
            },
          ],
        },
      ],
    };
    const problems = checkWorkflowDocument(doc, opts);
    const codes = problems.map((p) => p.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'rule_registry_missing',
        'step_not_in_category',
        'step_target_unsupported',
      ]),
    );
    // Все три несовместимых шага (notify, link_records, set_participants) дают step_not_in_category.
    expect(problems.filter((p) => p.code === 'step_not_in_category')).toHaveLength(3);
  });
});
