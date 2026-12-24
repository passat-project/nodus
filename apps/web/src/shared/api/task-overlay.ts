import { useSyncExternalStore } from 'react';
import type { TaskListItem } from '@nodus/contracts';

import { registerSessionReset } from '../session-reset.js';

/**
 * Оверлей досок (#1051): стек правок строки задачи поверх ЛОКАЛЬНОГО состояния
 * борда. Борд канбана живёт в `useState` движка и иначе узнаёт о правках
 * только из перезапрошенных страниц колонок (сеть): имя и приоритет на
 * карточке отставали от карточки задачи на два круга.
 *
 * Слои хранятся стеком по `taskId` (`Map<taskId, OverlayLayer[]>`) с
 * уникальным `tokenId` на каждую мутацию:
 * - патч полей (`publishTaskPatch`) добавляет оптимистичный слой;
 * - подтверждение (`confirmTaskOverlay` / `publishTaskItem` с токеном)
 *   переводит конкретный слой в `optimistic: false`, не затрагивая соседние
 *   параллельные мутации;
 * - откат ошибки (`restoreTaskOverlay`) удаляет ТОЛЬКО слой своего `tokenId`,
 *   поэтому падение второй мутации не откатывает первую и не возвращает её в
 *   `optimistic: true`.
 *
 * При композиции подтверждённые слои (`optimistic: false`) применяются раньше
 * оптимистичных (`optimistic: true`), а размещение (колонка, личная колонка)
 * всегда остаётся за бордом. Свежая страница колонки (`consumeTaskItems`)
 * снимает только подтверждённые слои, оставляя активные оптимистичные.
 */
export type TaskFacePatch = Partial<TaskListItem>;

type OverlayLayer =
  | { tokenId: number; kind: 'patch'; patch: TaskFacePatch; optimistic: boolean }
  | { tokenId: number; kind: 'row'; task: TaskListItem; optimistic: false };

/** Идентификатор слоя оверлея — для подтверждения или точечного отката мутации. */
export interface OverlayToken {
  readonly id: string;
  readonly tokenId: number;
}

/** Верхний лимит задач в модульном оверлее: защищает длинную вкладку без канбана от роста памяти. */
export const MAX_OVERLAY_TASKS = 200;

const layersByTask = new Map<string, OverlayLayer[]>();
const listeners = new Set<() => void>();
let version = 0;
let nextTokenId = 0;

