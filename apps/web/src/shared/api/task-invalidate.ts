import type { QueryClient } from '@tanstack/react-query';
import type { Paginated, TaskListItem } from '@nodus/contracts';

import { kanbanColumnPrefix, stageIdOfColumnKey } from '../lib/board/kanban-column-key.js';
import { registerSessionReset } from '../session-reset.js';
import { projectsKeys } from './projects-list.js';
import { tasksKeys } from './tasks-keys.js';

/**
 * Одна правка задачи — один раунд перезапросов (#1051). Прежде мутация
 * инвалидила десять ключей «молотком» (все доски, все деревья, журнал), а
 * эхо собственного события по WebSocket инвалидировало то же повторно: на
 * одно изменение имени клиент делал 14–17 запросов двумя волнами, и каждый
 * ответ пересобирал экран.
 *
 * Теперь: (1) то, что мутация знает лучше эха, перезапрашивается сразу и с
 * меткой времени — эхо того же ключа в окне TTL пропускается батчером
 * (`wasInvalidatedRecently`); (2) доски, журнал и ветки помечаются
 * устаревшими без перезапроса — их догоняет единственный раунд от эха
 * (сервер шлёт событие и актёру); без сокета — при следующем монтировании
 * или фокусе окна.
 */

const recently = new Map<string, number>();
const RECENT_TTL_MS = 2_000;

const stampOf = (key: readonly unknown[]) => JSON.stringify(key);

/** Перезапросить сейчас и запомнить момент: эхо не повторит этот круг. */
export function invalidateNow(
  queryClient: QueryClient,
  key: readonly unknown[],
  options?: { exact?: boolean },
): Promise<void> {
  recently.set(stampOf(key), Date.now());
  return queryClient.invalidateQueries({ queryKey: key, ...options });
}

/** Поставить метку «только что своими руками» без перезапроса: ключ уже
 *  записан в кэш из ответа собственной мутации, эхо этого события его пропустит. */
export function stampRecentInvalidation(key: readonly unknown[], at = Date.now()): void {
  recently.set(stampOf(key), at);
}

/** Пометить устаревшим без перезапроса — догонит эхо, монтирование или фокус. */
export function markStale(queryClient: QueryClient, key: readonly unknown[]): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: key, refetchType: 'none' });
}

/** Ключ только что перезапрошен своей мутацией — эхо его пропускает. */
export function wasInvalidatedRecently(key: readonly unknown[], at = Date.now()): boolean {
  const stamp = stampOf(key);
  const at0 = recently.get(stamp);
  if (at0 === undefined) return false;
  if (at - at0 >= RECENT_TTL_MS) {
    recently.delete(stamp);
    return false;
  }
  return true;
}

/** Страница колонки могла прилететь, пока перенос был в полёте, — и застать
 *  задачу в прежней колонке. Момент ответа переноса: всё, что пришло в кэш
 *  РАНЬШЕ, доска не применяет (см. use-kanban-feeds). */
let moveSettledAt = 0;

export function markBoardMoveSettled(at = Date.now()): number {
  moveSettledAt = at;
  return moveSettledAt;
}

export function boardMoveSettledAt(): number {
  return moveSettledAt;
}

/** Колонки доски — свежей страницей после ответа переноса: летящий перезапрос
 *  отменяется (он застал бы задачу в прежней колонке), новый идёт уже по
 *  состоянию сервера. С меткой времени — повторный раунд от эха не нужен. */
export function refetchBoardColumns(queryClient: QueryClient, boardKey: readonly unknown[]): void {
  const prefix = kanbanColumnPrefix(boardKey);
  for (const query of queryClient.getQueryCache().findAll({ queryKey: prefix })) {
    recently.set(stampOf(query.queryKey), Date.now());
  }
  void queryClient.refetchQueries({ queryKey: prefix }, { cancelRefetch: true });
}

export interface TaskMutationEffects {
  /** Срок меняет «просрочено» в каталогах стадий. */
  deadline?: boolean;
  /** Плановое время — агрегаты узлов структуры проекта. */
  plannedMinutes?: boolean;
  /** Атрибуты и состав задачи кормят агрегаты узлов (прогресс, часы). */
  structure?: boolean;
}

/** Проверяет, соответствует ли ключ колонки канбана целевой стадии
 *  (UUID одиночной стадии, системной колонке `system:<state>` режима «Все типы»
 *  или объединённой колонке `<state>::<name>`, #1441). */
function columnMatchesStage(
  columnStageId: string | null,
  stage: { id?: string; systemState?: string } | undefined,
): boolean {
  if (!columnStageId || !stage) return false;
  if (stage.id && columnStageId === stage.id) return true;
  if (!stage.systemState) return false;
  return (
    columnStageId === `system:${stage.systemState}` ||
    columnStageId.startsWith(`${stage.systemState}::`)
  );
}

/** Признак колонки доски «Просрочено» (`board:my_overdue` или `board:my_overdue|...`, #1511). */
export function isMyOverdueKanbanKey(queryKey: readonly unknown[]): boolean {
  const scope = queryKey[2];
  return (
    typeof scope === 'string' &&
    (scope === 'board:my_overdue' || scope.startsWith('board:my_overdue|'))
  );
}

