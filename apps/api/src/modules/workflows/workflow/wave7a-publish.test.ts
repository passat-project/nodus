import { describe, expect, it, vi } from 'vitest';
import { checkWorkflowDocument, Permission, type WorkflowDocument } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { remapBridgeJsonIds } from '../ports/project-workflow-bridge.helpers.js';
import {
  assertCanEditWorkflow,
  assertHasAnyWorkflowManagePermission,
  resolveRuleRefs,
} from './editor/publish.helpers.js';
import { serverChecksOf } from './editor/publish-checks.js';
import { WorkflowSyncJob } from './editor/workflow-sync.job.js';
import { approverContext } from './engine/approver-context.js';
import { parseRules } from './transition-rules.js';

const S1 = '00000000-0000-4000-8000-000000000011';
const S2 = '00000000-0000-4000-8000-000000000012';
const S3 = '00000000-0000-4000-8000-000000000013';
const T1 = '00000000-0000-4000-8000-000000000021';
const T2 = '00000000-0000-4000-8000-000000000022';

const docStage = (
  id: string,
  name: string,
  systemState: 'backlog' | 'active' | 'closed',
  isInitial: boolean,
  sortOrder: number,
  outcome: 'success' | null = null,
) => ({
  id,
  code: null,
  name,
  color: 'info' as const,
  systemState,
  outcome,
  isInitial,
  sortOrder,
  resultIssued: false,
});

