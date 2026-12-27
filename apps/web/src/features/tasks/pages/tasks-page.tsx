/* eslint-disable nodus-internal/max-lines-warn -- журнал задач: шапка + ext-панель #435 (виды, CSV, атрибуты сервером) одной страницей, как прежде */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSearch } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import type { TaskListItem, TaskListMode, ViewSort } from '@nodus/contracts';
import { taskJournalViewKey, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { ListToolbar } from '../../../shared/views/list-toolbar.js';
import { JournalCounterToggles } from '../../../shared/views/journal-counter-toggles.js';
import type { ActiveListFilter } from '../../../shared/views/list-filters.js';
import { useFilterWorkspace } from '../../../shared/views/use-filter-workspace.js';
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
} from '../lib/task-journal-helpers.js';
import { TaskKanban } from '../components/task-kanban.js';
import { TaskList } from '../components/task-list.js';
import { TaskModeSwitch, type MyTaskRole } from '../components/task-mode-switch.js';
import { TaskTypePicker } from '../components/task-type-picker.js';
import { TasksExtTable } from '../components/tasks-ext-table.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { useElementWidthBelow } from '../../../shared/ui/use-element-width.js';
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
  const search = useSearch({ strict: false }) as { view?: string; type?: string };
  // На мобильном всегда открываем одноколоночный список карточек (без канбана, #1283).
  const view = isMobile ? 'list' : search.view === 'list' ? 'list' : 'kanban';
  const [mode, setMode] = useState<TaskListMode>('all_mine');
  const [role, setRole] = useState<MyTaskRole | undefined>(undefined);
  // Выбранный тип задачи хранится на уровне раздела: сохраняется при переключении
  // Список ↔ Канбан и синхронизируется с `search.type` при навигации по истории (#1925).
  // Приводим к нижнему регистру и валидируем UUID, чтобы ручной `?type=...` не вызывал 400 в views API.
  const rawUrlType = typeof search.type === 'string' ? search.type.trim().toLowerCase() : '';
  const urlTypeId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
    rawUrlType,
  )
    ? rawUrlType
    : undefined;
  const [prevUrlTypeId, setPrevUrlTypeId] = useState(urlTypeId);
  const [selectedTypeId, setSelectedTypeId] = useState<string | undefined>(urlTypeId);
  if (prevUrlTypeId !== urlTypeId) {
    setPrevUrlTypeId(urlTypeId);
    setSelectedTypeId(urlTypeId);
  }

  return (
    <div className="relative flex h-full flex-col">
      {/* key по виду: у каждого представления — своя память фильтров (viewKey),
          но выбранные роль («Все мои / Делаю / …») и тип задач общие (#1925). */}
      <TasksSection
        key={view}
        view={view}
        mode={mode}
        role={role}
        selectedTypeId={selectedTypeId}
        onChangeMode={setMode}
        onChangeRole={setRole}
        onChangeTypeId={setSelectedTypeId}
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
  selectedTypeId,
  onChangeMode,
  onChangeRole,
  onChangeTypeId,
  isActiveTab,
  mobileOverlayHost,
}: {
  view: 'list' | 'kanban';
  mode: TaskListMode;
  role?: MyTaskRole;
  selectedTypeId?: string;
  onChangeMode: (next: TaskListMode) => void;
  onChangeRole: (next: MyTaskRole | undefined) => void;
  onChangeTypeId: (next: string | undefined) => void;
  isActiveTab: boolean;
  mobileOverlayHost?: HTMLElement | null;
}) {
  const viewKey = taskJournalViewKey(view, selectedTypeId);
  const taskListFields = useTreeFields(selectedTypeId);
  const flatFields = useTaskTableFields({
    projectVisible: projectsAvailable(),
    typeId: selectedTypeId,
  });
  /** Реестр блоков карточки канбана зависит от выбранного типа и доступности проектов (#1426, #1925). */
  const cardFields = useTaskCardFields({
    projectAvailable: projectsAvailable(),
    typeId: selectedTypeId,
  });
  const ext = useListExt();
  const isMobile = useIsMobile();
  const effectiveView = isMobile ? 'list' : view;
  const useExtTable =
    !isMobile && effectiveView === 'list' && (ext.group !== undefined || ext.totals.length > 0);
  const baseDefs = useTaskFilterDefs({
    projectVisible: projectsAvailable(),
    deciderVisible: true,
  });
  const defs = useMemo(
    () => hideTypeDefWhenScoped(baseDefs, selectedTypeId),
    [baseDefs, selectedTypeId],
  );
  const excludeFromServerTree = useMemo(
    () => excludeTaskTypeFromServerTree(TASK_EXCLUDE_FROM_SERVER_TREE, selectedTypeId),
    [selectedTypeId],
  );
  const columnsBridge = useMemo(
    () =>
      buildTaskJournalColumnsBridge(
        view,
        viewKey,
        cardFields,
        flatFields,
        taskListFields,
        useExtTable,
      ),
    [cardFields, flatFields, taskListFields, useExtTable, view, viewKey],
  );
  const extBridge = useMemo(
    () => buildTaskJournalExtBridge(view, viewKey, flatFields, ext),
    [ext, flatFields, view, viewKey],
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
    excludeFromServerTree,
    columnsBridge,
    extBridge,
  });
  // Отложенное применение `my_actions`/`my_overdue` после сброса per-type `selectedTypeId`,
  // чтобы эффект смены `scopeKey` в `useFilterWorkspaceState` не затёр свежевключённую кнопку (#1925).
  const pendingScopeRef = useRef<'my_actions' | 'my_overdue' | null>(null);
  useEffect(() => {
    if (!selectedTypeId && pendingScopeRef.current) {
      const scope = pendingScopeRef.current;
      pendingScopeRef.current = null;
      toolbar.setFilters({ scope });
    }
  }, [selectedTypeId, toolbar]);
  const { ref: headerRef, below: narrowHeader } = useElementWidthBelow<HTMLDivElement>(1000);
  const splitHeader = !isMobile && narrowHeader;
  const role = resolveJournalRole(isMobile, desktopRole, toolbar.filters.role);
  const allAvailableActive = toolbar.filters.scope === 'all';
  const attentionActive = toolbar.filters.scope === 'my_actions';
  const overdueActive = toolbar.filters.scope === 'my_overdue';
  const deciderActive = toolbar.filters.role === 'decider';
  const effectiveMode = resolveJournalEffectiveMode(toolbar.filters.scope, mode);
  const { data: taskCounters } = useTaskCounters();
  const filterTypeId =
    selectedTypeId ??
    (typeof toolbar.filters.type === 'string' && toolbar.filters.type.length > 0
      ? toolbar.filters.type
      : undefined);
  const allTypesStagesParams = useMemo(
    () =>
      resolveJournalAllTypesStagesParams({
        selectedTypeId,
        filterTree: toolbar.serverFilter.filterTree,
        viewId: toolbar.serverFilter.viewId,
        closedSliceDays: toolbar.serverFilter.closedSliceDays,
        filterTypeId,
        hasComplexTree: toolbar.hasComplexTree,
      }),
    [
      filterTypeId,
      selectedTypeId,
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
  const { countsByType, totalTypesCount } = useMemo(
    () => aggregateTaskStageCounts(allTypeStages),
    [allTypeStages],
  );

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

  const serverSort: ViewSort | null =
    effectiveView === 'list' && ext.sort[0]
      ? { field: ext.sort[0].field, dir: ext.sort[0].dir }
      : null;

  const toggleAttention = () => {
    if (attentionActive) return toolbar.setFilter('scope', undefined);
    if (selectedTypeId) {
      pendingScopeRef.current = 'my_actions';
      onChangeTypeId(undefined);
      return;
    }
    toolbar.setFilters(buildQueueToggleFilters(toolbar.filters, 'my_actions'));
  };
  const toggleOverdue = () => {
    if (overdueActive) return toolbar.setFilter('scope', undefined);
    onChangeRole(undefined);
    if (selectedTypeId) {
      pendingScopeRef.current = 'my_overdue';
      onChangeTypeId(undefined);
      return;
    }
    toolbar.setFilters(buildQueueToggleFilters(toolbar.filters, 'my_overdue'));
  };
  /** Переключение выбранного типа задач в верхнем селекте: меняет per-type viewKey (#1925). */
  const handleSelectType = (nextTypeId: string | undefined) => {
    if (!nextTypeId && toolbar.filters.type !== undefined) {
      toolbar.setFilter('type', undefined);
    }
    onChangeTypeId(nextTypeId);
  };
  const counterToggles = (
    <JournalCounterToggles
      attention={{
        count: taskCounters?.actionRequired ?? 0,
        active: attentionActive,
        label: ui.tasks.summaryAttention,
        tone: 'muted',
        onToggle: toggleAttention,
      }}
      overdue={{
        count: taskCounters?.overdue ?? 0,
        active: overdueActive,
        label: ui.tasks.summaryOverdue,
        title: ui.tasks.showOverdue,
        tone: 'danger',
        onToggle: toggleOverdue,
      }}
    />
  );

  const handleExportCsv =
    !isMobile && effectiveView === 'list'
      ? () =>
          void exportCsv(
            buildTaskExportBody({
              viewKey,
              selectedTypeId,
              filterTree: toolbar.serverFilter.filterTree,
              viewId: toolbar.serverFilter.viewId,
              sort: ext.sort,
              fields: useExtTable ? flatFields : taskListFields,
            }),
          )
      : undefined;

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
            hiddenChips={selectedTypeId || typeof toolbar.filters.type === 'string' ? ['type'] : []}
            excludeFieldIds={excludeFromServerTree}
            columnsMode={effectiveView === 'kanban' ? 'card_fields' : 'columns'}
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
            onExportCsv={handleExportCsv}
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
                  (в стиле кнопки «Портфели» из модуля «Проекты», #438, #1925). */}
                <TaskTypePicker
                  value={filterTypeId}
                  totalCount={totalTypesCount}
                  countsByType={countsByType}
                  onChange={handleSelectType}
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
                      defs={useExtTable ? flatFields : taskListFields}
                      supportsWrap={useExtTable}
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
          useExtTable ? (
            <TasksExtTable
              viewKey={viewKey}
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
              viewKey={viewKey}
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
            viewKey={viewKey}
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