function bump(): void {
  version += 1;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const getSnapshot = () => version;

/** Дополняет патч меткой `updatedAt`, чтобы карточка сразу поднялась в колонке (#438). */
function stampPatch(patch: TaskFacePatch): TaskFacePatch {
  return patch.updatedAt ? patch : { ...patch, updatedAt: new Date().toISOString() };
}

/** Сливает два подтверждённых слоя в хронологическом порядке `tokenId` (более поздняя мутация имеет приоритет). */
function mergeConfirmedLayer(prev: OverlayLayer | null, layer: OverlayLayer): OverlayLayer {
  if (!prev) return layer;
  const [earlier, later] = prev.tokenId <= layer.tokenId ? [prev, layer] : [layer, prev];
  if (later.kind === 'row') return later;
  if (earlier.kind === 'row') {
    return {
      tokenId: later.tokenId,
      kind: 'row',
      task: { ...earlier.task, ...later.patch },
      optimistic: false,
    };
  }
  return {
    tokenId: later.tokenId,
    kind: 'patch',
    patch: { ...earlier.patch, ...later.patch },
    optimistic: false,
  };
}

/** Схлопывает все подтверждённые (`!optimistic`) слои задачи в один базовый слой,
 *  чтобы длинная история правок вне канбана не накапливалась в `OverlayLayer[]`. */
function compactConfirmedLayers(layers: readonly OverlayLayer[]): OverlayLayer[] {
  let confirmed: OverlayLayer | null = null;
  const optimistic: OverlayLayer[] = [];
  for (const layer of layers) {
    if (layer.optimistic) optimistic.push(layer);
    else confirmed = mergeConfirmedLayer(confirmed, layer);
  }
  return confirmed ? [confirmed, ...optimistic] : optimistic;
}

/** Записывает стек задачи в конец `Map` (LRU) и вытесняет старые подтверждённые записи сверх лимита. */
function setTaskLayers(taskId: string, layers: OverlayLayer[]): void {
  layersByTask.delete(taskId);
  if (layers.length > 0) layersByTask.set(taskId, layers);
  if (layersByTask.size <= MAX_OVERLAY_TASKS) return;
  for (const [id, entry] of layersByTask) {
    if (layersByTask.size <= MAX_OVERLAY_TASKS) break;
    if (entry.some((layer) => layer.optimistic)) continue;
    layersByTask.delete(id);
  }
}

/** Патч полей строки на досках: `optimistic = true` добавляет новый слой в стек,
 *  `optimistic = false` без токена фиксирует итоговый подтверждённый слой. */
export function publishTaskPatch(
  taskId: string,
  patch: TaskFacePatch,
  optimistic = true,
): OverlayToken {
  const tokenId = ++nextTokenId;
  const layer: OverlayLayer = { tokenId, kind: 'patch', patch: stampPatch(patch), optimistic };
  if (optimistic) {
    const existing = layersByTask.get(taskId);
    setTaskLayers(taskId, existing ? [...existing, layer] : [layer]);
  } else {
    setTaskLayers(taskId, [layer]);
  }
  bump();
  return { id: taskId, tokenId };
}

/** Переводит конкретный оптимистичный слой в подтверждённый (`optimistic: false`) и
 *  схлопывает подтверждённые слои задачи, сохраняя параллельные оптимистичные. */
export function confirmTaskOverlay(token: OverlayToken | undefined, patch?: TaskFacePatch): void {
  if (!token) return;
  const layers = layersByTask.get(token.id);
  if (!layers) return;
  const idx = layers.findIndex((layer) => layer.tokenId === token.tokenId);
  if (idx < 0) return;
  const current = layers[idx]!;
  const nextLayer: OverlayLayer =
    patch !== undefined
      ? { tokenId: token.tokenId, kind: 'patch', patch: stampPatch(patch), optimistic: false }
      : current.kind === 'patch'
        ? { ...current, optimistic: false }
        : current;
  const next = [...layers];
  next[idx] = nextLayer;
  setTaskLayers(token.id, compactConfirmedLayers(next));
  bump();
}

/** Строка сервера (ответ мутации) — во все доски, где задача лежит. При передаче
 *  `token` заменяет слой этой мутации и схлопывает старые подтверждённые слои. */
export function publishTaskItem(task: TaskListItem, token?: OverlayToken): OverlayToken {
  if (token) {
    const layers = layersByTask.get(token.id);
    if (!layers || token.id !== task.id) return token;
    const idx = layers.findIndex((layer) => layer.tokenId === token.tokenId);
    if (idx < 0) return token;
    const next = [...layers];
    next[idx] = { tokenId: token.tokenId, kind: 'row', task, optimistic: false };
    setTaskLayers(task.id, compactConfirmedLayers(next));
    bump();
    return token;
  }
  const existing = layersByTask.get(task.id);
  if (existing?.length === 1 && existing[0]?.kind === 'row' && existing[0].task === task) {
    return { id: task.id, tokenId: existing[0].tokenId };
  }
  const tokenId = ++nextTokenId;
  const rowLayer: OverlayLayer = { tokenId, kind: 'row', task, optimistic: false };
  const activeOptimistic = existing?.filter((layer) => layer.optimistic) ?? [];
  setTaskLayers(task.id, [rowLayer, ...activeOptimistic]);
  bump();
  return { id: task.id, tokenId };
}

/** Точечный откат: удаляет только слой указанного `token`, не затрагивая
 *  параллельные мутации той же задачи. */
export function restoreTaskOverlay(token: OverlayToken | undefined): void {
  if (!token) return;
  const layers = layersByTask.get(token.id);
  if (!layers) return;
  const next = layers.filter((layer) => layer.tokenId !== token.tokenId);
  if (next.length === layers.length) return;
  if (next.length === 0) layersByTask.delete(token.id);
  else layersByTask.set(token.id, next);
  bump();
}

/** Серверные страницы пришли в борд — подтверждённые слои больше не нужны,
 *  а активные оптимистичные слои сохраняются до ответа своих мутаций. */
export function consumeTaskItems(ids: Iterable<string>): void {
  let changed = false;
  for (const id of ids) {
    const layers = layersByTask.get(id);
    if (!layers) continue;
    const remaining = layers.filter((layer) => layer.optimistic);
    if (remaining.length === layers.length) continue;
    changed = true;
    if (remaining.length === 0) layersByTask.delete(id);
    else layersByTask.set(id, remaining);
  }
  if (changed) bump();
}

export function hasTaskOverlay(id: string): boolean {
  return layersByTask.has(id);
}

/** Версия оверлея: подписка доски (ре-рендер только на реальную публикацию). */
export function useTaskOverlayVersion(): number {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Применяет один слой к строке задачи, сохраняя размещение колонки за бордом. */
function applyLayer(
  task: TaskListItem,
  layer: OverlayLayer,
  placement: Pick<TaskListItem, 'stage' | 'personalStageId'>,
): TaskListItem {
  return layer.kind === 'patch'
    ? { ...task, ...layer.patch, ...placement }
    : { ...layer.task, ...placement };
}

/** Чистое применение: борд + стек слоёв оверлея (та же ссылка, когда накладывать нечего). */
export function applyTaskOverlay(items: readonly TaskListItem[]): TaskListItem[] {
  if (layersByTask.size === 0) return items as TaskListItem[];
  return items.map((task) => {
    const layers = layersByTask.get(task.id);
    if (!layers || layers.length === 0) return task;
    const placement = { stage: task.stage, personalStageId: task.personalStageId };
    let current = task;
    // Сначала подтверждённые слои (база ответа сервера), поверх — оптимистичные.
    for (const layer of layers) {
      if (!layer.optimistic) current = applyLayer(current, layer, placement);
    }
    for (const layer of layers) {
      if (layer.optimistic) current = applyLayer(current, layer, placement);
    }
    return current;
  });
}

/** Тесты; сессия — через `registerSessionReset` ниже. */
export function resetTaskOverlay(): void {
  if (layersByTask.size === 0) return;
  layersByTask.clear();
  bump();
}

// Единая точка сброса сессии (выход, мёртвая сессия, чужой refresh): оверлей —
// память модуля, сброс сессии её не трогает; неподтверждённая правка
// предыдущего пользователя не должна показаться следующему.
registerSessionReset(resetTaskOverlay);
