import { Permission, type ConversationListItem, type UserRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { plural, withoutPatronymic } from '../lib/format.js';

/**
 * Заголовки/сортировка бесед — shared-слой (#87: диалог пересылки в
 * shared/chat нуждается в тех же хелперах; features/chat/lib/conversations.ts
 * реэкспортирует отсюда, потребители не меняются).
 */

/**
 * Проверяет, выключены ли сейчас уведомления беседы с учётом срока `mutedUntil` (#2021):
 * если задан `mutedUntil`, тишина активна ровно пока метка в будущем (без ожидания рефетча/F5);
 * если `mutedUntil` нет — опираемся на постоянный флаг `muted`.
 */
export function isConversationEffectivelyMuted(
  conversation: { muted?: boolean; mutedUntil?: string | null } | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!conversation) return false;
  if (conversation.mutedUntil != null) {
    const untilMs = Date.parse(conversation.mutedUntil);
    return Number.isFinite(untilMs) && untilMs > now;
  }
  return Boolean(conversation.muted);
}

/**
 * Проверяет, включён ли у беседы режим «Без звука» (попапы и счётчики приходят,
 * но звуковой сигнал подавляется, #2021).
 */
export function isConversationSoundOnly(
  conversation:
    { muted?: boolean; mutedUntil?: string | null; muteMode?: string | null } | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!conversation) return false;
  return (
    !isConversationEffectivelyMuted(conversation, now) && conversation.muteMode === 'sound_only'
  );
}

/** Диалог с самим собой — «Избранное» (модель Битрикс24, вердикт владельца
 *  13.09.2026): единственный участник = текущий пользователь. */
export function isNotesConversation(
  conversation: ConversationListItem,
  meId: string | null | undefined,
): boolean {
  return (
    conversation.type === 'direct' &&
    conversation.membersPreview.length === 1 &&
    conversation.membersPreview[0]?.id === meId
  );
}

/** Собеседник личного чата: сервер кладёт в `membersPreview` всех, КРОМЕ
 *  зрителя (у «Избранного» — сам зритель, поэтому фильтр по `meId`).
 *  У группы/канала/чата задачи собеседника нет — null. */
export function directPeer(
  conversation: ConversationListItem,
  meId?: string | null,
): UserRef | null {
  if (conversation.type !== 'direct') return null;
  return conversation.membersPreview.find((member) => member.id !== meId) ?? null;
}

/** Фото для аватара БЕСЕДЫ (#726): загруженный аватар беседы приоритетен, а у
 *  личного чата (своего аватара у него не бывает) — фото собеседника. Один
 *  источник для списка бесед, экспресс-полосы, бара и панели профиля. */
export function conversationAvatarUrl(
  conversation: ConversationListItem,
  meId?: string | null,
): string | null {
  return conversation.avatarUrl ?? directPeer(conversation, meId)?.avatarUrl ?? null;
}

/** Заголовок беседы: у канала/группы — название, у чата задачи — «№ · тема»,
 *  у чата письма — «рег.№ · тема» (без номера — тема), у личного — имя
 *  собеседника, у диалога с собой — «Избранное». */
export function conversationTitle(
  conversation: ConversationListItem,
  meId?: string | null,
): string {
  if (conversation.type === 'task' && conversation.task) {
    return `№ ${conversation.task.number} · ${conversation.task.title}`;
  }
  if (conversation.type === 'letter' && conversation.letter) {
    const ref = conversation.letter.regNumber;
    // Бумажный скан до регистрации может быть без темы (#55).
    const subject = conversation.letter.subject ?? ui.letters.noSubject;
    return ref ? `${ref} · ${subject}` : subject;
  }
  if (conversation.type === 'project_node' && conversation.node) {
    return conversation.node.code
      ? `${conversation.node.code} · ${conversation.node.name}`
      : conversation.node.name;
  }
  if (conversation.type === 'project_chat' && conversation.project) {
    return conversation.title ?? conversation.project.name;
  }
  if (isNotesConversation(conversation, meId)) return ui.chat.notes;
  return conversation.title ?? withoutPatronymic(conversation.membersPreview[0]?.displayName ?? '');
}

