import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { cascadeSubtasksNodeMove } from './task-branch.js';

const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const PROJECT_B = '22222222-2222-4222-8222-222222222222';
const NODE_OLD = '33333333-3333-4333-8333-333333333333';
const NODE_NEW = '44444444-4444-4444-8444-444444444444';
const ACTOR: AuthUser = { id: 'u1', email: 'u1@nodus.by', displayName: 'U1', permissions: [] };

const childRow = (
  id: string,
  overrides: Partial<{
    typeId: string;
    projectId: string | null;
    nodeId: string | null;
    stageId: string;
    creatorId: string;
    assigneeId: string;
    confidential: boolean;
    fieldLocks: unknown;
  }> = {},
) => ({
  id,
  typeId: 't1',
  projectId: PROJECT_A,
  nodeId: NODE_OLD,
  stageId: 'st-1',
  creatorId: 'u1',
  assigneeId: 'u1',
  confidential: false,
  fieldLocks: {},
  ...overrides,
});

describe('cascadeSubtasksNodeMove (#557, #665)', () => {
  const tx = {} as TransactionClient;

  it('блокирует потомков FOR UPDATE, проверяет права/scope и эмитит аудит только для того же проекта', async () => {
    const repo = {
      findLiveDescendants: vi.fn(async () => [
        childRow('c1'),
        childRow('c2', { typeId: 't2', projectId: PROJECT_B }),
        childRow('c3', { nodeId: null }),
      ]),
      lockMany: vi.fn(async () => undefined),
      updateNodesBulk: vi.fn(async () => undefined),
    };
    const scope = { assertChange: vi.fn(async () => undefined) };
    const emitMoved = vi.fn(async () => undefined);

    const moved = await cascadeSubtasksNodeMove(tx, repo, scope, 'root', PROJECT_A, NODE_NEW, {
      actor: ACTOR,
      isProjectManagement: false,
      catalog: { stagesByIds: vi.fn(async () => [{ id: 'st-1', readOnlyFields: [] }]) } as never,
      emitMoved,
    });

    expect(moved).toEqual(['c1', 'c3']);
    expect(repo.lockMany).toHaveBeenCalledWith(tx, ['c1', 'c3']);
    expect(scope.assertChange).toHaveBeenCalledTimes(2);
    expect(repo.updateNodesBulk).toHaveBeenCalledWith(tx, ['c1', 'c3'], NODE_NEW);
    expect(emitMoved).toHaveBeenCalledTimes(2);
  });

  it('отклоняет 403 при наличии чужой подзадачи без canEdit и не раскрывает scope', async () => {
    const repo = {
      findLiveDescendants: vi.fn(async () => [
        childRow('c-foreign', { creatorId: 'u-other', assigneeId: 'u-other' }),
      ]),
      lockMany: vi.fn(async () => undefined),
      updateNodesBulk: vi.fn(async () => undefined),
    };
    const scope = { assertChange: vi.fn(async () => undefined) };

    await expect(
      cascadeSubtasksNodeMove(tx, repo, scope, 'root', PROJECT_A, NODE_NEW, {
        actor: ACTOR,
        isProjectManagement: false,
        catalog: { stagesByIds: vi.fn(async () => []) } as never,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(scope.assertChange).not.toHaveBeenCalled();
    expect(repo.updateNodesBulk).not.toHaveBeenCalled();
  });

  it('блокирует каскадный перенос при readOnlyFields=["project"] на стадии потомка (422)', async () => {
    const repo = {
      findLiveDescendants: vi.fn(async () => [childRow('c1')]),
      updateNodesBulk: vi.fn(async () => undefined),
    };
    const scope = { assertChange: vi.fn(async () => undefined) };

    await expect(
      cascadeSubtasksNodeMove(tx, repo, scope, 'root', PROJECT_A, NODE_NEW, {
        actor: ACTOR,
        isProjectManagement: false,
        catalog: {
          stagesByIds: vi.fn(async () => [{ id: 'st-1', readOnlyFields: ['project'] }]),
        } as never,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.STAGE_FIELD_READ_ONLY });
    expect(repo.updateNodesBulk).not.toHaveBeenCalled();
  });

  it('при запрете scope (#665) на одной из подзадач бросает ошибку и не вызывает updateNodesBulk', async () => {
    const repo = {
      findLiveDescendants: vi.fn(async () => [childRow('c1')]),
      updateNodesBulk: vi.fn(async () => undefined),
    };
    const scope = {
      assertChange: vi.fn(async () => {
        throw new Error('FOLDER_KIND_FORBIDDEN');
      }),
    };

    await expect(
      cascadeSubtasksNodeMove(tx, repo, scope, 'root', PROJECT_A, NODE_NEW),
    ).rejects.toThrow('FOLDER_KIND_FORBIDDEN');
    expect(repo.updateNodesBulk).not.toHaveBeenCalled();
  });

  it('отклоняет 403 при наличии невидимой или конфиденциальной подзадачи даже для руководителя проекта', async () => {
    const repo = {
      findLiveDescendants: vi.fn(async () => [
        childRow('c-conf', { creatorId: 'u-other', assigneeId: 'u-other', confidential: true }),
      ]),
      updateNodesBulk: vi.fn(async () => undefined),
    };
    const scope = { assertChange: vi.fn(async () => undefined) };

    await expect(
      cascadeSubtasksNodeMove(tx, repo, scope, 'root', PROJECT_A, NODE_NEW, {
        actor: ACTOR,
        isProjectManagement: true,
        catalog: { stagesByIds: vi.fn(async () => []) } as never,
        visibleIds: vi.fn(async () => []),
      }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(scope.assertChange).not.toHaveBeenCalled();
    expect(repo.updateNodesBulk).not.toHaveBeenCalled();
  });
});
