/**
 * Логика @упоминаний композера (#176): детектор запроса у каретки, слияние
 * кандидатов (участники первыми, затем серверный поиск справочника),
 * вставка/правка/удаление токена `@[текст](user:id)`. Всё чистыми
 * функциями — unit-тесты без React; клавиатура и данные — в хуке панели.
 */

import type { ChatMessage, UserListItem, UserRef } from '@nodus/contracts';
import {
  CHAT_SYSTEM_AUTHOR_ID,
  MENTION_ALL_ID,
  filterWithLayoutFallback,
  ui,
} from '@nodus/contracts';

/** Кандидат автокомплита: участник беседы, сотрудник справочника или
 *  спец-кандидат «Все» (#224). */
export interface MentionCandidate {
  id: string;
  displayName: string;
  positionName: string | null;
  departmentName: string | null;
  avatarUrl: string | null;
  /** Участник этой беседы — пингуется; прочие — с пометкой «не в беседе». */
  inConversation: boolean;
  /** Состав беседы ещё догружается — не мигаем ложной пометкой «не в беседе» (#1753). */
  membershipPending?: boolean;
  /** «Все» (#224): пинг всем участникам, иконка вместо аватара. */
  isAll?: boolean;
}

/** Активный запрос автокомплита: `@` на границе слова + набранные буквы
 *  до каретки. null — автокомплит закрыт. */
export interface MentionQuery {
  /** Введённый после @ текст (может быть пустым — панель показывает участников). */
  query: string;
  /** Смещение '@' в тексте. */
  start: number;
  /** Конец запроса = позиция каретки. */
  end: number;
}

const QUERY_MAX = 32;
const ENTITY_QUERY_MAX = 40;

/** Активный запрос автокомплита сущностей (`++` или `@@`, #1395). */
export interface EntityMentionQuery {
  /** Триггер, открывший автокомплит (`++` или `@@`). */
  trigger: '++' | '@@';
  /** Введённый после триггера поисковый текст (до 40 симв., допускается 1 пробел внутри). */
  query: string;
  /** Смещение первого символа триггера в тексте. */
  start: number;
  /** Конец запроса = позиция каретки. */
  end: number;
}

/**
 * Детектор `++` или `@@` у каретки для выбора сущностей портала (В1 #1395):
 * - срабатывает в начале строки или после пробела / знака препинания (не после буквы, цифры, `+` или `@`);
 * - длина запроса ≤ 40 символов, допускает один пробел внутри (для многословных названий);
 * - закрывается на двух пробелах подряд, переносе строки, `(` или закрывающих `++` (чтобы `++подчёркивание++` не мешало).
 */
