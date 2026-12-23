import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_REGISTRY_ACCESS, type AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { OrgStructureReader } from '../../core/ports/org-structure.port.js';
import type { RoleMembershipReader } from '../../core/ports/role-membership.port.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { NumberIssue } from '../custom-fields/ports/number-issue.port.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import type { TaskRefReader } from '../tasks/ports/task-ref-reader.port.js';
import { RegistryStepWriterProvider } from './providers/registry-step-writer.provider.js';
import type { RegistriesRepository, RegistryRecord } from './registries.repository.js';
import { RegistryAccessService } from './registry-access.service.js';
import type { RegistryRowsRepository } from './registry-rows.repository.js';

const USER_ID = '00000000-0000-4000-8000-000000000001';
const REG_ID = '00000000-0000-4000-8000-000000000010';
const FIELD_ID = '00000000-0000-4000-8000-000000000101';
const PROJ_ID = '00000000-0000-4000-8000-000000000030';
const TASK_ID = '00000000-0000-4000-8000-000000000040';

const USER: AuthUser = {
  id: USER_ID,
  email: 'u@nodus.by',
  displayName: 'Иван',
  permissions: [],
} as AuthUser;

/** Покрытие закалки реестров Волны 8A: эпохи кэша, батч видимости и I10-флаг в шагах. */
describe('Wave 8A: закалка реестров (cacheEpoch, batch visibility, I10 step writer)', () => {
  it('cacheEpoch предотвращает отравление кэша устаревшим in-flight и resolveVisibilityFilterMany работает батчем', async () => {
    const roles = { effectiveRoleIds: vi.fn(async () => []) };
    const org = { departmentOf: vi.fn(async () => null) };
    let resolveFirst!: (val: { hiddenProjectIds: string[] }) => void;
    let call = 0;
    const projects = {
      viewScopeFor: vi.fn(() => {
        call += 1;
        if (call === 1) {
          return new Promise<{ hiddenProjectIds: string[] }>((r) => {
            resolveFirst = r;
          });
        }
        return Promise.resolve({ hiddenProjectIds: [PROJ_ID] });
      }),
      freshViewScopeFor: vi.fn(async () => ({ hiddenProjectIds: [PROJ_ID] })),
    };
    const tasks = {
      visibleForMany: vi.fn(async () => new Set<string>()),
      visibleFor: vi.fn(async () => true),
    };
    const rowsRepo = {
      distinctContextIds: vi.fn(async () => ({
        taskIds: [],
        letterIds: [],
        orphanNodeIds: [],
      })),
      distinctContextIdsMany: vi.fn(async () => ({
        taskIds: [TASK_ID],
        letterIds: [],
        orphanNodeIds: [],
      })),
    };
    const svc = new RegistryAccessService(
      roles as unknown as RoleMembershipReader,
      org as unknown as OrgStructureReader,
      projects as unknown as ProjectReader,
      tasks as unknown as TaskRefReader,
      undefined,
      undefined,
      rowsRepo as unknown as RegistryRowsRepository,
    );

    const p1 = svc.resolveVisibilityFilter(USER, { registryId: REG_ID });
    svc.invalidateCache();
    resolveFirst({ hiddenProjectIds: [] });
    await p1;

    const freshAfterInvalidate = await svc.resolveVisibilityFilter(USER, { registryId: REG_ID });
    expect(freshAfterInvalidate.hiddenProjectIds).toEqual([PROJ_ID]);

    const batch = await svc.resolveVisibilityFilterMany(USER, [REG_ID, 'reg-2'], { fresh: true });
    expect(batch.hiddenProjectIds).toEqual([PROJ_ID]);
    expect(batch.hiddenTaskIds).toEqual([TASK_ID]);
    expect(rowsRepo.distinctContextIdsMany).toHaveBeenCalledTimes(1);
  });

  it('RegistryStepWriterProvider отклоняет операции с 404 при выключенном фичефлаге registries (I10)', async () => {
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
      createdBy: USER_ID,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const provider = new RegistryStepWriterProvider(
      { findById: vi.fn(async () => registry) } as unknown as RegistriesRepository,
      {} as unknown as RegistryRowsRepository,
      { emit: vi.fn(async () => undefined) } as unknown as EventBus,
      {} as unknown as CustomFieldRegistry,
      {} as unknown as NumberIssue,
      {} as unknown as ProjectReader,
      undefined,
      undefined,
      { isEnabled: vi.fn(async () => false) } as never,
    );
    const tx = {} as TransactionClient;
    const ctx = {
      hostKind: 'task' as const,
      hostId: TASK_ID,
      projectId: PROJ_ID,
      nodeId: null,
      taskId: TASK_ID,
      letterId: null,
      actorId: USER_ID,
      via: {
        kind: 'step' as const,
        buttonKind: 'action' as const,
        buttonId: TASK_ID,
        buttonName: 'Кнопка',
        sourceKind: 'task' as const,
        sourceId: TASK_ID,
        actorId: USER_ID,
        cascade: false,
      },
    };
    await expect(
      provider.addRowFromStep(tx, {
        registryId: REG_ID,
        values: { [FIELD_ID]: 'Тест' },
        context: ctx,
      }),
    ).rejects.toMatchObject({ httpStatus: 404 });
    await expect(
      provider.updateMatchingRowsFromStep(tx, {
        registryId: REG_ID,
        scope: 'all',
        where: [],
        match: 'all',
        values: { [FIELD_ID]: 'X' },
        context: ctx,
      }),
    ).rejects.toMatchObject({ httpStatus: 404 });
    await expect(
      provider.deleteMatchingRowsFromStep(tx, {
        registryId: REG_ID,
        scope: 'all',
        where: [],
        match: 'all',
        context: ctx,
      }),
    ).rejects.toMatchObject({ httpStatus: 404 });
  });
});
