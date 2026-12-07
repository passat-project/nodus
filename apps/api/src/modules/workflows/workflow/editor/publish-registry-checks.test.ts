import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, type WorkflowDocument } from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type { RegistryReader } from '../../../registries/ports/registry-reader.port.js';
import { checkWorkflowRegistries } from './publish-registry-checks.js';

const REG_ID = '00000000-0000-4000-8000-000000000099';
const STAGE_ID = '00000000-0000-4000-8000-000000000001';

/** Минимальный документ маршрута с заданным шагом и/или правилом на реестр. */
function makeDoc(opts: { withStep?: boolean; withRuleTrigger?: boolean }): WorkflowDocument {
  return {
    stages: [{ id: STAGE_ID, name: 'Старт', systemState: 'active', sortOrder: 0, color: 'blue' }],
    transitions: opts.withStep
      ? [
          {
            id: '00000000-0000-4000-8000-000000000010',
            name: 'Записать',
            fromStageId: STAGE_ID,
            toStageId: STAGE_ID,
            display: 'secondary',
            intent: 'default',
            sortOrder: 0,
            rules: {
              conditions: [],
              validators: [],
              steps: [{ kind: 'add_registry_row', registryId: REG_ID, writes: [], form: false }],
            },
            form: { comment: 'none', fields: [] },
          },
        ]
      : [],
    actions: [],
    rules: opts.withRuleTrigger
      ? [
          {
            id: '00000000-0000-4000-8000-000000000020',
            name: 'На строку',
            enabled: true,
            event: { kind: 'registry_row_created', registryId: REG_ID },
            conditions: [],
            steps: [],
            ownerId: '00000000-0000-4000-8000-000000000001',
          },
        ]
      : [],
    layout: { stages: {}, transitions: {} },
  } as unknown as WorkflowDocument;
}

function makeRegistries(allowed: boolean, archived = false): RegistryReader {
  return {
    listRefs: vi.fn(async () => [
      {
        id: REG_ID,
        name: 'Реестр',
        icon: null,
        color: null,
        archivedAt: archived ? '2026-12-01T00:00:00.000Z' : null,
      },
    ]),
    canViewRegistry: vi.fn(async () => allowed),
    canAccessRegistryAction: vi.fn(async () => allowed),
  } as unknown as RegistryReader;
}

describe('checkWorkflowRegistries (#636, #856)', () => {
  const tx = {} as TransactionClient;
  const projectSetupOnly = { id: 'u1', permissions: [Permission.PROJECT_SETUP_MANAGE] };
  const workflowAdmin = {
    id: 'u2',
    permissions: [Permission.PROJECT_SETUP_MANAGE, Permission.WORKFLOW_MANAGE],
  };

  it('проект без workflow.manage: триггер registry_row_* запрещён (403)', async () => {
    const registries = makeRegistries(true);
    await expect(
      checkWorkflowRegistries(registries, makeDoc({ withRuleTrigger: true }), tx, {
        category: 'project',
        actor: projectSetupOnly,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('проект без workflow.manage: шаг в закрытый реестр → 403, в доступный → OK', async () => {
    const denied = makeRegistries(false);
    await expect(
      checkWorkflowRegistries(denied, makeDoc({ withStep: true }), tx, {
        category: 'project',
        actor: projectSetupOnly,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    const allowed = makeRegistries(true);
    await expect(
      checkWorkflowRegistries(allowed, makeDoc({ withStep: true }), tx, {
        category: 'project',
        actor: projectSetupOnly,
      }),
    ).resolves.toEqual([]);
  });

  it('с workflow.manage триггер и шаг разрешены, архивный реестр даёт ошибку публикации', async () => {
    const active = makeRegistries(false, false);
    await expect(
      checkWorkflowRegistries(active, makeDoc({ withStep: true, withRuleTrigger: true }), tx, {
        category: 'project',
        actor: workflowAdmin,
      }),
    ).resolves.toEqual([]);

    const archived = makeRegistries(true, true);
    const problems = await checkWorkflowRegistries(
      archived,
      makeDoc({ withStep: true, withRuleTrigger: true }),
      tx,
      { category: 'project', actor: workflowAdmin },
    );
    expect(problems).toHaveLength(2);
  });

  it('проект без workflow.manage: records-условие на закрытый реестр → 403', async () => {
    const doc = makeDoc({ withStep: false });
    doc.transitions.push({
      id: '00000000-0000-4000-8000-000000000011',
      name: 'Проверить',
      fromStageId: STAGE_ID,
      toStageId: STAGE_ID,
      display: 'secondary',
      intent: 'default',
      sortOrder: 0,
      rules: {
        conditions: [
          {
            kind: 'records',
            query: {
              subject: { kind: 'registry_rows', registryId: REG_ID, scope: 'all' },
              where: [],
              quantifier: 'any',
            },
          },
        ],
        validators: [],
        steps: [],
      },
      form: { comment: 'none', fields: [] },
    } as never);
    await expect(
      checkWorkflowRegistries(makeRegistries(false), doc, tx, {
        category: 'project',
        actor: projectSetupOnly,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });
});
