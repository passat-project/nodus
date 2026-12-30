// @vitest-environment jsdom
import { DndContext } from '@dnd-kit/core';
import { cleanup, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskListItem } from '@nodus/contracts';

import type { StructureTaskRow } from '../lib/structure-tree.js';
import type { StructureDnd } from '../lib/use-structure-dnd.js';
import type { StructureField } from './structure-cells.js';
import { StructureRowList } from './structure-row-list.js';

const USER = {
  id: '11000000-0000-4000-8000-000000000001',
  displayName: 'Левчук О.',
  avatarUrl: null,
};

const FIELDS: StructureField[] = [
  { id: 'name', label: 'Название', defaultVisible: true, visible: true },
];

function makeTaskRow(index: number, completed = false): StructureTaskRow {
  const task: TaskListItem = {
    id: `21000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    number: index + 1,
    title: `Сметная задача #${index + 1}`,
    type: {
      id: '31000000-0000-4000-8000-000000000001',
      code: 'std',
      name: 'Стандартный',
      category: 'task',
      icon: 'square-check',
      color: 'teal',
    },
    stage: completed
      ? {
          id: '32000000-0000-4000-8000-000000000002',
          name: 'Завершена',
          order: 1,
          systemState: 'closed',
          color: 'success',
          outcome: 'success',
        }
      : {
          id: '32000000-0000-4000-8000-000000000001',
          name: 'В работе',
          order: 0,
          systemState: 'active',
          color: 'info',
          outcome: null,
        },
    personalStageId: null,
    priority: 'normal',
    deadline: null,
    creator: USER,
    assignee: USER,
    participants: [],
    project: null,
    parentId: null,
    nodeId: null,
    spentMinutes: 0,
    plannedMinutes: null,
    commentsCount: 0,
    checklistDone: 0,
    checklistTotal: 0,
    source: 'manual',
    customFields: {},
    updatedAt: '2026-12-30T10:00:00.000Z',
  };
  return { kind: 'task', task, depth: 0, hasChildren: false, descendantCount: 0 };
}

afterEach(cleanup);

describe('StructureRowList: виртуализация крупных списков «Без папки» (#2053)', () => {
  it('при 500 задачах в DOM монтируется только видимое окно (< 60 строк) + нижний спейсер', () => {
    const tasks = Array.from({ length: 500 }, (_, i) => makeTaskRow(i, i === 0));
    const dnd = { active: null, dropTarget: null, context: {} } as unknown as StructureDnd;

    function Harness() {
      const scrollRef = useRef<HTMLDivElement>(null);
      return (
        <DndContext>
          <div ref={scrollRef} style={{ height: 480, overflow: 'auto' }}>
            <StructureRowList
              treeRows={[]}
              noNodeRow={{ kind: 'noNode', count: tasks.length }}
              noNodeTasks={tasks}
              kindById={new Map()}
              collapsed={new Set()}
              noNodeCollapsed={false}
              fields={FIELDS}
              attributes={new Map()}
              refs={new Map()}
              grid={{ templateColumns: '48px 320px' }}
              selection={{
                selected: new Set(),
                toggle: vi.fn(),
                deselect: vi.fn(),
                toggleAll: vi.fn(),
                clear: vi.fn(),
                headerChecked: false,
              }}
              dnd={dnd}
              target={null}
              actions={{
                createInside: vi.fn(),
                addTask: vi.fn(),
                properties: vi.fn(),
                moveNode: vi.fn(),
                deleteNode: vi.fn(),
              }}
              canEdit={false}
              onToggleBranch={vi.fn()}
              onSelectNode={vi.fn()}
              onToggleNoNode={vi.fn()}
              onOpenTask={vi.fn()}
              onMoveTasks={vi.fn()}
              onRemoveFromStructure={vi.fn()}
              scrollRef={scrollRef}
              loadingMoreTasks
            />
          </div>
        </DndContext>
      );
    }

    const { container } = render(<Harness />);
    const renderedRows = container.querySelectorAll('[role="row"]');
    expect(renderedRows.length).toBeGreaterThan(5);
    expect(renderedRows.length).toBeLessThan(60);
    expect(container.querySelector('[data-structure-spacer="bottom"]')).not.toBeNull();
    // Первая задача завершена — её заголовок зачёркнут.
    expect(screen.getByText('Сметная задача #1').className).toContain('line-through');
    // Последняя задача #500 не смонтирована в DOM на нулевом скролле.
    expect(screen.queryByText('Сметная задача #500')).toBeNull();
  });
});
