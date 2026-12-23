import type {
  FlowEdgeCurve,
  FlowHandleId,
  FlowPoint,
  WorkflowDraftDocument,
  WorkflowLayoutTransition,
  WorkflowStartBranchDraft,
} from '@nodus/contracts';
import { START_BRANCH_LIMITS, ui } from '@nodus/contracts';

import { newId } from './route-doc-helpers.js';
import { layoutOf, pruneLayout } from './route-doc-ops.js';

/**
 * Условные ветки старта маршрута (#1808 Р5/Р10): чистые операции над
 * `document.startBranches`, позицией `layout.start` и геометрией рёбер
 * `layout.startBranches`. Стор оборачивает их историей отмены и черновиком.
 */

function branchesOf(doc: WorkflowDraftDocument): WorkflowStartBranchDraft[] {
  return doc.startBranches ?? [];
}

/** Уникальное имя новой ветки старта по имени целевого статуса (в пределах лимита). */
function uniqueBranchName(doc: WorkflowDraftDocument, baseName: string): string {
  const taken = new Set(branchesOf(doc).map((b) => b.name.trim().toLocaleLowerCase('ru')));
  const clean = (baseName.trim() || ui.automation.panel.kindStartBranch).slice(
    0,
    START_BRANCH_LIMITS.name,
  );
  if (!taken.has(clean.toLocaleLowerCase('ru'))) return clean;
  for (let n = 2; n <= START_BRANCH_LIMITS.maxBranches + 5; n += 1) {
    const suffix = ` ${n}`;
    const candidate = `${clean.slice(0, START_BRANCH_LIMITS.name - suffix.length)}${suffix}`;
    if (!taken.has(candidate.toLocaleLowerCase('ru'))) return candidate;
  }
  return clean;
}

/** Обновляет запись раскладки одного ребра ветки старта (`layout.startBranches[id]`). */
function withBranchLayout(
  doc: WorkflowDraftDocument,
  id: string,
  patch: Partial<WorkflowLayoutTransition>,
): WorkflowDraftDocument {
  const layout = layoutOf(doc);
  const current = layout.startBranches?.[id];
  const merged = Object.fromEntries(
    Object.entries({ ...current, ...patch }).filter(([, value]) => value !== undefined),
  ) as WorkflowLayoutTransition;
  return {
    ...doc,
    layout: {
      ...layout,
      startBranches: { ...layout.startBranches, [id]: merged },
    },
  };
}

/** Добавляет условную ветку старта к целевому статусу (при соблюдении лимита). */
export function addStartBranch(
  doc: WorkflowDraftDocument,
  toStageId: string,
  targetHandle?: FlowHandleId,
): { doc: WorkflowDraftDocument; id: string } | null {
  const branches = branchesOf(doc);
  if (branches.length >= START_BRANCH_LIMITS.maxBranches) return null;
  const target = doc.stages.find((stage) => stage.id === toStageId);
  if (!target) return null;
  const id = newId();
  const branch: WorkflowStartBranchDraft = {
    id,
    name: uniqueBranchName(doc, target.name),
    toStageId,
    condition: { kind: 'literal', value: true },
    formMode: 'shared',
    form: null,
  };
  const next: WorkflowDraftDocument = { ...doc, startBranches: [...branches, branch] };
  return {
    doc: targetHandle !== undefined ? withBranchLayout(next, id, { targetHandle }) : next,
    id,
  };
}

/** Частично обновляет параметры ветки старта (имя, цель, условие, режим/форма). */
export function patchStartBranch(
  doc: WorkflowDraftDocument,
  id: string,
  patch: Partial<Omit<WorkflowStartBranchDraft, 'id'>>,
): WorkflowDraftDocument {
  return {
    ...doc,
    startBranches: branchesOf(doc).map((branch) =>
      branch.id === id ? { ...branch, ...patch } : branch,
    ),
  };
}

/** Удаляет ветку старта и её запись раскладки. */
export function removeStartBranch(doc: WorkflowDraftDocument, id: string): WorkflowDraftDocument {
  return pruneLayout({
    ...doc,
    startBranches: branchesOf(doc).filter((branch) => branch.id !== id),
  });
}

/** Меняет приоритет ветки старта (порядок проверки `match_first`). */
export function moveStartBranch(
  doc: WorkflowDraftDocument,
  id: string,
  targetIndex: number,
): WorkflowDraftDocument | null {
  const branches = [...branchesOf(doc)];
  const from = branches.findIndex((branch) => branch.id === id);
  if (from < 0 || targetIndex < 0 || targetIndex >= branches.length || from === targetIndex) {
    return null;
  }
  const [branch] = branches.splice(from, 1);
  branches.splice(targetIndex, 0, branch!);
  return { ...doc, startBranches: branches };
}

/** Переподключает конец стрелки ветки старта к другому статусу/порту. */
export function reconnectStartBranch(
  doc: WorkflowDraftDocument,
  id: string,
  toStageId: string,
  targetHandle?: FlowHandleId,
): WorkflowDraftDocument | null {
  const branch = branchesOf(doc).find((item) => item.id === id);
  if (!branch || !doc.stages.some((stage) => stage.id === toStageId)) return null;
  const next = patchStartBranch(doc, id, { toStageId });
  return withBranchLayout(next, id, {
    targetHandle,
    shift: undefined,
    waypoints: undefined,
  });
}

