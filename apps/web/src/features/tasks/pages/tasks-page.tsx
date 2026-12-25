/* eslint-disable nodus-internal/max-lines-warn -- журнал задач: шапка + ext-панель #435 (виды, CSV, атрибуты сервером) одной страницей, как прежде */
import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSearch } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import type { ListViewColumn, TaskListItem, TaskListMode, ViewSort } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { ListToolbar } from '../../../shared/views/list-toolbar.js';
import { JournalCounterToggles } from '../../../shared/views/journal-counter-toggles.js';
import type { ActiveListFilter, FilterState } from '../../../shared/views/list-filters.js';
import { useFilterWorkspace } from '../../../shared/views/use-filter-workspace.js';
import { createViewStoreColumnsBridge } from '../../../shared/views/view-store-columns-bridge.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import { ViewSettings } from '../../../shared/views/view-settings.js';
import { KanbanViewSettings } from '../../../shared/views/kanban-view-settings.js';
import { useTaskCounters } from '../../../shared/api/tasks-counters.js';
import { useTaskStages } from '../../../shared/api/task-stages.js';
import { projectsAvailable } from '../../../shared/api/projects-available.js';
import { useTaskCardFields } from '../../../shared/views/task-card-fields.js';
import {
  TASK_DEFAULT_VISIBLE_FIELDS,
  TASK_EXCLUDE_FROM_SERVER_TREE,
  taskBuiltinPresets,
  taskListPresets,
  taskSearchText,
  useTaskFilterDefs,
} from '../../../shared/views/task-filter-fields.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import {
  listFieldOfColumn,
  type ListExtParams,
} from '../../../shared/views/list-ext/list-ext-query.js';
import {
  groupFieldOptions,
  numericFieldOptions,
} from '../../../shared/views/list-ext/list-field-options.js';
import { FilterPanelExtSections } from '../../../shared/views/filter-panel-ext.js';
import { useListExt } from '../../../shared/views/list-ext/use-list-ext.js';
import { useListExportAction } from '../../../shared/views/list-ext/use-list-export-action.js';
import { useTaskTableFields } from '../../../shared/views/task-table-fields.js';
import { useTaskListFields as useTreeFields } from '../lib/task-fields.js';
import { resolveAllTypesStagesParams } from '../lib/task-type-filter.js';
import { TaskKanban } from '../components/task-kanban.js';
import { TaskList } from '../components/task-list.js';
import { TaskModeSwitch, type MyTaskRole } from '../components/task-mode-switch.js';
import { TaskTypePicker } from '../components/task-type-picker.js';
import { TasksExtTable } from '../components/tasks-ext-table.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { useElementWidthBelow } from '../../../shared/lib/use-element-width.js';
import { openTaskCreate } from '../../../shared/tasks/task-create-store.js';
import { MobileFab } from '../../../shared/ui/mobile-fab.js';
import { MobileTasksJournal } from '../components/mobile-tasks-journal.js';

/** Задачи (#438): единый битриксовый селект роли «Все мои ▾» (Делаю / Поручил /
 *  Помогаю / Наблюдаю) + селект типа «Все типы ▾» слева от поиска + пресеты
 *  «Все доступные» и «Ждут моего решения» в строке поиска. */
export function TasksPage({
  isActiveTab = true,
  mobileOverlayHost,
}: {
  /** Активна ли вкладка «Задачи» в мобильном пейджере «Задачи и проекты» (#1283). */
  isActiveTab?: boolean;
  /** Неподвижный слой поверх пейджера для «Фильтров» и FAB `+`. */
  mobileOverlayHost?: HTMLElement | null;
} = {}) {
  const isMobile = useIsMobile();
  const search = useSearch({ strict: false }) as { view?: string };
  // На мобильном всегда открываем одноколоночный список карточек (без канбана, #1283).
  const view = isMobile ? 'list' : search.view === 'list' ? 'list' : 'kanban';
  const [mode, setMode] = useState<TaskListMode>('all_mine');
  const [role, setRole] = useState<MyTaskRole | undefined>(undefined);

  return (
    <div className="relative flex h-full flex-col">
      {/* key по виду: у каждого представления — своя память фильтров (viewKey),
          но выбранная роль («Все мои / Делаю / …») общая. */}
      <TasksSection
        key={view}
        view={view}
        mode={mode}
        role={role}
        onChangeMode={setMode}
        onChangeRole={setRole}
        isActiveTab={isActiveTab}
        mobileOverlayHost={mobileOverlayHost}
      />
    </div>
  );
}

