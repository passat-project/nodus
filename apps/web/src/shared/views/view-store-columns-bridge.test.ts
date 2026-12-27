// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { createViewStoreColumnsBridge } from './view-store-columns-bridge.js';
import { useViewStore } from './view-store.js';

const CF_DURATION = 'cf.c882247e-0cb8-45f6-a830-32ff3891bc88';
const CF_DATE = 'cf.d7dd45db-3b84-4180-95ef-30d31680e464';

describe('createViewStoreColumnsBridge — колонки списка и поля карточек канбана (#1925)', () => {
  beforeEach(() => {
    useViewStore.setState({ views: {} });
  });

  const cardFields = [
    { id: 'number', defaultVisible: true },
    { id: 'deadline', defaultVisible: true },
    { id: 'checklist', defaultVisible: true },
    { id: 'spent', defaultVisible: false },
    { id: CF_DATE, defaultVisible: false },
    { id: CF_DURATION, defaultVisible: false },
  ];

  it('с allowUiFields=true сохраняет UI-поля карточек и атрибуты, а без флага — только серверные', () => {
    const viewKey = 'tasks.kanban.type.00000000-0000-4000-8000-000000000001';
    useViewStore.getState().applyColumnsLayout(viewKey, [
      { id: CF_DATE, visible: true },
      { id: CF_DURATION, visible: true },
      { id: 'checklist', visible: true },
      { id: 'spent', visible: true },
      { id: 'number', visible: false },
      { id: 'deadline', visible: false },
    ]);

    const strictBridge = createViewStoreColumnsBridge(viewKey, 'task', cardFields);
    expect(strictBridge.snapshotColumns()).toEqual([CF_DATE, CF_DURATION]);

    const cardBridge = createViewStoreColumnsBridge(viewKey, 'task', cardFields, undefined, {
      allowUiFields: true,
    });
    expect(cardBridge.snapshotColumns()).toEqual([CF_DATE, CF_DURATION, 'checklist', 'spent']);
  });

  it('applyColumns и restoreLocalColumns корректно применяют и откатывают поля карточки', () => {
    const viewKey = 'tasks.kanban.type.00000000-0000-4000-8000-000000000002';
    const bridge = createViewStoreColumnsBridge(viewKey, 'task', cardFields, undefined, {
      allowUiFields: true,
    });

    const baseLocal = bridge.snapshotLocalColumns!();
    expect(baseLocal).toEqual(['number', 'deadline', 'checklist']);

    bridge.applyColumns([CF_DATE, CF_DURATION, 'spent']);
    expect(bridge.snapshotLocalColumns!()).toEqual([CF_DATE, CF_DURATION, 'spent']);
    expect(useViewStore.getState().views[viewKey]?.deadline?.visible).toBe(false);
    expect(useViewStore.getState().views[viewKey]?.[CF_DURATION]?.visible).toBe(true);

    bridge.restoreLocalColumns!(baseLocal);
    expect(bridge.snapshotLocalColumns!()).toEqual(['number', 'deadline', 'checklist']);
    expect(useViewStore.getState().views[viewKey]?.[CF_DURATION]?.visible).toBe(false);
  });

  it('при холодном открытии до загрузки definitions сохраняет и откатывает cf.* колонки (#1925)', () => {
    const viewKey = 'tasks.list.type.00000000-0000-4000-8000-000000000003';
    const systemOnlyFields = [
      { id: 'number', defaultVisible: true },
      { id: 'deadline', defaultVisible: true },
    ];
    const coldBridge = createViewStoreColumnsBridge(viewKey, 'task', systemOnlyFields, undefined, {
      allowUiFields: true,
    });

    // Сохранённый корпоративный вид применяется раньше загрузки GET /custom-fields/definitions.
    coldBridge.applyColumns([CF_DATE, CF_DURATION, 'number']);
    expect(useViewStore.getState().views[viewKey]?.[CF_DATE]?.visible).toBe(true);
    expect(useViewStore.getState().views[viewKey]?.[CF_DURATION]?.visible).toBe(true);
    expect(useViewStore.getState().views[viewKey]?.deadline?.visible).toBe(false);
    expect(coldBridge.snapshotColumns()).toEqual([CF_DATE, CF_DURATION, 'number']);

    // Откат к базовым системным полям скрывает временно применённые cf.* даже до загрузки definitions.
    coldBridge.restoreLocalColumns!(['number', 'deadline']);
    expect(useViewStore.getState().views[viewKey]?.[CF_DATE]?.visible).toBe(false);
    expect(useViewStore.getState().views[viewKey]?.[CF_DURATION]?.visible).toBe(false);
    expect(useViewStore.getState().views[viewKey]?.deadline?.visible).toBe(true);
  });
});
