/**
 * @упоминания в тексте сообщения (#176): inline-токены `@[текст](user:uuid)`
 * (модель Slack — привязка по id, отображаемый текст свободный; грамматика и
 * парсер — `@nodus/contracts/chat/mention-tokens`, один источник для api,
 * web и моков). Упомянутый становится наблюдателем трэда (точка «есть новые»
 * + счётчик).
 *
 * Правило уведомлений — канон Slack: пинг получают только АКТИВНЫЕ
 * УЧАСТНИКИ этой беседы (кроме автора). Упомянутый не-участник и
 * деактивированный — валидная ссылка-чип на карточку сотрудника, но без
 * уведомления и наблюдения трэда. Точное угадывание «@Имя» по справочнику
 * (раунды 3–#100) упразднено: упоминание — только явный токен.
 */

import {
  extractMentionIds,
  MENTION_ALL_ID,
  type MessageMentionInvite,
  type UserRef,
} from '@nodus/contracts';

import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import type { ConversationsRepository } from '../conversations/conversations.repository.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ThreadParticipantsRepository } from './thread-participants.repository.js';

/**
 * Токены упоминаний текста БЕЗ разворота «Все» (#239): прямые id +
 * сентинел MENTION_ALL_ID, без автора, без дублей. Основа накопительного
 * ever-множества сообщения: ЛИЧНЫЙ тэг ≠ broadcast — замена @Все на
 * прямое упоминание человека считается его ПЕРВЫМ личным пингом
 * (вердикт владельца 10.10: «высший приоритет»).
 */
export function mentionTokenIds(text: string, authorId: string): string[] {
  const ids = extractMentionIds(text).filter((id) => id !== authorId);
  return Array.from(new Set(ids));
}

/**
 * userId упомянутых, кому летит уведомление: токены текста → активные
 * участники беседы ∩ ≠ автор, в порядке появления. Справочник и состав
 * читаются ДО транзакции отправки (текст известен заранее, второе
 * соединение пула внутри tx голодает его — repro chat-reliability).
 *
 * Токен «Все» `@[Все](user:all)` (#224, #1753) разворачивается во ВСЕХ активных
 * участников беседы кроме автора; в системных беседах компании нет лимита 200,
 * поэтому читаем полный состав через обязательный `listMembers` без усечения.
 * Индивидуальные токены того же сообщения поглощаются (их адресаты уже в составе «Все»).
 */
export async function resolveMentionTargets(
  userProfiles: Pick<UserProfileReader, 'filterActiveUserIds'>,
  conversations: Pick<ConversationsRepository, 'listMembersPage'> & {
    listMembers: (
      conversationIds: string[],
      tx?: TransactionClient,
    ) => Promise<Array<{ userId: string }>>;
  },
  conversationId: string,
  text: string,
  authorId: string,
  tx?: TransactionClient,
): Promise<string[]> {
  const ids = extractMentionIds(text).filter((id) => id !== authorId);
  if (ids.length === 0) return [];

  // «Все»: полный состав беседы без потолка 200 участников (компания > 200).
  if (ids.includes(MENTION_ALL_ID)) {
    const allRows = await conversations.listMembers([conversationId], tx);
    const memberIds = allRows.map((row) => row.userId).filter((id) => id !== authorId);
    if (memberIds.length === 0) return [];
    const activeAll = new Set(await userProfiles.filterActiveUserIds(memberIds, tx));
    return memberIds.filter((id) => activeAll.has(id));
  }

  // Фильтр «участник беседы» — готовый listMembersPage с searchUserIds
  // (канон Slack: «не в беседе» не пингуется).
  const memberRows = await conversations.listMembersPage(
    conversationId,
    { limit: ids.length + 1, searchUserIds: ids },
    tx,
  );
  const memberIds = memberRows.map((row) => row.userId);
  if (memberIds.length === 0) return [];
  const activeIds = await userProfiles.filterActiveUserIds(memberIds, tx);
  if (activeIds.length === 0) return [];
  const active = new Set(activeIds);
  return ids.filter((id) => active.has(id));
}

/**
 * Резолв @упоминаний по готовому списку участников (`roster` проекта) ДО создания
 * ленивой беседы `project_node` (#456): та же логика, что `resolveMentionTargets`,
 * но без запроса в `conversation_members`.
 */
export async function resolveMentionTargetsFromRoster(
  userProfiles: Pick<UserProfileReader, 'filterActiveUserIds'>,
  rosterUserIds: readonly string[],
  text: string,
  authorId: string,
): Promise<string[]> {
  const ids = extractMentionIds(text).filter((id) => id !== authorId);
  if (ids.length === 0) return [];
  const memberSet = new Set(rosterUserIds.filter((id) => id !== authorId));
  if (memberSet.size === 0) return [];
  const candidates = ids.includes(MENTION_ALL_ID)
    ? [...memberSet]
    : ids.filter((id) => memberSet.has(id));
  if (candidates.length === 0) return [];
  const active = new Set(await userProfiles.filterActiveUserIds(candidates));
  return candidates.filter((id) => active.has(id));
}

