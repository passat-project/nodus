import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, NODE_LIMITS } from '@nodus/contracts';

import type { ProjectNodeRow } from './project-nodes.repository.js';
import { assertNodeRemovable } from './project-structure.guards.js';
import type { TreeNodeLike } from './project-structure.tree.js';
import {
  applyScalarNodePatch,
  assertCreateBatchLimits,
  mergeValuesForNumberPlan,
} from './project-structure.values.js';

const NODE_ID = '00000000-0000-4000-8000-000000000001';
const PARENT_ID = '00000000-0000-4000-8000-000000000002';

function makeTreeNodes(count: number, parentId: string | null = null): TreeNodeLike[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `00000000-0000-4000-8000-${String(idx + 10).padStart(12, '0')}`,
    parentId,
    order: String(idx).padStart(4, '0'),
  }));
}

describe('project-structure.values', () => {
  it('assertCreateBatchLimits: возвращает отсортированных соседей при соблюдении лимитов', () => {
    const parent: TreeNodeLike = { id: PARENT_ID, parentId: null, order: '0001' };
    const childB: TreeNodeLike = { id: 'n-b', parentId: PARENT_ID, order: 'b' };
    const childA: TreeNodeLike = { id: 'n-a', parentId: PARENT_ID, order: 'a' };
    const other: TreeNodeLike = { id: 'n-other', parentId: null, order: 'c' };

    const siblings = assertCreateBatchLimits([parent, childB, childA, other], parent, 2);
    expect(siblings.map((s) => s.id)).toEqual(['n-a', 'n-b']);
  });

  it('assertCreateBatchLimits: блокирует превышение nodesPerProject, childrenPerParent и depth', () => {
    // Превышение общего лимита узлов проекта.
    const nearTotal = makeTreeNodes(NODE_LIMITS.nodesPerProject - 1);
    expect(() => assertCreateBatchLimits(nearTotal, null, 2)).toThrowError(
      expect.objectContaining({ code: ErrorCode.PROJECT_NODE_LIMIT_REACHED }),
    );

    // Превышение числа дочерних узлов у одного родителя.
    const parent: TreeNodeLike = { id: PARENT_ID, parentId: null, order: '0000' };
    const kids = makeTreeNodes(NODE_LIMITS.childrenPerParent, PARENT_ID);
    expect(() => assertCreateBatchLimits([parent, ...kids], parent, 1)).toThrowError(
      expect.objectContaining({ code: ErrorCode.PROJECT_NODE_LIMIT_REACHED }),
    );

    // Превышение максимальной глубины дерева.
    const chain: TreeNodeLike[] = [];
    for (let i = 0; i < NODE_LIMITS.depth; i++) {
      chain.push({
        id: `d-${i}`,
        parentId: i === 0 ? null : `d-${i - 1}`,
        order: 'a',
      });
    }
    const deepest = chain.at(-1)!;
    expect(() => assertCreateBatchLimits(chain, deepest, 1)).toThrowError(
      expect.objectContaining({ code: ErrorCode.PROJECT_NODE_LIMIT_REACHED }),
    );
  });

  it('mergeValuesForNumberPlan: отбрасывает null из патча и накладывает новые значения', () => {
    const node = {
      id: NODE_ID,
      customFields: { f1: 'старое', f2: 'удалится', f3: 10 },
    } as unknown as ProjectNodeRow;

    const merged = mergeValuesForNumberPlan(node, {
      f1: 'новое',
      f2: null,
      f4: 'добавлено',
    });

    expect(merged).toEqual({
      f1: 'новое',
      f2: 'удалится',
      f3: 10,
      f4: 'добавлено',
    });
    expect(mergeValuesForNumberPlan(node, undefined)).toEqual({
      f1: 'старое',
      f2: 'удалится',
      f3: 10,
    });
  });

  it('applyScalarNodePatch: применяет name, description (только при изменении) и kindId (#2068)', () => {
    const patch: Record<string, unknown> = {};
    const fields: string[] = [];
    applyScalarNodePatch(
      patch as never,
      fields,
      { description: 'Старое' },
      {
        name: 'Сметы',
        description: 'Новое описание',
        kindId: 'k-2',
        kindChanged: true,
        nextTreeNodeId: 'tn-1',
      },
    );
    expect(patch).toEqual({
      name: 'Сметы',
      description: 'Новое описание',
      kindId: 'k-2',
      treeNodeId: 'tn-1',
    });
    expect(fields).toEqual(['name', 'description', 'kindId']);

    // Совпадающее описание не добавляется в diff.
    const samePatch: Record<string, unknown> = {};
    const sameFields: string[] = [];
    applyScalarNodePatch(
      samePatch as never,
      sameFields,
      { description: '' },
      { description: null, kindChanged: false },
    );
    expect(samePatch).toEqual({});
    expect(sameFields).toEqual([]);
  });
});

describe('assertNodeRemovable', () => {
  it('выбрасывает PROJECT_NODE_NOT_EMPTY при наличии строк реестров, детей, задач или сообщений', async () => {
    await expect(
      assertNodeRemovable(
        {
          hasChildren: false,
          hasTasks: false,
          hasChatMessages: vi.fn(async () => false),
          hasRegistryRows: vi.fn(async () => true),
        },
        NODE_ID,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_NODE_NOT_EMPTY });

    await expect(
      assertNodeRemovable(
        {
          hasChildren: true,
          hasTasks: false,
          hasChatMessages: vi.fn(async () => false),
        },
        NODE_ID,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_NODE_NOT_EMPTY });

    await expect(
      assertNodeRemovable(
        {
          hasChildren: false,
          hasTasks: true,
          hasChatMessages: vi.fn(async () => false),
        },
        NODE_ID,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_NODE_NOT_EMPTY });

    await expect(
      assertNodeRemovable(
        {
          hasChildren: false,
          hasTasks: false,
          hasChatMessages: vi.fn(async () => true),
        },
        NODE_ID,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_NODE_NOT_EMPTY });

    await expect(
      assertNodeRemovable(
        {
          hasChildren: false,
          hasTasks: false,
          hasChatMessages: vi.fn(async () => false),
          hasRegistryRows: vi.fn(async () => false),
        },
        NODE_ID,
      ),
    ).resolves.toBeUndefined();
  });
});