/** Регрессионные тесты Волны 7A: публикация, контракты и синхронизация (W6-01, W6-05, W6-07..W6-09). */
describe('Волна 7A: публикация, контракты и синхронизация', () => {
  const recCond = {
    kind: 'records' as const,
    query: { subject: { kind: 'self' as const }, where: [], quantifier: 'all' as const },
  };

  it('W6-01 и W6-05: checkWorkflowDocument выявляет no_roles и approver_rule_unresolvable', () => {
    const doc: WorkflowDocument = {
      stages: [
        docStage(S1, 'В работе', 'active', true, 0),
        docStage(S2, 'Согласование', 'active', false, 1),
        docStage(S3, 'Готово', 'closed', false, 2, 'success'),
      ],
      transitions: [
        {
          id: T1,
          code: null,
          name: 'На согласование',
          fromStageId: S1,
          toStageId: S2,
          display: 'primary',
          intent: 'action',
          sortOrder: 0,
          rules: {
            conditions: [recCond],
            validators: [],
            steps: [{ kind: 'route_if', when: 'approver_is_actor', toStageId: S3 }],
          },
          form: { enabled: false, sections: [] },
        },
        {
          id: T2,
          code: null,
          name: 'Согласовать',
          fromStageId: S2,
          toStageId: S3,
          display: 'primary',
          intent: 'action',
          sortOrder: 0,
          rules: {
            conditions: [{ kind: 'role_in', roles: ['assignee'] }],
            validators: [],
            steps: [],
          },
          form: { enabled: false, sections: [] },
          press: {
            sources: [{ kind: 'coexecutors' }],
            quorum: { kind: 'all' },
            order: 'parallel',
            excludeAuthor: false,
          },
        },
      ],
      actions: [
        {
          id: '00000000-0000-4000-8000-000000000023',
          code: null,
          name: 'Действие',
          stageId: S1,
          display: 'button',
          intent: 'service',
          sortOrder: 0,
          rules: {
            conditions: [recCond],
            validators: [],
            steps: [
              {
                kind: 'notify',
                id: 'n1',
                condition: null,
                recipients: [{ kind: 'role', roles: ['assignee'] }],
                text: { kind: 'text', text: 'Ок' },
              },
            ],
          },
          form: { enabled: false, sections: [] },
        },
      ],
    };
    const problems = checkWorkflowDocument(doc, { category: 'task' });
    expect(problems.filter((p) => p.code === 'no_roles')).toHaveLength(2);
    expect(
      problems.some((p) => p.code === 'approver_rule_unresolvable' && p.transitionId === T1),
    ).toBe(true);
  });

  it('W6-05 и W6-07..W6-09: approver_is_actor с press, remap toStageId, sync-цепочка и защита писем', async () => {
    const ctx = approverContext(
      {
        id: S1,
        stages: [],
        actions: [],
        transitions: [
          {
            id: T1,
            name: 'Согл',
            fromStageId: S2,
            toStageId: S3,
            display: 'primary',
            intent: 'action',
            sortOrder: 0,
            rules: parseRules({ conditions: [{ kind: 'role_in', roles: ['creator'] }] }),
            form: { enabled: false, sections: [] },
            press: {
              sources: [{ kind: 'coexecutors' }],
              quorum: { kind: 'all' },
              order: 'parallel',
              excludeAuthor: false,
            },
          },
        ],
      },
      {
        workflowId: S1,
        stageId: S1,
        typeId: S2,
        roles: new Set(['creator']),
        permissions: [],
        bypassConditions: false,
        actsWithoutConditions: true,
        canOverrideGates: false,
        facts: {} as never,
      },
    );
    expect(ctx.isActorApprover?.(S2)).toBe(false);

    const mapped = remapBridgeJsonIds(
      { steps: [{ kind: 'route_if', when: 'approver_is_actor', toStageId: 'new:s1' }] },
      new Map([['new:s1', S2]]),
      new Map(),
    ) as { steps: { toStageId: string }[] };
    expect(mapped.steps[0]?.toStageId).toBe(S2);

    const migrateStage = vi.fn(async () => 4);
    const restateStage = vi.fn(async () => 2);
    const stages = new Map([
      [
        S2,
        {
          id: S2,
          name: 'Архив',
          systemState: 'active',
          outcome: null,
          archivedAt: new Date(),
          migratedToStageId: S3,
        },
      ],
      [
        S3,
        {
          id: S3,
          name: 'Живая',
          systemState: 'done',
          outcome: null,
          archivedAt: null,
          migratedToStageId: null,
        },
      ],
    ]);
    const job = new WorkflowSyncJob(
      { findStageById: vi.fn(async (id: string) => stages.get(id) ?? null) } as never,
      { get: () => ({ migrateStage, restateStage }) } as never,
      { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() } as never,
    );
    await job.run({
      workflowId: S1,
      version: 2,
      category: 'task',
      moves: [{ fromStageId: S1, toStageId: S2 }],
      restates: [{ stageId: S3, systemState: 'active' }],
    });
    expect(migrateStage).toHaveBeenCalledWith(S1, expect.objectContaining({ id: S3 }));
    expect(restateStage).toHaveBeenCalledWith(S3, 'done');

    const loaded = {
      id: S1,
      stages: [
        {
          id: S1,
          code: 'draft',
          name: 'Черновик',
          color: 'neutral',
          systemState: 'backlog',
          outcome: null,
          isInitial: true,
          sortOrder: 0,
          workflowId: S1,
          archivedAt: null,
          resultIssued: false,
        },
        {
          id: S2,
          code: 'sent',
          name: 'Отправлено',
          color: 'success',
          systemState: 'closed',
          outcome: 'success',
          isInitial: false,
          sortOrder: 1,
          workflowId: S1,
          archivedAt: null,
          resultIssued: false,
        },
      ],
      transitions: [],
      actions: [],
    };
    expect(() =>
      serverChecksOf(
        loaded,
        { stages: [docStage(S1, 'Черновик', 'backlog', true, 0)], transitions: [] },
        [],
        undefined,
        'letter',
      ),
    ).toThrow(DomainException);

    // publish-access.helpers: проверка прав и перемаппинг ссылок правил.
    expect(() => assertHasAnyWorkflowManagePermission({ permissions: [] })).toThrow(
      DomainException,
    );
    expect(() => assertCanEditWorkflow('project', { permissions: [] })).toThrow(DomainException);
    expect(() => assertCanEditWorkflow('task', { permissions: [] })).toThrow(DomainException);
    expect(() =>
      assertCanEditWorkflow('project', { permissions: [Permission.PROJECT_SETUP_MANAGE] }),
    ).not.toThrow();
    const resolved = resolveRuleRefs(
      [
        {
          id: T1,
          name: 'R',
          enabled: true,
          ownerId: null,
          event: { kind: 'stage_reached', stageId: 'new:1' },
          conditions: [],
          steps: [],
          onAutomation: false,
        },
      ],
      (id) => (id === 'new:1' ? S2 : undefined),
    );
    expect(resolved[0]?.event).toEqual({ kind: 'stage_reached', stageId: S2 });
  });
});
