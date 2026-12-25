import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouterState, useSearch } from '@tanstack/react-router';
import type { DepartmentNode, UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useHeaderGeometry } from '../lib/use-header-geometry.js';
import { activeStaffCount } from '../../../shared/lib/staff-count.js';
import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { DesktopOnlyPlaceholder } from '../../../shared/ui/desktop-only-placeholder.js';
import { MobileFab } from '../../../shared/ui/mobile-fab.js';
import { DataTable } from '../../../shared/views/data-table.js';
import { makeCardRowMenuItems } from '../../../shared/views/card-row-menu.js';
import {
  EMPLOYEE_BUILTIN_PRESETS,
  EMPLOYEE_DEFAULT_VISIBLE_FIELDS,
  employeeSearchText,
  useEmployeeFilterDefs,
} from '../../../shared/views/employee-filter-fields.js';
import type { ActiveListFilter } from '../../../shared/views/list-filters.js';
import { useFilterWorkspace } from '../../../shared/views/use-filter-workspace.js';
import { useFilteredList } from '../../../shared/views/use-list-toolbar.js';
import { useDepartmentTree, useFilteredUsersList, useUsersList } from '../api/directory-api.js';
import { useReorderDepartments } from '../api/department-actions-api.js';
import { flattenDepartments } from '../../../shared/api/departments-list.js';
import { DepartmentPanel } from '../components/department-panel.js';
import type { StructureFocus } from '../components/divisions-view.js';
import {
  EmployeesPageDialogs,
  type DepartmentDialogState,
} from '../components/employees-page-dialogs.js';
import { EmployeesPageHeader } from '../components/employees-page-header.js';
import { EmployeesStructureCanvas } from '../components/employees-structure-canvas.js';
import { MobileEmployeeCardList } from '../components/mobile-employee-card-list.js';
import { buildDepartmentCardStats } from '../lib/department-card-stats.js';
import { findDepartment } from '../lib/department-tree.js';
import { employeeListFields } from '../lib/employee-fields.js';
import { resolveEmployeesTab, type EmployeesTab } from '../lib/employees-tab.js';
import {
  activeDepartmentIds,
  mainDepartmentId,
  structureDepartmentOf,
} from '../lib/structure-search.js';
import { useCanonicalEmployeesView } from '../lib/use-canonical-employees-view.js';
import { useCanManageDirectory } from '../lib/use-can-manage-directory.js';

/**
 * Сотрудники (#768, вердикты 12–13.11.2026): «Список» (дефолт, каноническая
 * таблица) и «Структура» (управленческое дерево, главная карточка компании,
 * постоянная правая панель отдела). Панель ПОСТОЯННА, как в
 * Битриксе: клик по карточке только выбирает отдел, шестерёнка открывает
 * «Настройки сотрудников» модальным окном поверх — панель отдела остаётся
 * на месте (#1151). Старые адреса
 * нормализуются заменой URL; карточка сотрудника — стек карточек (ADR-0009).
 * Страница держит композицию вкладок и оверлеев; шапки — `employees-page-header`,
 * канвас — `employees-structure-canvas` (I5).
 */
/** Начальное закрытое состояние диалога создания/редактирования подразделения. */
const CLOSED_DEPT_DIALOG: DepartmentDialogState = { open: false, parentId: null, editing: null };

