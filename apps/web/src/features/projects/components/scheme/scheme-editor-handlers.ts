import type { Edge, Node } from '@xyflow/react';
import type { ProjectSchemeDocument } from '@nodus/contracts';

import { deleteSchemeAreas } from './scheme-area-geometry.js';
import type { SchemeSelection } from './scheme-inspector-area.js';

/** Удаляет выделенные области, карточки и связи автономного редактора схемы с учётом защищённых. */
export function applySchemeElementsDelete(params: {
  scheme: ProjectSchemeDocument;
  removedNodes: readonly Node[];
  removedEdges: readonly Edge[];
  protectedAreaIds: ReadonlySet<string>;
  firedCardIds: readonly string[];
  firedEdgeIds: readonly string[];
}): ProjectSchemeDocument | null {
  const { scheme, removedNodes, removedEdges, protectedAreaIds, firedCardIds, firedEdgeIds } =
    params;
  const rmAreas = new Set(
    removedNodes.filter((n) => n.id.startsWith('area:')).map((n) => n.id.slice(5)),
  );
  const rmCards = new Set(
    removedNodes
      .filter((n) => n.id.startsWith('card:') && !firedCardIds.includes(n.id.slice(5)))
      .map((n) => n.id.slice(5)),
  );
  const rmEdges = new Set(
    removedEdges
      .filter((e) => e.id.startsWith('edge:') && !firedEdgeIds.includes(e.id.slice(5)))
      .map((e) => e.id.slice(5)),
  );
  if (rmAreas.size === 0 && rmCards.size === 0 && rmEdges.size === 0) return null;
  const afterAreas =
    rmAreas.size > 0 ? deleteSchemeAreas(scheme, rmAreas, protectedAreaIds) : scheme;
  return {
    ...afterAreas,
    cards: afterAreas.cards.filter((c) => !rmCards.has(c.id)),
    edges: afterAreas.edges.filter(
      (e) =>
        !rmEdges.has(e.id) &&
        !(e.source.kind === 'card' && rmCards.has(e.source.cardId)) &&
        !(e.target.kind === 'card' && rmCards.has(e.target.cardId)),
    ),
  };
}

/** Определяет, нужно ли сбрасывать `editingAreaId` при клике по выбранному элементу. */
export function shouldExitAreaEditing(
  scheme: ProjectSchemeDocument,
  editingAreaId: string | null,
  next: SchemeSelection,
): boolean {
  if (!editingAreaId) return false;
  if (!next) return true;
  if (next.kind === 'area' && next.id === editingAreaId) return false;
  if (next.kind === 'card') {
    return scheme.cards.find((c) => c.id === next.id)?.areaId !== editingAreaId;
  }
  return true;
}

/** Обрабатывает двойной клик по узлу схемы: вход в правку области или открытие типа задачи. */
export function resolveSchemeDoubleClick(params: {
  nodeId: string;
  scheme: ProjectSchemeDocument;
  editingAreaId: string | null;
  readOnly: boolean;
  canManageWorkflow: boolean;
}):
  | { kind: 'toggle_area'; areaId: string | null }
  | { kind: 'open_task_type'; typeId: string }
  | null {
  const { nodeId, scheme, editingAreaId, readOnly, canManageWorkflow } = params;
  if (nodeId.startsWith('area:') && !readOnly) {
    const areaId = nodeId.slice(5);
    const area = scheme.areas.find((a) => a.id === areaId);
    if (!area || area.collapsed) return null;
    return { kind: 'toggle_area', areaId: editingAreaId === areaId ? null : areaId };
  }
  if (!nodeId.startsWith('card:')) return null;
  const card = scheme.cards.find((c) => c.id === nodeId.slice(5));
  if (!card) return null;
  if (card.areaId && editingAreaId !== card.areaId && !readOnly) {
    return { kind: 'toggle_area', areaId: card.areaId };
  }
  return canManageWorkflow ? { kind: 'open_task_type', typeId: card.typeId } : null;
}
