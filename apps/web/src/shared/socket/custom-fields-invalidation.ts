import type { QueryClient } from '@tanstack/react-query';
import type { Paginated, TaskListItem } from '@nodus/contracts';
import {
  CUSTOM_FIELD_CATALOG_EVENTS,
  CUSTOM_FIELD_EVENTS,
  DICTIONARY_CATALOG_EVENTS,
} from '@nodus/contracts';

import { lettersKeys } from '../api/letters-keys.js';
import { calendarKeys } from '../calendar/calendar-keys.js';
import { customFieldsKeys } from '../custom-fields/queries.js';
import { dictionariesKeys } from '../dictionaries/keys.js';
import { nodeKindsKeys } from '../api/node-kinds.js';
import { projectsKeys } from '../api/projects-list.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { registryKeys } from '../registries/api/registries-api.js';
import { workflowKeys } from '../workflow/workflow-api.js';
import { stageIdOfColumnKey } from '../lib/board/kanban-column-key.js';
import type { EchoAwareBatcher } from './echo-batcher.js';

/** Каталожные события «Полей» и справочников (#431, ADR-0029): рассылаются
 *  всем — инвалидируются определения полей, справочники и блок «Атрибуты»
 *  карточек (детали задач и строки списков несут значения). */
const CATALOG_EVENTS = new Set<string>([
  ...CUSTOM_FIELD_CATALOG_EVENTS,
  ...DICTIONARY_CATALOG_EVENTS,
]);

/**
 * Ключи кэша по событию `custom_field.*` / `dictionary.*`. true — событие
 * обработано здесь, false — не наше (роутер пробует дальше).
 *
 * `custom_field.formula_changed` (#632, O4) — АДРЕСНОЕ событие с аудиторией
 * хоста (приходит только тем, кто запись видит): перечитываем деталь и списки
 * хоста, чтобы значок fx и бейдж ошибки приехали с DTO. Значений в payload
 * нет — только `hostKind`/`hostId`/`fieldId`/`hasError`.
 */
export function pushCustomFieldKeys(
  batcher: EchoAwareBatcher,
  queryClient: QueryClient,
  type: string,
  payload: Record<string, unknown> = {},
): boolean {
  if (type === CUSTOM_FIELD_EVENTS.FORMULA_CHANGED) {
    pushFormulaChangedKeys(batcher, queryClient, payload);
    return true;
  }
  if (!CATALOG_EVENTS.has(type)) return false;
  batcher.push(customFieldsKeys.all, 'list');
  batcher.push(dictionariesKeys.all, 'list');
  // Обновление определения/завершение фоновой выдачи номеров обновляет счета счётчиков.
  batcher.push(['numbering'], 'list');
  // Удаление атрибута чистит слоты форм типов проектов, видов папок и типов ресурсов
  // (#646, #470): каталоги и открытые карточки броней перечитываются.
  batcher.push(projectsKeys.typesAll(), 'list');
  batcher.push(nodeKindsKeys.all, 'list');
  batcher.push(calendarKeys.typesRoot(), 'list');
  batcher.push(calendarKeys.bookingDetailRoot(), 'list');
  // Новое поле/вариант меняет карточку и строки списков (значения и подписи),
  // а правка глобальной переменной или атрибута карточки сотрудника — подбор веток старта (#1808).
  batcher.push(registryKeys.all, 'list');
  batcher.push(lettersKeys.detailsAll(), 'list');
  batcher.push(lettersKeys.lists(), 'list');
  batcher.push(projectsKeys.detailsAll(), 'list');
  batcher.push(projectsKeys.journals(), 'list');
  batcher.push(projectsKeys.structures(), 'list');
  batcher.push(tasksKeys.detailsAll(), 'list');
  batcher.push(tasksKeys.listPages(), 'list');
  batcher.push(tasksKeys.kanbanAll(), 'list');
  batcher.push(workflowKeys.resolveCreationAll(), 'list');
  return true;
}

/**
 * Колонки досок, в кэше которых лежит карточка задачи. Бейдж ошибки формулы
 * живёт в `TaskListItem.customFieldFormulas`, а событие адресное и стадии не
 * меняет — перезапрашиваются только колонки с этой карточкой (таргетинг тот
 * же, что у `pushKanbanKeys` в task-invalidation; продублирован осознанно:
 * каталог событий задачи его не знает, а правится он другим пакетом — A6-2).
 * Не нашлась в первых страницах — карточка может быть в догруженной странице
 * колонки с продолжением: такие колонки тоже перезапрашиваются.
 */
function pushKanbanColumnsOf(
  batcher: EchoAwareBatcher,
  queryClient: QueryClient,
  taskId: string,
): void {
  const columns = queryClient
    .getQueryCache()
    .findAll({ queryKey: tasksKeys.kanbanAll() })
    .filter((query) => stageIdOfColumnKey(query.queryKey) !== null);
  const pageOf = (query: (typeof columns)[number]) =>
    query.state.data as Paginated<TaskListItem> | undefined;
  const holds = (query: (typeof columns)[number]) =>
    pageOf(query)?.items.some((task) => task.id === taskId) ?? false;
  const onBoard = columns.some(holds);
  for (const query of columns) {
    const mayHide = !onBoard && Boolean(pageOf(query)?.nextCursor);
    if (holds(query) || mayHide) batcher.push(query.queryKey, 'list');
  }
}

/**
 * Инвалидации по `custom_field.formula_changed` (#632): формула ячейки
 * поставлена/снята или сменилось её состояние ошибки — значения не меняются,
 * но DTO несёт `customFieldFormulas` (fx/«!»), поэтому деталь хоста и списки,
 * где он виден, перечитываются.
 *
 * Папка живёт в дереве проекта, а `projectId` в событии нет (payload без
 * значений и адресов чужих записей) — перечитываем деревья префиксом.
 *
 * Всё — с пометкой `force`: событие приходит ПОСЛЕ ответа мутации, и его не
 * должно гасить правило «одной правки — один раунд» для собственного эха
 * (#1051).
 */
function pushFormulaChangedKeys(
  batcher: EchoAwareBatcher,
  queryClient: QueryClient,
  payload: Record<string, unknown>,
): void {
  const hostId = typeof payload.hostId === 'string' ? payload.hostId : null;
  if (!hostId) return;
  const forced: EchoAwareBatcher = {
    ...batcher,
    push: (key, tier) => batcher.push(key, tier, { force: true }),
  };
  switch (payload.hostKind) {
    case 'task':
      // Деталь перечитываем ВСЕГДА, включая автора правки: пересчёт
      // зависимых формул идёт обработчиком события уже ПОСЛЕ ответа PATCH,
      // поэтому ответ мутации содержит старые значения. Гейт «свежая
      // мутация» здесь давал регрессию «формула обновляется только после
      // перезагрузки страницы» — лишний GET дешевле сломанного UX.
      forced.push(tasksKeys.detail(hostId), 'list');
      forced.push(tasksKeys.listPages(), 'list');
      pushKanbanColumnsOf(forced, queryClient, hostId);
      return;
    case 'letter':
      forced.push(lettersKeys.detail(hostId), 'list');
      forced.push(lettersKeys.lists(), 'list');
      return;
    case 'project':
      forced.push(projectsKeys.detail(hostId), 'list');
      forced.push(projectsKeys.journals(), 'list');
      return;
    case 'node':
      forced.push(projectsKeys.structures(), 'list');
      return;
    case 'registry_row':
      forced.push(registryKeys.all, 'list');
      return;
    default:
      // Неизвестный вид хоста — событие наше, но перечитывать нечего.
      return;
  }
}
