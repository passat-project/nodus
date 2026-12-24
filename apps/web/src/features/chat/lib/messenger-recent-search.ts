import {
  conversationTypeSchema,
  type ConversationListItem,
  type ConversationType,
  type UserListItem,
} from '@nodus/contracts';

import {
  conversationAvatarUrl,
  conversationSubtitle,
  conversationTitle,
} from '../../../shared/chat/conversations.js';

/**
 * Недавний поиск мессенджера (#1827, модель Битрикс24): персональная история
 * открытых из результатов поиска сотрудников и бесед. Хранится в localStorage
 * по userId (как search-recent.ts, #952) — чужой сотрудник на том же
 * компьютере историю не видит; снепшот нужен, чтобы строка не зависела от
 * загруженной страницы списка бесед.
 */

const KEY_PREFIX = 'nodus-messenger-recent-search-v1:';
const LIMIT = 10;

export interface RecentUserSearchEntry {
  kind: 'user';
  id: string;
  title: string;
  positionName: string | null;
  departmentName: string | null;
  avatarUrl: string | null;
}

export interface RecentConversationSearchEntry {
  kind: 'conversation';
  id: string;
  title: string;
  subtitle: string;
  conversationType: ConversationType;
  avatarUrl: string | null;
}

export type MessengerRecentSearchEntry = RecentUserSearchEntry | RecentConversationSearchEntry;

function storageKey(userId: string): string {
  return `${KEY_PREFIX}${userId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isNullableString(value: unknown): boolean {
  return typeof value === 'string' || value === null || value === undefined;
}

function isEntry(value: unknown): value is MessengerRecentSearchEntry {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.title !== 'string') {
    return false;
  }
  if (!isNullableString(value.avatarUrl)) return false;
  if (value.kind === 'user') {
    return isNullableString(value.positionName) && isNullableString(value.departmentName);
  }
  if (value.kind === 'conversation') {
    return (
      typeof value.subtitle === 'string' &&
      conversationTypeSchema.safeParse(value.conversationType).success
    );
  }
  return false;
}

function normalizeEntry(entry: MessengerRecentSearchEntry): MessengerRecentSearchEntry {
  if (entry.kind === 'user') {
    return {
      ...entry,
      positionName: entry.positionName ?? null,
      departmentName: entry.departmentName ?? null,
      avatarUrl: entry.avatarUrl ?? null,
    };
  }
  return { ...entry, avatarUrl: entry.avatarUrl ?? null };
}

/** Загружает историю пользователя; битое хранилище/JSON не роняет интерфейс. */
export function loadMessengerRecentSearch(
  userId: string | null | undefined,
): MessengerRecentSearchEntry[] {
  if (!userId || typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const result: MessengerRecentSearchEntry[] = [];
    for (const item of parsed) {
      if (!isEntry(item)) continue;
      const key = `${item.kind}:${item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(normalizeEntry(item));
      if (result.length >= LIMIT) break;
    }
    return result;
  } catch {
    return [];
  }
}

/** Добавляет запись наверх (дедуп по kind+id, лимит 10), возвращает новый список. */
export function pushMessengerRecentSearch(
  userId: string | null | undefined,
  entry: MessengerRecentSearchEntry,
): MessengerRecentSearchEntry[] {
  if (!userId || typeof window === 'undefined') return [];
  const normalized = normalizeEntry(entry);
  const current = loadMessengerRecentSearch(userId);
  const deduped = current.filter(
    (item) => !(item.kind === normalized.kind && item.id === normalized.id),
  );
  const next = [normalized, ...deduped].slice(0, LIMIT);
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(next));
  } catch {
    // Запрещённый/переполненный localStorage не должен ломать поиск.
  }
  return next;
}

export function clearMessengerRecentSearch(userId: string | null | undefined): void {
  if (!userId || typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(storageKey(userId));
  } catch {
    // см. pushMessengerRecentSearch
  }
}

export function recentUserSearchEntry(user: UserListItem): RecentUserSearchEntry {
  return {
    kind: 'user',
    id: user.id,
    title: user.displayName,
    positionName: user.positionName ?? null,
    departmentName: user.departmentName ?? null,
    avatarUrl: user.avatarUrl ?? null,
  };
}

export function recentConversationSearchEntry(
  conversation: ConversationListItem,
  meId?: string | null,
): RecentConversationSearchEntry {
  return {
    kind: 'conversation',
    id: conversation.id,
    title: conversationTitle(conversation, meId),
    subtitle: conversationSubtitle(conversation),
    conversationType: conversation.type,
    avatarUrl: conversationAvatarUrl(conversation, meId),
  };
}
