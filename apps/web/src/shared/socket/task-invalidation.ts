import type { QueryClient } from '@tanstack/react-query';
import { TASK_EVENTS, type Paginated, type TaskListItem } from '@nodus/contracts';

import { projectsKeys } from '../api/projects-list.js';
import { lettersKeys } from '../api/letters-keys.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { isMyOverdueKanbanKey } from '../api/task-invalidate.js';
import { userRelationsKeys } from '../api/user-relations.js';
import { chatKeys } from '../chat/chat-keys.js';
import { isProjectConversationsKey } from '../chat/conversation-rows.js';
import { stageIdOfColumnKey } from '../lib/board/kanban-column-key.js';
import type { KeyBatcher } from './invalidation-batcher.js';
import type { EchoAwareBatcher } from './echo-batcher.js';

/** Задача могла ВПЕРВЫЕ появиться на доске в колонке, которую событие не
 *  называет: точечно не вычислить — доски перезапрашиваются целиком (редкие
 *  события: новая задача, смена ответственного, новый участник). */
const NEW_ON_BOARD_EVENTS = new Set<string>([
  TASK_EVENTS.CREATED,
  TASK_EVENTS.ASSIGNED,
  TASK_EVENTS.PARTICIPANTS_CHANGED,
  TASK_EVENTS.HOLDERS_CHANGED,
  TASK_EVENTS.TYPE_CHANGED,
]);

/** События, меняющие раскладку по колонкам, «Мои действия» или «просрочено» —
 *  счётчики шапок, каталоги стадий и бейдж «Задачи» в рейке (#438). */
const COUNT_EVENTS = new Set<string>([
  ...NEW_ON_BOARD_EVENTS,
  TASK_EVENTS.DELETED,
  TASK_EVENTS.STAGE_CHANGED,
  TASK_EVENTS.STATUS_CHANGED,
  TASK_EVENTS.ACTION_PRESSED,
  TASK_EVENTS.COMPLETED,
  TASK_EVENTS.OVERDUE,
  TASK_EVENTS.PRESS_REQUESTED,
  TASK_EVENTS.PRESS_SUBMITTED,
  TASK_EVENTS.PRESS_RETURNED,
  TASK_EVENTS.PRESS_BLOCKED,
]);

/** События, меняющие агрегаты узлов дерева проекта (#467): счётчики и
 *  прогресс, часы, крайние сроки — дерево перезапрашивается (агрегаты
 *  считаются на чтение, клиент их не патчит). */
const STRUCTURE_EVENTS = new Set<string>([
  TASK_EVENTS.CREATED,
  TASK_EVENTS.UPDATED,
  TASK_EVENTS.STAGE_CHANGED,
  TASK_EVENTS.STATUS_CHANGED,
  TASK_EVENTS.TYPE_CHANGED,
  TASK_EVENTS.COMPLETED,
  TASK_EVENTS.DELETED,
  TASK_EVENTS.TIME_LOGGED,
  TASK_EVENTS.TIME_UPDATED,
  TASK_EVENTS.TIMER_STOPPED,
]);

/** События задачи, меняющие блок «Поручения» открытой карточки письма (#463):
 *  из события не видно, из какого письма создана задача, — перечитываются все
 *  открытые блоки разом (активных запросов мало — дёшево). */
const LETTER_ASSIGNMENT_EVENTS = new Set<string>([
  TASK_EVENTS.CREATED,
  TASK_EVENTS.UPDATED,
  TASK_EVENTS.STAGE_CHANGED,
  TASK_EVENTS.ASSIGNED,
  TASK_EVENTS.PARTICIPANTS_CHANGED,
  TASK_EVENTS.TIME_LOGGED,
  TASK_EVENTS.TIME_UPDATED,
  TASK_EVENTS.DELETED,
]);

const stringsOf = (...values: unknown[]): string[] =>
  values.filter((v): v is string => typeof v === 'string');

/** Поля `task.updated`, заведомо не влияющие на агрегаты узлов структуры
 *  (счётчики, прогресс, часы, крайние сроки считаются из задач). */
const HARMLESS_FOR_STRUCTURE = new Set(['title', 'description', 'priority', 'stageOrder']);

/** Личные события таймера, не меняющие кнопки действий и общую историю задачи. */
const PERSONAL_TIMER_EVENTS = new Set<string>([
  TASK_EVENTS.TIMER_STARTED,
  TASK_EVENTS.TIMER_PAUSED,
  TASK_EVENTS.TIMER_RESUMED,
]);

interface ColumnInCache {
  key: readonly unknown[];
  stageId: string;
  page: Paginated<TaskListItem> | undefined;
}

