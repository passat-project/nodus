import { describe, expect, it, vi } from 'vitest';

import type {
  TransactionClient,
  TransactionRunner,
} from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';
import type { ProjectParticipantsRepository } from '../project-participants.repository.js';
import type { ProjectsRepository } from '../projects.repository.js';
import { ProjectWorkflowAdapter } from './project-workflow.adapter.js';

const TX = {} as TransactionClient;

describe('ProjectWorkflowAdapter: migrateStage, restateStage, countByStages, numberTarget, peopleOfRoles (#856)', () => {
  function setup() {
    const project = {
      id: 'p1',
      name: 'Договор',
      typeId: 'pt1',
      workflowId: 'wf1',
      stageId: 'st-old',
      systemState: 'active',
      status: 'active',
      visibility: 'open',
      managerId: 'u-mgr',
      assistantIds: ['u-asst'],
      portfolioId: 'grp1',
      endsAt: null,
      completedAt: null,
      archivedAt: null,
      customFields: { f1: 'val' },
    };
    const projects = {
      findById: vi.fn(async () => project),
      lockForUpdate: vi.fn(async () => project),
      update: vi.fn(async () => ({ ...project, stageId: 'st-new', systemState: 'closed' })),
      countByStages: vi.fn(async () => ({ 'st-old': 2 })),
      byStagePage: vi.fn(async () => [{ id: 'p1' }]),
      restateStage: vi.fn(async () => 3),
    };
    const participants = {
      rowsOfProject: vi.fn(async () => [{ userId: 'u-asst', source: 'assistant' }]),
    };
    const profiles = { filterActiveUserIds: vi.fn(async (ids: readonly string[]) => [...ids]) };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const txRunner = {
      run: vi.fn(async <T>(fn: (tx: TransactionClient) => Promise<T>) => fn(TX)),
    };
    const customFields = {
      definitions: vi.fn(async () => []),
      prepareUpdate: vi.fn(async () => ({ next: {}, changes: [] })),
    };
    const formulaCells = { lockedFieldIds: vi.fn(async () => new Set<string>()) };
    const formulaRecalc = {
      recalcProjectCells: vi.fn(async () => undefined),
      recalcProjectAfterValuesChange: vi.fn(async () => undefined),
    };

    const adapter = new ProjectWorkflowAdapter(
      projects as unknown as ProjectsRepository,
      participants as unknown as ProjectParticipantsRepository,
      txRunner as unknown as TransactionRunner,
      eventBus as unknown as EventBus,
      customFields as unknown as CustomFieldRegistry,
      formulaCells as unknown as FormulaCells,
      formulaRecalc as unknown as ProjectFormulaRecalcService,
      profiles as unknown as UserProfileReader,
    );
    return { adapter, projects, eventBus };
  }

  it('peopleOfRoles, countByStages, restateStage, migrateStage и numberTarget работают по контракту адаптера', async () => {
    const { adapter, projects, eventBus } = setup();

    expect(await adapter.peopleOfRoles(TX, 'p1', ['manager', 'assistant'])).toEqual([
      'u-mgr',
      'u-asst',
    ]);
    expect(await adapter.countByStages(['st-old'], TX)).toEqual({ 'st-old': 2 });
    expect(await adapter.restateStage('st-old', 'closed')).toBe(3);

    const moved = await adapter.migrateStage('st-old', {
      id: 'st-new',
      name: 'Завершён',
      systemState: 'closed',
      outcome: 'success',
    });
    expect(moved).toBe(1);
    expect(projects.update).toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalled();

    const target = await adapter.numberTarget(TX, 'p1');
    expect(target).toMatchObject({
      host: 'project',
      typeId: 'pt1',
      portfolioId: 'grp1',
      sources: { self: { f1: 'val' } },
    });

    await adapter.applyNumbers(TX, 'p1', 'u-mgr', { f2: '100-1' });
    expect(projects.update).toHaveBeenCalledWith(
      TX,
      'p1',
      expect.objectContaining({ customFields: { f1: 'val', f2: '100-1' } }),
    );
  });
});
