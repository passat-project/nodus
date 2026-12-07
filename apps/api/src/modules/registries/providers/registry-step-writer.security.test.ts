import { describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { RegistryRecord } from '../registries.repository.js';
import { RegistryStepWriterProvider } from './registry-step-writer.provider.js';

/** Security-тесты шагов реестров: фильтрация `userValues` по `formJson` (#557). */

const REG_ID = '00000000-0000-4000-8000-000000000001';
const F_VISIBLE = '00000000-0000-4000-8000-000000000011';
const F_HIDDEN = '00000000-0000-4000-8000-000000000012';
const F_STEP_LOCKED = '00000000-0000-4000-8000-000000000013';
const ACTOR_ID = '00000000-0000-4000-8000-0000000000a1';

const REGISTRY: RegistryRecord = {
  id: REG_ID,
  code: null,
  name: 'Тестовый реестр',
  description: null,
  icon: null,
  color: null,
  accessJson: {},
  formJson: {
    fields: [
      { fieldId: F_VISIBLE, state: 'optional' },
      { fieldId: F_HIDDEN, state: 'hidden' },
      { fieldId: F_STEP_LOCKED, state: 'optional' },
    ],
  },
  titleFieldId: null,
  appendOnly: false,
  customizedAt: null,
  catalogRevision: 0,
  createdBy: ACTOR_ID,
  createdAt: new Date(),
  updatedAt: new Date(),
  archivedAt: null,
};

const CTX = {
  hostKind: 'node' as const,
  hostId: '00000000-0000-4000-8000-0000000000b1',
  projectId: '00000000-0000-4000-8000-0000000000c1',
  nodeId: '00000000-0000-4000-8000-0000000000b1',
  taskId: null,
  letterId: null,
  actorId: ACTOR_ID,
  actorPermissions: [],
  via: {
    kind: 'step' as const,
    buttonKind: 'action' as const,
    buttonId: '00000000-0000-4000-8000-0000000000d1',
    buttonName: 'Создать',
    sourceKind: 'node' as const,
    sourceId: '00000000-0000-4000-8000-0000000000b1',
    actorId: ACTOR_ID,
    cascade: false,
  },
};

describe('RegistryStepWriterProvider security (#557)', () => {
  it('отбрасывает скрытые и зарезервированные в step.writes поля из userValues', async () => {
    const prepareCreate = vi.fn(async ({ input }: { input: Record<string, unknown> }) => input);
    const provider = new RegistryStepWriterProvider(
      { findById: vi.fn(async () => REGISTRY) } as never,
      {
        create: vi.fn(async (data: { id: string }) => ({ id: data.id })),
      } as never,
      { emit: vi.fn(async () => undefined) } as never,
      {
        definitions: vi.fn(async (): Promise<CustomFieldDefinition[]> => []),
        prepareCreate,
      } as never,
      {
        planOnCreate: vi.fn(async () => ({ ok: true, issue: vi.fn(async () => ({})) })),
      } as never,
      { numberContext: vi.fn(async () => ({ projects: [], nodes: [] })) } as never,
    );

    await provider.addRowFromStep({} as TransactionClient, {
      registryId: REG_ID,
      values: {},
      userValues: {
        [F_VISIBLE]: 'Разрешённое',
        [F_HIDDEN]: 'Скрытое-атака',
        [F_STEP_LOCKED]: 'Подмена-ссылки',
      },
      lockedFieldIds: [F_STEP_LOCKED],
      context: CTX,
    });

    expect(prepareCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        input: { [F_VISIBLE]: 'Разрешённое' },
      }),
      expect.anything(),
    );
  });
});