/** Точечно перезапрашивает колонки канбана, в кэше которых лежит любая из
 *  переданных задач, а также (если передана) целевую колонку новой стадии
 *  (#1441) и при `includeMyOverdue` — колонки кэшированных досок `board:my_overdue`
 *  (#1511): снимает/ставит замочек и показывает карточку сразу после мутации,
 *  а метка `recently` гасит дубль от WS-эха. */
export function invalidateKanbanColumnsHolding(
  queryClient: QueryClient,
  taskIds: readonly string[],
  targetStage?: { id?: string; systemState?: string },
  includeMyOverdue = false,
): void {
  if (taskIds.length === 0 && !targetStage && !includeMyOverdue) return;
  const targets = new Set(taskIds);
  for (const query of queryClient.getQueryCache().findAll({ queryKey: tasksKeys.kanbanAll() })) {
    const page = query.state.data as Paginated<TaskListItem> | undefined;
    // Матчим как саму задачу, так и её подзадачи на доске (#1901): смена названия
    // или стадии скрытого/offscreen-родителя сразу обновляет `parentTitle`/`parentStageName`.
    const holds =
      page?.items?.some(
        (item) => targets.has(item.id) || (item.parentId !== null && targets.has(item.parentId)),
      ) ?? false;
    const stageId = stageIdOfColumnKey(query.queryKey);
    const isTarget = columnMatchesStage(stageId, targetStage);
    const isOverdueBoard =
      includeMyOverdue && stageId !== null && isMyOverdueKanbanKey(query.queryKey);
    if (holds || isTarget || isOverdueBoard) {
      void invalidateNow(queryClient, query.queryKey);
    }
  }
}

/** Сразу обновляет карточку, дерево ветки, кнопки переходов/действий и колонку
 *  канбана родительской задачи после изменения подзадачи (завершение, создание,
 *  удаление — гейт `no_open_subtasks` и левая панель обновляются без ожидания WS, #1441, #1892). */
export function invalidateParentTaskGates(
  queryClient: QueryClient,
  parentId: string | null | undefined,
): void {
  if (!parentId) return;
  void invalidateNow(queryClient, tasksKeys.detail(parentId));
  void invalidateNow(queryClient, tasksKeys.branchAll());
  void invalidateNow(queryClient, tasksKeys.transitions(parentId));
  void invalidateNow(queryClient, tasksKeys.actions(parentId));
  queryClient.removeQueries({ queryKey: ['tasks', 'card-more-actions', parentId] });
  invalidateKanbanColumnsHolding(queryClient, [parentId]);
}

/** Завершение мутации задачи: точечные ключи сразу, остальное — за эхом. */
export function invalidateAfterTaskMutation(
  queryClient: QueryClient,
  taskId: string,
  effects: TaskMutationEffects = {},
): void {
  // Гейты переходов и действий читут поля задачи — кнопки обязаны догнать сразу.
  void invalidateNow(queryClient, tasksKeys.detail(taskId));
  void invalidateNow(queryClient, tasksKeys.transitions(taskId));
  void invalidateNow(queryClient, tasksKeys.actions(taskId));
  void invalidateNow(queryClient, tasksKeys.history(taskId));
  queryClient.removeQueries({ queryKey: ['tasks', 'card-more-actions', taskId] });
  invalidateKanbanColumnsHolding(queryClient, [taskId], undefined, Boolean(effects.deadline));
  if (effects.deadline) {
    void invalidateNow(queryClient, tasksKeys.stages());
  }
  void invalidateNow(queryClient, tasksKeys.counters());
  if (effects.plannedMinutes || effects.structure) {
    void invalidateNow(queryClient, projectsKeys.structures());
  }
  void markStale(queryClient, tasksKeys.kanbanAll());
  void markStale(queryClient, tasksKeys.listPages());
  void markStale(queryClient, tasksKeys.branchAll());
  void markStale(queryClient, projectsKeys.externalTaskMembersAll());
  void markStale(queryClient, projectsKeys.membersAll());
}

/** Массовая правка задач (удаление, каскад срока, bulk, перенос в узле
 *  структуры): раскладка меняется целиком, и видимые витрины задач
 *  перезапрашиваются сразу — все. С меткой на каждом ключе кэша: эхо
 *  собственных событий ту же волну не повторяет, один раунд и здесь. */
export function invalidateAllTasksNow(queryClient: QueryClient): void {
  const at = Date.now();
  for (const query of queryClient.getQueryCache().findAll({ queryKey: tasksKeys.all })) {
    recently.set(stampOf(query.queryKey), at);
  }
  void queryClient.invalidateQueries({ queryKey: tasksKeys.all });
}

/** Тесты; сессия — через `registerSessionReset` ниже. */
export function resetRecentInvalidations(): void {
  recently.clear();
  moveSettledAt = 0;
}

// Единая точка сброса сессии (выход, мёртвая сессия, чужой refresh): метка
// «перезапрошено своей мутацией» предыдущего пользователя иначе погасила бы
// первый раунд эха следующего.
registerSessionReset(resetRecentInvalidations);
