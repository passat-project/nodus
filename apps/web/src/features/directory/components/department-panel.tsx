import { Building2, IdCard, MoreHorizontal, Search } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DepartmentNode, UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { structurePanelGroups } from '../lib/department-groups.js';
import { DeactivateEmployeeDialog } from './deactivate-employee-dialog.js';
import { DepartmentActionsMenu } from './department-actions-menu.js';
import { EmployeePresenceAvatar } from './employee-presence-avatar.js';
import { EmployeeRowActions, type EmployeeRowAction } from './employee-row-actions.js';
import { MoveEmployeeToDepartmentDialog } from './move-employee-to-department-dialog.js';
import { RemoveFromDepartmentDialog } from './remove-from-department-dialog.js';
import { StructurePanelHeader } from './structure-panel-header.js';
import { StructureSidePanel } from './structure-side-panel.js';

/**
 * Правая панель отдела (#768, вердикты владельца 12–13.11.2026):
 * постоянная — не выезжает, не закрывается крестиком и повторным кликом по
 * карточке; поиск сотрудника сверху, ниже три группы — «Руководитель» (ровно
 * один человек; нет — группы нет), «Заместители» (все замы; нет — группы нет)
 * и «Подчинённые» (остальные активные члены). Роль читается из заголовка
 * группы: подписей «Руководитель/Заместитель» справа у строк больше нет
 * (вердикт 03.12.2026 — они съедали ширину ФИО). В главной карточке компании в
 * «Подчинённых» дополнительно видны сотрудники без управленческого отдела и с
 * архивным. Секции «Подчинённые руководителя» по managerId здесь больше нет
 * (она осталась в карточке сотрудника). Руководитель/зам не дублируются в
 * «Подчинённых»; уволенные в структуре не показываются. Действия — только
 * администратору: общее меню `DepartmentActionsMenu` (#881), главная карточка
 * компании не удаляется. С #883 у каждой строки сотрудника — «⋯» с действиями
 * «перевести в другое подразделение / убрать из подразделения / уволить»:
 * окна живут здесь же, страница о них не знает; «убрать» на главной карточке
 * скрыто, «уволить» себе не показывается. На тесной ширине «Список должностей» дублируется в
 * шапке панели (страница передаёт `showPositionsToggle` и обработчик): панель
 * видна всегда, поэтому управление не может «пропасть» под ней.
 */