export function detectEntityMentionQuery(text: string, caret: number): EntityMentionQuery | null {
  const before = text.slice(0, caret);
  const plusIdx = before.lastIndexOf('++');
  const atIdx = before.lastIndexOf('@@');
  const start = Math.max(plusIdx, atIdx);
  if (start === -1) return null;

  const trigger: '++' | '@@' = start === plusIdx ? '++' : '@@';
  const prev = start > 0 ? text[start - 1] : '';
  if (prev && /[\p{L}\p{M}\p{N}@+]/u.test(prev)) return null;

  const query = before.slice(start + 2);
  if (query.length > ENTITY_QUERY_MAX) return null;
  // Закрываем при переносе строки, открывающей скобке, двойном пробеле или закрытии `++`/`@@`.
  if (/[\r\n(]/.test(query)) return null;
  if (query.includes('  ')) return null;
  if (trigger === '++' && query.includes('++')) return null;
  if (trigger === '@@' && query.includes('@@')) return null;
  // Не более одного пробела внутри запроса (чтобы обычная фраза после «++» не держала панель вечно).
  const spaceCount = (query.match(/ /g) ?? []).length;
  if (spaceCount > 1) return null;

  return { trigger, query, start, end: caret };
}

/** @ или + запрос у каретки (#176, #440): '@' или '+' стоит в начале строки /
 *  после пробела или знака (email `a@b.by`, `2+2` и `++` панелью не становятся;
 *  для '+' цифры вроде `+375` или `+10` тоже не открывают панель), запрос —
 *  без пробелов/скобок до каретки. */
export function detectMentionQuery(text: string, caret: number): MentionQuery | null {
  const before = text.slice(0, caret);
  const at = Math.max(before.lastIndexOf('@'), before.lastIndexOf('+'));
  if (at === -1) return null;
  const trigger = before[at];
  const query = before.slice(at + 1);
  if (query.length > QUERY_MAX) return null;
  if (/[\s(]/.test(query)) return null; // пробел/скобка закрыли запрос
  if (trigger === '+' && /^\d/.test(query)) return null; // телефон +375 / число +10
  const prev = at > 0 ? text[at - 1] : '';
  if (prev && /[\p{L}\p{M}\p{N}@+]/u.test(prev)) return null; // середина слова/email/++
  return { query, start: at, end: caret };
}

/**
 * Извлекает публичных участников треда строго из уже загруженных сообщений
 * (#1753): первым — автор корневого поста, затем уникальные авторы живых
 * ответов (свежие выше). Системные и удалённые сообщения пропускаются;
 * скрытая таблица `thread_participants` (кнопка «Следить») сюда не попадает.
 */
export function extractThreadMentionAuthors(
  messages: readonly Pick<ChatMessage, 'id' | 'author' | 'kind' | 'deletedAt'>[] | undefined,
  threadRootId: string,
): UserRef[] {
  if (!messages || messages.length === 0) return [];
  const isPublic = (m: Pick<ChatMessage, 'author' | 'kind' | 'deletedAt'>) =>
    m.kind !== 'system' && m.deletedAt === null && m.author.id !== CHAT_SYSTEM_AUTHOR_ID;

  const seen = new Set<string>();
  const result: UserRef[] = [];
  const root = messages.find((m) => m.id === threadRootId);
  if (root && isPublic(root)) {
    seen.add(root.author.id);
    result.push(root.author);
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message || message.id === threadRootId || !isPublic(message)) continue;
    if (seen.has(message.author.id)) continue;
    seen.add(message.author.id);
    result.push(message.author);
  }
  return result;
}

/** Слияние кандидатов: «Все» закреплено первой строкой (показ при пустом
 *  запросе или вводе «все»), затем публичные авторы треда (автор поста,
 *  затем свежие авторы ответов — #1753, без скрытых «Следить»), затем
 *  остальные участники беседы (по подстроке query, без регистра и с
 *  поддержкой автосмены раскладки #1807), затем сотрудники поиска
 *  справочника, не-участники — с пометкой; дедуп по id, лимит списка.
 *  Пока страницы состава не догружены (`membersSettled === false`),
 *  ставим `membershipPending`, чтобы не мигать ложной плашкой «не в беседе».
 *  Себя не предлагаем: сервер пингует только ≠ автора (канон Slack). */
export function mergeMentionCandidates(
  members: UserRef[],
  directory: UserListItem[],
  query: string,
  meId: string | undefined,
  opts?: {
    threadAuthors?: readonly UserRef[];
    membersSettled?: boolean;
    /** Полный кэш активных сотрудников для мгновенного заполнения должностей
     *  участников беседы даже при пустом запросе «@»/«+» без добавления не-участников (#2085). */
    memberProfiles?: readonly UserListItem[];
  },
): MentionCandidate[] {
  interface CandidateEntry {
    candidate: MentionCandidate;
    email?: string;
    isAll?: boolean;
  }
  const byId = new Map<string, CandidateEntry>();
  const membersSettled = opts?.membersSettled ?? true;
  const memberIds = new Set(members.map((m) => m.id));
  const profileById = new Map<string, UserListItem>();
  for (const profile of opts?.memberProfiles ?? []) {
    if (profile.status === 'active') profileById.set(profile.id, profile);
  }

  // «Все» (#224): первая строка панели — канал Slack @channel.
  byId.set(MENTION_ALL_ID, {
    candidate: {
      id: MENTION_ALL_ID,
      displayName: ui.chat.mentionAllLabel,
      positionName: ui.chat.mentionAllNote,
      departmentName: null,
      avatarUrl: null,
      inConversation: true,
      isAll: true,
    },
    isAll: true,
  });

  // Публичные авторы треда (#1753): автор корня и авторы ответов — сразу сверху,
  // даже пока страницы состава >100 участников ещё догружаются.
  for (const author of opts?.threadAuthors ?? []) {
    if (author.id === meId || byId.has(author.id)) continue;
    if (author.status === 'deactivated' || author.status === 'invited') continue;
    const isMember = memberIds.has(author.id);
    if (!isMember && membersSettled) continue;
    const profile = profileById.get(author.id);
    byId.set(author.id, {
      candidate: {
        id: author.id,
        displayName: author.displayName,
        positionName: profile?.positionName ?? null,
        departmentName: profile?.departmentName ?? null,
        avatarUrl: author.avatarUrl,
        inConversation: isMember,
        ...(isMember ? null : { membershipPending: true }),
      },
      ...(profile ? { email: profile.email } : null),
    });
  }

  for (const member of members) {
    if (member.id === meId || byId.has(member.id)) continue;
    if (member.status === 'deactivated' || member.status === 'invited') continue;
    const profile = profileById.get(member.id);
    byId.set(member.id, {
      candidate: {
        id: member.id,
        displayName: member.displayName,
        positionName: profile?.positionName ?? null,
        departmentName: profile?.departmentName ?? null,
        avatarUrl: member.avatarUrl,
        inConversation: true,
      },
      ...(profile ? { email: profile.email } : null),
    });
  }
  for (const person of directory) {
    if (person.status !== 'active') continue;
    const existing = byId.get(person.id);
    if (existing) {
      existing.candidate.positionName = person.positionName;
      existing.candidate.departmentName = person.departmentName;
      existing.email = person.email;
      continue;
    }
    if (person.id === meId) continue;
    byId.set(person.id, {
      candidate: {
        id: person.id,
        displayName: person.displayName,
        positionName: person.positionName,
        departmentName: person.departmentName,
        avatarUrl: person.avatarUrl,
        inConversation: false,
        ...(membersSettled ? null : { membershipPending: true }),
      },
      email: person.email,
    });
  }

  const allLabel = ui.chat.mentionAllLabel.toLowerCase();
  const filtered = filterWithLayoutFallback([...byId.values()], query, (entry, needle) => {
    if (entry.isAll) return allLabel.startsWith(needle);
    if (entry.candidate.displayName.toLowerCase().includes(needle)) return true;
    return entry.email ? entry.email.toLowerCase().includes(needle) : false;
  });

  return filtered.slice(0, MENTION_CANDIDATES_MAX).map((entry) => entry.candidate);
}

/** Кандидатов в панели автокомплита — до 20 (как лимит запроса справочника),
 *  видно 9 рядов (360px), дальше прокрутка (мировая практика комбобоксов:
 *  8–10 видимых рядов, 20 кандидатов — Expensify; #844). Больше не надо:
 *  фильтрация вводом эффективнее «прокрутки вселенной». */
export const MENTION_CANDIDATES_MAX = 20;
