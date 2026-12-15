import { useCallback, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Archive, Plus, RotateCcw } from 'lucide-react';
import {
  effectiveFilterTree,
  isFinalState,
  Permission,
  ui,
  type ProjectListItem,
  type ViewSort,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { openProjectCreate } from '../../../shared/projects/project-create-store.js';
import { MobileFab } from '../../../shared/ui/mobile-fab.js';
import { useProjectCounters } from '../../../shared/api/projects-counters.js';
import { DataTable, type DataTableExt } from '../../../shared/views/data-table.js';
import { JournalCounterToggles } from '../../../shared/views/journal-counter-toggles.js';
import { ListToolbar } from '../../../shared/views/list-toolbar.js';
import { activeFiltersCount } from '../../../shared/views/list-filters.js';
import { makeCardRowMenuItems } from '../../../shared/views/card-row-menu.js';
import { useFilterWorkspace } from '../../../shared/views/use-filter-workspace.js';
import { createViewStoreColumnsBridge } from '../../../shared/views/view-store-columns-bridge.js';
import type { RowMenuItem } from '../../../shared/views/row-menu.js';
import {
  PROJECT_DEFAULT_VISIBLE_FIELDS,
  PROJECT_EXCLUDE_FROM_SERVER_TREE,
  projectBuiltinPresets,
  useProjectFilterDefs,
} from '../../../shared/views/project-filter-fields.js';
import { useProjectTableFields } from '../../../shared/views/project-table-fields.js';
import { ViewSettings } from '../../../shared/views/view-settings.js';
import { useProjectPortfolioCounts } from '../api/portfolio-counts.js';
import {
  useCreateProjectGroup,
  useDeleteProjectGroup,
  useRenameProjectGroup,
} from '../api/project-catalog-mutations.js';
import { useArchiveProject, useUnarchiveProject } from '../api/project-mutations.js';
import { useProjectGroups, useProjectsJournal } from '../api/projects-api.js';
import { ProjectArchiveDialog } from '../components/project-archive-dialog.js';
import { MobileProjectCardList } from '../components/mobile-project-card-list.js';
import { PortfolioDeleteDialog, PortfolioRenameDialog } from '../components/portfolio-dialogs.js';
import { PortfolioMenu } from '../components/portfolio-menu.js';
import {
  archivedOfFilter,
  buildProjectJournalFilters,
  folderOfFilter,
  hasFilterTreeField,
  PROJECT_SERVER_SORT_FIELD,
  type ProjectJournalFilters,
} from '../lib/project-journal.js';
import { canEditProject } from '../lib/project-edit-rights.js';
import {
  buildPortfolioFolders,
  portfolioFilterOf,
  type PortfolioFolder,
} from '../lib/portfolio-folders.js';

/**
 * Проекты: журнал канонической таблицей (shared/views, ключ `projects.list`)
 * и КНОПКА «Портфели» в строке инструментов (#559, решение 16.11.2026) —
 * сразу после «Создать», как в Битрикс24.
 * Фильтры и сортировка — СЕРВЕРНЫЕ (портфель/тип/статус маршрута/архив/роль/
 * видимость, сортировка по коду/названию/статусу/сроку/активности, #856) с
 * курсорной пагинацией. Смена рабочих статусов происходит внутри карточки по
 * кнопкам маршрута; в контекстном меню строки — только «В архив» (для
 * завершённых) и «Вернуть из архива».
 */
export function ProjectsPage({
  isActiveTab = true,
  mobileOverlayHost,
}: {
  /** Активна ли вкладка «Проекты» в мобильном пейджере «Задачи и проекты» (#1283). */
  isActiveTab?: boolean;
  /** Неподвижный слой поверх пейджера для «Фильтров» и FAB `+`. */
  mobileOverlayHost?: HTMLElement | null;
} = {}) {
  const isMobile = useIsMobile();
  const [serverSort, setServerSort] = useState<ViewSort | null>(null);
  // Реестр колонок — хук: атрибуты портала (#632) приходят с сервера.
  const fields = useProjectTableFields();
  const filterDefs = useProjectFilterDefs();
  const columnsBridge = useMemo(
    () => createViewStoreColumnsBridge('projects.list', 'project', fields),
    [fields],
  );
  const toolbar = useFilterWorkspace({
    viewKey: 'projects.list',
    entity: 'project',
    defs: filterDefs,
    builtinPresets: projectBuiltinPresets,
    defaultVisibleFields: PROJECT_DEFAULT_VISIBLE_FIELDS,
    excludeFromServerTree: PROJECT_EXCLUDE_FROM_SERVER_TREE,
    columnsBridge,
  });
  // Переключатель «Все / Мои» убран в фильтры (#1416): по умолчанию виден весь доступный срез,
  // а пресет «Мои проекты» (`scope: 'mine'`) сужает до личного участия.
  const scope: 'all' | 'mine' = toolbar.filters.scope === 'mine' ? 'mine' : 'all';
  const actionRequiredActive = toolbar.filters.actionRequired === 'yes';
  const { data: projectCounters } = useProjectCounters();
  const search = useDebouncedValue(toolbar.query, 250);
  const selection = folderOfFilter(toolbar.filters.portfolio);
  const explicitArchived = archivedOfFilter(toolbar.filters.archived);
  const activeSavedView = toolbar.serverFilter.viewId
    ? toolbar.views.find((v) => v.id === toolbar.serverFilter.viewId)
    : undefined;
  const treeFiltersArchived =
    hasFilterTreeField(toolbar.serverFilter.fullTree, 'archived') ||
    (activeSavedView
      ? hasFilterTreeField(effectiveFilterTree(activeSavedView), 'archived')
      : false);
  // Находка 2A: если filterTree/viewId фильтруют по archived, передаём archived=all.
  const archived = explicitArchived ?? (treeFiltersArchived ? 'all' : undefined);
  const filters = useMemo<ProjectJournalFilters>(
    () =>
      buildProjectJournalFilters({
        scope,
        search,
        state: toolbar.filters,
        archived,
        serverSort,
        actionRequiredActive,
        filterTree: toolbar.serverFilter.filterTree,
        viewId: toolbar.serverFilter.viewId,
      }),
    [
      scope,
      search,
      toolbar.filters,
      archived,
      serverSort,
      actionRequiredActive,
      toolbar.serverFilter.filterTree,
      toolbar.serverFilter.viewId,
    ],
  );
  const { data, isLoading, hasNextPage, isFetchingNextPage, fetchNextPage } =
    useProjectsJournal(filters);
  const items = useMemo(() => data?.pages.flatMap((page) => page.items) ?? [], [data]);
  const openCard = useOpenCard();
  const archiveMutation = useArchiveProject();
  const unarchiveMutation = useUnarchiveProject();
  const permissions = useAuthStore((s) => s.user?.permissions);
  const canManageAny = (permissions ?? []).includes(Permission.PROJECT_MANAGE);
  const canCreate = (permissions ?? []).includes(Permission.PROJECT_CREATE);
  const groupsQuery = useProjectGroups();
  const countsQuery = useProjectPortfolioCounts(scope);
  const folders = useMemo(
    () => buildPortfolioFolders(groupsQuery.data ?? [], countsQuery.data ?? []),
    [groupsQuery.data, countsQuery.data],
  );
  const createFolder = useCreateProjectGroup();
  const renameFolder = useRenameProjectGroup();
  const deleteFolder = useDeleteProjectGroup();

  const [archiveTarget, setArchiveTarget] = useState<ProjectListItem | null>(null);
  const [renameFolderTarget, setRenameFolderTarget] = useState<PortfolioFolder | null>(null);
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<PortfolioFolder | null>(null);

  // Портфель-фильтр больше не живёт в реестре полей (имя показывает кнопка),
  // поэтому «фильтруем» его учитываем отдельно — иначе пустой журнал папки
  // показывал бы текст «проектов нет» вместо «ничего не найдено».
  const filtering =
    toolbar.query.trim() !== '' ||
    selection !== 'all' ||
    toolbar.hasComplexTree ||
    Boolean(toolbar.serverFilter.filterTree) ||
    Boolean(toolbar.serverFilter.viewId) ||
    activeFiltersCount(filterDefs, toolbar.filters) > 0;

  /** Клик по папке: серверный фильтр журнала. */
  function selectFolder(folderId: string) {
    const next = { ...toolbar.filters };
    const portfolio = portfolioFilterOf(folderId);
    if (portfolio) next.portfolio = portfolio;
    else delete next.portfolio;
    toolbar.setFilters(next);
  }

  /** Цикл серверной сортировки по клику заголовка: asc → desc → сброс (#856). */
  const tableExt = useMemo<DataTableExt<ProjectListItem>>(
    () => ({
      serverSort,
      isServerSortable: (field) => field.id in PROJECT_SERVER_SORT_FIELD,
      onServerSortCycle: (fieldId) => {
        if (!(fieldId in PROJECT_SERVER_SORT_FIELD)) return;
        setServerSort((prev) => {
          if (!prev || prev.field !== fieldId) return { field: fieldId, dir: 'asc' };
          if (prev.dir === 'asc') return { field: fieldId, dir: 'desc' };
          return null;
        });
      },
    }),
    [serverSort],
  );

  /** Действия меню строки (#856): рабочие статусы меняются кнопками маршрута в карточке;
   *  здесь — системный архив завершённых проектов и возврат из архива. */
  function rowMenu(project: ProjectListItem): RowMenuItem[] {
    const base = makeCardRowMenuItems({ kind: 'project', id: project.id }, openCard);
    const actions: RowMenuItem[] = [];
    if (project.archivedAt !== null) {
      if (project.myMembership.manager || canManageAny) {
        actions.push({
          id: 'unarchive',
          icon: <RotateCcw className="size-3.5" />,
          label: ui.projects.statusUnarchive,
          separatorBefore: true,
          onSelect: () => unarchiveMutation.mutate({ id: project.id }),
        });
      }
    } else if (isFinalState(project.stage.systemState) && canEditProject(project, canManageAny)) {
      actions.push({
        id: 'archive',
        icon: <Archive className="size-3.5" />,
        label: ui.projects.statusArchive,
        separatorBefore: true,
        onSelect: () => setArchiveTarget(project),
      });
    }
    return [...base, ...actions];
  }

  const openCreate = () =>
    openProjectCreate(
      selection !== 'all' && selection !== 'none' ? { portfolioId: selection } : {},
    );

  const portfolioControl = (
    <PortfolioMenu
      tree={folders}
      selection={selection}
      canCreate={canCreate}
      canManage={canManageAny}
      allLabel={scope === 'mine' ? ui.projects.portfolioMyProjects : undefined}
      onCreate={(name) => createFolder.mutate(name)}
      onSelect={selectFolder}
      onRename={setRenameFolderTarget}
      onDelete={setDeleteFolderTarget}
    />
  );

  const handleOpenProjectRow = useCallback(
    (project: ProjectListItem, rowEl: HTMLElement) =>
      openCard({ kind: 'project', id: project.id }, rowEl.getBoundingClientRect()),
    [openCard],
  );
  const projectRowKey = useCallback((project: ProjectListItem) => project.id, []);

  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-col">
      <div className={isMobile ? 'shrink-0' : 'flex h-14 shrink-0 items-center gap-3 px-6'}>
        {!isMobile ? (
          <h1 className="shrink-0 text-xl font-semibold text-balance text-foreground">
            {ui.projects.title}
            <span className="ml-2 align-middle font-mono text-label-lg font-normal text-muted-foreground tabular-nums">
              {items.length}
              {hasNextPage ? '+' : ''}
            </span>
          </h1>
        ) : null}
        <ListToolbar
          className={isMobile ? 'min-w-0 flex-1' : 'min-w-0 flex-1 px-0'}
          toolbar={toolbar}
          workspace={toolbar}
          defs={filterDefs}
          builtinPresets={projectBuiltinPresets}
          // Десктоп: имя выбранной папки носит кнопка «Портфели» — чип в строке
          // фильтров не дублирует её (вердикт 13.11.2026). Телефон (#1283):
          // верхняя кнопка «Портфели» убрана, портфель выбирается внутри «Фильтров»
          // и при выборе отображается чипом сброса и счётчиком.
          hiddenChips={isMobile ? [] : ['portfolio']}
          mobileJournal
          mobileControlsTarget={mobileOverlayHost}
          mobileShowControls={isActiveTab}
          left={
            <>
              <Button type="button" onClick={openCreate}>
                <Plus data-icon="inline-start" />
                {ui.common.create}
              </Button>
              {portfolioControl}
            </>
          }
          right={
            <>
              {!isMobile ? (
                <JournalCounterToggles
                  attention={{
                    count: projectCounters?.actionRequired ?? 0,
                    active: actionRequiredActive,
                    label: ui.projects.summaryAttention,
                    tone: (projectCounters?.buckets.important ?? 0) > 0 ? 'danger' : 'muted',
                    onToggle: () =>
                      toolbar.setFilter('actionRequired', actionRequiredActive ? undefined : 'yes'),
                  }}
                />
              ) : null}
              {!isMobile ? <ViewSettings viewKey="projects.list" defs={fields} /> : null}
            </>
          }
        />
      </div>

      <div className="min-h-0 flex-1">
        {isMobile ? (
          <MobileProjectCardList
            projects={items}
            isLoading={isLoading}
            hasNextPage={hasNextPage}
            isFetchingNextPage={isFetchingNextPage}
            onLoadMore={() => void fetchNextPage()}
            onOpenProject={(projectId) => openCard({ kind: 'project', id: projectId })}
            emptyTitle={filtering ? ui.projects.journalEmptyFiltered : ui.projects.journalEmpty}
          />
        ) : (
          <DataTable
            viewKey="projects.list"
            defs={fields}
            rows={items}
            rowKey={projectRowKey}
            isLoading={isLoading}
            hasNextPage={hasNextPage}
            isFetchingNextPage={isFetchingNextPage}
            onLoadMore={() => void fetchNextPage()}
            onOpenRow={handleOpenProjectRow}
            rowMenu={rowMenu}
            ext={tableExt}
            label={ui.projects.title}
            emptyTitle={filtering ? ui.projects.journalEmptyFiltered : ui.projects.journalEmpty}
          />
        )}
      </div>

      {isMobile && isActiveTab && canCreate ? (
        mobileOverlayHost ? (
          createPortal(
            <MobileFab
              label={ui.common.create}
              onClick={openCreate}
              className="pointer-events-auto"
            />,
            mobileOverlayHost,
          )
        ) : (
          <MobileFab label={ui.common.create} onClick={openCreate} />
        )
      ) : null}

      <ProjectArchiveDialog
        name={archiveTarget?.name ?? null}
        open={archiveTarget !== null}
        onCancel={() => setArchiveTarget(null)}
        onConfirm={() => {
          if (archiveTarget) archiveMutation.mutate({ id: archiveTarget.id });
          setArchiveTarget(null);
        }}
      />
      <PortfolioRenameDialog
        folder={renameFolderTarget}
        onCancel={() => setRenameFolderTarget(null)}
        onConfirm={(name) => {
          if (renameFolderTarget) renameFolder.mutate({ id: renameFolderTarget.id, name });
          setRenameFolderTarget(null);
        }}
      />
      <PortfolioDeleteDialog
        folder={deleteFolderTarget}
        onCancel={() => setDeleteFolderTarget(null)}
        onConfirm={() => {
          // Проекты папки не удаляются: сервер переносит их в «Без портфеля»
          // одной транзакцией, кэш журнала уже снял с них портфель.
          if (deleteFolderTarget) deleteFolder.mutate(deleteFolderTarget.id);
          setDeleteFolderTarget(null);
        }}
      />
    </div>
  );
}
