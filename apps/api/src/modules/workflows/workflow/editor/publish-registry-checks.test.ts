import { describe, expect, it, vi } from 'vitest';
import type { WorkflowDocument } from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type { RegistryReader } from '../../../registries/ports/registry-reader.port.js';
import { checkWorkflowRegistries } from './publish-registry-checks.js';

const REG_ACTIVE = '00000000-0000-4000-8000-000000000201';
const REG_ARCHIVED = '00000000-0000-4000-8000-000000000202';
const REG_MISSING = '00000000-0000-4000-8000-000000000203';
const TR_ID = '00000000-0000-4000-8000-000000000211';
const ACT_ID = '00000000-0000-4000-8000-000000000212';
const RULE_ID = '00000000-0000-4000-8000-000000000213';
const TX = {} as TransactionClient;

/** Минимальный документ маршрута для проверки ссылок на реестры. */
function makeDocument(patch: Partial<WorkflowDocument> = {}): WorkflowDocument {
  return {
    stages: [],
    transitions: [],
    actions: [],
    rules: [],
    ...patch,
  } as unknown as WorkflowDocument;
}

/** Заглушка порта реестров с активным и архивным реестром. */
function makeRegistries(): RegistryReader {
  return {
    listRefs: vi.fn(async (ids?: readonly string[]) =>
      [
        { id: REG_ACTIVE, name: 'Активный реестр', archivedAt: null },
        { id: REG_ARCHIVED, name: 'Архивный реестр', archivedAt: '2026-01-01T00:00:00.000Z' },
      ].filter((ref) => !ids || ids.includes(ref.id)),
    ),
  } as unknown as RegistryReader;
}

describe('checkWorkflowRegistries (#636)', () => {
  it('возвращает пустой список, если порт не передан или ссылок на реестры нет', async () => {
    const doc = makeDocument();
    await expect(checkWorkflowRegistries(undefined, doc, TX)).resolves.toEqual([]);

    const registries = makeRegistries();
    await expect(checkWorkflowRegistries(registries, doc, TX)).resolves.toEqual([]);
    expect(registries.listRefs).not.toHaveBeenCalled();
  });

  it('принимает активные реестры в шагах add/update/delete и в событиях правил', async () => {
    const registries = makeRegistries();
    const doc = makeDocument({
      transitions: [
        {
          id: TR_ID,
          rules: {
            conditions: [],
            validators: [],
            steps: [
              {
                kind: 'add_registry_row',
                id: 's1',
                condition: null,
                registryId: REG_ACTIVE,
                writes: [],
              },
              {
                kind: 'for_each',
                id: 'fe1',
                condition: null,
                target: { subject: { kind: 'subtasks' }, where: [] },
                steps: [
                  {
                    kind: 'update_registry_row',
                    id: 's2',
                    condition: null,
                    registryId: REG_ACTIVE,
                    scope: 'all',
                    where: [],
                    match: 'all',
                    writes: [],
                  },
                ],
              },
            ],
          },
        },
      ] as unknown as WorkflowDocument['transitions'],
      actions: [
        {
          id: ACT_ID,
          rules: {
            conditions: [],
            validators: [],
            steps: [
              {
                kind: 'delete_registry_row',
                id: 's3',
                condition: null,
                registryId: REG_ACTIVE,
                scope: 'self',
                where: [],
                match: 'latest',
              },
            ],
          },
        },
      ] as unknown as WorkflowDocument['actions'],
      rules: [
        {
          id: RULE_ID,
          event: { kind: 'registry_row_created', registryId: REG_ACTIVE },
          steps: [],
        },
      ] as unknown as WorkflowDocument['rules'],
    });

    const problems = await checkWorkflowRegistries(registries, doc, TX);
    expect(problems).toEqual([]);
    expect(registries.listRefs).toHaveBeenCalledWith([REG_ACTIVE], TX);
  });

  it('репортит отсутствующий и архивный реестр в шагах и правилах', async () => {
    const registries = makeRegistries();
    const doc = makeDocument({
      transitions: [
        {
          id: TR_ID,
          rules: {
            conditions: [],
            validators: [],
            steps: [
              {
                kind: 'add_registry_row',
                id: 's1',
                condition: null,
                registryId: REG_MISSING,
                writes: [],
              },
            ],
          },
        },
      ] as unknown as WorkflowDocument['transitions'],
      actions: [
        {
          id: ACT_ID,
          rules: {
            conditions: [],
            validators: [],
            steps: [
              {
                kind: 'update_registry_row',
                id: 's2',
                condition: null,
                registryId: REG_ARCHIVED,
                scope: 'all',
                where: [],
                match: 'all',
                writes: [],
              },
            ],
          },
        },
      ] as unknown as WorkflowDocument['actions'],
      rules: [
        {
          id: 'rule-updated',
          event: { kind: 'registry_row_updated', registryId: REG_ARCHIVED },
          steps: [
            {
              kind: 'delete_registry_row',
              id: 's3',
              condition: null,
              registryId: REG_MISSING,
              scope: 'all',
              where: [],
              match: 'all',
            },
          ],
        },
        {
          id: 'rule-deleted',
          event: { kind: 'registry_row_deleted', registryId: REG_MISSING },
          steps: [],
        },
      ] as unknown as WorkflowDocument['rules'],
    });

    const problems = await checkWorkflowRegistries(registries, doc, TX);
    expect(problems).toEqual([
      {
        code: 'step_target_unsupported',
        severity: 'error',
        transitionId: TR_ID,
        detail: 'Реестр не найден или архивирован',
      },
      {
        code: 'step_target_unsupported',
        severity: 'error',
        actionId: ACT_ID,
        detail: 'Реестр не найден или архивирован',
      },
      {
        code: 'step_target_unsupported',
        severity: 'error',
        ruleId: 'rule-updated',
        detail: 'Реестр не найден или архивирован',
      },
      {
        code: 'step_target_unsupported',
        severity: 'error',
        ruleId: 'rule-updated',
        detail: 'Реестр события не найден или архивирован',
      },
      {
        code: 'step_target_unsupported',
        severity: 'error',
        ruleId: 'rule-deleted',
        detail: 'Реестр события не найден или архивирован',
      },
    ]);
  });
});
