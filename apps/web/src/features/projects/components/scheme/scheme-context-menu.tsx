import { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FolderInput,
  FolderOutput,
  Pencil,
  Power,
  Trash2,
} from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

export { SchemeContextMenuHost } from './scheme-context-menu-host.js';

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
 * редактирование/сворачивание/удаление области, открытие типа задачи, перенос
 * карточки в папку через выпадающее подменю справа со скроллом или вывод из папки
 * (#1377), включение/удаление карточки.
 */
export function SchemeCanvasContextMenu({
  menu,
  areaCollapsed,
  areaEditing,
  cardEnabled,
  cardAreaId,
  availableAreas,
  canDelete,
  canMoveCard = true,
  canOpenTaskType,
  readOnly,
  onToggleEditArea,
  onToggleCollapseArea,
  onDeleteArea,
  onOpenTaskType,
  onMoveCardToArea,
  onToggleCardEnabled,
  onDeleteCard,
  onClose,
}: {
  menu: SchemeContextMenuState | null;
  areaCollapsed?: boolean;
  areaEditing?: boolean;
  cardEnabled?: boolean;
  cardAreaId?: string | null;
  availableAreas?: readonly { id: string; name: string }[];
  canDelete: boolean;
  canMoveCard?: boolean;
  canOpenTaskType: boolean;
  readOnly: boolean;
  onToggleEditArea?: () => void;
  onToggleCollapseArea?: () => void;
  onDeleteArea?: () => void;
  onOpenTaskType?: () => void;
  onMoveCardToArea?: (targetAreaId: string | null) => void;
  onToggleCardEnabled?: () => void;
  onDeleteCard?: () => void;
  onClose: () => void;
}) {
  const [foldersSubmenuOpen, setFoldersSubmenuOpen] = useState(false);

  useEffect(() => {
    setFoldersSubmenuOpen(false);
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
  const targetAreas =
    menu.kind === 'card' && !readOnly && canMoveCard && onMoveCardToArea
      ? (availableAreas ?? []).filter((a) => a.id !== cardAreaId)
      : [];

  const menuLeft = Math.min(menu.x, window.innerWidth - 240);
  const menuTop = Math.min(menu.y, window.innerHeight - 240);
  // Если справа мало места — раскрываем подменю папок влево, чтобы оно не уходило за экран.
  const openSubmenuLeft = menuLeft + 230 + 230 > window.innerWidth;

  const items: (MenuItemDef | { kind: 'folders_submenu'; id: string; label: string })[] =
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
          ...(!readOnly && canMoveCard && onMoveCardToArea && cardAreaId
            ? [
                {
                  id: 'remove-from-area',
                  label: s.removeCardFromArea,
                  icon: <FolderOutput className="size-4" strokeWidth={1.75} />,
                  onSelect: () => onMoveCardToArea(null),
                },
              ]
            : []),
          ...(targetAreas.length > 0
            ? [
                {
                  kind: 'folders_submenu' as const,
                  id: 'move-to-area-submenu',
                  label: cardAreaId ? s.moveCardToAreaMenu : s.addCardToAreaMenu,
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
      style={{ position: 'fixed', left: menuLeft, top: menuTop }}
      onPointerDown={(e) => e.stopPropagation()}
      className="z-[70] flex min-w-[210px] flex-col rounded-xl bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10"
    >
      {items.map((item) => {
        if ('kind' in item) {
          return (
            <div
              key={item.id}
              className="relative"
              onMouseEnter={() => setFoldersSubmenuOpen(true)}
            >
              <button
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={foldersSubmenuOpen}
                onClick={() => setFoldersSubmenuOpen((prev) => !prev)}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-foreground transition-colors outline-none hover:bg-accent',
                  foldersSubmenuOpen && 'bg-accent',
                )}
              >
                <span className="shrink-0">
                  <FolderInput className="size-4" strokeWidth={1.75} />
                </span>
                <span className="flex-1 whitespace-nowrap">{item.label}</span>
                <ChevronRight
                  className="size-4 shrink-0 text-muted-foreground"
                  strokeWidth={1.75}
                />
              </button>
              {foldersSubmenuOpen ? (
                <div
                  role="menu"
                  aria-label={item.label}
                  className={cn(
                    'absolute top-0 z-[71] flex max-h-60 min-w-[210px] max-w-[280px] flex-col overflow-x-hidden overflow-y-auto rounded-xl bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10',
                    openSubmenuLeft ? 'right-full mr-1' : 'left-full ml-1',
                  )}
                >
                  {targetAreas.map((area) => (
                    <button
                      key={area.id}
                      type="button"
                      role="menuitem"
                      title={area.name}
                      onClick={() => {
                        onMoveCardToArea?.(area.id);
                        onClose();
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-foreground transition-colors outline-none hover:bg-accent"
                    >
                      <span className="min-w-0 flex-1 truncate">{area.name}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          );
        }

        return (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onMouseEnter={() => setFoldersSubmenuOpen(false)}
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
        );
      })}
    </div>
  );
}
