import { DIRECTORY_BROADCAST_EVENTS, DIRECTORY_EVENTS } from '@nodus/contracts';

import { absencesKeys } from '../absences/absences-keys.js';
import { calendarKeys } from '../calendar/calendar-keys.js';
import { chatKeys } from '../chat/chat-keys.js';
import { positionsKeys } from '../api/positions.js';
import { rolesKeys } from '../api/roles.js';
import { usersListKey } from '../api/users-list.js';
import { workflowKeys } from '../workflow/workflow-api.js';
import type { KeyBatcher } from './invalidation-batcher.js';

/** Множество широковещательных событий справочника людей, оргструктуры и ролей. */
const DIRECTORY_BROADCAST_SET = new Set<string>(DIRECTORY_BROADCAST_EVENTS);

/** Общий префикс кэшей управленческого и функционального дерева подразделений. */
const DEPARTMENTS_PREFIX = ['directory', 'departments'] as const;

/** Общий префикс открытых карточек сотрудников (`directoryKeys.userCards()`). */
const USER_CARDS_PREFIX = ['directory', 'user'] as const;

/** События смены состава/жизненного цикла пользователя, требующие обновления чатов (#1686). */
const USER_LIFECYCLE_EVENTS = new Set<string>([
  DIRECTORY_EVENTS.USER_CREATED,
  DIRECTORY_EVENTS.USER_ACTIVATED,
  DIRECTORY_EVENTS.USER_DEACTIVATED,
  DIRECTORY_EVENTS.USER_DELETED,
]);

/** Одиночные ключи бесед, обновляемые без запуска find-or-create на task/letter/project* (#1686). */
const DIRECT_CONVERSATIONS_PREFIX = ['chat', 'conversations', 'direct'] as const;
const ITEM_CONVERSATIONS_PREFIX = ['chat', 'conversations', 'item'] as const;
const LOOKUP_CONVERSATIONS_PREFIX = ['chat', 'conversations', 'lookup'] as const;
const CHAT_MEMBERS_PREFIX = ['chat', 'members'] as const;
/** События людей и подразделений, влияющие на эффективный состав и счётчики ролей (W9-14). */
const ROLE_AFFECTING_EVENTS = new Set<string>([
  DIRECTORY_EVENTS.USER_UPDATED,
  DIRECTORY_EVENTS.USER_DEACTIVATED,
  DIRECTORY_EVENTS.USER_ACTIVATED,
  DIRECTORY_EVENTS.DEPARTMENT_DELETED,
]);

/**
 * Инвалидация кэша сотрудников, карточек, подразделений, должностей, ролей и области
 * отсутствий по WS-событиям каталога (#1589, W9-14, W9-21).
 * Используется ярус `'list'` (600 мс + джиттер 0..800 мс), чтобы широковещательная рассылка
 * в `PRESENCE_ROOM` не вызывала одновременный шторм запросов.
 */
export function pushDirectoryKeys(batcher: KeyBatcher, type: string): boolean {
  if (!DIRECTORY_BROADCAST_SET.has(type)) return false;
  if (type.startsWith('directory.role.')) {
    batcher.push(rolesKeys.all, 'list');
    batcher.push(USER_CARDS_PREFIX, 'list');
    // Смена ролей может поменять срабатывающую ветку старта и её форму создания (#1808 Р9).
    batcher.push(workflowKeys.resolveCreationAll(), 'list');
    return true;
  }

  batcher.push(usersListKey, 'list');
  batcher.push(USER_CARDS_PREFIX, 'list');

  const isDepartmentEvent = type.startsWith('directory.department.');
  const isUserEvent = type.startsWith('directory.user.');

  if (isDepartmentEvent || isUserEvent || type === DIRECTORY_EVENTS.INVITATION_CREATED) {
    batcher.push(DEPARTMENTS_PREFIX, 'list');
  }
  if (isDepartmentEvent || isUserEvent) {
    // Изменение оргструктуры или статуса сотрудника меняет область ведения,
    // текущие значки отсутствий (W9-21) и условия веток старта маршрута (#1808 Р9).
    batcher.push(absencesKeys.scope(), 'list');
    batcher.push(absencesKeys.current(), 'list');
    if (type === DIRECTORY_EVENTS.USER_ACTIVATED || type === DIRECTORY_EVENTS.USER_DEACTIVATED) {
      // Увольнение/восстановление меняет состав записей графика отсутствий без F5 (#1873).
      batcher.push(absencesKeys.windows(), 'list');
    }
    batcher.push(workflowKeys.resolveCreationAll(), 'list');
  }
  if (isUserEvent) {
    // Правка профиля/статуса/даты рождения сотрудника обновляет слой «Дни рождения» календаря.
    batcher.push(calendarKeys.birthdaysRoot(), 'list');
  }
  if (USER_LIFECYCLE_EVENTS.has(type)) {
    // При найме/увольнении/восстановлении обновляем списки, участников и открытые
    // одиночные чаты (direct / item / lookup), не задевая find-or-create задач/писем/проектов (#1686).
    batcher.push(chatKeys.conversations(), 'list');
    batcher.push(CHAT_MEMBERS_PREFIX, 'list');
    batcher.push(DIRECT_CONVERSATIONS_PREFIX, 'list');
    batcher.push(ITEM_CONVERSATIONS_PREFIX, 'list');
    batcher.push(LOOKUP_CONVERSATIONS_PREFIX, 'list');
  } else if (type === DIRECTORY_EVENTS.USER_UPDATED) {
    // На правку профиля обновляем только участников и уже открытые прямые диалоги, без сброса unreadSummary.
    batcher.push(CHAT_MEMBERS_PREFIX, 'list');
    batcher.push(DIRECT_CONVERSATIONS_PREFIX, 'list');
  }
  if (type.startsWith('directory.position.')) {
    batcher.push(positionsKeys.all, 'list');
    // Переименование должности может влиять на условия веток старта по `employee.position` (#1808).
    batcher.push(workflowKeys.resolveCreationAll(), 'list');
  }
  if (ROLE_AFFECTING_EVENTS.has(type)) {
    batcher.push(rolesKeys.all, 'list');
  }
  return true;
}
