import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_REGISTRY_ACCESS, REGISTRY_EVENTS, type AutomationVia } from '@nodus/contracts';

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

const CTX = {
  hostKind: 'task' as const,
  hostId: VIA.sourceId,
  projectId: '00000000-0000-4000-8000-000000000030',
  nodeId: null,
  taskId: VIA.sourceId,
  letterId: null,
  actorId: VIA.actorId,
  via: VIA,
};

function makeProvider(
  opts: { rows?: RegistryRowRecord[]; visibleForeign?: boolean; withAccess?: boolean } = {},
) {
  const registry: RegistryRecord = {
    id: REG_ID,
    name: 'Журнал',
    description: null,
    icon: null,
    color: null,
    accessJson: DEFAULT_REGISTRY_ACCESS as never,
    formJson: { fields: [] } as never,
    titleFieldId: FIELD_ID,
    code: null,
    appendOnly: false,
    customizedAt: null,
    catalogRevision: 0,
    archivedAt: null,
    createdBy: VIA.actorId,
    createdAt: NOW,
    updatedAt: NOW,
  };
  const list = opts.rows ?? [];
  const registries = { findById: vi.fn(async () => registry) };
  const rows = {
    create: vi.fn(async (data: Record<string, unknown>) => ({
      ...data,
      createdAt: NOW,
      updatedAt: NOW,
    })),
    findById: vi.fn(
      async (_regId: string, rowId: string) => list.find((r) => r.id === rowId) ?? null,
    ),
    findActiveInScope: vi.fn(async () => list),
    updateCustomFields: vi.fn(async (id: string, cf: unknown) => ({ id, customFields: cf })),
    deleteById: vi.fn(async () => undefined),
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
  const access =
    opts.withAccess === false
      ? undefined
      : { isRowContextVisible: vi.fn(async () => opts.visibleForeign ?? true) };

  const provider = new RegistryStepWriterProvider(
    registries as unknown as RegistriesRepository,
    rows as unknown as RegistryRowsRepository,
    eventBus as unknown as EventBus,
    cfRegistry as unknown as CustomFieldRegistry,
    numbering as unknown as NumberIssue,
    projects as unknown as ProjectReader,
    undefined,
    access as never,
  );
  return { provider, rows, eventBus, access };
}

function makeRow(id: string, value: string): RegistryRowRecord {
  return {
    id,
    registryId: REG_ID,
    projectId: CTX.projectId,
    nodeId: null,
    taskId: null,
    letterId: null,
    customFields: { [FIELD_ID]: value },
    createdBy: VIA.actorId,
    createdAt: NOW,
    updatedAt: NOW,
  } as unknown as RegistryRowRecord;
}

describe('RegistryStepWriterProvider (#636)', () => {
  it('addRowFromStep: создаёт строку с контекстом хоста и эмитит событие с via', async () => {
    const { provider, rows, eventBus } = makeProvider();
    const res = await provider.addRowFromStep({} as TransactionClient, {
      registryId: REG_ID,
      values: { [FIELD_ID]: 'Запись шага' },
      context: CTX,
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

  it('updateMatchingRowsFromStep: обновляет последнюю подходящую строку по условиям (match=latest)', async () => {
    const row1 = makeRow('00000000-0000-4000-8000-000000000021', 'Черновик');
    const row2 = makeRow('00000000-0000-4000-8000-000000000022', 'Черновик');
    const { provider, rows, eventBus } = makeProvider({ rows: [row1, row2] });

    const res = await provider.updateMatchingRowsFromStep({} as TransactionClient, {
      registryId: REG_ID,
      scope: 'project',
      where: [{ fieldId: FIELD_ID, op: 'eq', value: 'Черновик' }],
      match: 'latest',
      values: { [FIELD_ID]: 'Утверждено' },
      context: CTX,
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

  it('updateMatchingRowsFromStep: находит конкретную строку по ссылке из поля записи (scope=ref_field)', async () => {
    const row1 = makeRow('00000000-0000-4000-8000-000000000021', 'А');
    const row2 = makeRow('00000000-0000-4000-8000-000000000022', 'Б');
    const { provider, rows } = makeProvider({ rows: [row1, row2] });

    const res = await provider.updateMatchingRowsFromStep({} as TransactionClient, {
      registryId: REG_ID,
      scope: 'ref_field',
      refRowId: row2.id,
      where: [],
      match: 'latest',
      values: { [FIELD_ID]: 'Аннулировано' },
      context: CTX,
    });
    expect(res).toHaveLength(1);
    expect(res[0]?.id).toBe(row2.id);
    expect(rows.findById).toHaveBeenCalledWith(REG_ID, row2.id, expect.anything());
  });

  it('deleteMatchingRowsFromStep: удаляет подходящие строки и эмитит registry.row_deleted с via', async () => {
    const row1 = makeRow('00000000-0000-4000-8000-000000000021', 'Удалить');
    const row2 = makeRow('00000000-0000-4000-8000-000000000022', 'Оставить');
    const { provider, rows, eventBus } = makeProvider({ rows: [row1, row2] });

    const res = await provider.deleteMatchingRowsFromStep({} as TransactionClient, {
      registryId: REG_ID,
      scope: 'all',
      where: [{ fieldId: FIELD_ID, op: 'eq', value: 'Удалить' }],
      match: 'all',
      context: CTX,
    });
    expect(res).toHaveLength(1);
    expect(res[0]?.id).toBe(row1.id);
    expect(rows.deleteById).toHaveBeenCalledWith(row1.id, expect.anything());
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      REGISTRY_EVENTS.ROW_DELETED,
      expect.objectContaining({ rowId: row1.id, via: VIA }),
      expect.anything(),
    );
  });

  it('соблюдает изоляцию чужого проекта, keyset-проход по страницам и потолок STEP_LIMITS.records', async () => {
    const foreignRow = {
      ...makeRow('00000000-0000-4000-8000-000000000099', 'Удалить'),
      projectId: '00000000-0000-4000-8000-000000000999',
    };
    const { provider: isolated, rows: rowsIso } = makeProvider({ rows: [foreignRow] });
    // ref_field и scope='all' не трогают строку из чужого проекта.
    expect(
      await isolated.deleteMatchingRowsFromStep({} as TransactionClient, {
        registryId: REG_ID,
        scope: 'ref_field',
        refRowId: foreignRow.id,
        where: [],
        match: 'latest',
        context: CTX,
      }),
    ).toEqual([]);
    expect(
      await isolated.deleteMatchingRowsFromStep({} as TransactionClient, {
        registryId: REG_ID,
        scope: 'all',
        where: [{ fieldId: FIELD_ID, op: 'eq', value: 'Удалить' }],
        match: 'all',
        context: CTX,
      }),
    ).toEqual([]);
    expect(rowsIso.deleteById).not.toHaveBeenCalled();

    // Потолок > STEP_LIMITS.records (100) отклоняет массовое удаление с too_many_records.
    const tooMany = Array.from({ length: 101 }, (_, i) =>
      makeRow(`00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, 'Удалить'),
    );
    const { provider: capped } = makeProvider({ rows: tooMany });
    await expect(
      capped.deleteMatchingRowsFromStep({} as TransactionClient, {
        registryId: REG_ID,
        scope: 'all',
        where: [{ fieldId: FIELD_ID, op: 'eq', value: 'Удалить' }],
        match: 'all',
        context: CTX,
      }),
    ).rejects.toMatchObject({ details: { reason: 'too_many_records' } });
  });

  it('кросс-задачный поиск в том же проекте: видимая задача A разрешена, скрытая или без access — блокируется', async () => {
    const rowFromTaskA = {
      ...makeRow('00000000-0000-4000-8000-000000000077', 'Черновик'),
      taskId: '00000000-0000-4000-8000-000000000051',
    };
    const lookup = {
      registryId: REG_ID,
      scope: 'project' as const,
      where: [{ fieldId: FIELD_ID, op: 'eq' as const, value: 'Черновик' }],
      match: 'latest' as const,
      values: { [FIELD_ID]: 'Утверждено' },
      context: CTX,
    };

    // Видимая задача A в том же проекте → строка находится и обновляется (в т.ч. через ref_field).
    const ok = makeProvider({ rows: [rowFromTaskA], visibleForeign: true });
    expect(
      (await ok.provider.updateMatchingRowsFromStep({} as TransactionClient, lookup)).map(
        (r) => r.id,
      ),
    ).toEqual([rowFromTaskA.id]);
    expect(ok.access?.isRowContextVisible).toHaveBeenCalledWith(
      rowFromTaskA,
      { id: CTX.actorId, permissions: [] },
      { fresh: true },
    );
    expect(
      (
        await ok.provider.updateMatchingRowsFromStep({} as TransactionClient, {
          ...lookup,
          scope: 'ref_field',
          refRowId: rowFromTaskA.id,
          where: [],
        })
      ).map((r) => r.id),
    ).toEqual([rowFromTaskA.id]);

    // Скрытая/конфиденциальная задача A → 0 строк; без RegistryAccessService → fail-closed 0 строк.
    const hidden = makeProvider({ rows: [rowFromTaskA], visibleForeign: false });
    expect(
      await hidden.provider.updateMatchingRowsFromStep({} as TransactionClient, lookup),
    ).toEqual([]);
    const noAccess = makeProvider({ rows: [rowFromTaskA], withAccess: false });
    expect(
      await noAccess.provider.updateMatchingRowsFromStep({} as TransactionClient, lookup),
    ).toEqual([]);
  });

  it('scope=all и scope=ref_field из проекта не затрагивают общепортальные строки', async () => {
    const row = { ...makeRow('00000000-0000-4000-8000-000000000088', 'Публ'), projectId: null };
    const { provider, rows } = makeProvider({ rows: [row] });
    const base = {
      registryId: REG_ID,
      where: [],
      match: 'all' as const,
      values: { [FIELD_ID]: 'X' },
      context: CTX,
    };
    const tx = {} as TransactionClient;
    expect(await provider.updateMatchingRowsFromStep(tx, { ...base, scope: 'all' })).toEqual([]);
    expect(
      await provider.updateMatchingRowsFromStep(tx, {
        ...base,
        scope: 'ref_field',
        refRowId: row.id,
      }),
    ).toEqual([]);
    expect(rows.updateCustomFields).not.toHaveBeenCalled();
  });
});
