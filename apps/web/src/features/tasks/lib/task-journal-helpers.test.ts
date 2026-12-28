// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_TASK_RECENT_14D_TREE } from '@nodus/contracts';

import type { FilterFieldDef } from '../../../shared/views/list-filters.js';
import { useViewStore } from '../../../shared/views/view-store.js';
import {
  aggregateTaskStageCounts,
  buildQueueToggleFilters,
  buildTaskExportBody,
  buildTaskJournalColumnsBridge,
  buildTaskJournalExtBridge,
  excludeTaskTypeFromServerTree,
  hideTypeDefWhenScoped,
  resolveJournalAllTypesStagesParams,
  resolveJournalEffectiveMode,
  resolveJournalRole,
  visibleTaskExportColumnsOf,
} from './task-journal-helpers.js';

describe('task-journal-helpers (#1925)', () => {
  beforeEach(() => {
    useViewStore.setState({ views: {} });
  });

  it('агрегирует счётчики стадий по типам и общую сумму', () => {
    expect(aggregateTaskStageCounts(undefined)).toEqual({
      countsByType: undefined,
      totalTypesCount: undefined,
    });
    expect(
      aggregateTaskStageCounts([
        { id: 's1', name: 'Новая', color: '#000', order: 1, typeId: 't1', count: 3 } as never,
        { id: 's2', name: 'В работе', color: '#000', order: 2, typeId: 't1', count: 4 } as never,
        { id: 's3', name: 'Готова', color: '#000', order: 3, typeId: 't2', count: 2 } as never,
        { id: 's4', name: 'Без типа', color: '#000', order: 4, typeId: null, count: 1 } as never,
      ]),
    ).toEqual({
      countsByType: { t1: 7, t2: 2 },
      totalTypesCount: 10,
    });
  });

  it('собирает columnsBridge для канбана и для списка с приоритетом активного реестра', () => {
    const viewKey = 'tasks.list.type.t1';
    const cardFields = [{ id: 'title', defaultVisible: true }];
    const flatFields = [
      { id: 'title', defaultVisible: true },
      { id: 'deadline', defaultVisible: false },
    ];
    const taskListFields = [
      { id: 'title', defaultVisible: true },
      { id: 'deadline', defaultVisible: true },
      { id: 'attachments', defaultVisible: false },
    ];

    const kanbanBridge = buildTaskJournalColumnsBridge(
      'kanban',
      'tasks.kanban.type.t1',
      cardFields,
      flatFields,
      taskListFields,
    );
    expect(kanbanBridge.snapshotColumns()).toEqual(['title']);

    // В обычном списке приоритет у taskListFields (deadline=true).
    const listBridge = buildTaskJournalColumnsBridge(
      'list',
      viewKey,
      cardFields,
      flatFields,
      taskListFields,
      false,
    );
    expect(listBridge.snapshotColumns()).toContain('deadline');

    // В TasksExtTable приоритет у flatFields (deadline=false), дубликаты отсеиваются.
    const extBridge = buildTaskJournalColumnsBridge(
      'list',
      viewKey,
      cardFields,
      flatFields,
      taskListFields,
      true,
    );
    expect(extBridge.snapshotColumns()).not.toContain('deadline');
  });

  it('собирает extBridge только для списка и возвращает снимок sort/group/totals/columns', () => {
    const ext = {
      sort: [{ field: 'createdAt' as const, dir: 'desc' as const }],
      group: { field: 'status' as const },
      totals: [{ fn: 'count' as const }],
      applyViewExt: vi.fn(),
      reset: vi.fn(),
    };
    expect(buildTaskJournalExtBridge('kanban', 'tasks.kanban', [], ext)).toBeUndefined();

    const bridge = buildTaskJournalExtBridge(
      'list',
      'tasks.list.type.t1',
      [{ id: 'title', defaultVisible: true }],
      ext,
    );
    expect(bridge?.getExtSnapshot()).toEqual({
      sort: ext.sort,
      group: ext.group,
      totals: ext.totals,
      columns: [{ field: 'title' }],
    });
  });

  it('скрывает и исключает поле type из серверного дерева только при выбранном типе', () => {
    const defs: FilterFieldDef<unknown>[] = [
      { id: 'type', label: 'Тип', type: 'select', options: [], match: () => true },
      { id: 'status', label: 'Статус', type: 'select', options: [], match: () => true },
    ];
    expect(hideTypeDefWhenScoped(defs, undefined)).toBe(defs);
    const scoped = hideTypeDefWhenScoped(defs, 't1');
    expect(scoped[0]?.hidden).toBe(true);
    expect(scoped[1]?.hidden).toBeUndefined();

    const base = new Set(['scope']);
    expect(excludeTaskTypeFromServerTree(base, undefined)).toBe(base);
    const next = excludeTaskTypeFromServerTree(base, 't1');
    expect(next.has('type')).toBe(true);
    expect(base.has('type')).toBe(false);
  });

  it('собирает видимые серверные колонки CSV в порядке пользователя с безопасным fallback', () => {
    const viewKey = 'tasks.list.type.t1';
    useViewStore.setState({
      views: {
        [viewKey]: {
          deadline: { visible: true, order: 0 },
          title: { visible: true, order: 1 },
          attachments: { visible: true, order: 2 },
          status: { visible: false, order: 3 },
        },
      },
    });
    const fields = [
      { id: 'title', defaultVisible: true },
      { id: 'deadline', defaultVisible: true },
      { id: 'attachments', defaultVisible: true },
      { id: 'status', defaultVisible: true },
    ];
    // UI-колонка attachments и скрытый status не попадают в серверный CSV-экспорт.
    expect(visibleTaskExportColumnsOf(viewKey, fields)).toEqual([
      { field: 'deadline' },
      { field: 'title' },
    ]);

    // Если все серверные поля скрыты — fallback на [{ field: 'title' }].
    expect(
      visibleTaskExportColumnsOf('tasks.list.empty', [{ id: 'attachments', defaultVisible: true }]),
    ).toEqual([{ field: 'title' }]);
  });

  it('формирует тело CSV-экспорта для per-type и общего журнала', () => {
    const typeId = 'fffacc48-11db-441c-b465-2d9ce37effef';
    const bodyPerType = buildTaskExportBody({
      viewKey: `tasks.list.type.${typeId}`,
      selectedTypeId: typeId,
      filterTree: BUILTIN_TASK_RECENT_14D_TREE,
      viewId: '00000000-0000-4000-8000-000000000111',
      sort: [{ field: 'createdAt', dir: 'desc' }],
      fields: [{ id: 'title', defaultVisible: true }],
    });
    expect(bodyPerType.scope).toEqual({ kind: 'type_default', typeId });
    expect(bodyPerType.filterTree).toEqual(BUILTIN_TASK_RECENT_14D_TREE);
    expect(bodyPerType.viewId).toBe('00000000-0000-4000-8000-000000000111');

    const bodyGeneral = buildTaskExportBody({
      viewKey: 'tasks.list',
      selectedTypeId: undefined,
      filterTree: null,
      viewId: undefined,
      sort: [],
      fields: [{ id: 'title', defaultVisible: true }],
    });
    expect(bodyGeneral.scope).toEqual({ kind: 'journal', viewKey: 'tasks.list' });
    expect(bodyGeneral.filterTree).toBeUndefined();
    expect(bodyGeneral.viewId).toBeUndefined();
  });

  it('вычисляет параметры allTypeStages, режим, роль и фильтры быстрых очередей', () => {
    expect(
      resolveJournalAllTypesStagesParams({
        selectedTypeId: 't1',
        filterTree: null,
        viewId: 'v1',
        closedSliceDays: 14,
        filterTypeId: 't1',
        hasComplexTree: true,
      }),
    ).toEqual({
      filterTree: BUILTIN_TASK_RECENT_14D_TREE,
      viewId: undefined,
      recentClosedDays: undefined,
    });

    expect(
      resolveJournalAllTypesStagesParams({
        selectedTypeId: undefined,
        filterTree: BUILTIN_TASK_RECENT_14D_TREE,
        viewId: 'v1',
        closedSliceDays: 14,
        filterTypeId: undefined,
        hasComplexTree: false,
      }),
    ).toEqual({
      filterTree: BUILTIN_TASK_RECENT_14D_TREE,
      viewId: 'v1',
      recentClosedDays: 14,
    });

    expect(resolveJournalEffectiveMode('all', 'all_mine')).toBe('all');
    expect(resolveJournalEffectiveMode('my_actions', 'all')).toBe('my_actions');
    expect(resolveJournalEffectiveMode('my_overdue', 'all')).toBe('my_overdue');
    expect(resolveJournalEffectiveMode(undefined, 'all_mine')).toBe('all_mine');

    // Расширение до «Все доступные» для сохранённого taskScope и фильтра с другими сотрудниками (#1962).
    const ME = '00000000-0000-4000-8000-000000000001';
    const OTHER = '00000000-0000-4000-8000-000000000002';
    const otherTree = {
      kind: 'group' as const,
      logic: 'and' as const,
      items: [
        {
          kind: 'rule' as const,
          field: 'assignee',
          op: 'in' as const,
          value: [
            { kind: 'user' as const, id: ME },
            { kind: 'user' as const, id: OTHER },
          ],
        },
      ],
    };
    expect(
      resolveJournalEffectiveMode(undefined, 'all_mine', {
        fullTree: otherTree,
        currentUserId: ME,
      }),
    ).toBe('all');
    expect(resolveJournalEffectiveMode(undefined, 'all_mine', { activeViewTaskScope: 'all' })).toBe(
      'all',
    );
    // Ручное сужение роли или ручной возврат в «Все мои» уважаются поверх авто-расширения.
    expect(
      resolveJournalEffectiveMode(undefined, 'all_mine', {
        role: 'creator',
        fullTree: otherTree,
        currentUserId: ME,
      }),
    ).toBe('all_mine');
    expect(
      resolveJournalEffectiveMode(undefined, 'all_mine', {
        fullTree: otherTree,
        currentUserId: ME,
        manualModeOverride: 'all_mine',
      }),
    ).toBe('all_mine');
    // Явный сохранённый `taskScope: 'mine'` побеждает авто-расширение при чужом акторе.
    expect(
      resolveJournalEffectiveMode(undefined, 'all_mine', {
        activeViewTaskScope: 'mine',
        fullTree: otherTree,
        currentUserId: ME,
      }),
    ).toBe('all_mine');

    expect(resolveJournalRole(false, 'assignee', 'creator')).toBe('assignee');
    expect(resolveJournalRole(true, 'assignee', 'creator')).toBe('creator');
    expect(resolveJournalRole(true, 'assignee', 'unknown')).toBeUndefined();

    expect(
      buildQueueToggleFilters(
        { type: 't1', overdue: 'true', role: 'creator', status: 'open' },
        'my_actions',
      ),
    ).toEqual({ role: 'creator', status: 'open', scope: 'my_actions' });
    expect(
      buildQueueToggleFilters({ type: 't1', overdue: 'true', role: 'creator' }, 'my_overdue'),
    ).toEqual({ scope: 'my_overdue' });
  });
});