/** Колонки досок в кэше, сгруппированные по доске (ключ доски = ключ колонки
 *  без хвоста `'column', stageId`). */
function boardsInCache(queryClient: QueryClient): Map<string, ColumnInCache[]> {
  const boards = new Map<string, ColumnInCache[]>();
  for (const query of queryClient.getQueryCache().findAll({ queryKey: tasksKeys.kanbanAll() })) {
    const stageId = stageIdOfColumnKey(query.queryKey);
    if (!stageId) continue;
    const board = JSON.stringify(query.queryKey.slice(0, -2));
    const columns = boards.get(board) ?? [];
    columns.push({
      key: query.queryKey,
      stageId,
      page: query.state.data as Paginated<TaskListItem> | undefined,
    });
    boards.set(board, columns);
  }
  return boards;
}

/**
 * Колонки досок под событие задачи (#322), по каждой доске отдельно: та, где
 * карточка лежит (по кэшу первых страниц), и те, куда она пришла
 * (`toStageId`/`fromStageId` глобальной оси, `stageId` личной). Не нашлась
 * в первых страницах доски — она может быть только в догруженной странице
 * колонки с продолжением (`nextCursor`): перезапрашиваются такие колонки
 * (догрузка колонки в кэш не попадает — живёт в борде). Колонка — отдельный
 * запрос (`kanbanColumnKey`): событие у открытой доски — 1–2 запроса.
 */
function pushKanbanKeys(
  batcher: KeyBatcher,
  queryClient: QueryClient,
  type: string,
  taskId: string | null,
  payload: Record<string, unknown>,
): void {
  if (NEW_ON_BOARD_EVENTS.has(type)) {
    batcher.push(tasksKeys.kanbanAll(), 'list');
    return;
  }
  const targets = new Set(stringsOf(payload.fromStageId, payload.toStageId, payload.stageId));
  // Системные (`system:<state>`) и объединённые (`<state>::<name>`) колонки
  // режима «Все типы» (#1441): иначе целевая колонка (например «На утверждении»)
  // не матчится по UUID `toStageId` и карточка пропадает с доски до F5.
  const states = new Set(stringsOf(payload.fromState, payload.toState));
  for (const state of states) targets.add(`system:${state}`);
  const matchesColumn = (stageId: string) => {
    if (targets.has(stageId)) return true;
    const sep = stageId.indexOf('::');
    return sep > 0 && states.has(stageId.slice(0, sep));
  };
  const trackedIds = new Set(stringsOf(taskId, payload.parentId, payload.previousParentId));
  // Серверная доска `board:my_overdue` (#1511) не содержит непросроченных карточек
  // в кэше колонок: при просрочке или смене срока перечитываем все её колонки.
  const fields = Array.isArray(payload.fields) ? payload.fields : [];
  const affectsMyOverdue =
    type === TASK_EVENTS.OVERDUE || (type === TASK_EVENTS.UPDATED && fields.includes('deadline'));
  for (const columns of boardsInCache(queryClient).values()) {
    const holds = (c: ColumnInCache) =>
      trackedIds.size > 0 && (c.page?.items.some((t) => trackedIds.has(t.id)) ?? false);
    const onBoard = columns.some(holds);
    for (const column of columns) {
      const mayHide = !onBoard && taskId !== null && Boolean(column.page?.nextCursor);
      const overdueRefresh = affectsMyOverdue && isMyOverdueKanbanKey(column.key);
      if (holds(column) || matchesColumn(column.stageId) || mayHide || overdueRefresh) {
        batcher.push(column.key, 'list');
      }
    }
  }
}

/** Находит `conversationId` чата задачи в кэше TanStack Query без сетевых запросов (#495). */
function findTaskConversationId(queryClient: QueryClient, taskId: string): string | null {
  const direct = queryClient.getQueryData<{ id?: string }>(chatKeys.byTask(taskId));
  if (typeof direct?.id === 'string' && direct.id.length > 0) return direct.id;
  const queries = [
    ...queryClient.getQueriesData<unknown>({ queryKey: chatKeys.conversations() }),
    ...queryClient.getQueriesData<unknown>({
      predicate: (query) => isProjectConversationsKey(query.queryKey),
    }),
  ];
  for (const [, data] of queries) {
    if (!data || typeof data !== 'object') continue;
    const obj = data as {
      id?: unknown;
      type?: unknown;
      taskId?: unknown;
      task?: { id?: unknown };
      items?: unknown[];
      pages?: { items?: unknown[] }[];
    };
    if (
      obj.type === 'task' &&
      (obj.taskId === taskId || obj.task?.id === taskId) &&
      typeof obj.id === 'string'
    ) {
      return obj.id;
    }
    const lists = Array.isArray(obj.pages)
      ? obj.pages.flatMap((p) => (Array.isArray(p?.items) ? p.items : []))
      : Array.isArray(obj.items)
        ? obj.items
        : [];
    for (const raw of lists) {
      if (!raw || typeof raw !== 'object') continue;
      const row = raw as {
        id?: unknown;
        type?: unknown;
        taskId?: unknown;
        task?: { id?: unknown };
      };
      if (
        row.type === 'task' &&
        (row.taskId === taskId || row.task?.id === taskId) &&
        typeof row.id === 'string'
      ) {
        return row.id;
      }
    }
  }
  return null;
}

