import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { WorkflowRepository } from '../workflow/workflow.repository.js';
import { bumpProjectInstanceWorkflowVersion } from './project-workflow-version.helpers.js';

const WF_ID = '00000000-0000-4000-8000-000000000010';
const PROJECT_ID = '00000000-0000-4000-8000-000000000020';
const OTHER_PROJECT_ID = '00000000-0000-4000-8000-000000000021';

/** Создаёт моки транзакции и репозитория маршрутов для проверки версионирования. */
function makeDeps(meta: { kind: string; ownerId: string | null; version: number } | null) {
  const update = vi.fn(async () => undefined);
  const tx = { workflow: { update } } as unknown as TransactionClient;
  const workflows = {
    lockForUpdate: vi.fn(async () => undefined),
    findMeta: vi.fn(async () => meta),
  } as unknown as WorkflowRepository;
  return { tx, update, workflows };
}

describe('bumpProjectInstanceWorkflowVersion (#38 п.15)', () => {
  it('инкрементирует версию при совпадении baseVersion или если baseVersion не передана', async () => {
    const first = makeDeps({ kind: 'project', ownerId: PROJECT_ID, version: 3 });
    await expect(
      bumpProjectInstanceWorkflowVersion(first.tx, first.workflows, WF_ID, PROJECT_ID, 3),
    ).resolves.toBe(4);
    expect(first.workflows.lockForUpdate).toHaveBeenCalledWith(first.tx, WF_ID);
    expect(first.update).toHaveBeenCalledWith({
      where: { id: WF_ID },
      data: { version: 4 },
    });

    const second = makeDeps({ kind: 'project', ownerId: PROJECT_ID, version: 7 });
    await expect(
      bumpProjectInstanceWorkflowVersion(second.tx, second.workflows, WF_ID, PROJECT_ID),
    ).resolves.toBe(8);
  });

  it('выбрасывает 409 WORKFLOW_VERSION_CONFLICT при несовпадении baseVersion', async () => {
    const { tx, update, workflows } = makeDeps({
      kind: 'project',
      ownerId: PROJECT_ID,
      version: 5,
    });

    await expect(
      bumpProjectInstanceWorkflowVersion(tx, workflows, WF_ID, PROJECT_ID, 4),
    ).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_VERSION_CONFLICT,
      httpStatus: 409,
    });
    expect(update).not.toHaveBeenCalled();
  });

  it('выбрасывает 404 если маршрут не найден и 409 если маршрут принадлежит другому проекту', async () => {
    const missing = makeDeps(null);
    await expect(
      bumpProjectInstanceWorkflowVersion(missing.tx, missing.workflows, WF_ID, PROJECT_ID, 1),
    ).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    const foreign = makeDeps({ kind: 'project', ownerId: OTHER_PROJECT_ID, version: 1 });
    await expect(
      bumpProjectInstanceWorkflowVersion(foreign.tx, foreign.workflows, WF_ID, PROJECT_ID, 1),
    ).rejects.toMatchObject({
      code: ErrorCode.PROJECT_SCHEME_PASSED_LOCKED,
      httpStatus: 409,
    });
  });
});
