import { useDeferredValue, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Archive, Plus, RotateCcw } from 'lucide-react';
import type {
  ProjectArchivedFilter,
  ProjectListItem,
  ProjectSortField,
  ViewSort,
} from '@nodus/contracts';
import { isFinalState, Permission, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { openProjectCreate } from '../../../shared/projects/project-create-store.js';
import { MobileFab } from '../../../shared/ui/mobile-fab.js';
import { SEGMENTED_ACTIVE_TONAL, SegmentedControl } from '../../../shared/ui/segmented-control.js';
import { DataTable, type DataTableExt } from '../../../shared/views/data-table.js';
import { ListToolbar } from '../../../shared/views/list-toolbar.js';
import { activeFiltersCount } from '../../../shared/views/list-filters.js';
import { makeCardRowMenuItems } from '../../../shared/views/card-row-menu.js';
import { useListToolbar } from '../../../shared/views/use-list-toolbar.js';
import type { RowMenuItem } from '../../../shared/views/row-menu.js';
import {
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
import type { ProjectJournalFilters, ProjectRoleFilter } from '../lib/project-journal.js';
import { canEditProject } from '../lib/project-edit-rights.js';
import {
  buildPortfolioFolders,
  portfolioFilterOf,
  type PortfolioFolder,
} from '../lib/portfolio-folders.js';

const SCOPE_KEY = 'nodus-projects-scope-v1';

/** Соответствие id колонки таблицы `projects.list` полю серверной сортировки (#856). */
const PROJECT_SERVER_SORT_FIELD: Readonly<Record<string, ProjectSortField>> = {
  code: 'code',
  name: 'name',
  status: 'stage',
  endDate: 'endDate',
  activityAt: 'activity',
};

/** «Все / Мои» журнала: «Все» — весь видимый срез (открытые + секретные
 *  моего участия), «Мои» — только моё участие; выбор помнится. */
function useJournalScope(): ['all' | 'mine', (scope: 'all' | 'mine') => void] {
  const [scope, setScope] = useState<'all' | 'mine'>(() =>
    localStorage.getItem(SCOPE_KEY) === 'mine' ? 'mine' : 'all',
  );
  return [
    scope,
    (next) => {
      localStorage.setItem(SCOPE_KEY, next);
      setScope(next);
    },
  ];
}

/** Выбранная папка из фильтра журнала: `all` — «Все проекты» (#559). */
function folderOfFilter(value: unknown): string {
  return typeof value === 'string' && value !== '' ? value : 'all';
}

/** Фильтр системного архива: по умолчанию архивные скрыты (`exclude`). */
function archivedOfFilter(value: unknown): ProjectArchivedFilter | undefined {
  return value === 'exclude' || value === 'only' || value === 'all' ? value : undefined;
}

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
  const [savedScope, setScope] = useJournalScope();
  // Телефон (#1283): без переключателя «Все/Мои» — весь видимый срез, а портфель выбирается в «Фильтрах».
  const scope = isMobile ? 'all' : savedScope;
  const [serverSort, setServerSort] = useState<ViewSort | null>(null);
  const toolbar = useListToolbar('projects.journal', projectBuiltinPresets);
  // Реестр колонок — хук: атрибуты портала (#632) приходят с сервера.
  const fields = useProjectTableFields();
  const filterDefs = useProjectFilterDefs();
  const search = useDeferredValue(toolbar.query);
  const selection = folderOfFilter(toolbar.filters.portfolio);
  const archived = archivedOfFilter(toolbar.filters.archived);
  const filters = useMemo<ProjectJournalFilters>(() => {
    const state = toolbar.filters;
    const sortBy = serverSort ? PROJECT_SERVER_SORT_FIELD[serverSort.field] : undefined;
    return {
      scope,
      search,
      role: typeof state.role === 'string' ? (state.role as ProjectRoleFilter) : undefined,
      visibility:
        state.visibility === 'open' || state.visibility === 'secret' ? state.visibility : undefined,
      typeId: typeof state.typeId === 'string' && state.typeId !== '' ? state.typeId : undefined,
      stageId:
        typeof state.stageId === 'string' && state.stageId !== '' ? state.stageId : undefined,
      archived,
      sortBy,
      sortDir: sortBy ? serverSort?.dir : undefined,
      portfolioId:
        typeof state.portfolio === 'string' && state.portfolio !== '' ? state.portfolio : undefined,
    };
  }, [scope, search, toolbar.filters, archived, serverSort]);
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

  const scopeControl = (
    <SegmentedControl
      size="sm"
      ariaLabel={ui.projects.title}
      value={scope}
      options={[
        { value: 'all', label: ui.projects.scopeAll },
        { value: 'mine', label: ui.projects.scopeMine },
      ]}
      onChange={setScope}
      activeClassName={SEGMENTED_ACTIVE_TONAL}
      className="w-32 shrink-0"
    />
  );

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
              {!isMobile ? scopeControl : null}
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
            rowKey={(project) => project.id}
            isLoading={isLoading}
            hasNextPage={hasNextPage}
            isFetchingNextPage={isFetchingNextPage}
            onLoadMore={() => void fetchNextPage()}
            onOpenRow={(project, rowEl) =>
              openCard({ kind: 'project', id: project.id }, rowEl.getBoundingClientRect())
            }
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
          if (archiveTarget) {
            archiveMutation.mutate({ id: archiveTarget.id });
          }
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
