import { describe, expect, it } from 'vitest';
import { taskHierarchyStrings, type TaskBranch, type TaskDetail } from '@nodus/contracts';

import {
  canReparentTaskDetail,
  moveNodeInBranch,
  relationKindLabel,
} from './task-hierarchy-tree.js';

describe('task-hierarchy-tree: чистые хелперы и оптимистичное дерево (#1965)', () => {
  it('canReparentTaskDetail и relationKindLabel покрывают все граничные ветки', () => {
    const base = {
      access: { canEdit: true },
      stage: { systemState: 'active' },
      project: { accessible: true },
    } as unknown as TaskDetail;
    expect(canReparentTaskDetail(base)).toBe(true);
    expect(canReparentTaskDetail({ ...base, access: { canEdit: false } } as TaskDetail)).toBe(
      false,
    );
    expect(canReparentTaskDetail({ ...base, stage: { systemState: 'closed' } } as TaskDetail)).toBe(
      false,
    );
    expect(canReparentTaskDetail({ ...base, project: { accessible: false } } as TaskDetail)).toBe(
      false,
    );

    expect(relationKindLabel('relates', 'in')).toBe(taskHierarchyStrings.relationKinds.relates);
    expect(relationKindLabel('duplicates', 'out')).toBe(
      taskHierarchyStrings.relationKinds.duplicates,
    );
    expect(relationKindLabel('duplicates', 'in')).toBe(
      taskHierarchyStrings.relationKinds.duplicatedBy,
    );
    expect(relationKindLabel('precedes', 'out')).toBe(taskHierarchyStrings.relationKinds.precedes);
  });

  it('moveNodeInBranch переносит и открепляет узел без мутации исходного дерева', () => {
    const branch = {
      root: {
        id: 'r',
        number: 1,
        title: 'Корень',
        hidden: false,
        systemState: 'active',
        stageColor: 'info',
        stageName: 'В работе',
        children: [
          {
            id: 'a',
            number: 2,
            title: 'A',
            hidden: false,
            systemState: 'active',
            stageColor: 'info',
            stageName: 'В работе',
            children: [],
          },
          {
            id: 'b',
            number: 3,
            title: 'B',
            hidden: false,
            systemState: 'active',
            stageColor: 'info',
            stageName: 'В работе',
            children: [],
          },
        ],
      },
    } as unknown as TaskBranch;

    const moved = moveNodeInBranch(branch, 'b', 'a');
    expect(moved.root.children.map((c) => c.id)).toEqual(['a']);
    expect(moved.root.children[0]?.children.map((c) => c.id)).toEqual(['b']);
    const detached = moveNodeInBranch(moved, 'b', null);
    expect(detached.root.children[0]?.children).toEqual([]);
    expect(moveNodeInBranch(branch, 'r', 'a')).toBe(branch);
  });
});
