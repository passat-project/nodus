import { useEffect } from 'react';
import { ChevronDown, ChevronRight, ExternalLink, Pencil, Power, Trash2 } from 'lucide-react';
import type { ProjectSchemeDocument } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { deleteSchemeAreas } from './scheme-area-geometry.js';

/** Контекст открытого ПКМ-меню на холсте схемы проекта. */
export interface SchemeContextMenuState {
  kind: 'area' | 'card';
  id: string;
  x: number;
  y: number;
}

/** Пункт контекстного меню узла схемы. */
interface MenuItemDef {
  id: string;
  label: string;
  icon: React.ReactNode;
  destructive?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

/**
 * Контекстное меню по ПКМ для областей и карточек на холсте схемы проекта:
 * позволяет редактировать карточки области, сворачивать/разворачивать, удалять область/карточку
 * и открывать маршрут типа задачи в едином стиле Nodus (`bg-popover`).
 */
export function SchemeCanvasContextMenu({
  menu,
  areaCollapsed,
  areaEditing,
  cardEnabled,
  canDelete,
  canOpenTaskType,
  readOnly,
  onToggleEditArea,
  onToggleCollapseArea,
  onDeleteArea,
  onOpenTaskType,
  onToggleCardEnabled,
  onDeleteCard,
  onClose,
}: {
  menu: SchemeContextMenuState | null;
  areaCollapsed?: boolean;
  areaEditing?: boolean;
  cardEnabled?: boolean;
  canDelete: boolean;
  canOpenTaskType: boolean;
  readOnly: boolean;
  onToggleEditArea?: () => void;
  onToggleCollapseArea?: () => void;
  onDeleteArea?: () => void;
  onOpenTaskType?: () => void;
  onToggleCardEnabled?: () => void;
  onDeleteCard?: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onPointer = () => onClose();
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [menu, onClose]);

  if (!menu) return null;
  const s = ui.projectScheme.scheme;

  const items: MenuItemDef[] =
    menu.kind === 'area'
      ? [
          ...(!readOnly && !areaCollapsed && onToggleEditArea
            ? [
                {
                  id: 'edit-area',
                  label: areaEditing ? s.doneEditingArea : s.editAreaCards,
                  icon: <Pencil className="size-4" strokeWidth={1.75} />,
                  onSelect: onToggleEditArea,
                },
              ]
            : []),
          ...(onToggleCollapseArea
            ? [
                {
                  id: 'collapse',
                  label: areaCollapsed ? s.expandArea : s.collapseArea,
                  icon: areaCollapsed ? (
                    <ChevronRight className="size-4" strokeWidth={1.75} />
                  ) : (
                    <ChevronDown className="size-4" strokeWidth={1.75} />
                  ),
                  onSelect: onToggleCollapseArea,
                },
              ]
            : []),
          ...(!readOnly && onDeleteArea
            ? [
                {
                  id: 'delete-area',
                  label: s.deleteArea,
                  icon: <Trash2 className="size-4" strokeWidth={1.75} />,
                  destructive: true,
                  disabled: !canDelete,
                  onSelect: onDeleteArea,
                },
              ]
            : []),
        ]
      : [
          ...(canOpenTaskType && onOpenTaskType
            ? [
                {
                  id: 'open-type',
                  label: s.openTaskTypeAction,
                  icon: <ExternalLink className="size-4" strokeWidth={1.75} />,
                  onSelect: onOpenTaskType,
                },
              ]
            : []),
          ...(!readOnly && onToggleCardEnabled
            ? [
                {
                  id: 'toggle-enabled',
                  label: cardEnabled ? s.disableCardAction : s.enableCardAction,
                  icon: <Power className="size-4" strokeWidth={1.75} />,
                  onSelect: onToggleCardEnabled,
                },
              ]
            : []),
          ...(!readOnly && onDeleteCard
            ? [
                {
                  id: 'delete-card',
                  label: s.deleteCard,
                  icon: <Trash2 className="size-4" strokeWidth={1.75} />,
                  destructive: true,
                  disabled: !canDelete,
                  onSelect: onDeleteCard,
                },
              ]
            : []),
        ];

  if (items.length === 0) return null;

  return (
    <div
      role="menu"
      style={{
        position: 'fixed',
        left: Math.min(menu.x, window.innerWidth - 240),
        top: Math.min(menu.y, window.innerHeight - 180),
      }}
      onPointerDown={(e) => e.stopPropagation()}
      className="z-[70] flex min-w-[210px] flex-col rounded-xl bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10"
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          disabled={item.disabled}
          onClick={() => {
            if (item.disabled) return;
            item.onSelect();
            onClose();
          }}
          className={cn(
            'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors outline-none',
            item.disabled
              ? 'cursor-default opacity-45'
              : item.destructive
                ? 'cursor-pointer text-danger hover:bg-danger/10'
                : 'cursor-pointer text-foreground hover:bg-accent',
          )}
        >
          <span className="shrink-0">{item.icon}</span>
          <span className="whitespace-nowrap">{item.label}</span>
        </button>
      ))}
    </div>
  );
}