/** Токены упоминаний для `everMentionedUserIds` (#239, #440): сохраняем
 *  сентинел «Все» (если был в тексте) и только тех личных адресатов, кто
 *  действительно получил уведомление (`mentionMatches`). Упомянутый
 *  не-участник в `everMentionedUserIds` не попадает. */
export function everMentionedFromMatches(
  text: string,
  authorId: string,
  mentionMatches: readonly string[],
): string[] {
  const matchSet = new Set(mentionMatches);
  return mentionTokenIds(text, authorId).filter((id) => id === MENTION_ALL_ID || matchSet.has(id));
}

/** Активные сотрудники, упомянутые личным токеном в тексте, но НЕ состоящие
 *  в этой беседе (#440): основа плашки «Добавить в наблюдатели?» в чате задачи
 *  или письма. Сентинел «Все», автор и деактивированные исключаются. */
export async function resolveMentionNonMembers(
  userProfiles: Pick<UserProfileReader, 'filterActiveUserIds' | 'findRefs'>,
  conversations: Pick<ConversationsRepository, 'listMembersPage'>,
  conversationId: string,
  text: string,
  authorId: string,
): Promise<UserRef[]> {
  const directIds = Array.from(
    new Set(extractMentionIds(text).filter((id) => id !== authorId && id !== MENTION_ALL_ID)),
  );
  if (directIds.length === 0) return [];
  const memberRows = await conversations.listMembersPage(conversationId, {
    limit: directIds.length + 1,
    searchUserIds: directIds,
  });
  const memberSet = new Set(memberRows.map((row) => row.userId));
  const outsideIds = directIds.filter((id) => !memberSet.has(id));
  if (outsideIds.length === 0) return [];
  const activeIds = await userProfiles.filterActiveUserIds(outsideIds);
  if (activeIds.length === 0) return [];
  const activeSet = new Set(activeIds);
  const refs = await userProfiles.findRefs(activeIds);
  const byId = new Map(refs.map((ref) => [ref.id, ref]));
  return outsideIds
    .filter((id) => activeSet.has(id))
    .map((id) => byId.get(id))
    .filter((ref): ref is UserRef => ref !== undefined);
}

/** Упомянутые — наблюдатели трэда этого сообщения (для корневого — его
 *  будущего треда); автора упоминание не добавляет (он и так участник).
 *  Если передан `initialLastReadSeqOverride`, используется он (например, хвост
 *  существующего треда при правке корня или старого ответа, #1677); иначе при
 *  передаче `messageSeq` новая строка получает стартовый watermark `seq - 1`,
 *  чтобы само сообщение с `@упоминанием` было непрочитанным, а более старые ответы
 *  в треде не вспыхивали разом. */
export async function addMentionWatchers(
  threadParticipants: Pick<ThreadParticipantsRepository, 'upsert'> &
    Partial<Pick<ThreadParticipantsRepository, 'upsertMany'>>,
  tx: TransactionClient,
  threadRootId: string,
  mentionedIds: string[],
  authorId: string,
  messageSeq?: bigint,
  initialLastReadSeqOverride?: bigint,
): Promise<void> {
  const targetIds = Array.from(new Set(mentionedIds.filter((id) => id !== authorId)));
  if (targetIds.length === 0) return;
  const initialLastReadSeq =
    initialLastReadSeqOverride !== undefined
      ? initialLastReadSeqOverride
      : messageSeq !== undefined && messageSeq > 0n
        ? messageSeq - 1n
        : undefined;
  if (typeof threadParticipants.upsertMany === 'function') {
    await threadParticipants.upsertMany(
      threadRootId,
      targetIds,
      'mentioned',
      tx,
      initialLastReadSeq,
    );
    return;
  }
  for (const mentionedId of targetIds) {
    await threadParticipants.upsert(threadRootId, mentionedId, 'mentioned', tx, initialLastReadSeq);
  }
}

/** Подсказка приглашения упомянутых не-участников в наблюдатели (#440):
 *  работает только в чате задачи/письма; право добавления проверяется через
 *  read-порт владельца сущности (I3/I8). */
export async function resolveEntityMentionInvite(
  deps: {
    userProfiles: Pick<UserProfileReader, 'filterActiveUserIds' | 'findRefs'>;
    conversations: Pick<ConversationsRepository, 'listMembersPage'>;
    taskChat?: TaskChatReader;
    letterChat?: LetterChatReader;
  },
  actor: { id: string; permissions: readonly string[] },
  conversationId: string,
  entity: { type: 'task' | 'letter'; id: string },
  text: string,
): Promise<MessageMentionInvite | undefined> {
  const users = await resolveMentionNonMembers(
    deps.userProfiles,
    deps.conversations,
    conversationId,
    text,
    actor.id,
  );
  if (users.length === 0) return undefined;
  const canInvite =
    entity.type === 'task'
      ? Boolean(deps.taskChat && (await deps.taskChat.canInviteObservers(entity.id, actor)))
      : Boolean(deps.letterChat && (await deps.letterChat.canInviteObservers(entity.id, actor)));
  return { entityType: entity.type, entityId: entity.id, users, canInvite };
}
