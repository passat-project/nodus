/* eslint-disable nodus-internal/max-lines-warn -- журнал задач: шапка + ext-панель #435 (виды, CSV, атрибуты сервером) одной страницей, как прежде */
import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { useSearch } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import type {
  ListViewColumn,
  SavedView,
  TaskListItem,
  TaskListMode,
  ViewSort,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { ListToolbar } from '../../../shared/views/list-toolbar.js';
import { JournalCounterToggles } from '../../../shared/views/journal-counter-toggles.js';
import type { ActiveListFilter, FilterState } from '../../../shared/views/list-filters.js';
import { useListToolbar } from '../../../shared/views/use-list-toolbar.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import { ViewSettings } from '../../../shared/views/view-settings.js';
import { KanbanViewSettings } from '../../../shared/views/kanban-view-settings.js';
import { useTaskCounters } from '../../../shared/api/tasks-counters.js';
import { useTaskStages } from '../../../shared/api/task-stages.js';
import { projectsAvailable } from '../../../shared/api/projects-available.js';
import { useTaskCardFields } from '../../../shared/views/task-card-fields.js';
import {
  taskBuiltinPresets,
  taskListPresets,
  taskSearchText,
  useTaskFilterDefs,
} from '../../../shared/views/task-filter-fields.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import {
  sanitizeSavedViewExt,
  splitAttributeFilter,
} from '../../../shared/views/list-ext/list-ext-predicates.js';
import { predicatesToFilterState } from '../../../shared/views/list-ext/predicates-to-filter-state.js';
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
import {
  useCreateSavedView,
  useDeleteSavedView,
  useJournalSavedViews,
} from '../../../shared/views/list-ext/saved-views-api.js';
import { useTaskTableFields } from '../../../shared/views/task-table-fields.js';
import { useViewStore } from '../../../shared/views/view-store.js';
import { useTaskListFields as useTreeFields } from '../lib/task-fields.js';
import { TaskKanban } from '../components/task-kanban.js';
import { TaskList } from '../components/task-list.js';
import { TaskModeSwitch, type MyTaskRole } from '../components/task-mode-switch.js';
import { TaskTypePicker } from '../components/task-type-picker.js';
import { TasksExtTable } from '../components/tasks-ext-table.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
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
  const ext = useListExt();
  const [activeViewId, setActiveViewId] = useState<string | undefined>(undefined);
  // «Ждут моего решения» и «Все доступные» доступны в обоих видах раздела «Задачи»
  // (#433, #438); у журналов проектов/сотрудника свои фиды без этого пресета.
  const presets = view === 'list' ? taskListPresets : taskBuiltinPresets;
  const toolbar = useListToolbar(viewKey, presets);
  const isMobile = useIsMobile();
  const filterRole = toolbar.filters.role;
  const role = !isMobile
    ? desktopRole
    : filterRole === 'creator' ||
        filterRole === 'assignee' ||
        filterRole === 'coexecutor' ||
        filterRole === 'observer'
      ? filterRole
      : undefined;
  // Серверный охват «Все доступные» (#438), «Требует внимания» (#1416) и «Просрочено» 1:1 со счётчиком (#1511).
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
  // в «Все типы ▾» (не пропадают при выборе одного типа);
  // в «Все типы» разделяет один ключ кэша с TaskKanban (0 лишних запросов).
  const { data: allTypeStages } = useTaskStages({
    mode: effectiveMode,
    role: deciderActive ? 'decider' : effectiveMode === 'all_mine' ? role : undefined,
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

  /** Переключение личного режима сбрасывает фильтр-чип «Все доступные» / «Требует внимания» / «Просрочено». */
  const handleChangeMode = (next: TaskListMode) => {
    if (allAvailableActive || attentionActive || overdueActive) {
      toolbar.setFilter('scope', undefined);
    }
    onChangeMode(next);
  };
  // Серверный поиск (#956): журнал и колонки пагинированы — клиентский
  // фильтр видел только загруженные строки. Debounce — 250 мс, как у писем.
  const search = useDebouncedValue(toolbar.query.trim(), 250);
  const defs = useTaskFilterDefs({
    projectVisible: projectsAvailable(),
    deciderVisible: true,
  });
  const { data: definitions } = useCustomFieldDefinitions('task');
  const definitionList = useMemo(() => definitions ?? [], [definitions]);
  // Атрибутные фильтры уходят на сервер (#435): панель пишет их в ту же
  // FilterState (чипы/пресеты прежние), запрос несёт предикаты.
  const split = useMemo(
    () => splitAttributeFilter(toolbar.filters, definitionList),
    [toolbar.filters, definitionList],
  );
  const clientDefs = useMemo(
    () => defs.filter((def) => !split.serverFieldIds.has(def.id)),
    [defs, split.serverFieldIds],
  );
  const filter = useMemo<ActiveListFilter<TaskListItem>>(
    // Запрос уже применил сервер: на клиенте — только не переведённые поля.
    () => ({
      defs: view === 'list' ? clientDefs : defs,
      state: toolbar.filters,
      query: '',
      searchText: taskSearchText,
    }),
    [view, clientDefs, defs, toolbar.filters],
  );
  const extParams = useMemo<ListExtParams>(
    () => ({ ...ext.params, filter: split.predicates }),
    [ext.params, split.predicates],
  );

  // Сохранённые виды журнала (#435): личные, применение — как пресет (фильтры
  // в панель, сортировка/группировка/итоги/колонки — в свои механики).
  const savedViewsQuery = useJournalSavedViews(view === 'list' ? 'task' : undefined);
  const createView = useCreateSavedView();
  const deleteView = useDeleteSavedView();
  const exportCsv = useListExportAction();
  const flatFields = useTaskTableFields({ projectVisible: projectsAvailable() });

  const savedViews = useMemo(
    () =>
      (savedViewsQuery.data ?? []).map((viewEntry) =>
        sanitizeSavedViewExt(viewEntry, definitionList),
      ),
    [savedViewsQuery.data, definitionList],
  );

  const applySavedView = (saved: SavedView) => {
    toolbar.setFilters(predicatesToFilterState(saved.filter));
    ext.applyViewExt(saved);
    applyViewColumns(saved);
    setActiveViewId(saved.id);
  };

  /** Колонки вида → порядок/видимость view-store (id реестров совпадают). */
  const applyViewColumns = (saved: SavedView) => {
    const visible = new Set<string>(saved.columns.map((column: ListViewColumn) => column.field));
    const byId = new Map([...flatFields, ...taskListFields].map((f) => [f.id, f]));
    const ordered = [
      ...saved.columns.flatMap((column: ListViewColumn) => byId.get(column.field) ?? []),
      ...[...byId.values()].filter((f) => !visible.has(f.id)),
    ];
    useViewStore.getState().applyOrder(
      viewKey,
      ordered.map((f) => ({ id: f.id, visible: visible.has(f.id) })),
    );
  };

  const saveView = (name: string) => {
    createView.mutate(
      {
        name,
        entity: 'task',
        scope: { kind: 'journal' },
        level: 'personal',
        filter: split.predicates,
        sort: ext.sort,
        group: ext.group,
        totals: ext.totals,
        columns: visibleColumnsOf(flatFields),
      },
      {
        onSuccess: (saved) => {
          setActiveViewId(saved.id);
          toast.success(ui.lists.panel.viewSaved);
        },
        onError: () => toast.error(ui.lists.panel.saveViewError),
      },
    );
  };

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
  // «Требует внимания» (`my_actions`) и «Просрочено» (`my_overdue`, строго 1:1 со счётчиком).
  const toggleAttention = () => {
    if (attentionActive) {
      toolbar.setFilter('scope', undefined);
    } else {
      const next: FilterState = { ...toolbar.filters, scope: 'my_actions' };
      delete next.overdue;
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
        // «Требует внимания» — рабочая очередь (спокойный серый), красной горит только «Просрочено».
        tone: 'muted',
        onToggle: toggleAttention,
      }}
      overdue={{
        // Глобальный счётчик из `GET /tasks/counters`: не обнуляется при включении
        // «Требует внимания», поэтому кнопка «Просрочено» не исчезает и не прыгает (#1416).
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
      <div className={cn('flex shrink-0 items-center', isMobile ? 'block' : 'h-14 gap-3 px-6')}>
        {!isMobile ? (
          <h1 className="shrink-0 text-xl font-semibold text-balance text-foreground">
            {ui.tasks.title}
          </h1>
        ) : null}
        {isMobile ? (
          <MobileTasksJournal
            toolbar={toolbar}
            defs={defs}
            presets={presets}
            controlsTarget={mobileOverlayHost}
            showControls={isActiveTab}
          />
        ) : (
          <ListToolbar
            className={cn('min-w-0 flex-1', !isMobile && 'px-0')}
            toolbar={toolbar}
            defs={defs}
            builtinPresets={presets}
            // Выбранный тип показывает кнопка «Все типы ▾» — чип в строке поиска не дублируем.
            hiddenChips={['type']}
            ext={
              !isMobile && effectiveView === 'list'
                ? {
                    sections: (
                      <FilterPanelExtSections
                        state={ext}
                        groupFields={groupFields}
                        numericFields={numericFields}
                      />
                    ),
                    savedViews: {
                      views: savedViews,
                      activeViewId,
                      onApply: applySavedView,
                      onDelete: (saved) => {
                        deleteView.mutate(saved.id, {
                          onSuccess: () => toast.success(ui.lists.panel.viewDeleted),
                        });
                      },
                    },
                    onSaveView: saveView,
                    onExportCsv: () =>
                      void exportCsv({
                        entity: 'task',
                        scope: { kind: 'journal' },
                        filter: split.predicates,
                        sort: ext.sort,
                        columns: visibleColumnsOf(grouped ? flatFields : taskListFields),
                      }),
                    removedFieldIds: [...split.removedFieldIds],
                    onReset: () => {
                      ext.reset();
                      setActiveViewId(undefined);
                    },
                  }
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
                {/* Быстрые переключатели «Требует внимания» / «Просрочено» слева от ролей (#1416). */}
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
                {!isMobile ? (
                  effectiveView === 'kanban' ? (
                    <KanbanViewSettings viewKey={viewKey} defs={cardFields} />
                  ) : (
                    <ViewSettings viewKey={viewKey} defs={grouped ? flatFields : taskListFields} />
                  )
                ) : null}
              </>
            }
          />
        )}
      </div>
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