/** Обёртка контекстного меню ПКМ, подключённая к состоянию `ProjectSchemeDocument`. */
export function SchemeContextMenuHost({
  menu,
  scheme,
  editingAreaId,
  protectedAreaIds,
  firedCardIds,
  firedEdgeIds,
  readOnly,
  canManageWorkflow,
  onChange,
  onToggleCollapseArea,
  onToggleEditArea,
  onOpenTaskType,
  onCloseSelection,
  onClose,
}: {
  menu: SchemeContextMenuState | null;
  scheme: ProjectSchemeDocument;
  editingAreaId: string | null;
  protectedAreaIds?: ReadonlySet<string>;
  firedCardIds?: readonly string[];
  firedEdgeIds?: readonly string[];
  readOnly: boolean;
  canManageWorkflow: boolean;
  onChange: (next: ProjectSchemeDocument) => void;
  onToggleCollapseArea: (areaId: string) => void;
  onToggleEditArea: (areaId: string) => void;
  onOpenTaskType: (typeId: string) => void;
  onCloseSelection: () => void;
  onClose: () => void;
}) {
  if (!menu) return null;
  const area = menu.kind === 'area' ? scheme.areas.find((a) => a.id === menu.id) : undefined;
  const card = menu.kind === 'card' ? scheme.cards.find((c) => c.id === menu.id) : undefined;
  const cardProtected =
    Boolean(card) &&
    ((firedCardIds?.includes(card!.id) ?? false) ||
      scheme.edges.some(
        (e) =>
          (firedEdgeIds?.includes(e.id) ?? false) &&
          ((e.source.kind === 'card' && e.source.cardId === card!.id) ||
            (e.target.kind === 'card' && e.target.cardId === card!.id)),
      ));
  const areaProtected = Boolean(area) && (protectedAreaIds?.has(area!.id) ?? false);

  return (
    <SchemeCanvasContextMenu
      menu={menu}
      areaCollapsed={area?.collapsed}
      areaEditing={Boolean(area && editingAreaId === area.id)}
      cardEnabled={card ? card.enabled !== false : undefined}
      canDelete={menu.kind === 'area' ? !areaProtected : !cardProtected}
      canOpenTaskType={canManageWorkflow && Boolean(card)}
      readOnly={readOnly}
      onToggleEditArea={area ? () => onToggleEditArea(area.id) : undefined}
      onToggleCollapseArea={area ? () => onToggleCollapseArea(area.id) : undefined}
      onDeleteArea={
        area && !areaProtected
          ? () => {
              onChange(deleteSchemeAreas(scheme, new Set([area.id]), protectedAreaIds));
              onCloseSelection();
            }
          : undefined
      }
      onOpenTaskType={card ? () => onOpenTaskType(card.typeId) : undefined}
      onToggleCardEnabled={
        card
          ? () =>
              onChange({
                ...scheme,
                cards: scheme.cards.map((c) =>
                  c.id === card.id ? { ...c, enabled: c.enabled === false } : c,
                ),
              })
          : undefined
      }
      onDeleteCard={
        card && !cardProtected
          ? () => {
              onChange({
                ...scheme,
                cards: scheme.cards.filter((c) => c.id !== card.id),
                edges: scheme.edges.filter(
                  (e) =>
                    !(e.source.kind === 'card' && e.source.cardId === card.id) &&
                    !(e.target.kind === 'card' && e.target.cardId === card.id),
                ),
              });
              onCloseSelection();
            }
          : undefined
      }
      onClose={onClose}
    />
  );
}
