import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_REGISTRY_ACCESS,
  ErrorCode,
  REGISTRY_EVENTS,
  type AuthUser,
  type CustomFieldDefinition,
  type RegistryRow,
} from '@nodus/contracts';

import type { TransactionRunner } from '../../core/database/transaction-runner.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { FormulaCells } from '../custom-fields/ports/formula-cells.port.js';
import type { NumberIssue } from '../custom-fields/ports/number-issue.port.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import type { TaskRefReader } from '../tasks/ports/task-ref-reader.port.js';
import type { RegistryRecord } from './registries.repository.js';
import type { RegistryAccessService } from './registry-access.service.js';
import type { RegistryRowsHydrator } from './registry-rows-hydrator.js';
import type { RegistryRowsQueryService } from './registry-rows-query.service.js';
import type { RegistryRowRecord, RegistryRowsRepository } from './registry-rows.repository.js';
import { RegistryRowsService } from './registry-rows.service.js';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const REG_ID = '00000000-0000-4000-8000-000000000010';
const ROW_ID = '00000000-0000-4000-8000-000000000020';
const USER_ID = '00000000-0000-4000-8000-000000000001';
const FIELD_TEXT = '00000000-0000-4000-8000-000000000101';

const user = {
  id: USER_ID,
  email: 'user@nodus.by',
  displayName: 'Иван',
  permissions: [],
} as AuthUser;

/** Собирает изолированный `RegistryRowsService` для проверки `appendOnly` и `annulRow` (#557). */
function makeAnnulService(
  opts: { appendOnly?: boolean; annulled?: boolean; canAnnul?: boolean } = {},
) {
  const registry: RegistryRecord = {
    id: REG_ID,
    name: 'Журнал',
    description: null,
    icon: null,
    color: null,
    accessJson: DEFAULT_REGISTRY_ACCESS as never,
    formJson: { fields: [] } as never,
    titleFieldId: FIELD_TEXT,
    code: null,
    appendOnly: opts.appendOnly ?? false,
    customizedAt: null,
    catalogRevision: 0,
    archivedAt: null,
    createdBy: USER_ID,
    createdAt: NOW,
    updatedAt: NOW,
  };
  const row: RegistryRowRecord = {
    id: ROW_ID,
    registryId: REG_ID,
    projectId: null,
    nodeId: null,
    taskId: null,
    letterId: null,
    customFields: { [FIELD_TEXT]: 'Запись 1' } as never,
    annulledAt: opts.annulled ? NOW : null,
    annulledBy: opts.annulled ? USER_ID : null,
    annulReason: opts.annulled ? 'Уже аннулирована' : null,
    createdBy: USER_ID,
    createdAt: NOW,
    updatedAt: NOW,
  };
  const viewer = {
    canView: true,
    canCreate: true,
    canEdit: true,
    canDelete: true,
    canAnnul: opts.canAnnul ?? true,
    canManage: false,
  };
  const defs: CustomFieldDefinition[] = [
    {
      id: FIELD_TEXT,
      number: 1,
      type: 'text',
      name: 'Название',
      hint: null,
      settings: {},
      dictionary: null,
      defaultValue: null,
      defaultRefs: [],
      reportIndexed: false,
      isCompany: false,
      companyValue: null,
      bindings: {
        processTypeIds: [],
        projectTypeIds: [],
        nodeKindIds: [],
        registryIds: [REG_ID],
        employeeCard: false,
      },
      sortOrder: 0,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    },
  ];
  const rowsRepo = {
    findById: vi.fn(async () => row),
    lockForUpdate: vi.fn(async () => ({ id: ROW_ID })),
    annul: vi.fn(
      async (_id: string, data: { annulledAt: Date; annulledBy: string; annulReason: string }) => ({
        ...row,
        ...data,
      }),
    ),
    deleteById: vi.fn(async () => undefined),
  };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const service = new RegistryRowsService(
    {
      requireRegistryAccess: vi.fn(async () => ({ registry, viewer })),
    } as unknown as RegistryRowsQueryService,
    rowsRepo as unknown as RegistryRowsRepository,
    { isRowContextVisible: vi.fn(async () => true) } as unknown as RegistryAccessService,
    {
      hydrateMany: vi.fn(async (_u: AuthUser, _r: RegistryRecord, list: RegistryRowRecord[]) =>
        list.map((item): RegistryRow => ({
          id: item.id,
          registryId: item.registryId,
          projectId: null,
          nodeId: null,
          taskId: null,
          letterId: null,
          context: { project: null, node: null, task: null, letter: null },
          customFields: {},
          customFieldRefs: [],
          displayTitle: 'Запись 1',
          annulledAt: item.annulledAt?.toISOString() ?? null,
          annulledBy: null,
          annulReason: item.annulReason,
          createdBy: { id: USER_ID, displayName: 'Иван', avatarUrl: null },
          createdAt: NOW.toISOString(),
          updatedAt: NOW.toISOString(),
        })),
      ),
    } as unknown as RegistryRowsHydrator,
    {
      run: vi.fn(async <T>(fn: (tx: unknown) => Promise<T>) => fn({})),
    } as unknown as TransactionRunner,
    eventBus as unknown as EventBus,
    { definitions: vi.fn(async () => defs) } as unknown as CustomFieldRegistry,
    {
      lockedFieldIds: vi.fn(async () => new Set()),
      cleanupHost: vi.fn(async () => undefined),
    } as unknown as FormulaCells,
    {} as unknown as NumberIssue,
    {} as unknown as ProjectReader,
    {} as unknown as TaskRefReader,
  );
  return { service, rowsRepo, eventBus };
}

describe('RegistryRowsService: appendOnly и annulRow (#557)', () => {
  it('appendOnly запрещает deleteRow (409 REGISTRY_APPEND_ONLY)', async () => {
    const { service } = makeAnnulService({ appendOnly: true });
    await expect(service.deleteRow(user, REG_ID, ROW_ID)).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_APPEND_ONLY,
      httpStatus: 409,
    });
  });

  it('annulRow фиксирует причину и эмитит registry.row_annulled, без права — 403', async () => {
    const { service: denied } = makeAnnulService({ canAnnul: false });
    await expect(
      denied.annulRow(user, REG_ID, ROW_ID, { reason: 'Нет права' }),
    ).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });

    const { service, rowsRepo, eventBus } = makeAnnulService({ appendOnly: true });
    const dto = await service.annulRow(user, REG_ID, ROW_ID, { reason: 'Ошибочная запись' });
    expect(dto.annulReason).toBe('Ошибочная запись');
    expect(rowsRepo.annul).toHaveBeenCalledWith(
      ROW_ID,
      expect.objectContaining({ annulledBy: USER_ID, annulReason: 'Ошибочная запись' }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      REGISTRY_EVENTS.ROW_ANNULLED,
      expect.objectContaining({ registryId: REG_ID, rowId: ROW_ID, reason: 'Ошибочная запись' }),
      expect.anything(),
    );
  });

  it('аннулированная строка запрещает update и повторное annulRow (409 REGISTRY_ROW_ANNULLED)', async () => {
    const { service } = makeAnnulService({ annulled: true });
    await expect(
      service.update(user, REG_ID, ROW_ID, { customFields: { [FIELD_TEXT]: 'Правка' } }),
    ).rejects.toMatchObject({ code: ErrorCode.REGISTRY_ROW_ANNULLED, httpStatus: 409 });
    await expect(
      service.annulRow(user, REG_ID, ROW_ID, { reason: 'Повтор' }),
    ).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_ROW_ANNULLED,
      httpStatus: 409,
    });
  });
});
