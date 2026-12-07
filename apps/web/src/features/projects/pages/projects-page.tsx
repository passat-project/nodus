import { useDeferredValue, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Archive, CheckCircle2, Plus, RotateCcw } from 'lucide-react';
import type { ProjectListItem } from '@nodus/contracts';
import { Permission, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { openProjectCreate } from '../../../shared/projects/project-create-store.js';
import { MobileFab } from '../../../shared/ui/mobile-fab.js';
import { SEGMENTED_ACTIVE_TONAL, SegmentedControl } from '../../../shared/ui/segmented-control.js';
import { DataTable } from '../../../shared/views/data-table.js';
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
import { useProjectStatus } from '../api/project-mutations.js';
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

/** Статус внутри папки: пустой фильтр — «все статусы». */
function statusOfFilter(value: unknown): NonNullable<ProjectJournalFilters['status']> | 'all' {
  return value === 'active' || value === 'completed' || value === 'archived' ? value : 'all';
}

/**
 * Проекты: журнал канонической таблицей (shared/views, ключ `projects.list`)
 * и КНОПКА «Портфели» в строке инструментов (#559, решение 16.11.2026) —
 * сразу после «Создать», как в Битрикс24: папки-портфели не занимают места
 * у журнала (колонка/полоса отбирала ширину), а список раскрывается
 * поповером. В нём: «Все проекты», портфели со счётчиками, «Без портфеля»,
 * создание и переименование/удаление выбранной папки; имя выбранной папки
 * носит сама кнопка (13.11.2026). Портфель меняется в окне правки проекта —
 * перетаскивание строк в журнале убрано решением владельца 24.11.2026 (#1014).
 * Шапка — одна строка: заголовок, счётчик, «Создать» и
 * «Портфели» слева от поиска, переключатель «Все/Мои», шестерёнка колонок.
 * Фильтры — СЕРВЕРНЫЕ (портфель/роль/видимость/статус, Р14 #52) с курсорной
 * пагинацией; чипы активных фильтров и пресеты — общая строка инструментов.
 * Открытие — карточка проекта в стеке.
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
  const toolbar = useListToolbar('projects.journal', projectBuiltinPresets);
  // Реестр колонок — хук: атрибуты портала (#632) приходят с сервера.
  const fields = useProjectTableFields();
  const filterDefs = useProjectFilterDefs();
  const search = useDeferredValue(toolbar.query);
  const selection = folderOfFilter(toolbar.filters.portfolio);
  const status = statusOfFilter(toolbar.filters.status);
  const filters = useMemo<ProjectJournalFilters>(() => {
    const state = toolbar.filters;
    return {
      scope,
      search,
      role: typeof state.role === 'string' ? (state.role as ProjectRoleFilter) : undefined,
      visibility:
        state.visibility === 'open' || state.visibility === 'secret' ? state.visibility : undefined,
      status: status === 'all' ? undefined : status,
      portfolioId:
        typeof state.portfolio === 'string' && state.portfolio !== '' ? state.portfolio : undefined,
    };
  }, [scope, search, toolbar.filters, status]);
  const { data, isLoading, hasNextPage, isFetchingNextPage, fetchNextPage } =
    useProjectsJournal(filters);
  const items = useMemo(() => data?.pages.flatMap((page) => page.items) ?? [], [data]);
  const openCard = useOpenCard();
  const statusMutation = useProjectStatus();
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

  /** Действия меню строки — тому, кто правит проект (та же проверка, что на
   *  сервере; архивный проект правит `project.manage`). */
  function rowMenu(project: ProjectListItem): RowMenuItem[] {
    const base = makeCardRowMenuItems({ kind: 'project', id: project.id }, openCard);
    if (!canEditProject(project, canManageAny)) return base;
    const actions: RowMenuItem[] = [];
    if (project.status === 'active') {
      actions.push({
        id: 'complete',
        icon: <CheckCircle2 className="size-3.5" />,
        label: ui.projects.statusComplete,
        separatorBefore: true,
        onSelect: () => statusMutation.mutate({ id: project.id, status: 'completed' }),
      });
    }
    if (project.status !== 'archived') {
      actions.push({
        id: 'archive',
        icon: <Archive className="size-3.5" />,
        label: ui.projects.statusArchive,
        onSelect: () => setArchiveTarget(project),
      });
    } else {
      actions.push({
        id: 'reactivate',
        icon: <RotateCcw className="size-3.5" />,
        label: ui.projects.statusReactivate,
        separatorBefore: true,
        onSelect: () => statusMutation.mutate({ id: project.id, status: 'active' }),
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
            statusMutation.mutate({ id: archiveTarget.id, status: 'archived' });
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
