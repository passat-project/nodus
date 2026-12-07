import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_REGISTRY_ACCESS, ErrorCode, type AuthUser } from '@nodus/contracts';

import type {
  TransactionClient,
  TransactionRunner,
} from '../../core/database/transaction-runner.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { FormulaCells } from '../custom-fields/ports/formula-cells.port.js';
import type { NumberIssue } from '../custom-fields/ports/number-issue.port.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import type { TaskRefReader } from '../tasks/ports/task-ref-reader.port.js';
import type { RegistryRecord } from './registries.repository.js';
import type { RegistryAccessService } from './registry-access.service.js';
import { assertFreshRegistryAllowsDelete } from './registry-rows-guards.js';
import type { RegistryRowsHydrator } from './registry-rows-hydrator.js';
import type { RegistryRowsQueryService } from './registry-rows-query.service.js';
import type { RegistryRowRecord, RegistryRowsRepository } from './registry-rows.repository.js';
import { RegistryRowsService } from './registry-rows.service.js';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const REG_ID = '00000000-0000-4000-8000-000000000010';
const ROW_ID = '00000000-0000-4000-8000-000000000020';
const USER_ID = '00000000-0000-4000-8000-000000000001';

const user: AuthUser = {
  id: USER_ID,
  email: 'user@nodus.by',
  displayName: 'Иван',
  permissions: [],
} as AuthUser;

/** Собирает фикстуру метаданных реестра для проверок режима `appendOnly`. */
function makeRegistry(overrides: Partial<RegistryRecord> = {}): RegistryRecord {
  return {
    id: REG_ID,
    name: 'Книга изменений',
    description: null,
    icon: null,
    color: null,
    accessJson: DEFAULT_REGISTRY_ACCESS as never,
    formJson: { fields: [] } as never,
    titleFieldId: null,
    code: 'change-book',
    appendOnly: true,
    customizedAt: null,
    catalogRevision: 1,
    archivedAt: null,
    createdBy: USER_ID,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/** Собирает минимальный сервис строк реестра для проверки запрета удаления при `appendOnly`. */
function makeDeleteService(registry: RegistryRecord, tx: Partial<TransactionClient> = {}) {
  const row: RegistryRowRecord = {
    id: ROW_ID,
    registryId: REG_ID,
    projectId: null,
    nodeId: null,
    taskId: null,
    letterId: null,
    customFields: {} as never,
    createdBy: USER_ID,
    createdAt: NOW,
    updatedAt: NOW,
  };
  const query = {
    requireRegistryAccess: vi.fn(async () => ({
      registry,
      viewer: { canView: true, canCreate: true, canEdit: true, canDelete: true, canManage: true },
    })),
  };
  const rowsRepo = {
    findById: vi.fn(async () => row),
    deleteById: vi.fn(async () => undefined),
  };
  const access = { isRowContextVisible: vi.fn(async () => true) };
  const txRunner = { run: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)) };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const formulaCells = { cleanupHost: vi.fn(async () => undefined) };

  const service = new RegistryRowsService(
    query as unknown as RegistryRowsQueryService,
    rowsRepo as unknown as RegistryRowsRepository,
    access as unknown as RegistryAccessService,
    {} as unknown as RegistryRowsHydrator,
    txRunner as unknown as TransactionRunner,
    eventBus as unknown as EventBus,
    {} as unknown as CustomFieldRegistry,
    formulaCells as unknown as FormulaCells,
    {} as unknown as NumberIssue,
    {} as unknown as ProjectReader,
    {} as unknown as TaskRefReader,
  );
  return { service, rowsRepo, txRunner, eventBus };
}

describe('RegistryRowsService — режим appendOnly (#557)', () => {
  it('deleteRow: отклоняет удаление строки в appendOnly-реестре с 409 REGISTRY_APPEND_ONLY', async () => {
    const { service, rowsRepo, txRunner, eventBus } = makeDeleteService(
      makeRegistry({ appendOnly: true }),
    );
    await expect(service.deleteRow(user, REG_ID, ROW_ID)).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_APPEND_ONLY,
      httpStatus: 409,
    });
    expect(txRunner.run).not.toHaveBeenCalled();
    expect(rowsRepo.deleteById).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('deleteRow: при конкурентном включении appendOnly в транзакции срабатывает TOCTOU-гвард (409)', async () => {
    const freshTx = {
      $queryRaw: vi.fn(async () => [{ archived_at: null, append_only: true }]),
    };
    const { service, rowsRepo, eventBus } = makeDeleteService(
      makeRegistry({ appendOnly: false }),
      freshTx as unknown as TransactionClient,
    );
    await expect(service.deleteRow(user, REG_ID, ROW_ID)).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_APPEND_ONLY,
      httpStatus: 409,
    });
    expect(rowsRepo.deleteById).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('assertFreshRegistryAllowsDelete: проверяет свежий appendOnly через fallback findUnique', async () => {
    const fallbackTx = {
      registry: {
        findUnique: vi.fn(async () => ({ archivedAt: null, appendOnly: true })),
      },
    };
    await expect(
      assertFreshRegistryAllowsDelete(
        fallbackTx as unknown as TransactionClient,
        makeRegistry({ appendOnly: false }),
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_APPEND_ONLY,
      httpStatus: 409,
    });
  });
});