function TasksSection({
  view,
  mode,
  role: desktopRole,
  onChangeMode,
  onChangeRole,
  isActiveTab,
  mobileOverlayHost,
}: {
  view: 'list' | 'kanban';
  mode: TaskListMode;
  role?: MyTaskRole;
  onChangeMode: (next: TaskListMode) => void;
  onChangeRole: (next: MyTaskRole | undefined) => void;
  isActiveTab: boolean;
  mobileOverlayHost?: HTMLElement | null;
}) {
  const viewKey = view === 'list' ? 'tasks.list' : 'tasks.kanban';
  const taskListFields = useTreeFields();
  const flatFields = useTaskTableFields({ projectVisible: projectsAvailable() });
  const ext = useListExt();
  const defs = useTaskFilterDefs({
    projectVisible: projectsAvailable(),
    deciderVisible: true,
  });
  const columnsBridge = useMemo(() => {
    if (view !== 'list') return undefined;
    const seen = new Set<string>();
    const all = [...flatFields, ...taskListFields].filter((f) => {
      if (seen.has(f.id)) return false;
      seen.add(f.id);
      return true;
    });
    return createViewStoreColumnsBridge(viewKey, 'task', all);
  }, [flatFields, taskListFields, view, viewKey]);
  const extBridge = useMemo(
    () =>
      view === 'list'
        ? {
            applyViewExt: ext.applyViewExt,
            resetExt: ext.reset,
            getExtSnapshot: () => ({
              sort: ext.sort,
              group: ext.group,
              totals: ext.totals,
              columns: visibleColumnsOf(flatFields),
            }),
          }
        : undefined,
    [ext.applyViewExt, ext.group, ext.reset, ext.sort, ext.totals, flatFields, view],
  );
  // «Ждут моего решения» и «Все доступные» доступны в обоих видах раздела «Задачи»
  // (#433, #438); у журналов проектов/сотрудника свои фиды без этого пресета.
  const presets = view === 'list' ? taskListPresets : taskBuiltinPresets;
  const toolbar = useFilterWorkspace({
    viewKey,
    entity: 'task',
    defs,
    builtinPresets: presets,
    defaultVisibleFields: TASK_DEFAULT_VISIBLE_FIELDS,
    excludeFromServerTree: TASK_EXCLUDE_FROM_SERVER_TREE,
    columnsBridge,
    extBridge,
  });
  const isMobile = useIsMobile();
  // На узкой рабочей зоне (ноутбук 1024–1280 с развёрнутой рейкой) плотная шапка
  // «Задачи» не помещается в одну строку: переключатели очереди и роли уходят
  // во вторую строку под ней, чтобы ничего не обрезалось краем (#1870).
  const { ref: headerRef, below: narrowHeader } = useElementWidthBelow<HTMLDivElement>(1000);
  const splitHeader = !isMobile && narrowHeader;
  const filterRole = toolbar.filters.role;
  const role = !isMobile
    ? desktopRole
    : filterRole === 'creator' ||
        filterRole === 'assignee' ||
        filterRole === 'coexecutor' ||
        filterRole === 'observer'
      ? filterRole
      : undefined;
  // Серверный охват «Все доступные» (#438), «Требует действия» (#1416) и «Просрочено» 1:1 со счётчиком (#1511).
  const allAvailableActive = toolbar.filters.scope === 'all';
  const attentionActive = toolbar.filters.scope === 'my_actions';
  const overdueActive = toolbar.filters.scope === 'my_overdue';
  const deciderActive = toolbar.filters.role === 'decider';
  const effectiveMode: TaskListMode = allAvailableActive
    ? 'all'
    : attentionActive
      ? 'my_actions'
      : overdueActive
        ? 'my_overdue'
        : mode;
  const { data: taskCounters } = useTaskCounters();
  const filterTypeId =
    typeof toolbar.filters.type === 'string' && toolbar.filters.type.length > 0
      ? toolbar.filters.type
      : undefined;
  /** Реестр блоков карточки канбана зависит от выбранного типа и доступности проектов (#1426). */
  const cardFields = useTaskCardFields({
    projectAvailable: projectsAvailable(),
    typeId: filterTypeId,
  });
  // Каталог всех стадий по всем типам текущего режима: даёт счётчики
  // в «Все типы ▾» (при простом выборе снимается `type eq <filterTypeId>`,
  // сбрасывается `viewId` и сохраняется единый `queryKey` среза `closedSlice`, #1689).
  const allTypesStagesParams = useMemo(
    () =>
      resolveAllTypesStagesParams({
        filterTree: toolbar.serverFilter.filterTree,
        viewId: toolbar.serverFilter.viewId,
        closedSliceDays: toolbar.serverFilter.closedSliceDays,
        filterTypeId,
        hasComplexTree: toolbar.hasComplexTree,
      }),
    [
      filterTypeId,
      toolbar.hasComplexTree,
      toolbar.serverFilter.closedSliceDays,
      toolbar.serverFilter.filterTree,
      toolbar.serverFilter.viewId,
    ],
  );
  const { data: allTypeStages } = useTaskStages({
    mode: effectiveMode,
    role: deciderActive ? 'decider' : effectiveMode === 'all_mine' ? role : undefined,
    filterTree: allTypesStagesParams.filterTree,
    viewId: allTypesStagesParams.viewId,
    recentClosedDays: allTypesStagesParams.recentClosedDays,
  });
  const { countsByType, totalTypesCount } = useMemo(() => {
    const byType: Record<string, number> = {};
    let total = 0;
    for (const stage of allTypeStages ?? []) {
      total += stage.count;
      if (stage.typeId) byType[stage.typeId] = (byType[stage.typeId] ?? 0) + stage.count;
    }
    return {
      countsByType: allTypeStages ? byType : undefined,
      totalTypesCount: allTypeStages ? total : undefined,
    };
  }, [allTypeStages]);

  /** Переключение личного режима сбрасывает фильтр-чип «Все доступные» / «Требует действия» / «Просрочено». */
  const handleChangeMode = (next: TaskListMode) => {
    if (allAvailableActive || attentionActive || overdueActive) {
      toolbar.setFilter('scope', undefined);
    }
    onChangeMode(next);
  };
  // Серверный поиск (#956): журнал и колонки пагинированы — клиентский
  // фильтр видел только загруженные строки. Debounce — 250 мс, как у писем.
  const search = useDebouncedValue(toolbar.query.trim(), 250);
  const { data: definitions } = useCustomFieldDefinitions('task');
  const definitionList = useMemo(() => definitions ?? [], [definitions]);
  // Системные и кастомные поля уходят на сервер через `filterTree`/`viewId` (#1319);
  // на клиенте остаются только локальные служебные ключи (портфель, просрочено).
  const clientDefs = useMemo(
    () => defs.filter((def) => TASK_EXCLUDE_FROM_SERVER_TREE.has(def.id)),
    [defs],
  );
  const filter = useMemo<ActiveListFilter<TaskListItem>>(
    () => ({
      defs: clientDefs,
      state: toolbar.filters,
      query: '',
      searchText: taskSearchText,
    }),
    [clientDefs, toolbar.filters],
  );
  const extParams = useMemo<ListExtParams>(
    () => ({
      ...ext.params,
      filter: [],
      filterTree: toolbar.serverFilter.filterTree,
      viewId: toolbar.serverFilter.viewId,
      recentClosedDays: toolbar.serverFilter.closedSliceDays ?? undefined,
    }),
    [ext.params, toolbar.serverFilter],
  );

  const exportCsv = useListExportAction();

  const groupFields = useMemo(() => groupFieldOptions('task', definitionList), [definitionList]);
  const numericFields = useMemo(
    () => numericFieldOptions('task', definitionList),
    [definitionList],
  );

  const effectiveView = isMobile ? 'list' : view;
  const grouped = !isMobile && effectiveView === 'list' && ext.group !== undefined;
  const serverSort: ViewSort | null =
    effectiveView === 'list' && ext.sort[0]
      ? { field: ext.sort[0].field, dir: ext.sort[0].dir }
      : null;

  // Взаимоисключающие быстрые переключатели в шапке (#1416, #1511, модель Битрикс24):
  // «Требует действия» (`my_actions`) и «Просрочено» (`my_overdue`, строго 1:1 со счётчиком).
  // При включении сбрасываем фильтр типа, чтобы цифра на кнопке всегда совпадала с доской (#1689).
  const toggleAttention = () => {
    if (attentionActive) {
      toolbar.setFilter('scope', undefined);
    } else {
      const next: FilterState = { ...toolbar.filters, scope: 'my_actions' };
      delete next.overdue;
      delete next.type;
      toolbar.setFilters(next);
    }
  };
  const toggleOverdue = () => {
    if (overdueActive) {
      toolbar.setFilter('scope', undefined);
    } else {
      const next: FilterState = { ...toolbar.filters, scope: 'my_overdue' };
      delete next.overdue;
      delete next.role;
      delete next.type;
      onChangeRole(undefined);
      toolbar.setFilters(next);
    }
  };
  const counterToggles = (
    <JournalCounterToggles
      attention={{
        count: taskCounters?.actionRequired ?? 0,
        active: attentionActive,
        label: ui.tasks.summaryAttention,
        // «Требует действия» — рабочая очередь (спокойный серый), красной горит только «Просрочено».
        tone: 'muted',
        onToggle: toggleAttention,
      }}
      overdue={{
        // Глобальный счётчик из `GET /tasks/counters`: не обнуляется при включении
        // «Требует действия», поэтому кнопка «Просрочено» не исчезает и не прыгает (#1416).
        count: taskCounters?.overdue ?? 0,
        active: overdueActive,
        label: ui.tasks.summaryOverdue,
        title: ui.tasks.showOverdue,
        tone: 'danger',
        onToggle: toggleOverdue,
      }}
    />
  );

  return (
    <>
      <div
        ref={headerRef}
        className={cn('flex shrink-0 items-center', isMobile ? 'block' : 'h-14 gap-3 px-6')}
      >
        {!isMobile ? (
          <h1 className="shrink-0 text-xl font-semibold text-balance text-foreground">
            {ui.tasks.title}
          </h1>
        ) : null}
        {isMobile ? (
          <MobileTasksJournal
            toolbar={toolbar}
            workspace={toolbar}
            defs={defs}
            presets={presets}
            controlsTarget={mobileOverlayHost}
            showControls={isActiveTab}
          />
        ) : (
          <ListToolbar
            className={cn('min-w-0 flex-1', !isMobile && 'px-0')}
            toolbar={toolbar}
            workspace={toolbar}
            defs={defs}
            builtinPresets={presets}
            // Выбранный одной строкой тип показывает кнопка «Все типы ▾» — чип не дублируем;
            // для сложных условий фильтра (`≠`, `один из`) чип остаётся видимым (#1689).
            hiddenChips={typeof toolbar.filters.type === 'string' ? ['type'] : []}
            hasActiveExt={
              !isMobile && effectiveView === 'list' && (Boolean(ext.group) || ext.totals.length > 0)
            }
            advancedExtSections={
              !isMobile && effectiveView === 'list' ? (
                <FilterPanelExtSections
                  state={ext}
                  groupFields={groupFields}
                  numericFields={numericFields}
                />
              ) : undefined
            }
            onExportCsv={
              !isMobile && effectiveView === 'list'
                ? () =>
                    void exportCsv({
                      entity: 'task',
                      scope: { kind: 'journal', viewKey },
                      filter: [],
                      ...(toolbar.serverFilter.filterTree
                        ? { filterTree: toolbar.serverFilter.filterTree }
                        : {}),
                      ...(toolbar.serverFilter.viewId
                        ? { viewId: toolbar.serverFilter.viewId }
                        : {}),
                      sort: ext.sort,
                      columns: visibleColumnsOf(grouped ? flatFields : taskListFields),
                    })
                : undefined
            }
            left={
              <>
                {/* Закон кнопки создания (вердикт 15.09.2026): label всегда
                  «Создать», высота = поисковой строке (h-8, size default). */}
                <Button
                  onClick={() => openTaskCreate(filterTypeId ? { typeId: filterTypeId } : {})}
                >
                  <Plus data-icon="inline-start" />
                  {ui.common.create}
                </Button>
                {/* Селект типа задач — сразу после «Создать», слева от поиска
                  (в стиле кнопки «Портфели» из модуля «Проекты», #438). */}
                <TaskTypePicker
                  value={filterTypeId}
                  totalCount={totalTypesCount}
                  countsByType={countsByType}
                  onChange={(nextTypeId) => toolbar.setFilter('type', nextTypeId)}
                />
              </>
            }
            right={
              <>
                {/* Быстрые переключатели «Требует действия» / «Просрочено» слева от ролей (#1416). */}
                {!splitHeader ? counterToggles : null}
                {!splitHeader && !deciderActive ? (
                  <TaskModeSwitch
                    mode={effectiveMode}
                    role={role}
                    byRole={taskCounters?.byRole}
                    onChangeMode={handleChangeMode}
                    onChangeRole={onChangeRole}
                  />
                ) : null}
                {!isMobile ? (
                  effectiveView === 'kanban' ? (
                    <KanbanViewSettings viewKey={viewKey} defs={cardFields} />
                  ) : (
                    <ViewSettings
                      viewKey={viewKey}
                      defs={grouped ? flatFields : taskListFields}
                      supportsWrap={grouped}
                    />
                  )
                ) : null}
              </>
            }
          />
        )}
      </div>
      {splitHeader ? (
        <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-1.5 px-6 pb-1.5">
          {counterToggles}
          {!deciderActive ? (
            <TaskModeSwitch
              mode={effectiveMode}
              role={role}
              byRole={taskCounters?.byRole}
              onChangeMode={handleChangeMode}
              onChangeRole={onChangeRole}
            />
          ) : null}
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1">
        {effectiveView === 'list' ? (
          grouped ? (
            <TasksExtTable
              mode={effectiveMode}
              role={role}
              typeId={filterTypeId}
              search={search}
              extParams={extParams}
              ext={ext}
              filter={filter}
              lookupDefs={defs}
            />
          ) : (
            <TaskList
              filter={filter}
              mode={effectiveMode}
              role={role}
              typeId={filterTypeId}
              search={search}
              onCreate={() => openTaskCreate(filterTypeId ? { typeId: filterTypeId } : {})}
              onShowAllMine={() => handleChangeMode('all_mine')}
              extParams={extParams}
              serverSort={serverSort}
              onServerSortCycle={(fieldId) =>
                ext.cycleColumnSort(fieldId, (id) => listFieldOfColumn(id, 'task'))
              }
              isServerSortable={(fieldId) => listFieldOfColumn(fieldId, 'task') !== null}
            />
          )
        ) : (
          <TaskKanban
            mode={effectiveMode}
            role={role}
            typeId={filterTypeId}
            filter={filter}
            serverFilter={toolbar.serverFilter}
            search={search}
            onCreate={() => openTaskCreate(filterTypeId ? { typeId: filterTypeId } : {})}
            onShowAllMine={() => handleChangeMode('all_mine')}
          />
        )}
      </div>
      {(() => {
        if (!isMobile || !isActiveTab) return null;
        const fab = (
          <MobileFab
            label={ui.tasks.createTask}
            onClick={() => openTaskCreate(filterTypeId ? { typeId: filterTypeId } : {})}
            className="pointer-events-auto"
          />
        );
        return mobileOverlayHost ? createPortal(fab, mobileOverlayHost) : fab;
      })()}
    </>
  );
}

/** Колонки выгрузки/вида: видимые поля реестра, которые сервер знает. */
function visibleColumnsOf(fields: readonly { id: string }[]): ListViewColumn[] {
  return fields.flatMap((field) => {
    const listField = listFieldOfColumn(field.id, 'task');
    return listField === null ? [] : [{ field: listField as ListViewColumn['field'] }];
  });
}
