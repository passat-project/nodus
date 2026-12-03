import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_REGISTRY_ACCESS,
  ErrorCode,
  REGISTRY_EVENTS,
  type AutomationVia,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { NumberIssue } from '../../custom-fields/ports/number-issue.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { RegistriesRepository, RegistryRecord } from '../registries.repository.js';
import type { RegistryRowRecord, RegistryRowsRepository } from '../registry-rows.repository.js';
import { RegistryStepWriterProvider } from './registry-step-writer.provider.js';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const REG_ID = '00000000-0000-4000-8000-000000000010';
const FIELD_ID = '00000000-0000-4000-8000-000000000101';
const VIA = {
  kind: 'step',
  buttonKind: 'transition',
  buttonId: '00000000-0000-4000-8000-000000000099',
  buttonName: 'Утвердить',
  sourceKind: 'task',
  sourceId: '00000000-0000-4000-8000-000000000050',
  actorId: '00000000-0000-4000-8000-000000000001',
  cascade: false,
} as const satisfies AutomationVia;

function makeProvider(opts: { appendOnly?: boolean; rows?: RegistryRowRecord[] } = {}) {
  const registry: RegistryRecord = {
    id: REG_ID,
    name: 'Журнал',
    description: null,
    icon: null,
    color: null,
    appendOnly: opts.appendOnly ?? false,
    accessJson: DEFAULT_REGISTRY_ACCESS as never,
    formJson: { fields: [] } as never,
    titleFieldId: FIELD_ID,
    archivedAt: null,
    createdBy: VIA.actorId,
    createdAt: NOW,
    updatedAt: NOW,
  };
  const registries = { findById: vi.fn(async () => registry) };
  const rows = {
    create: vi.fn(async (data: Record<string, unknown>) => ({
      ...data,
      createdAt: NOW,
      updatedAt: NOW,
      voidedAt: null,
      voidedById: null,
      voidReason: null,
    })),
    findActiveInScope: vi.fn(async () => opts.rows ?? []),
    updateCustomFields: vi.fn(async (id: string, cf: unknown) => ({ id, customFields: cf })),
  };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const cfRegistry = {
    definitions: vi.fn(async () => []),
    prepareCreate: vi.fn(async ({ input }: { input: Record<string, unknown> }) => input),
    prepareUpdate: vi.fn(
      async ({
        current,
        patch,
      }: {
        current: Record<string, unknown>;
        patch: Record<string, unknown>;
      }) => ({
        next: { ...current, ...patch },
        changes: Object.keys(patch).map((fieldId) => ({ fieldId })),
      }),
    ),
  };
  const numbering = {
    planOnCreate: vi.fn(async () => ({ ok: true, issue: vi.fn(async () => ({})) })),
  };
  const projects = { numberContext: vi.fn(async () => ({ projects: [], nodes: [] })) };

  const provider = new RegistryStepWriterProvider(
    registries as unknown as RegistriesRepository,
    rows as unknown as RegistryRowsRepository,
    eventBus as unknown as EventBus,
    cfRegistry as unknown as CustomFieldRegistry,
    numbering as unknown as NumberIssue,
    projects as unknown as ProjectReader,
  );
  return { provider, rows, eventBus };
}

describe('RegistryStepWriterProvider (#636)', () => {
  it('addRowFromStep: создаёт строку с контекстом хоста и эмитит событие с via', async () => {
    const { provider, rows, eventBus } = makeProvider();
    const res = await provider.addRowFromStep({} as TransactionClient, {
      registryId: REG_ID,
      values: { [FIELD_ID]: 'Запись шага' },
      context: {
        hostKind: 'task',
        hostId: VIA.sourceId,
        projectId: '00000000-0000-4000-8000-000000000030',
        nodeId: null,
        taskId: VIA.sourceId,
        letterId: null,
        actorId: VIA.actorId,
        via: VIA,
      },
    });
    expect(res.id).toBeTruthy();
    expect(rows.create).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      REGISTRY_EVENTS.ROW_CREATED,
      expect.objectContaining({ registryId: REG_ID, via: VIA }),
      expect.objectContaining({ actorId: VIA.actorId }),
    );
  });

  it('updateMatchingRowsFromStep: запрещён для appendOnly реестра (409)', async () => {
    const { provider } = makeProvider({ appendOnly: true });
    await expect(
      provider.updateMatchingRowsFromStep({} as TransactionClient, {
        registryId: REG_ID,
        scope: 'project',
        where: [],
        match: 'latest',
        values: { [FIELD_ID]: 'X' },
        context: {
          hostKind: 'task',
          hostId: VIA.sourceId,
          projectId: '00000000-0000-4000-8000-000000000030',
          nodeId: null,
          taskId: VIA.sourceId,
          letterId: null,
          actorId: VIA.actorId,
          via: VIA,
        },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.REGISTRY_APPEND_ONLY, httpStatus: 409 });
  });

  it('updateMatchingRowsFromStep: обновляет последнюю подходящую строку (match=latest)', async () => {
    const row1 = {
      id: '00000000-0000-4000-8000-000000000021',
      registryId: REG_ID,
      projectId: '00000000-0000-4000-8000-000000000030',
      nodeId: null,
      taskId: null,
      letterId: null,
      customFields: { [FIELD_ID]: 'Черновик' },
      createdBy: VIA.actorId,
      createdAt: NOW,
      updatedAt: NOW,
      voidedAt: null,
      voidedById: null,
      voidReason: null,
    } as unknown as RegistryRowRecord;
    const row2 = { ...row1, id: '00000000-0000-4000-8000-000000000022' } as RegistryRowRecord;
    const { provider, rows, eventBus } = makeProvider({ rows: [row1, row2] });

    const res = await provider.updateMatchingRowsFromStep({} as TransactionClient, {
      registryId: REG_ID,
      scope: 'project',
      where: [{ kind: 'field', field: `cf.${FIELD_ID}`, op: 'eq', value: 'Черновик' }],
      match: 'latest',
      values: { [FIELD_ID]: 'Утверждено' },
      context: {
        hostKind: 'task',
        hostId: VIA.sourceId,
        projectId: '00000000-0000-4000-8000-000000000030',
        nodeId: null,
        taskId: VIA.sourceId,
        letterId: null,
        actorId: VIA.actorId,
        via: VIA,
      },
    });
    expect(res).toHaveLength(1);
    expect(res[0]?.id).toBe(row1.id);
    expect(rows.updateCustomFields).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      REGISTRY_EVENTS.ROW_UPDATED,
      expect.objectContaining({ rowId: row1.id, via: VIA }),
      expect.anything(),
    );
  });
});
