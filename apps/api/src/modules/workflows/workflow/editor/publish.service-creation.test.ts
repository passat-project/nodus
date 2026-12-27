import { describe, expect, it, vi } from 'vitest';
import { Permission, type WorkflowDocument } from '@nodus/contracts';

import { Prisma } from '../../../../generated/prisma/client.js';
import { parseRules } from '../transition-rules.js';
import { WorkflowPublishRepository } from './publish.repository.js';
import { WorkflowEditorService } from './publish.service.js';

const WID = '00000000-0000-4000-8000-0000000000f1';
const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const T1 = '00000000-0000-4000-8000-000000000011';
const USER = {
  id: 'u1',
  email: 'a@b.c',
  displayName: 'A',
  permissions: [Permission.WORKFLOW_MANAGE],
} as never;

/** Создаёт минимальный валидный документ маршрута для проверки поля `creation`. */
function baseDocument(creation?: WorkflowDocument['creation']): WorkflowDocument {
  return {
    stages: [
      {
        id: S1,
        code: 'new',
        name: 'Ожидает',
        color: 'neutral',
        systemState: 'backlog',
        outcome: null,
        isInitial: true,
        sortOrder: 0,
        resultIssued: false,
      },
      {
        id: S2,
        code: 'done',
        name: 'Завершена',
        color: 'info',
        systemState: 'closed',
        outcome: 'success',
        isInitial: false,
        sortOrder: 1,
        resultIssued: false,
      },
    ],
    transitions: [
      {
        id: T1,
        code: null,
        name: 'Завершить',
        fromStageId: S1,
        toStageId: S2,
        display: 'primary',
        intent: 'action',
        sortOrder: 0,
        form: { enabled: false, sections: [] },
        rules: parseRules({ conditions: [{ kind: 'role_in', roles: ['assignee'] }] }),
      },
    ],
    ...(creation !== undefined ? { creation } : {}),
  };
}

/** Собирает WorkflowEditorService со шпионом `workflow.update` для проверки `creation`. */
function makeService() {
  const workflowUpdate = vi.fn(async (arg: { data: Record<string, unknown> }) => ({
    version: 2,
    arg,
  }));
  const tx = {
    workflowStage: { create: vi.fn(), update: vi.fn(async () => ({})) },
    workflowTransition: { create: vi.fn(), update: vi.fn(async () => ({})) },
    workflow: { update: workflowUpdate },
    workflowSchemeEntry: { findMany: vi.fn(async () => [{ processTypeId: 'type-1' }]) },
  };
  const workflows = {
    lockForUpdate: vi.fn(async () => void 0),
    findMeta: vi.fn(async () => ({
      kind: 'task',
      ownerId: null,
      version: 1,
      publishedAt: null,
      publishedById: null,
      layout: null,
      creation: { fields: [] },
      startBranches: [],
      rules: [],
    })),
    categoryOf: vi.fn(async () => 'task' as const),
    letterDirectionOf: vi.fn(async () => null),
    typeIdsOf: vi.fn(async () => ['type-1']),
    load: vi.fn(async () => ({
      id: WID,
      stages: [
        {
          id: S1,
          code: 'new',
          name: 'Ожидает',
          systemState: 'backlog',
          archivedAt: null,
          workflowId: WID,
          color: 'neutral',
          sortOrder: 0,
          isInitial: true,
          outcome: null,
          resultIssued: false,
        },
        {
          id: S2,
          code: 'done',
          name: 'Завершена',
          systemState: 'closed',
          archivedAt: null,
          workflowId: WID,
          color: 'info',
          sortOrder: 1,
          isInitial: false,
          outcome: 'success',
          resultIssued: false,
        },
      ],
      transitions: [
        {
          id: T1,
          name: 'Завершить',
          fromStageId: S1,
          toStageId: S2,
          display: 'primary',
          intent: 'action',
          sortOrder: 0,
          rules: parseRules({ conditions: [{ kind: 'role_in', roles: ['assignee'] }] }),
          form: { enabled: false, sections: [] },
        },
      ],
      actions: [],
    })),
  };
  const adapters = {
    get: () => ({ countByStages: vi.fn(async () => ({})) }),
  };
  const service = new WorkflowEditorService(
    { run: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)) } as never,
    workflows as never,
    new WorkflowPublishRepository(),
    { emit: vi.fn(async () => void 0) } as never,
    adapters as never,
    { findRefs: vi.fn(async () => []), filterActiveUserIds: vi.fn(async () => []) } as never,
    { definitions: vi.fn(async () => []) } as never,
    { effectiveRoles: vi.fn(async () => []) } as never,
    { findByIds: vi.fn(async () => []) } as never,
    { openTransitionIds: vi.fn(async () => new Set<string>()) } as never,
    { projectTypes: vi.fn(async () => []), liveNodeKindIds: vi.fn(async () => []) } as never,
    { findByIds: vi.fn(async () => []) } as never,
  );
  return { service, workflowUpdate };
}

describe('WorkflowEditorService.publish — сохранение document.creation (W1-07-7, #1920)', () => {
  it('отсутствие document.creation (undefined) не стирает workflows.creation; явный null очищает', async () => {
    const first = makeService();
    await first.service.publish(USER, WID, {
      baseVersion: 1,
      document: baseDocument(undefined),
      migrations: [],
    });
    const firstData = first.workflowUpdate.mock.calls[0]![0].data;
    expect('creation' in firstData).toBe(false);

    const second = makeService();
    await second.service.publish(USER, WID, {
      baseVersion: 1,
      document: baseDocument(null),
      migrations: [],
    });
    const secondData = second.workflowUpdate.mock.calls[0]![0].data;
    expect(secondData.creation).toBe(Prisma.DbNull);
  });
});
