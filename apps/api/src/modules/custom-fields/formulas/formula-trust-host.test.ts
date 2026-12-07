import { describe, expect, it, vi } from 'vitest';
import type { FormulaNode } from '@nodus/contracts';
import { createFormulaCache, FormulaContextService } from './formula-context.service.js';
import type { FormulaRecordData } from '../ports/record-values.port.js';
import { RecordValuesProvider } from '../ports/record-values.provider.js';

const HOST_ID = '00000000-0000-4000-8000-000000000101';
const PARENT_ID = '00000000-0000-4000-8000-000000000102';
const REG_ROW_ID = '00000000-0000-4000-8000-000000000103';

describe('RecordValuesProvider: разделение asHost и внешнего ref_field для реестров', () => {
  it('передаёт unrestricted: true только при фоновом asHost: true, сохраняя SEC-1 для ref_field', async () => {
    const registries = {
      record: vi.fn(async () => ({
        kind: 'registry_row' as const,
        id: REG_ROW_ID,
        values: {},
        system: {},
        projectId: null,
        parentId: null,
        nodeId: null,
        placeId: 'reg-1',
        confidential: false,
      })),
    };
    const provider = new RecordValuesProvider(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      registries as never,
    );

    // Хост (материализация собственных формул): unrestricted: true
    await provider.record('registry_row', REG_ROW_ID, { asHost: true });
    expect(registries.record).toHaveBeenLastCalledWith(
      REG_ROW_ID,
      { unrestricted: true },
      undefined,
    );

    // Внешний источник без actor (ref_field): без unrestricted (строгий SEC-1)
    await provider.record('registry_row', REG_ROW_ID, undefined);
    expect(registries.record).toHaveBeenLastCalledWith(REG_ROW_ID, undefined, undefined);

    // Пользовательский путь: даже с asHost проверяет права actor
    const actor = { id: 'u1', permissions: [] };
    await provider.record('registry_row', REG_ROW_ID, { actor, asHost: true });
    expect(registries.record).toHaveBeenLastCalledWith(
      REG_ROW_ID,
      { actor, asHost: true },
      undefined,
    );
  });
});

describe('FormulaContextService: trustHost для правил автоматизации и for_each', () => {
  it('при trustHost: true читает закрытый хост с asHost: true, но скрывает конфиденциального/ограниченного родителя', async () => {
    const hostRecord: FormulaRecordData = {
      kind: 'task',
      id: HOST_ID,
      values: { f1: 10 },
      system: { title: 'Закрытая задача' },
      projectId: 'proj-1',
      parentId: PARENT_ID,
      nodeId: null,
      placeId: 'type-1',
      confidential: true,
    };
    const restrictedParent: FormulaRecordData = {
      kind: 'task',
      id: PARENT_ID,
      values: { f1: 999 },
      system: { title: 'Секретный родитель' },
      projectId: 'proj-1',
      parentId: null,
      nodeId: null,
      placeId: 'type-secret',
      confidential: false,
      restricted: true,
    };
    const reader = {
      record: vi.fn(async (kind: string, id: string, opts?: { actor?: unknown }) => {
        // Имитируем, что с пустым actor без прав хост недоступен (404), а в системном режиме доступен.
        if (opts?.actor) return null;
        if (kind === 'task' && id === HOST_ID) return hostRecord;
        if (kind === 'task' && id === PARENT_ID) return restrictedParent;
        return null;
      }),
      subtasks: vi.fn(async () => []),
      relatedTasks: vi.fn(async () => []),
      nodeTasks: vi.fn(async () => []),
      projectNodes: vi.fn(async () => []),
    };
    const engine = {
      extractDeps: vi.fn(() => [{ kind: 'parent' as const }]),
    };
    const values = {
      loadItems: vi.fn(async () => new Map()),
      toRecord: vi.fn((r: FormulaRecordData) => ({
        values: r.values,
        system: r.system,
      })),
    };
    const svc = new FormulaContextService(reader as never, engine as never, values as never);
    const snapshot = {
      byId: new Map(),
      byNumber: new Map(),
      company: {},
      bindingFormulas: new Map(),
    };
    const actor = { id: '00000000-0000-0000-0000-000000000000', permissions: [] };

    // Без trustHost: actor не видит хост → null (404)
    const denied = await svc.build(
      {
        hostKind: 'task',
        hostId: HOST_ID,
        asts: [{} as FormulaNode],
        snapshot: snapshot as never,
        actor,
      },
      undefined,
      createFormulaCache(),
    );
    expect(denied).toBeNull();

    // С trustHost: true — хост прочитан, но restricted-родитель скрыт (visibleParent() === null)
    const trusted = await svc.build(
      {
        hostKind: 'task',
        hostId: HOST_ID,
        asts: [{} as FormulaNode],
        snapshot: snapshot as never,
        actor,
        trustHost: true,
      },
      undefined,
      createFormulaCache(),
    );
    expect(trusted).not.toBeNull();
    expect(trusted?.host.id).toBe(HOST_ID);
    expect(trusted?.resolver.single({ kind: 'parent_task' })).toBeNull();
  });
});
