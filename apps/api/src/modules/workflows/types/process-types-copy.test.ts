import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, CreateProcessTypeBody } from '@nodus/contracts';

import { ProcessTypesService } from './process-types.service.js';

const TX = { tx: true };
const USER = { id: 'u1', permissions: ['workflow.manage'] } as unknown as AuthUser;

describe('ProcessTypesService: копирование config основы (BIZ-10)', () => {
  it('переносит настройки creation и card из основы в новый скопированный тип', async () => {
    const baseConfig = {
      access: { view: null, create: null },
      creation: {
        excludedProjectTypeIds: ['33333333-3333-4333-8333-333333333333'],
        folderKindId: null,
        withoutProject: false,
      },
      card: { hiddenBlocks: ['chat'], roleLabels: { creator: 'Заявитель' } },
      defaultTabs: [],
    };
    const repo = {
      findLiveByName: vi.fn(async () => null),
      maxSortOrder: vi.fn(async () => 1),
      createType: vi.fn(async (_tx: unknown, data: Record<string, unknown>) => ({
        id: 'new-type',
        isSystem: false,
        config: {},
        ...data,
      })),
      updateConfig: vi.fn(async () => void 0),
      findById: vi.fn(async () => ({
        id: 'src-type',
        name: 'Src',
        category: 'task',
        code: 'custom-src',
        archivedAt: null,
        config: baseConfig,
      })),
      seriesRefs: vi.fn(async () => []),
      attachToDefaultScheme: vi.fn(async () => void 0),
      workflowIdOf: vi.fn(async () => 'wf-src'),
      copyWorkflow: vi.fn(async () => 'wf-copy'),
      copyTypeBindings: vi.fn(async () => void 0),
    };
    const workflows = {
      load: vi.fn(async () => ({ id: 'wf-src', stages: [], transitions: [] })),
      creationOf: vi.fn(async () => null),
      creationAndBranchesOf: vi.fn(async () => ({ creation: null, startBranches: [] })),
    };
    const service = new ProcessTypesService(
      { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn(TX)) } as never,
      repo as never,
      workflows as never,
      { has: vi.fn(() => true) } as never,
      { emit: vi.fn(async () => void 0) } as never,
      { effectiveRoles: vi.fn(async () => []) } as never,
      { liveProjectTypeIds: vi.fn(async () => []) } as never,
    );

    const body: CreateProcessTypeBody = {
      name: 'Копия',
      category: 'task',
      icon: 'file-text',
      color: 'info',
      base: { kind: 'copy', typeId: 'src-type' },
    };
    await service.create(USER, body);

    expect(repo.findById).toHaveBeenCalledWith('src-type', TX);
    expect(repo.workflowIdOf).toHaveBeenCalledWith('src-type', TX);
    expect(repo.copyWorkflow).toHaveBeenCalledWith(
      TX,
      expect.anything(),
      expect.objectContaining({
        sourceTypeId: 'src-type',
        targetTypeId: 'new-type',
      }),
    );
    expect(repo.updateConfig).toHaveBeenCalledWith(
      TX,
      'new-type',
      expect.objectContaining({
        creation: expect.objectContaining({
          excludedProjectTypeIds: baseConfig.creation.excludedProjectTypeIds,
          withoutProject: false,
        }),
        card: expect.objectContaining({
          hiddenBlocks: ['chat'],
          roleLabels: { creator: 'Заявитель' },
        }),
      }),
      { markCustomized: false },
    );
  });
});
