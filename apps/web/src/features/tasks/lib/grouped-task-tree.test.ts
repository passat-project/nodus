import { describe, expect, it } from 'vitest';
import type { TaskListItem } from '@nodus/contracts';

import { buildGroupedTaskTree } from './grouped-task-tree.js';

const task = (id: string, parentId: string | null, projectId: string | null) =>
  ({
    id,
    parentId,
    project: projectId ? { id: projectId, name: projectId } : null,
  }) as unknown as TaskListItem;

const groupByProject = (t: TaskListItem) => t.project?.id ?? null;

describe('buildGroupedTaskTree (#1926)', () => {
  it('строит вложенность внутри каждой группы: родитель перед подзадачами, серверный порядок сиблингов сохраняется', () => {
    const rows = [
      task('child-1', 'parent', 'p1'),
      task('parent', null, 'p1'),
      task('other', null, 'p2'),
      task('child-2', 'parent', 'p1'),
      task('other-child', 'other', 'p2'),
    ];
    const result = buildGroupedTaskTree(rows, groupByProject, new Set());
    expect(result.rows.map((row) => row.id)).toEqual([
      'parent',
      'child-1',
      'child-2',
      'other',
      'other-child',
    ]);
    expect(result.meta.get('parent')).toEqual({
      depth: 0,
      hasChildren: true,
      childCount: 2,
      collapsed: false,
    });
    expect(result.meta.get('child-1')).toEqual({
      depth: 1,
      hasChildren: false,
      childCount: 0,
      collapsed: false,
    });
  });

  it('подзадача в другой группе остаётся корнем своей группы (родитель и дети связываются только внутри группы)', () => {
    const rows = [task('parent', null, 'p1'), task('child-other-group', 'parent', 'p2')];
    const result = buildGroupedTaskTree(rows, groupByProject, new Set());
    expect(result.meta.get('child-other-group')).toEqual({
      depth: 0,
      hasChildren: false,
      childCount: 0,
      collapsed: false,
    });
    expect(result.meta.get('parent')?.hasChildren).toBe(false);
  });

  it('свёрнутая ветка скрывает потомков, сохраняя childCount для счётчика +N', () => {
    const rows = [
      task('parent', null, 'p1'),
      task('child', 'parent', 'p1'),
      task('grandchild', 'child', 'p1'),
      task('other', null, 'p1'),
    ];
    const collapsed = new Set(['parent']);
    const result = buildGroupedTaskTree(rows, groupByProject, collapsed);
    expect(result.rows.map((row) => row.id)).toEqual(['parent', 'other']);
    expect(result.meta.get('parent')).toEqual({
      depth: 0,
      hasChildren: true,
      childCount: 2,
      collapsed: true,
    });
    expect(result.meta.has('child')).toBe(false);
  });

  it('пустой список и папочные строки без group-значения не теряют строки', () => {
    expect(buildGroupedTaskTree([], groupByProject, new Set())).toEqual({
      rows: [],
      meta: new Map(),
    });
    const result = buildGroupedTaskTree(
      [task('no-project', null, null), task('p1-task', null, 'p1')],
      groupByProject,
      new Set(),
    );
    expect(result.rows.map((row) => row.id)).toEqual(['no-project', 'p1-task']);
  });
});
