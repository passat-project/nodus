import {
  taskHierarchyStrings,
  TASK_EVENTS,
  automationViaSchema,
  ui,
  type TaskHistoryItem,
  type TaskRelationKind,
} from '@nodus/contracts';

import { relationKindLabel } from '../api/task-hierarchy-tree.js';

/** Строка журнала нажатия действия (#633, аудит Б3): «Действие: X · в статусе Y». */
export interface ActionHistoryRow {
  id: string;
  text: string;
  at: string;
  actor: string;
}

/** Краткая видимая ссылка на задачу, обогащённая сервером в `HistoryService` (#1965). */
interface HistoryTaskRef {
  id: string;
  number: number;
  title: string;
}

function readTaskRef(raw: unknown): HistoryTaskRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.id !== 'string' ||
    typeof obj.number !== 'number' ||
    typeof obj.title !== 'string'
  ) {
    return null;
  }
  return { id: obj.id, number: obj.number, title: obj.title };
}

function formatTaskRef(ref: HistoryTaskRef | null, fallbackNumber?: unknown): string {
  if (ref) return `№ ${ref.number} · ${ref.title}`;
  if (typeof fallbackNumber === 'number') return `№ ${fallbackNumber}`;
  return '';
}

/** Строка истории для смены или открепления родительской задачи (#1965). */
function parentHistoryRow(item: TaskHistoryItem): ActionHistoryRow | null {
  if (item.type !== TASK_EVENTS.UPDATED) return null;
  const fields = Array.isArray(item.payload.fields) ? item.payload.fields : [];
  if (!fields.includes('parentId')) return null;
  const h = taskHierarchyStrings;
  const nextRef = readTaskRef(item.payload.parentRef);
  const prevRef = readTaskRef(item.payload.previousParentRef);
  const nextRaw = item.payload.parentId;
  const prevRaw = item.payload.previousParentId;
  const actor = item.actor?.displayName ?? '';

  if (nextRaw === null) {
    const prevLabel = formatTaskRef(prevRef);
    return {
      id: item.id,
      text: prevLabel ? `${h.historyParentDetached} ${prevLabel}` : h.historyParentDetached,
      at: item.createdAt,
      actor,
    };
  }
  const nextLabel = formatTaskRef(nextRef);
  const hasPrev = prevRaw !== undefined && prevRaw !== null;
  const text = nextLabel
    ? `${hasPrev ? h.historyParentChanged : h.historyParentSet} ${nextLabel}`
    : hasPrev
      ? h.historyParentChangedHidden
      : h.historyParentSetHidden;
  return {
    id: item.id,
    text,
    at: item.createdAt,
    actor,
  };
}

/** Строка истории для добавления или удаления связанной задачи (#1965). */
function relationHistoryRow(item: TaskHistoryItem): ActionHistoryRow | null {
  if (item.type !== TASK_EVENTS.RELATION_CHANGED) return null;
  const action = item.payload.action;
  if (action !== 'added' && action !== 'removed') return null;
  const h = taskHierarchyStrings;
  const kind = item.payload.kind as TaskRelationKind | undefined;
  const direction = item.payload.direction === 'in' ? 'in' : 'out';
  const kindLabel = kind && kind in h.relationKinds ? relationKindLabel(kind, direction) : null;
  const refLabel = formatTaskRef(
    readTaskRef(item.payload.relatedTaskRef),
    item.payload.relatedTaskNumber,
  );
  const head = action === 'added' ? h.historyRelationAdded : h.historyRelationRemoved;
  const kindPart = kindLabel ? ` (${kindLabel})` : '';
  const targetPart = refLabel ? `: ${refLabel}` : '';
  return {
    id: item.id,
    text: `${head}${kindPart}${targetPart}`,
    at: item.createdAt,
    actor: item.actor?.displayName ?? '',
  };
}

/** «Что» события, сделанного шагом кнопки или правилом (#634): по типу
 *  события — что именно изменилось. Прочие типы в историю не попадают. */
function viaWhat(item: TaskHistoryItem): string | null {
  const events = ui.automation.steps.history.events;
  switch (item.type) {
    case TASK_EVENTS.UPDATED:
      return events.updated;
    case TASK_EVENTS.STAGE_CHANGED: {
      const toStage = item.payload.toStageName;
      return `${events.stageChanged}: ${typeof toStage === 'string' ? toStage : ''}`;
    }
    case TASK_EVENTS.ASSIGNED:
      return events.assigned;
    case TASK_EVENTS.PARTICIPANTS_CHANGED:
      return events.participants;
    case TASK_EVENTS.RELATION_CHANGED:
      return events.relation;
    case TASK_EVENTS.CREATED:
      return events.created;
    default:
      return null;
  }
}

/** Строка события, сделанного за человека (#634): «Шаг кнопки «X» · что ·
 *  нажал Иван» или «Правило «X» · что». `via` — отметка движка в payload;
 *  событие без неё (или неизвестного вида) сюда не попадает. Источник
 *  (`via.sourceKind`) подписи не имеет: изменение задачи правилом с
 *  хозяином-папкой (#448) даёт ту же строку — важно кто сделал, а не откуда. */
function viaHistoryRow(item: TaskHistoryItem): ActionHistoryRow | null {
  const what = viaWhat(item);
  if (what === null) return null;
  const parsed = automationViaSchema.safeParse(item.payload.via);
  if (!parsed.success) return null;
  const history = ui.automation.steps.history;
  const actor = item.actor?.displayName ?? '';
  const via = parsed.data;
  const head =
    via.kind === 'step'
      ? `${history.viaStep} «${via.buttonName}»`
      : `${history.viaRule} «${via.ruleName}»`;
  // Кто нажал, известно только у действия человека: у правила актора нет.
  const pressed = via.kind === 'step' && actor ? ` · ${history.pressed} ${actor}` : '';
  return { id: item.id, text: `${head} · ${what}${pressed}`, at: item.createdAt, actor };
}

/**
 * Отбор нажатий действий, смен родителя и связей из журнала задачи (#633, #1965).
 * Строка «Истории» остаётся источником правды даже при выключенном чате.
 */
export function actionHistoryRows(items: readonly TaskHistoryItem[]): ActionHistoryRow[] {
  return items.flatMap((item) => {
    if (item.type === TASK_EVENTS.ACTION_PRESSED) {
      const name = typeof item.payload.actionName === 'string' ? item.payload.actionName : '';
      const stage = typeof item.payload.stageName === 'string' ? item.payload.stageName : '';
      return [
        {
          id: item.id,
          text: `${ui.tasks.historyAction}: ${name} · ${ui.tasks.historyInStage} ${stage}`,
          at: item.createdAt,
          actor: item.actor?.displayName ?? '',
        },
      ];
    }
    const via = viaHistoryRow(item);
    if (via) return [via];
    const parentRow = parentHistoryRow(item);
    if (parentRow) return [parentRow];
    const relRow = relationHistoryRow(item);
    if (relRow) return [relRow];
    // Правка закреплённого поля с причиной (#1416): причина видна в «Истории»,
    // а не только в поповере замка (где хранится лишь последняя правка).
    const lockReason =
      typeof item.payload.lockReason === 'string' ? item.payload.lockReason.trim() : '';
    if (
      lockReason &&
      (item.type === TASK_EVENTS.UPDATED || item.type === TASK_EVENTS.PARTICIPANTS_CHANGED)
    ) {
      const actor = item.actor?.displayName ?? '';
      return [
        {
          id: item.id,
          text: `${ui.tasks.historyLockedChange}: ${lockReason}`,
          at: item.createdAt,
          actor,
        },
      ];
    }
    return [];
  });
}