/** Единый список бесед по активности (вердикт владельца 2026-09-10, раунд 2):
 *  БЕЗ секций-заголовков — типы перемешаны, свежие сверху; закреплённые
 *  (ПКМ-меню, реф Битрикс24) — ВСЕГДА сверху, между собой по активности;
 *  беседы без сообщений — в конце (стабильно, в исходном порядке).
 *  Черновики (#91, реф Telegram/Bitrix24): беседа с черновиком поднимается
 *  СРАЗУ за закреплёнными (закреп выше черновика — канон обоих мессенджеров);
 *  hasDraft — клиентские черновики, серверный draft листа догоняет меткой. */
export function sortByActivity(
  conversations: ConversationListItem[],
  hasDraft?: (conversationId: string) => boolean,
): ConversationListItem[] {
  /** Порядок в «Чатах» и `RightRail` (#1510): закреплённые → срочные с молнией (`urgent`) →
   *  черновики → честная хронология (обычная личка не прыгает после прочтения). */
  const rank = (c: ConversationListItem) => {
    if (c.pinned) return 0;
    if (!c.snoozed && (c.unread?.urgent ?? 0) > 0) return 1;
    if (hasDraft?.(c.id) ?? false) return 2;
    return 3;
  };
  // Ключ активности — lastActivityAt (сообщения ИЛИ звезда «Избранного»,
  // #215): сервер считает GREATEST(last_message_at, последняя закладка);
  // превью-поле lastMessage отстаёт (звезда не создаёт сообщение) —
  // фолбэк на него только для старых/нулевых значений.
  const activityAt = (c: ConversationListItem): string | null =>
    c.lastActivityAt ?? c.lastMessage?.createdAt ?? null;
  return [...conversations].sort((a, b) => {
    const tier = rank(a) - rank(b);
    if (tier !== 0) return tier;
    const ta = activityAt(a);
    const tb = activityAt(b);
    if (ta === null && tb === null) return 0;
    if (ta === null) return 1;
    if (tb === null) return -1;
    return tb.localeCompare(ta);
  });
}

/** Подзаголовок активной беседы: тип + участники (русская деловая форма).
 *  Название ПРОЕКТА и номер задачи НЕ повторяем: они уже в заголовке строки
 *  (вердикт владельца 15.09.2026: «дублирование названий проекта в чатах»). */
export function conversationSubtitle(conversation: ConversationListItem): string {
  if (conversation.type === 'project_channel') {
    // Канал без привязки к проекту (новости компании) — просто «Канал».
    return conversation.project ? ui.chat.channelOfProject : ui.chat.channelGeneric;
  }
  if (conversation.type === 'project_chat') {
    return ui.chat.projectSpace.projectChat;
  }
  if (conversation.type === 'project_node') {
    return ui.chat.projectSpace.projectNodeChat;
  }
  if (conversation.type === 'task') {
    return ui.chat.taskChat;
  }
  if (conversation.type === 'letter') {
    return ui.chat.letterChat;
  }
  const members = conversation.membersCount;
  if (conversation.type === 'group') {
    return `${ui.chat.groupChat} · ${members} ${plural(members, [
      ui.chat.membersCountOne,
      ui.chat.membersCountFew,
      ui.chat.membersCountMany,
    ])}`;
  }
  return ui.common.online;
}

/** Иерархия ролей беседы (owner > admin > member). */
const ROLE_RANK: Record<ConversationListItem['myRole'], number> = { member: 0, admin: 1, owner: 2 };

/** Личный чат 1-на-1 с уволенным сотрудником (#1686): история читается, отправка закрыта. */
export function isDeactivatedDirect(
  conversation: ConversationListItem,
  meId: string | undefined,
): boolean {
  if (conversation.type !== 'direct' || isNotesConversation(conversation, meId)) return false;
  return directPeer(conversation, meId)?.status === 'deactivated';
}

/** Опросы создаются в любой беседе, кроме личной переписки 1:1 (#1793). */
export function canCreatePoll(conversation: ConversationListItem): boolean {
  return conversation.type !== 'direct';
}

/** Право публиковать КОРНЕВЫЕ посты в ленту канала/беседы (матрица прав,
 *  #91/#58: ответы в тредах открыты всем участникам независимо от post). */
