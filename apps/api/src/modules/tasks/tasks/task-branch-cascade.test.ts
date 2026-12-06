import { describe, expect, it, vi } from 'vitest';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { cascadeSubtasksNodeMove } from './task-branch.js';

const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const PROJECT_B = '22222222-2222-4222-8222-222222222222';
const NODE_OLD = '33333333-3333-4333-8333-333333333333';
const NODE_NEW = '44444444-4444-4444-8444-444444444444';

describe('cascadeSubtasksNodeMove (#557, #665)', () => {
  const tx = {} as TransactionClient;

  it('проверяет scope и каскадно переносит только потомков того же проекта', async () => {
    const repo = {
      findLiveDescendants: vi.fn(async () => [
        { id: 'c1', typeId: 't1', projectId: PROJECT_A, nodeId: NODE_OLD },
        { id: 'c2', typeId: 't2', projectId: PROJECT_B, nodeId: NODE_OLD },
        { id: 'c3', typeId: 't1', projectId: PROJECT_A, nodeId: null },
      ]),
      updateNodesBulk: vi.fn(async () => undefined),
    };
    const scope = { assertChange: vi.fn(async () => undefined) };

    const moved = await cascadeSubtasksNodeMove(tx, repo, scope, 'root', PROJECT_A, NODE_NEW);

    expect(moved).toEqual(['c1', 'c3']);
    expect(scope.assertChange).toHaveBeenCalledTimes(2);
    expect(repo.updateNodesBulk).toHaveBeenCalledWith(tx, ['c1', 'c3'], NODE_NEW);
  });

  it('при запрете scope (#665) на одной из подзадач бросает ошибку и не вызывает updateNodesBulk', async () => {
    const repo = {
      findLiveDescendants: vi.fn(async () => [
        { id: 'c1', typeId: 't1', projectId: PROJECT_A, nodeId: NODE_OLD },
      ]),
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
});