export function EmployeesPage() {
  const isMobile = useIsMobile();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const rawView = typeof search.view === 'string' ? search.view : undefined;
  const tab: EmployeesTab = resolveEmployeesTab(rawView);
  const usersQuery = useUsersList();
  const openCard = useOpenCard();
  const me = useAuthStore((s) => s.user);
  const tree = useDepartmentTree('management');
  const reorderDepartments = useReorderDepartments('management');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [selectedDeptId, setSelectedDeptId] = useState<string | null>(null);
  const [focus, setFocus] = useState<StructureFocus | null>(null);
  const [highlightUserId, setHighlightUserId] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteDepartmentId, setInviteDepartmentId] = useState<string | null>(null);
  const [transferNode, setTransferNode] = useState<DepartmentNode | null>(null);
  const [deleteNode, setDeleteNode] = useState<DepartmentNode | null>(null);
  const canManage = useCanManageDirectory();
  const focusToken = useRef(0);
  const enteredStructure = useRef(false);
  const [deptDialog, setDeptDialog] = useState<DepartmentDialogState>(CLOSED_DEPT_DIALOG);

  // Верх панели — в одну горизонталь с осью контура, ширина корня — для
  // адаптивной шапки (хук `useHeaderGeometry`, #441).
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { rootRef, topShift, rowWidth } = useHeaderGeometry(pathname);

  // Старые адреса нормализуются заменой URL (хук `useCanonicalEmployeesView`).
  useCanonicalEmployeesView(rawView);

  const filterDefs = useEmployeeFilterDefs();
  const toolbar = useFilterWorkspace({
    viewKey: 'directory.employees',
    entity: 'employee',
    defs: filterDefs,
    builtinPresets: EMPLOYEE_BUILTIN_PRESETS,
    defaultVisibleFields: EMPLOYEE_DEFAULT_VISIBLE_FIELDS,
  });
  const serverFilterActive = Boolean(
    toolbar.serverFilter.filterTree || toolbar.serverFilter.viewId,
  );
  const filteredUsersQuery = useFilteredUsersList(
    {
      filterTree: toolbar.serverFilter.filterTree,
      viewId: toolbar.serverFilter.viewId,
      // Статусом управляет поле `status` (дефолт — «Работающие»); снятие фильтра («Все») отдаёт всех (#1873).
      includeInactive: true,
    },
    { enabled: tab === 'list' && serverFilterActive },
  );
  const items = useMemo(() => usersQuery.data?.items ?? [], [usersQuery.data]);
  // Дефолт «Работающие» шлёт `status = active`; без фильтра («Все») показываем всех (#1873).
  const listItems = serverFilterActive ? (filteredUsersQuery.data?.items ?? []) : items;
  const listQueryState = {
    isLoading: usersQuery.isLoading || (serverFilterActive && filteredUsersQuery.isLoading),
    isError: serverFilterActive ? filteredUsersQuery.isError : usersQuery.isError,
    onRetry: () => {
      void (serverFilterActive ? filteredUsersQuery.refetch() : usersQuery.refetch());
    },
  };
  const structureError = tree.isError || usersQuery.isError;
  // Счётчик шапки — штат, а не длина выдачи (#723): уволенные остаются в
  // журнале (их карточки открываются из упоминаний и истории), но не в числе.
  const staffCount = useMemo(() => activeStaffCount(items), [items]);
  const meItem = useMemo(() => items.find((user) => user.id === me?.id), [items, me]);
  const filter = useMemo<ActiveListFilter<UserListItem>>(
    // Основные и кастомные условия применяет сервер через `filterTree`/`viewId` (#1319).
    () => ({
      defs: [],
      state: toolbar.filters,
      query: toolbar.query,
      searchText: employeeSearchText,
    }),
    [toolbar.filters, toolbar.query],
  );
  const rows = useFilteredList(listItems, filter);
  const byId = useMemo(() => new Map(items.map((user) => [user.id, user] as const)), [items]);
  const defs = useMemo(() => employeeListFields(byId), [byId]);

  const roots = useMemo(() => tree.data ?? [], [tree.data]);
  const activeIds = useMemo(() => activeDepartmentIds(roots), [roots]);
  const mainId = useMemo(() => mainDepartmentId(roots), [roots]);
  const departmentOptions = useMemo(() => flattenDepartments(roots), [roots]);
  // Карточки структуры (руководитель/замы/подчинённые/чип) — ОДИН расчёт на
  // страницу из уже загруженного справочника (план 16.11.2026, §2).
  const cardStats = useMemo(
    () => buildDepartmentCardStats(roots, items, { mainId, activeDepartmentIds: activeIds }),
    [roots, items, mainId, activeIds],
  );
  const selectedNode = selectedDeptId ? findDepartment(roots, selectedDeptId) : null;
  const deptOpen = tab === 'structure' && selectedNode !== null;
  // Панель отдела открыта — шестерёнка настроек живёт в её шапке; панели нет
  // (пусто/загрузка/ошибка) — в шапке страницы у правого края поиска (#1151).
  const panelVisible = deptOpen;
  // Окно настроек — поверх «Структуры»; на «Список» оно закрывается (#1151).
  useEffect(() => {
    if (tab !== 'structure') setSettingsOpen(false);
  }, [tab]);
  // Бейдж «Ваше подразделение»: свой активный отдел, иначе главная карточка —
  // сотрудник без подразделения (или с архивным) показан там, и бейдж видят все
  // (вердикт 17.11.2026). Нет дерева/меня — бейджа нет.
  const myDepartmentId = useMemo(
    () => (meItem ? structureDepartmentOf(meItem, activeIds, mainId) : null),
    [meItem, activeIds, mainId],
  );

  const enterStructure = useCallback(() => {
    const mine = myDepartmentId;
    const previous =
      selectedDeptId && findDepartment(roots, selectedDeptId) ? selectedDeptId : null;
    // Панель постоянна — у неё всегда есть содержимое: ранее выбранный
    // отдел, мой, главная карточка, первый корень.
    const target = previous ?? mine ?? mainId ?? roots[0]?.id ?? null;
    focusToken.current += 1;
    setSelectedDeptId(target);
    setFocus({ id: target, token: focusToken.current });
  }, [myDepartmentId, selectedDeptId, roots, mainId]);

  // Вход на вкладку «Структура» — один раз на вход: мой отдел (или
  // ранее выбранное) центрируется, его панель открыта. Возврат с «Списка»
  // повторяет центрирование; фоновые рефетчи дерева его не дёргают.
  useEffect(() => {
    if (tab !== 'structure') {
      enteredStructure.current = false;
      return;
    }
    const structureBlocked =
      enteredStructure.current || usersQuery.isLoading || tree.isLoading || structureError;
    if (structureBlocked || !tree.data) return;
    enteredStructure.current = true;
    enterStructure();
  }, [tab, usersQuery.isLoading, tree.isLoading, structureError, tree.data, enterStructure]);

  function centerOn(id: string | null) {
    focusToken.current += 1;
    setFocus({ id, token: focusToken.current });
  }

  /** Клик по карточке только выбирает отдел: панель постоянна и не
   *  скрывается повторным кликом, канвас не перецентрируется (Битрикс). */
  function selectDepartment(id: string) {
    setSelectedDeptId(id);
    setHighlightUserId(null);
  }

  function pickDepartment(id: string) {
    setSelectedDeptId(id);
    setHighlightUserId(null);
    centerOn(id);
  }

  function pickEmployee(user: UserListItem) {
    const departmentId = structureDepartmentOf(user, activeIds, mainId);
    if (!departmentId) return;
    setSelectedDeptId(departmentId);
    setHighlightUserId(user.id);
    centerOn(departmentId);
  }

  function openEmployee(user: UserListItem, rowEl: HTMLElement) {
    openCard({ kind: 'employee', id: user.id }, rowEl.getBoundingClientRect());
  }

  const openInvite = (departmentId: string | null = null) => {
    setInviteDepartmentId(departmentId);
    setInviteOpen(true);
  };

  // На мобильном граф оргструктуры заменяем понятной заглушкой со ссылкой на список сотрудников (#1283).
  if (isMobile && tab === 'structure') {
    return <DesktopOnlyPlaceholder sectionTitle={ui.employees.structure} showEmployeesLink />;
  }

  return (
    <div ref={rootRef} data-employees-page className="relative flex h-full flex-col">
      <EmployeesPageHeader
        structure={tab === 'structure'}
        staffCount={staffCount}
        rowWidth={rowWidth}
        canManage={canManage}
        panelVisible={panelVisible}
        roots={roots}
        users={items}
        toolbar={toolbar}
        filterDefs={filterDefs}
        defs={defs}
        onInvite={() => openInvite()}
        onOpenSettings={() => setSettingsOpen(true)}
        onPickDepartment={pickDepartment}
        onPickEmployee={pickEmployee}
      />
      <div className="min-h-0 flex-1">
        {tab === 'list' ? (
          isMobile ? (
            <MobileEmployeeCardList
              users={rows}
              {...listQueryState}
              onOpenEmployee={(user) => openCard({ kind: 'employee', id: user.id })}
            />
          ) : (
            <DataTable
              viewKey="directory.employees"
              /* Массовых действий нет — выбор строк не предлагаем (#962). */
              selectable={false}
              defs={defs}
              rows={rows}
              rowKey={(user) => user.id}
              {...listQueryState}
              onOpenRow={openEmployee}
              rowMenu={(user) =>
                makeCardRowMenuItems({ kind: 'employee', id: user.id }, openCard, {
                  openLabel: ui.employees.openProfile,
                })
              }
            />
          )
        ) : (
          <EmployeesStructureCanvas
            loading={usersQuery.isLoading || tree.isLoading}
            error={structureError}
            roots={roots}
            selectedDeptId={selectedDeptId}
            mainId={mainId}
            myDepartmentId={myDepartmentId}
            focus={focus}
            canManage={canManage}
            statsById={cardStats}
            onRetry={() => {
              if (tree.isError) void tree.refetch();
              if (usersQuery.isError) void usersQuery.refetch();
            }}
            onCreateDepartment={() => setDeptDialog({ open: true, parentId: null, editing: null })}
            onSelect={selectDepartment}
            onCreateChild={(parentId) => setDeptDialog({ open: true, parentId, editing: null })}
            onReorder={(parentId, items) => reorderDepartments.mutate({ parentId, items })}
            onLocateMe={meItem ? () => pickEmployee(meItem) : undefined}
          />
        )}
      </div>
      {deptOpen && selectedNode ? (
        <DepartmentPanel
          mainCard={selectedDeptId === mainId}
          node={selectedNode}
          users={items}
          activeDepartmentIds={activeIds}
          highlightUserId={highlightUserId}
          topShift={topShift}
          onInvite={openInvite}
          onEdit={(node) => setDeptDialog({ open: true, parentId: null, editing: node })}
          onTransfer={setTransferNode}
          onDelete={setDeleteNode}
          onOpenSettings={() => setSettingsOpen(true)}
          canManage={canManage}
        />
      ) : null}
      {isMobile && tab === 'list' && canManage ? (
        <MobileFab label={ui.employees.invite} onClick={() => openInvite()} />
      ) : null}
      <EmployeesPageDialogs
        isStructureTab={tab === 'structure'}
        settingsOpen={settingsOpen}
        onCloseSettings={() => setSettingsOpen(false)}
        canManage={canManage}
        users={items}
        roots={roots}
        departmentOptions={departmentOptions}
        inviteOpen={inviteOpen}
        onInviteOpenChange={setInviteOpen}
        inviteDepartmentId={inviteDepartmentId}
        transferNode={transferNode}
        deleteNode={deleteNode}
        onTransferOpenChange={(open) => !open && setTransferNode(null)}
        onDeleteOpenChange={(open) => !open && setDeleteNode(null)}
        onMoved={(node, userId) => {
          setSelectedDeptId(node.id);
          setHighlightUserId(userId);
          centerOn(node.id);
        }}
        onDeleted={(parentId) => {
          setSelectedDeptId(parentId);
          setHighlightUserId(null);
          centerOn(parentId);
          setDeleteNode(null);
        }}
        deptDialog={deptDialog}
        onDeptDialogOpenChange={(open) => setDeptDialog((prev) => ({ ...prev, open }))}
      />
    </div>
  );
}
