// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FolderAvailableAction, NodeKind, ProjectNode, TaskListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  folderActions: vi.fn(),
}));

vi.mock('../api/folder-actions-api.js', () => ({
  useFolderActions: mocks.folderActions,
}));

vi.mock('../../../../shared/ui/adaptive-sheet.js', () => ({
  AdaptiveSheet: ({
    open,
    onOpenChange,
    title,
    children,
  }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: React.ReactNode;
    children: React.ReactNode;
  }) =>
    open ? (
      <div role="dialog" aria-label={String(title)}>
        <button type="button" onClick={() => onOpenChange(false)}>
          {ui.common.close}
        </button>
        {children}
      </div>
    ) : null,
}));

import type { StructureRow } from '../lib/structure-tree.js';
import { MobileStructureList } from './mobile-structure-list.js';

const KIND: NodeKind = {
  id: 'kind-1',
  name: 'Раздел',
  code: 'section',
  icon: 'folder',
  color: 'blue',
  sortOrder: 0,
  archivedAt: null,
  capabilities: { canHoldTasks: true, canHoldChildren: true },
  form: null,
  indicators: [],
  actions: [
    {
      id: 'act-1',
      name: 'Выпустить комплект',
      display: 'button',
      whoSees: { roles: ['manager'], userIds: [] },
      form: null,
      steps: [],
    },
  ],
} as unknown as NodeKind;

const NODE: ProjectNode = {
  id: 'node-1',
  projectId: 'proj-1',
  parentId: null,
  kindId: 'kind-1',
  name: 'Раздел АР',
  code: 'АР',
  sortOrder: 0,
  customFields: {},
  rollup: {
    taskCount: 3,
    doneCount: 1,
    plannedMinutes: 0,
    spentMinutes: 0,
    nearestDeadline: null,
    latestDeadline: null,
  },
} as unknown as ProjectNode;

const TASK: TaskListItem = {
  id: 'task-1',
  title: 'Выпустить чертёж',
  stage: { id: 'st-1', name: 'В работе', color: 'info', systemState: 'active', outcome: null },
  assignee: { id: 'u1', displayName: 'Иванов Иван Иванович', avatarUrl: null },
} as unknown as TaskListItem;

const ROWS: StructureRow[] = [
  {
    kind: 'node',
    node: NODE,
    depth: 0,
    subtree: NODE.rollup,
    hasChildren: true,
    descendantCount: 2,
  },
  {
    kind: 'task',
    task: TASK,
    depth: 1,
    hasChildren: false,
    descendantCount: 0,
  },
];

const FOLDER_ACTION: FolderAvailableAction = {
  id: 'act-1',
  name: 'Выпустить комплект',
  display: 'button',
  form: null,
  blockedBy: [],
} as unknown as FolderAvailableAction;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.folderActions.mockReturnValue({ data: [FOLDER_ACTION], isLoading: false });
});

afterEach(cleanup);

