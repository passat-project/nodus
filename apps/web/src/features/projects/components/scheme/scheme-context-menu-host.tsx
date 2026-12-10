import type { FolderTreeNode, ProjectSchemeDocument } from '@nodus/contracts';

import { deleteSchemeAreas, moveCardToArea } from './scheme-area-geometry.js';
import { SchemeCanvasContextMenu, type SchemeContextMenuState } from './scheme-context-menu.js';

/** Обёртка контекстного меню ПКМ, подключённая к состоянию `ProjectSchemeDocument` (#1377). */
export function SchemeContextMenuHost({
  menu,
  scheme,
  folderTree,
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
  folderTree?: readonly FolderTreeNode[] | null;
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
  const cardFired = Boolean(card && (firedCardIds?.includes(card.id) ?? false));
  const cardProtected =
    Boolean(card) &&
    (cardFired ||
      scheme.edges.some(
        (e) =>
          (firedEdgeIds?.includes(e.id) ?? false) &&
          ((e.source.kind === 'card' && e.source.cardId === card!.id) ||
            (e.target.kind === 'card' && e.target.cardId === card!.id)),
      ));
  const areaProtected = Boolean(area) && (protectedAreaIds?.has(area!.id) ?? false);
  const treeNameById = new Map((folderTree ?? []).map((n) => [n.id, n.name] as const));
  const availableAreas = scheme.areas.map((a) => ({
    id: a.id,
    name: treeNameById.get(a.treeNodeId) ?? a.treeNodeId,
  }));

  return (
    <SchemeCanvasContextMenu
      menu={menu}
      areaCollapsed={area?.collapsed}
      areaEditing={Boolean(area && editingAreaId === area.id)}
      cardEnabled={card ? card.enabled !== false : undefined}
      cardAreaId={card?.areaId ?? null}
      availableAreas={availableAreas}
      canDelete={menu.kind === 'area' ? !areaProtected : !cardProtected}
      canMoveCard={!cardFired}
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
      onMoveCardToArea={
        card && !cardFired
          ? (targetAreaId) => onChange(moveCardToArea(scheme, card.id, targetAreaId))
          : undefined
      }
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