export function DepartmentPanel({
  mainCard,
  node,
  users,
  activeDepartmentIds,
  highlightUserId,
  topShift,
  onInvite,
  onEdit,
  onTransfer,
  onDelete,
  showPositionsToggle = false,
  onTogglePositions,
  canManage,
}: {
  /** Первый корень дерева — главная карточка компании. */
  mainCard: boolean;
  node: DepartmentNode;
  users: readonly UserListItem[];
  activeDepartmentIds: ReadonlySet<string>;
  /** Сотрудник, выбранный поиском: строку подсветить и показать в скролле. */
  highlightUserId: string | null;
  topShift: number;
  onInvite: (departmentId: string) => void;
  onEdit: (node: DepartmentNode) => void;
  /** Перевод сотрудника в это подразделение (#881). */
  onTransfer: (node: DepartmentNode) => void;
  /** Удаление подразделения с переносом (#881). */
  onDelete: (node: DepartmentNode) => void;
  /** Тесная шапка: «Список должностей» переезжает в шапку панели (#881). */
  showPositionsToggle?: boolean;
  onTogglePositions?: () => void;
  /** Право `directory.manage`: админ-действия панели (без права — просмотр). */
  canManage: boolean;
}) {
  const openCard = useOpenCard();
  const meId = useAuthStore((state) => state.user?.id);
  const [search, setSearch] = useState('');
  /** Действие строки сотрудника: окно открыто, пока состояние не сброшено. */
  const [rowAction, setRowAction] = useState<{
    kind: EmployeeRowAction;
    user: UserListItem;
  } | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setSearch('');
  }, [node.id]);

  const groups = useMemo(
    () => structurePanelGroups(node, users, { mainCard, activeDepartmentIds }),
    [node, users, mainCard, activeDepartmentIds],
  );
  const filtered = useMemo(
    () => structurePanelGroups(node, users, { mainCard, activeDepartmentIds, query: search }),
    [node, users, mainCard, activeDepartmentIds, search],
  );
  const totalShown = (groups.head ? 1 : 0) + groups.deputies.length + groups.subordinates.length;
  const filteredShown =
    (filtered.head ? 1 : 0) + filtered.deputies.length + filtered.subordinates.length;

  // Выбранный поиском сотрудник — в поле зрения панели (строка не теряется
  // ниже скролла). Выделение живёт до следующего выбора.
  useLayoutEffect(() => {
    if (!highlightUserId) return;
    const row = bodyRef.current?.querySelector(
      `[data-employee-id="${highlightUserId}"]`,
    ) as HTMLElement | null;
    row?.scrollIntoView({ block: 'nearest' });
  }, [highlightUserId, filtered]);

  function personRow(person: UserListItem) {
    const highlighted = highlightUserId === person.id;
    return (
      <div
        key={person.id}
        data-employee-id={person.id}
        className={cn(
          'group/row flex items-center rounded-lg transition-colors hover:bg-accent',
          highlighted && 'bg-accent/60',
        )}
      >
        <button
          type="button"
          onClick={(e) =>
            openCard({ kind: 'employee', id: person.id }, e.currentTarget.getBoundingClientRect())
          }
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1 text-left focus-visible:ring-1 focus-visible:ring-ring/30 focus-visible:outline-none"
        >
          <EmployeePresenceAvatar user={person} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm">{person.displayName}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {person.positionName ?? ''}
            </span>
          </span>
        </button>
        {canManage ? (
          <EmployeeRowActions
            user={person}
            isSelf={person.id === meId}
            mainCard={mainCard}
            onAction={(kind, user) => setRowAction({ kind, user })}
          />
        ) : null}
      </div>
    );
  }

  return (
    <>
      <StructureSidePanel
        topShift={topShift}
        header={
          <StructurePanelHeader
            title={node.name}
            leading={
              mainCard ? (
                <Building2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              ) : undefined
            }
            actions={
              canManage || (showPositionsToggle && onTogglePositions) ? (
                <div className="flex items-center gap-1">
                  {showPositionsToggle && onTogglePositions ? (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="text-muted-foreground hover:text-foreground"
                      aria-label={ui.employees.positionsList}
                      title={ui.employees.positionsList}
                      onClick={onTogglePositions}
                    >
                      <IdCard className="size-4" strokeWidth={1.5} />
                    </Button>
                  ) : null}
                  {canManage ? (
                    <DepartmentActionsMenu
                      node={node}
                      mainCard={mainCard}
                      canDelete={node.parentId !== null}
                      side="bottom"
                      align="end"
                      onEdit={onEdit}
                      onInvite={(target) => onInvite(target.id)}
                      onTransfer={onTransfer}
                      onDelete={onDelete}
                      trigger={
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="text-muted-foreground hover:text-foreground"
                          aria-label={ui.employees.departmentActions}
                        >
                          <MoreHorizontal className="size-4" />
                        </Button>
                      }
                    />
                  ) : null}
                </div>
              ) : undefined
            }
          />
        }
      >
        <div className="relative shrink-0">
          <Search className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={ui.employees.searchMembers}
            className="h-8 pl-7 text-sm"
          />
        </div>

        <div ref={bodyRef} className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto">
          {filtered.head ? (
            <section className="flex flex-col gap-1">
              <NodeLabel label={ui.employees.panelHead} />
              <div className="flex flex-col gap-0.5">{personRow(filtered.head)}</div>
            </section>
          ) : null}
          {filtered.deputies.length > 0 && (
            <section className="flex flex-col gap-1">
              <NodeLabel label={ui.employees.deputies} count={groups.deputies.length} />
              <div className="flex flex-col gap-0.5">
                {filtered.deputies.map((person) => personRow(person))}
              </div>
            </section>
          )}
          {filtered.subordinates.length > 0 && (
            <section className="flex flex-col gap-1">
              <NodeLabel label={ui.employees.subordinates} count={groups.subordinates.length} />
              <div className="flex flex-col gap-0.5">
                {filtered.subordinates.map((person) => personRow(person))}
              </div>
            </section>
          )}
          {search.trim() && filteredShown === 0 && totalShown > 0 && (
            <span className="px-2 text-sm text-muted-foreground">{ui.filters.notFound}</span>
          )}
          {totalShown === 0 && (
            <span className="px-2 text-sm text-muted-foreground">
              {ui.employees.emptyDepartment}
            </span>
          )}
        </div>
      </StructureSidePanel>
      {rowAction?.kind === 'transfer' ? (
        <MoveEmployeeToDepartmentDialog
          open
          onOpenChange={(open) => {
            if (!open) setRowAction(null);
          }}
          employee={rowAction.user}
          currentDepartmentId={node.id}
        />
      ) : null}
      {rowAction?.kind === 'remove' ? (
        <RemoveFromDepartmentDialog
          open
          onOpenChange={(open) => {
            if (!open) setRowAction(null);
          }}
          employee={rowAction.user}
          isLeader={rowAction.user.id === node.headId || node.deputyIds.includes(rowAction.user.id)}
        />
      ) : null}
      {rowAction?.kind === 'deactivate' ? (
        <DeactivateEmployeeDialog
          open
          onOpenChange={(open) => {
            if (!open) setRowAction(null);
          }}
          employee={rowAction.user}
        />
      ) : null}
    </>
  );
}