/** Сохраняет ручную позицию узла «Создание» на холсте. */
export function setStartPosition(
  doc: WorkflowDraftDocument,
  position: FlowPoint,
): WorkflowDraftDocument {
  const layout = layoutOf(doc);
  return {
    ...doc,
    layout: { ...layout, start: { x: Math.round(position.x), y: Math.round(position.y) } },
  };
}

/** Обновляет долю положения подписи вдоль ребра ветки старта. */
export function setStartBranchLabelT(
  doc: WorkflowDraftDocument,
  id: string,
  t: number,
): WorkflowDraftDocument {
  return withBranchLayout(doc, id, {
    labelT: Math.round(Math.min(1, Math.max(0, t)) * 1000) / 1000,
  });
}

/** Сохраняет ручные изломы ребра ветки старта (`null` — сброс в авто). */
export function setStartBranchWaypoints(
  doc: WorkflowDraftDocument,
  id: string,
  waypoints: readonly FlowPoint[] | null,
): WorkflowDraftDocument {
  if (waypoints === null) {
    return withBranchLayout(doc, id, {
      waypoints: undefined,
      shift: undefined,
      offset: undefined,
    });
  }
  const clean = waypoints.slice(0, 20).map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
  return withBranchLayout(doc, id, { waypoints: clean.length > 0 ? clean : undefined });
}

/** Переключает тип кривой линии ветки старта (`orthogonal` / `bezier`). */
export function setStartBranchCurve(
  doc: WorkflowDraftDocument,
  id: string,
  curve: FlowEdgeCurve,
): WorkflowDraftDocument {
  return withBranchLayout(doc, id, { curve: curve === 'bezier' ? 'bezier' : undefined });
}

/** Операции веток старта в сторе документа маршрута. */
export interface RouteDocStartBranchOps {
  addStartBranch: (toStageId: string, targetHandle?: FlowHandleId) => string | null;
  patchStartBranch: (
    id: string,
    patch: Partial<Omit<WorkflowStartBranchDraft, 'id'>>,
    coalesce?: string,
  ) => void;
  removeStartBranch: (id: string) => void;
  moveStartBranch: (id: string, targetIndex: number) => void;
  reconnectStartBranch: (id: string, toStageId: string, targetHandle?: FlowHandleId) => void;
  setStartPosition: (position: FlowPoint) => void;
  setStartBranchLabelT: (id: string, t: number) => void;
  setStartBranchWaypoints: (id: string, waypoints: readonly FlowPoint[] | null) => void;
  setStartBranchCurve: (id: string, curve: FlowEdgeCurve) => void;
}

/** Фабрика экшенов стора для условных веток старта. */
export function createStartBranchOps(args: {
  getDocument: () => WorkflowDraftDocument;
  commitDoc: (
    doc: WorkflowDraftDocument | null,
    meta?: { selection?: { kind: 'start_branch'; id: string } | null; freshId?: string | null },
    coalesce?: string,
  ) => void;
  dropSelectionOf: (ids: ReadonlySet<string>) => {
    kind: 'stage' | 'transition' | 'action' | 'start' | 'start_branch';
    id: string;
  } | null;
}): RouteDocStartBranchOps {
  const { getDocument, commitDoc, dropSelectionOf } = args;
  return {
    addStartBranch: (toStageId, targetHandle) => {
      const result = addStartBranch(getDocument(), toStageId, targetHandle);
      if (!result) return null;
      commitDoc(result.doc, {
        selection: { kind: 'start_branch', id: result.id },
        freshId: result.id,
      });
      return result.id;
    },
    patchStartBranch: (id, patch, coalesce) => {
      const key =
        coalesce ??
        (Object.keys(patch).length === 1 && 'name' in patch ? `branch-name:${id}` : undefined);
      commitDoc(patchStartBranch(getDocument(), id, patch), undefined, key);
    },
    removeStartBranch: (id) => {
      const nextSelection = dropSelectionOf(new Set([id]));
      commitDoc(
        removeStartBranch(getDocument(), id),
        nextSelection === null ? { selection: null } : undefined,
      );
    },
    moveStartBranch: (id, targetIndex) =>
      commitDoc(moveStartBranch(getDocument(), id, targetIndex)),
    reconnectStartBranch: (id, toStageId, targetHandle) =>
      commitDoc(reconnectStartBranch(getDocument(), id, toStageId, targetHandle)),
    setStartPosition: (position) => commitDoc(setStartPosition(getDocument(), position)),
    setStartBranchLabelT: (id, t) => commitDoc(setStartBranchLabelT(getDocument(), id, t)),
    setStartBranchWaypoints: (id, waypoints) =>
      commitDoc(setStartBranchWaypoints(getDocument(), id, waypoints)),
    setStartBranchCurve: (id, curve) => commitDoc(setStartBranchCurve(getDocument(), id, curve)),
  };
}
