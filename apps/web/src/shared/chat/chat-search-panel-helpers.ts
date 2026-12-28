import {
  ErrorCode,
  ui,
  type ChatMessage,
  type FavoriteCard,
  type SearchHint,
  type SearchHit,
} from '@nodus/contracts';

import { ApiError } from '../api-client.js';
import { filterNotesFlow, mergeNotesFlow, type NotesFilter } from './notes-flow.js';

/** Сколько строк показывать в локальном режиме «Избранного» без поискового запроса. */
export const FAVORITES_LOCAL_TOP_N = 8;

/** Единая строка выдачи панели поиска беседы и витрины «Избранного». */
export interface ChatPanelSearchHit {
  id: string;
  conversationId?: string;
  kind: 'note' | 'message' | 'favorite';
  author: string;
  snippet: string;
  attachments: ('image' | 'video' | 'voice' | 'file' | 'sticker')[];
  date: string;
  threadRootId: string | null;
  /** Звезда-индикатор: у сообщений из поиска — реальная закладка (#956). */
  favorited?: boolean;
  /** Сниппет содержит серверные маркеры подсветки `\u0001`/`\u0002` (#1964). */
  highlight?: boolean;
}

/** Преобразует серверные хиты `/search` (тип `message`) в строки панели поиска беседы. */
export function mapServerMessageHits(
  hits: readonly SearchHit[],
  opts: {
    conversationId: string;
    projectId?: string | null;
    favoriteIds: ReadonlySet<string>;
    kind: 'message' | 'note';
  },
): ChatPanelSearchHit[] {
  return hits.flatMap((hit) =>
    hit.type === 'message' &&
    (Boolean(opts.projectId) || hit.meta.conversationId === opts.conversationId)
      ? [
          {
            id: hit.meta.messageId,
            conversationId: hit.meta.conversationId,
            kind: opts.kind,
            author: hit.meta.authorName ?? ui.chat.searchUnknownAuthor,
            snippet: hit.snippet,
            attachments: [],
            date: hit.meta.createdAt,
            threadRootId: hit.meta.threadRootId,
            favorited: opts.kind === 'note' ? false : opts.favoriteIds.has(hit.meta.messageId),
            highlight: true,
          },
        ]
      : [],
  );
}

/**
 * Собирает выдачу для режима «Избранного» (#1964):
 * - без поискового запроса (или на 1 символе) — локальная фильтрация загруженного потока;
 * - при запросе длиной ≥ 2 — слияние серверного поиска по всей истории собственных записей
 *   (`/search?conversationId=...`) и серверного поиска по закладкам (`/chat/favorites?q=...`)
 *   без обрезки `TOP_N = 8`, с дедупликацией по `id` и сортировкой по дате (сначала новые).
 */
export function buildFavoritesSearchHits(opts: {
  serverMode: boolean;
  messages: ChatMessage[];
  localCards: FavoriteCard[];
  serverNoteHits: readonly ChatPanelSearchHit[];
  serverFavoriteCards: readonly FavoriteCard[];
  filter: NotesFilter;
  needle: string;
  labels: readonly string[];
}): ChatPanelSearchHit[] {
  if (!opts.serverMode) {
    const entries = filterNotesFlow(
      mergeNotesFlow(opts.messages, opts.localCards),
      opts.filter,
      opts.needle || null,
      opts.labels,
    );
    return entries
      .slice(-FAVORITES_LOCAL_TOP_N)
      .reverse()
      .map((entry): ChatPanelSearchHit =>
        entry.kind === 'note'
          ? {
              id: entry.message.id,
              kind: 'note',
              author: entry.message.author.displayName,
              snippet: entry.message.text,
              attachments: entry.message.attachments.map((a) => a.kind),
              date: entry.message.createdAt,
              threadRootId: null,
            }
          : {
              id: entry.card.messageId,
              kind: 'favorite',
              author: entry.card.author.displayName,
              snippet: entry.card.text,
              attachments: entry.card.attachments.map((a) => a.kind),
              date: entry.card.createdAt,
              threadRootId: null,
              favorited: true,
            },
      );
  }

  const labelSet = new Set(opts.labels);
  const byId = new Map<string, ChatPanelSearchHit>();

  if (opts.filter !== 'notes') {
    for (const card of opts.serverFavoriteCards) {
      if (labelSet.size > 0 && !card.labels.some((label) => labelSet.has(label))) continue;
      byId.set(card.messageId, {
        id: card.messageId,
        kind: 'favorite',
        author: card.author.displayName,
        snippet: card.text,
        attachments: card.attachments.map((a) => a.kind),
        date: card.createdAt,
        threadRootId: null,
        favorited: true,
      });
    }
  }

  if (opts.filter !== 'favorites' && labelSet.size === 0) {
    for (const note of opts.serverNoteHits) {
      if (!byId.has(note.id)) {
        byId.set(note.id, note);
      }
    }
  }

  return [...byId.values()].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/**
 * Подбирает честное сообщение состояния ошибки или пустой выдачи панели поиска (#1964):
 * - при `SEARCH_TIMEOUT` — понятный текст про слишком широкий запрос;
 * - при `hint === 'stopwords'` — объяснение про служебные слова;
 * - при `hint === 'index_empty'` — предупреждение о наполнении индекса.
 */
export function resolveChatSearchError(error: unknown): { title: string; hint?: string } {
  if (error instanceof ApiError && error.code === ErrorCode.SEARCH_TIMEOUT) {
    return { title: ui.search.timeoutTitle, hint: ui.search.timeoutHint };
  }
  return { title: ui.search.errorTitle };
}

/** Текст пустой выдачи с учётом серверного `hint` (`stopwords` / `index_empty`, #1964). */
export function resolveChatSearchEmptyHint(hint: SearchHint | null): string {
  if (hint === 'stopwords') return ui.search.hintStopwords;
  if (hint === 'index_empty') return ui.search.hintIndexEmpty;
  return ui.chat.searchNoResults;
}