/** Ключи кэша задач по событию `task.*` (#311). Сервер шлёт событие
 *  аудитории задачи (user-комнаты, gateway fanout #37) — включая актёра:
 *  эхо собственной мутации батчер гасит по автору события и метке недавней
 *  инвалидации (`echo-batcher.ts`), правка коллеги проходит. Личные стадии
 *  «Моего плана» — только доска и каталог. */
export function pushTaskKeys(
  batcher: EchoAwareBatcher,
  queryClient: QueryClient,
  type: string,
  payload: Record<string, unknown>,
): void {
  // Напоминание «скоро срок» (#1676) не меняет ни поля задачи, ни счётчики:
  // уведомление и системная строка приходят своими событиями — без WS-шторма рефетчей.
  if (type === TASK_EVENTS.DEADLINE_SOON) return;
  const taskId = typeof payload.taskId === 'string' ? payload.taskId : null;
  // Вложения карточки задачи (#495): обновляем только карточку и историю (не дёргаем доску/список).
  // При удалении/корзине также перегидрируем ленту чата задачи, чтобы системная строка
  // «Прикрепил файл» без F5 перешла в зачёркнутую заглушку.
  if (type === TASK_EVENTS.ATTACHMENT_ADDED || type === TASK_EVENTS.ATTACHMENT_REMOVED) {
    if (taskId) {
      batcher.push(tasksKeys.detail(taskId), 'feed');
      batcher.push(tasksKeys.history(taskId), 'feed');
      if (type === TASK_EVENTS.ATTACHMENT_REMOVED) {
        const conversationId = findTaskConversationId(queryClient, taskId);
        if (conversationId) {
          batcher.push(chatKeys.messages(conversationId), 'feed', { force: true });
        }
      }
    }
    return;
  }
  // Новая версия ONLYOFFICE или восстановление файла из корзины (#495):
  // обновляем деталь задачи, кэш файла (через батчер с джиттером, без WS-шторма)
  // и ленту чата задачи для перегидрации системной строки без F5.
  if (type === TASK_EVENTS.ATTACHMENT_UPDATED) {
    if (taskId) {
      batcher.push(tasksKeys.detail(taskId), 'feed');
      const conversationId = findTaskConversationId(queryClient, taskId);
      if (conversationId) {
        batcher.push(chatKeys.messages(conversationId), 'feed', { force: true });
      }
    }
    if (typeof payload.fileId === 'string') {
      batcher.push(['files', payload.fileId], 'feed', { force: true });
    }
    return;
  }
  // Изменение набора держателей «Моих действий» (#438): обновляем бейдж рейки,
  // счётчики колонок, доску и список — без лишнего перечитывания деталей.
  if (type === TASK_EVENTS.HOLDERS_CHANGED) {
    batcher.push(tasksKeys.counters(), 'list', { force: true });
    batcher.push(tasksKeys.stages(), 'list');
    batcher.push(tasksKeys.kanbanAll(), 'list');
    batcher.push(tasksKeys.listPages(), 'list');
    return;
  }
  // Формульная запись и асинхронные правила автоматизации (#632, #1452):
  // изменения на сервере происходят ПОСЛЕ ответа мутации инициатора —
  // отменяем возможный in-flight refetch и перечитываем деталь и кнопки заново.
  const formulaWrite = payload.formulaWrite === true;
  const fromAutomation =
    payload.automation === true ||
    (payload.via !== undefined && payload.via !== null && typeof payload.via === 'object');
  if (taskId && (formulaWrite || fromAutomation)) {
    void queryClient
      .cancelQueries?.({ queryKey: tasksKeys.detail(taskId) })
      ?.then(() => queryClient.invalidateQueries({ queryKey: tasksKeys.detail(taskId) }));
    batcher.push(tasksKeys.transitions(taskId), 'feed', { force: true });
    batcher.push(tasksKeys.actions(taskId), 'feed', { force: true });
  } else if (taskId) {
    batcher.push(tasksKeys.detail(taskId), 'feed');
    batcher.push(tasksKeys.transitions(taskId), 'feed');
  }
  // Сброс/обновление активного таймера в шапке должно срабатывать и без `taskId`
  // (при `hidden: true` gateway вырезает `taskId` и `actorId`, не раскрывая скрытую задачу).
  if (type.startsWith('task.time') || type.startsWith('task.timer')) {
    if (payload.hidden === true) {
      batcher.push(tasksKeys.timer(), 'feed', { force: true });
    } else {
      batcher.push(tasksKeys.timer(), 'feed');
    }
  }
  if (taskId) {
    queryClient.removeQueries?.({ queryKey: ['tasks', 'card-more-actions', taskId] });
    if (type.startsWith('task.time') || type.startsWith('task.timer')) {
      batcher.push(tasksKeys.timeEntries(taskId), 'feed');
      batcher.push(tasksKeys.timeHistory(taskId), 'feed');
    }
    // Действия и вкладка «История» зависят от всех доменных изменений задачи (#1452).
    if (!PERSONAL_TIMER_EVENTS.has(type)) {
      batcher.push(tasksKeys.actions(taskId), 'feed');
      batcher.push(tasksKeys.history(taskId), 'feed');
    }
    // Связь меняет обе карточки: сервер шлёт relation_changed по каждой
    // стороне со своей аудиторией (#317) — список связей живёт отдельным ключом.
    if (type === TASK_EVENTS.RELATION_CHANGED) {
      batcher.push(tasksKeys.relations(taskId), 'feed');
    }
  }
  // Изменение подзадачи (стадия, создание, удаление, перепривязка) меняет
  // гейт `no_open_subtasks` у родителя — обновляем карточку и кнопки родителя (#1441).
  for (const parentId of stringsOf(payload.parentId, payload.previousParentId)) {
    queryClient.removeQueries?.({ queryKey: ['tasks', 'card-more-actions', parentId] });
    batcher.push(tasksKeys.detail(parentId), 'feed');
    batcher.push(tasksKeys.transitions(parentId), 'feed');
    batcher.push(tasksKeys.actions(parentId), 'feed');
  }
  pushKanbanKeys(batcher, queryClient, type, taskId, payload);
  const fields = Array.isArray(payload.fields) ? payload.fields : [];
  // Правка имени, описания или приоритета агрегаты узлов не меняет (#1051):
  // прежде любое `task.updated` перезапрашивало дерево структуры целиком.
  const touchesStructure =
    type !== TASK_EVENTS.UPDATED ||
    fields.length === 0 ||
    fields.some((f) => !HARMLESS_FOR_STRUCTURE.has(f));
  if (STRUCTURE_EVENTS.has(type) && touchesStructure)
    batcher.push(projectsKeys.structures(), 'list');
  // Секция «Только в задачах» открытой вкладки «Участники» закрытого проекта (#1794)
  // обновляется без F5 при изменении состава, проекта или завершении задачи.
  if (
    NEW_ON_BOARD_EVENTS.has(type) ||
    type === TASK_EVENTS.STAGE_CHANGED ||
    type === TASK_EVENTS.STATUS_CHANGED ||
    type === TASK_EVENTS.COMPLETED ||
    type === TASK_EVENTS.DELETED ||
    (type === TASK_EVENTS.UPDATED && fields.includes('projectId'))
  ) {
    batcher.push(projectsKeys.externalTaskMembersAll(), 'list');
    batcher.push(projectsKeys.membersAll(), 'list');
  }
  if (COUNT_EVENTS.has(type) || (type === TASK_EVENTS.UPDATED && fields.includes('deadline'))) {
    batcher.push(tasksKeys.counters(), 'list');
    batcher.push(tasksKeys.stages(), 'list');
  }
  // Журнал и навигатор веток рефечатся, только если смонтированы (active).
  batcher.push(tasksKeys.listPages(), 'list');
  // Вкладка «Задачи» открытой карточки сотрудника (#1036) — тот же журнал
  // «от человека»: переназначение/удаление/переход задачи с другого клиента
  // обновляют её строки и счётчик тем же событием, без перезахода.
  batcher.push(userRelationsKeys.tasksAll(), 'list');
  batcher.push(tasksKeys.branchAll(), 'list');
  // Блок «Поручения» открытых карточек писем (#463): задача — это поручение,
  // созданное из письма; письмо-источник событие не называет.
  if (LETTER_ASSIGNMENT_EVENTS.has(type)) batcher.push(lettersKeys.assignmentsAll(), 'feed');
}