describe('MobileStructureList — мобильный просмотр вкладки «Структура»', () => {
  it('рендерит чистый список без таблицы и чекбоксов, открывает свойства папки, задачу и шторку действий', () => {
    const actions = {
      createInside: vi.fn(),
      addTask: vi.fn(),
      properties: vi.fn(),
      moveNode: vi.fn(),
      deleteNode: vi.fn(),
    };
    const onToggleBranch = vi.fn();
    const onToggleNoNode = vi.fn();
    const onSelectNode = vi.fn();
    const onOpenTask = vi.fn();
    const onMoveTasks = vi.fn();
    const onRemoveFromStructure = vi.fn();
    const onRunFolderAction = vi.fn();

    render(
      <MobileStructureList
        projectId="proj-1"
        treeRows={ROWS}
        noNodeRow={{ kind: 'noNode', count: 1 }}
        noNodeTasks={[
          {
            kind: 'task',
            task: { ...TASK, id: 'task-2', title: 'Вне папки' },
            depth: 0,
            hasChildren: false,
            descendantCount: 0,
          },
        ]}
        kindById={new Map([[KIND.id, KIND]])}
        collapsed={new Set()}
        noNodeCollapsed={false}
        canEdit
        actions={actions}
        onToggleBranch={onToggleBranch}
        onToggleNoNode={onToggleNoNode}
        onSelectNode={onSelectNode}
        onOpenTask={onOpenTask}
        onMoveTasks={onMoveTasks}
        onRemoveFromStructure={onRemoveFromStructure}
        onRunFolderAction={onRunFolderAction}
      />,
    );

    // Никакой таблицы и никаких чекбоксов на мобильном.
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();

    // Просмотр папки и сводка «Раздел · 1/3».
    const nodeRow = document.querySelector('[data-mobile-structure-node="node-1"]')!;
    expect(nodeRow.textContent).toContain('Раздел АР');
    expect(nodeRow.textContent).toContain('Раздел · 1/3');

    fireEvent.click(screen.getByText('Раздел АР'));
    expect(onSelectNode).toHaveBeenCalledWith('node-1');

    // Сворачивание ветки (aria-label ветки, не «Свернуть всё»).
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.collapseBranch }));
    expect(onToggleBranch).toHaveBeenCalledWith('node-1');

    // Открытие задачи.
    fireEvent.click(screen.getByText('Выпустить чертёж'));
    expect(onOpenTask).toHaveBeenCalledWith('task-1');

    // Кнопка `⋯` на папке открывает мобильную шторку (не мелкий десктопный попап).
    fireEvent.click(
      within(nodeRow as HTMLElement).getByRole('button', { name: ui.common.rowMenu }),
    );
    const sheet = screen.getByRole('dialog', { name: 'Раздел АР' });
    expect(sheet.textContent).toContain('Выпустить комплект');
    expect(sheet.textContent).toContain(ui.structure.properties);

    fireEvent.click(screen.getByText('Выпустить комплект'));
    expect(onRunFolderAction).toHaveBeenCalledWith(NODE, FOLDER_ACTION);

    // Задача внутри папки (depth = 1) имеет отступ строго больше, чем родительская папка (depth = 0).
    const taskRow = document.querySelector('[data-mobile-structure-task="task-1"]') as HTMLElement;
    expect(Number.parseInt(taskRow.style.paddingLeft, 10)).toBeGreaterThan(
      Number.parseInt((nodeRow as HTMLElement).style.paddingLeft, 10) + 40,
    );

    // Кнопка `⋯` на задаче открывает шторку задачи и закрывается по onOpenChange(false).
    fireEvent.click(within(taskRow).getByRole('button', { name: ui.common.rowMenu }));
    expect(screen.getByRole('dialog', { name: 'Выпустить чертёж' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(screen.queryByRole('dialog')).toBeNull();

    // Контекстное меню на задаче запускает перенос.
    fireEvent.contextMenu(taskRow);
    expect(screen.getByRole('dialog', { name: 'Выпустить чертёж' })).toBeTruthy();
    fireEvent.click(screen.getByText(ui.structure.moveTasksTo));
    expect(onMoveTasks).toHaveBeenCalledWith(['task-1']);

    // Секция «Без папки»: клик по задаче, кнопка `⋯` и сворачивание секции.
    const noNodeTaskRow = document.querySelector(
      '[data-mobile-structure-task="task-2"]',
    ) as HTMLElement;
    fireEvent.click(screen.getByText('Вне папки'));
    expect(onOpenTask).toHaveBeenCalledWith('task-2');
    fireEvent.click(within(noNodeTaskRow).getByRole('button', { name: ui.common.rowMenu }));
    expect(screen.getByRole('dialog', { name: 'Вне папки' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    fireEvent.click(screen.getByText(ui.structure.noNodeSection));
    expect(onToggleNoNode).toHaveBeenCalledTimes(1);
  });

  it('открывает шторку по сенсорному долгому нажатию (useLongPress) и подавляет клик', () => {
    vi.useFakeTimers();
    try {
      const onSelectNode = vi.fn();
      const onOpenTask = vi.fn();
      const actions = {
        createInside: vi.fn(),
        addTask: vi.fn(),
        properties: vi.fn(),
        moveNode: vi.fn(),
        deleteNode: vi.fn(),
      };

      render(
        <MobileStructureList
          projectId="proj-1"
          treeRows={ROWS}
          noNodeRow={null}
          noNodeTasks={[]}
          kindById={new Map([[KIND.id, KIND]])}
          collapsed={new Set(['node-1'])}
          noNodeCollapsed={false}
          canEdit
          actions={actions}
          onToggleBranch={vi.fn()}
          onToggleNoNode={vi.fn()}
          onSelectNode={onSelectNode}
          onOpenTask={onOpenTask}
          onMoveTasks={vi.fn()}
          onRemoveFromStructure={vi.fn()}
          onRunFolderAction={vi.fn()}
        />,
      );

      // Для свёрнутой ветки используется aria-label разворачивания и счётчик потомков.
      expect(screen.getByRole('button', { name: ui.tasks.expandBranch })).toBeTruthy();
      expect(screen.getByText('+2')).toBeTruthy();

      const nodeBtn = screen.getByText('Раздел АР');
      // Сдвиг пальца > 8px (скролл) отменяет удержание.
      fireEvent.touchStart(nodeBtn, { touches: [{ clientX: 10, clientY: 10 }] });
      fireEvent.touchMove(nodeBtn, { touches: [{ clientX: 10, clientY: 30 }] });
      act(() => {
        vi.advanceTimersByTime(450);
      });
      expect(screen.queryByRole('dialog')).toBeNull();

      // Реальное удержание пальца на папке открывает шторку и глушит синтетический клик.
      fireEvent.touchStart(nodeBtn, { touches: [{ clientX: 10, clientY: 10 }] });
      act(() => {
        vi.advanceTimersByTime(450);
      });
      fireEvent.touchEnd(nodeBtn);
      fireEvent.click(nodeBtn);
      expect(screen.getByRole('dialog', { name: 'Раздел АР' })).toBeTruthy();
      expect(onSelectNode).not.toHaveBeenCalled();

      // Закрываем и проверяем долгое нажатие на задаче.
      fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
      const taskBtn = screen.getByText('Выпустить чертёж');
      fireEvent.touchStart(taskBtn, { touches: [{ clientX: 15, clientY: 15 }] });
      act(() => {
        vi.advanceTimersByTime(450);
      });
      fireEvent.touchEnd(taskBtn);
      fireEvent.click(taskBtn);
      expect(screen.getByRole('dialog', { name: 'Выпустить чертёж' })).toBeTruthy();
      expect(onOpenTask).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