export function canPostFeed(conversation: ConversationListItem, meId?: string): boolean {
  if (conversation.readOnly) return false;
  if (isDeactivatedDirect(conversation, meId)) return false;
  return ROLE_RANK[conversation.myRole] >= ROLE_RANK[conversation.permissions.post];
}

/** Права матрицы беседы для UI (#186): контролы скрываются/гасятся без права;
 *  API проверяет то же на гвардах (I8) — это производная, не замена. */
export function canChangeInfo(conversation: ConversationListItem): boolean {
  return ROLE_RANK[conversation.myRole] >= ROLE_RANK[conversation.permissions.changeInfo];
}

/** Состав чатов задач и писем ведёт сущность (#252): вручную — никому. */
const ENTITY_MANAGED = new Set(['task', 'letter']);

/** Беседы, управляемые проектом (`project_channel` с проектом, `project_chat`,
 *  `project_node`): состав и название ведёт проект, ручные правки скрыты (#456). */
function isProjectManaged(conversation: ConversationListItem): boolean {
  return (
    conversation.type === 'project_chat' ||
    conversation.type === 'project_node' ||
    (conversation.type === 'project_channel' && conversation.project != null)
  );
}

/** Общекорпоративные системные чаты («Общий чат» и «Новости компании», #1590): состав автоматический. */
function isSystemCompanyChat(conversation: ConversationListItem): boolean {
  return conversation.systemKey != null;
}

export function canAddMembers(conversation: ConversationListItem): boolean {
  if (
    ENTITY_MANAGED.has(conversation.type) ||
    isProjectManaged(conversation) ||
    isSystemCompanyChat(conversation)
  ) {
    return false;
  }
  return ROLE_RANK[conversation.myRole] >= ROLE_RANK[conversation.permissions.addMembers];
}

export function canRemoveMembers(conversation: ConversationListItem): boolean {
  if (
    ENTITY_MANAGED.has(conversation.type) ||
    isProjectManaged(conversation) ||
    isSystemCompanyChat(conversation)
  ) {
    return false;
  }
  return ROLE_RANK[conversation.myRole] >= ROLE_RANK[conversation.permissions.removeMembers];
}

export function canManageSettings(conversation: ConversationListItem): boolean {
  return ROLE_RANK[conversation.myRole] >= ROLE_RANK[conversation.permissions.manageSettings];
}

/** Название беседы редактируется кликом только у ручных групп и общих каналов
 *  (у проектных, системных корпоративных бесед и сущностей оно фиксировано). */
export function isRenamableConversation(conversation: ConversationListItem): boolean {
  if (isProjectManaged(conversation) || isSystemCompanyChat(conversation)) return false;
  return conversation.type === 'group' || conversation.type === 'project_channel';
}

/**
 * Можно ли пользователю самостоятельно покинуть беседу (#1687):
 * разрешено для обычных групп и ручных каналов без проекта и без `systemKey`.
 */
export function canLeaveConversation(conversation: ConversationListItem): boolean {
  if (isSystemCompanyChat(conversation) || isProjectManaged(conversation)) return false;
  return conversation.type === 'group' || conversation.type === 'project_channel';
}

/**
 * Можно ли пользователю полностью удалить беседу (#1688, #1876):
 * администратор портала (`core.admin`) — `direct` (кроме «Избранного»/«Заметок»),
 * обычные `group` и ручные `project_channel` без проекта и `systemKey`;
 * владелец беседы (`myRole === 'owner'`) — только обычные `group` и ручные
 * `project_channel` (личные, системные и проектные беседы ему запрещены).
 */
export function canDeleteConversation(
  conversation: ConversationListItem,
  permissions: readonly string[] | undefined,
  meId: string | null | undefined,
): boolean {
  if (isSystemCompanyChat(conversation) || isProjectManaged(conversation)) return false;
  const isDeletableType = conversation.type === 'group' || conversation.type === 'project_channel';
  if (permissions?.includes(Permission.CORE_ADMIN)) {
    if (conversation.type === 'direct') return !isNotesConversation(conversation, meId);
    return isDeletableType;
  }
  return conversation.myRole === 'owner' && isDeletableType;
}
