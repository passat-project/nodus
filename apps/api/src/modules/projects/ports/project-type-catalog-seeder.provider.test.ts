import { describe, expect, it, vi } from 'vitest';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { ProjectTypeCatalogSeederProvider } from './project-type-catalog-seeder.provider.js';

const CONTRACT_TYPE_ID = '11111111-1111-4111-8111-111111111111';
const KIND_ID = '33333333-3333-4333-8333-333333333307';
const FIELD_ID = '63800000-0000-4000-8000-000000000001';
const REG_ID = '63800000-0000-4000-8200-000000000001';

/** Тесты «засева один раз» типов проектов (ADR-0021, #638). */
describe('ProjectTypeCatalogSeederProvider', () => {
  it('пропускает настроенный вручную тип (customizedAt !== null) и уже засеянную ревизию', async () => {
    const tx = {} as TransactionClient;
    const applyCatalogRevision = vi.fn(async () => undefined);
    const ensureBindings = vi.fn(async () => undefined);
    const findCatalogSeedStateByCode = vi.fn();
    const provider = new ProjectTypeCatalogSeederProvider(
      { findCatalogSeedStateByCode, applyCatalogRevision, liveProjectTypeIds: vi.fn() } as never,
      { definitions: vi.fn(async () => [{ id: FIELD_ID }]), ensureBindings } as never,
    );

    findCatalogSeedStateByCode.mockResolvedValueOnce({
      id: CONTRACT_TYPE_ID,
      customizedAt: new Date(),
      catalogRevision: 1,
    });
    expect(await provider.seedCatalogProjectType(tx, { code: 'contract', revision: 2 })).toBe(
      false,
    );
    expect(applyCatalogRevision).not.toHaveBeenCalled();

    findCatalogSeedStateByCode.mockResolvedValueOnce({
      id: CONTRACT_TYPE_ID,
      customizedAt: null,
      catalogRevision: 2,
    });
    expect(await provider.seedCatalogProjectType(tx, { code: 'contract', revision: 2 })).toBe(
      false,
    );

    findCatalogSeedStateByCode.mockResolvedValueOnce({
      id: CONTRACT_TYPE_ID,
      customizedAt: null,
      catalogRevision: 1,
    });
    expect(
      await provider.seedCatalogProjectType(tx, {
        code: 'contract',
        revision: 2,
        fieldIds: [FIELD_ID],
        folderTree: [
          {
            id: 'node_1',
            parentId: null,
            kindId: KIND_ID,
            name: 'Уровень',
            mode: 'rows',
            presetFields: {},
            sortOrder: 0,
          },
        ],
        scheme: {
          areas: [
            {
              id: 'area_1',
              treeNodeId: 'node_1',
              condition: null,
              collapsed: false,
              position: { x: 0, y: 0 },
            },
          ],
          cards: [],
          edges: [],
          milestones: [],
        },
        defaultTabs: [
          {
            id: 'reg-tab',
            title: 'Журнал',
            source: { kind: 'registry', registryId: REG_ID, scope: 'project' },
          },
        ],
      }),
    ).toBe(true);
    expect(ensureBindings).toHaveBeenCalledWith(
      { kind: 'project_type', id: CONTRACT_TYPE_ID },
      [FIELD_ID],
      tx,
    );
    expect(applyCatalogRevision).toHaveBeenCalledTimes(1);
  });
});
