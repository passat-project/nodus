import { PROJECT_AUDIENCE_EVENTS, PROJECT_EVENTS as PROJECT_EVENT_NAMES } from '@nodus/contracts';

import { counterpartyRelationsKeys } from '../api/counterparty-relations.js';
import { lettersKeys } from '../api/letters-keys.js';
import { projectsKeys } from '../api/projects-list.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { counterpartiesKeys } from '../counterparties/keys.js';
import type { KeyBatcher } from './invalidation-batcher.js';

/** Адресные события проекта (#646): gateway доставляет их только участникам
 *  (payload.audience), клиент перечитывает журналы, карточку, состав,
 *  историю и дерево. Имя/шифр секретного проекта в общий presence не уходит.
 *  `node_updated` (#632): правка атрибутов папки меняет значения формул
 *  наследников — без перечитывания списков они живут до F5. */
const PROJECT_EVENTS = new Set<string>(PROJECT_AUDIENCE_EVENTS);

/** Ключи кэша по `project.created/updated/participants_changed`. true —
 *  событие обработано здесь, false — не наше (роутер пробует дальше). */
export function pushProjectKeys(
  batcher: KeyBatcher,
  type: string,
  payload: Record<string, unknown>,
): boolean {
  if (!PROJECT_EVENTS.has(type)) return false;
  // Счётчики раздела «Проекты» (#1416) и списки обновляются при любом событии проекта.
  batcher.push(projectsKeys.counters(), 'list');
  // Журнал, портфели и пикеры — префиксами: параметры фильтра у каждого клиента свои.
  batcher.push(projectsKeys.journals(), 'list');
  batcher.push(projectsKeys.groupsPrefix(), 'list');
  batcher.push(projectsKeys.options(), 'list');
  // Кросс-инвалидация проектов заказчика и счётчиков контрагентов (W14-15).
  batcher.push(counterpartyRelationsKeys.projectsByClientAll(), 'list');
  batcher.push(counterpartiesKeys.all, 'list');
  // Счётчик видимых проектов типа (`projectsCount` в «Процессах», #1616) обновляется без F5
  // при создании, смене архива/статуса/типа/видимости и изменении состава секретного проекта.
  if (
    type === PROJECT_EVENT_NAMES.CREATED ||
    type === PROJECT_EVENT_NAMES.PARTICIPANTS_CHANGED ||
    type === PROJECT_EVENT_NAMES.ROSTER_SYNCED ||
    (type === PROJECT_EVENT_NAMES.UPDATED &&
      Array.isArray(payload.fields) &&
      payload.fields.some(
        (f) => f === 'archivedAt' || f === 'status' || f === 'typeId' || f === 'visibility',
      ))
  ) {
    batcher.push(projectsKeys.typesAll(), 'list');
  }
  const projectId = typeof payload.projectId === 'string' ? payload.projectId : null;
  if (projectId) {
    batcher.push(projectsKeys.detail(projectId), 'list');
    batcher.push(projectsKeys.transitions(projectId), 'list');
    batcher.push(projectsKeys.actions(projectId), 'list');
    batcher.push(projectsKeys.members(projectId), 'list');
    batcher.push(projectsKeys.memberIds(projectId), 'list');
    batcher.push(projectsKeys.externalTaskMembers(projectId), 'list');
    batcher.push(projectsKeys.history(projectId), 'list');
    batcher.push(projectsKeys.structure(projectId), 'list');
    batcher.push(projectsKeys.folders(projectId), 'list');
    batcher.push(projectsKeys.nodeActionsAll(projectId), 'list');
  }
  // Правка атрибутов проекта/папки меняет формульные значения записей-
  // наследников (шифры читают атрибуты папки/проекта): списки задач и канбан
  // перечитываются — свежесть без F5 (#632). Смена видимости или состава
  // закрытого проекта меняет `project.visibility`/`accessible`/`externalParticipantIds`,
  // доступ к задачам (#1794) и активность запущенного таймера (#1910) —
  // обновляем открытые карточки, списки, доски и плашку таймера без F5.
  const fields = Array.isArray(payload.fields) ? payload.fields : [];
  const affectsTaskVisibility =
    type === PROJECT_EVENT_NAMES.PARTICIPANTS_CHANGED ||
    type === PROJECT_EVENT_NAMES.ROSTER_SYNCED ||
    fields.includes('visibility');
  if (affectsTaskVisibility) {
    batcher.push(tasksKeys.detailsAll(), 'list');
    batcher.push(tasksKeys.branchAll(), 'list');
    batcher.push(tasksKeys.relationsAll(), 'list');
    batcher.push(tasksKeys.listPages(), 'list');
    batcher.push(tasksKeys.kanbanAll(), 'list');
    batcher.push(tasksKeys.timer(), 'list');
    // Смена видимости или состава закрытого проекта влияет на доступность писем и блокировку
    // тумблера «Конфиденциально» в открытой карточке письма — обновляем без F5 (#2038).
    batcher.push(lettersKeys.detailsAll(), 'list');
    batcher.push(lettersKeys.lists(), 'list');
    batcher.push(lettersKeys.counters(), 'list');
  } else {
    if (fields.some((field) => typeof field === 'string' && field.startsWith('cf.'))) {
      batcher.push(tasksKeys.listPages(), 'list');
      batcher.push(tasksKeys.kanbanAll(), 'list');
    }
    // Переименование проекта/папки, смена вида (иконки) или перенос папки меняют
    // хлебные крошки пути `nodePath`/`nodeRef` в открытых карточках задач без F5 (#2068).
    const affectsTaskBreadcrumbs =
      type === PROJECT_EVENT_NAMES.NODE_MOVED ||
      (type === PROJECT_EVENT_NAMES.NODE_UPDATED &&
        (fields.length === 0 || fields.includes('name') || fields.includes('kindId'))) ||
      (type === PROJECT_EVENT_NAMES.UPDATED && (fields.length === 0 || fields.includes('name')));
    if (affectsTaskBreadcrumbs) {
      batcher.push(tasksKeys.detailsAll(), 'list');
    }
  }
  return true;
}
