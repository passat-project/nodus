import { useEffect, useMemo, useRef, useState } from 'react';
import { SEARCH_LIMITS, type SearchRequest } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import {
  SEARCH_PAGE_SIZE,
  searchHint,
  searchHits,
  searchMeta,
  useSearchHits,
} from '../api/search.js';
import { useDebouncedValue } from '../lib/use-debounced-value.js';
import { isTouchOrMobile } from '../lib/use-mobile.js';
import {
  buildFavoritesSearchHits,
  mapServerMessageHits,
  resolveChatSearchEmptyHint,
  resolveChatSearchError,
} from './chat-search-panel-helpers.js';
import {
  ChatSearchFiltersDrawer,
  ChatSearchHeader,
  ChatSearchResultsBody,
} from './chat-search-panel-parts.js';
import { useConversationMessages } from './chat-queries.js';
import { useFavoriteIds, useFavoriteLabels, useFavorites } from './favorites-api.js';
import { useJumpStore } from './jump-store.js';
import { type NotesFilter } from './notes-flow.js';

/**
 * Панель поиска беседы (вердикт владельца 04.10, раунды 3–5; #956, #1964):
 * - в обычном чате/канале/карточке задачи и в поиске по проекту — серверный поиск
 *   через единый контур `/search` (FTS + стоп-префиксы + подстроковый fallback +
 *   автосмена раскладки) с честными подсказками при стоп-словах и таймауте;
 * - в «Избранном» (беседа с собой) при вводе запроса ≥ 2 символов — серверный поиск
 *   по всей истории собственных записей и закладок (без обрезки до 8 строк), а при
 *   пустом поле — фильтры «Записи / Избранное / Метки».
 */
export function ChatSearchPanel({
  conversationId,
  projectId,
  isFavorites,
  active,
  overFiles,
  onBack,
  onClose,
  onJumpConversation,
  onAfterJump,
  headerClass = 'h-14',
  className,
}: {
  conversationId: string;
  /** Режим поиска по всем сообщениям проекта (лупа в шапке `ProjectSpace`, #1510). */
  projectId?: string | null;
  /** Витрина «Избранного» (беседа с собой): поиск по записям и закладкам. */
  isFavorites: boolean;
  /** Вид активен (панель в режиме поиска): фокус строки без autoFocus. */
  active: boolean;
  /** Открыта ПОВЕРХ панели вложений/«О задаче» — кнопка «назад» вместо крестика. */
  overFiles: boolean;
  onBack: () => void;
  onClose: () => void;
  /** Переход в конкретную беседу проекта при клике по результату проектного поиска (#1510). */
  onJumpConversation?: (
    conversationId: string,
    messageId: string,
    threadRootId: string | null,
  ) => void;
  /** Колбэк после прыжка к сообщению (например, активировать вкладку «Чат» в карточке задачи, #1964). */
  onAfterJump?: () => void;
  /** Высота шапки-строки поиска = высоте бара хоста (мессенджер h-14, карточки h-10/h-12). */
  headerClass?: string;
  className?: string;
}) {
  const scopeId = projectId ? `project:${projectId}` : conversationId;
  const [prevScopeId, setPrevScopeId] = useState(scopeId);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<NotesFilter>('all');
  const [labels, setLabels] = useState<string[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  if (prevScopeId !== scopeId) {
    setPrevScopeId(scopeId);
    setQ('');
    setFilter('all');
    setLabels([]);
    setFiltersOpen(false);
  }

  // Фокус ПОСЛЕ выезда колонки (230 мс > 200 мс transition) и preventScroll («гармошка», 04.10 р.6).
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus({ preventScroll: true });
    }, 230);
    return () => window.clearTimeout(timer);
  }, [active, scopeId]);

  const { data: labelList } = useFavoriteLabels({ enabled: isFavorites });
  const allLabels = labelList?.items ?? [];

  const messagesQuery = useConversationMessages(isFavorites && !projectId ? conversationId : '');
  const messages = useMemo(
    () => (messagesQuery.data?.items ?? []).filter((m) => !m.deletedAt),
    [messagesQuery.data],
  );
  const favoritesQuery = useFavorites(isFavorites ? {} : { conversationId }, {
    enabled: isFavorites,
  });
  const localCards = useMemo(
    () => (favoritesQuery.data?.pages ?? []).flatMap((page) => page.items),
    [favoritesQuery.data],
  );

  const needle = (prevScopeId === scopeId ? q : '').trim();
  const canSearchQuery = needle.length >= SEARCH_LIMITS.queryMin;
  const debouncedScoped = useDebouncedValue(
    active && canSearchQuery ? `${scopeId}\0${needle}` : '',
    250,
    { immediateWhenEmpty: true },
  );
  const debounced = debouncedScoped.startsWith(`${scopeId}\0`)
    ? debouncedScoped.slice(scopeId.length + 1)
    : '';
  const debouncedReady = canSearchQuery && debounced.length >= SEARCH_LIMITS.queryMin;

  const messageSearchEnabled =
    active &&
    Boolean(projectId || conversationId) &&
    debouncedReady &&
    (!isFavorites || (filter !== 'favorites' && labels.length === 0));
  const messageSearchRequest = useMemo<SearchRequest>(
    () => ({
      q: debounced,
      mode: 'instant',
      types: ['message'],
      ...(projectId ? { projectId } : { conversationId }),
      sort: 'newest',
      limit: SEARCH_PAGE_SIZE,
    }),
    [debounced, conversationId, projectId],
  );
  const messageSearch = useSearchHits(messageSearchRequest, { enabled: messageSearchEnabled });

  const favoritesServerEnabled = isFavorites && active && debouncedReady && filter !== 'notes';
  const favoritesSearchQuery = useFavorites(
    {
      q: debounced,
      ...(labels.length === 1 ? { label: labels[0] } : {}),
    },
    { enabled: favoritesServerEnabled },
  );
  const serverFavoriteCards = useMemo(
    () => (favoritesSearchQuery.data?.pages ?? []).flatMap((page) => page.items),
    [favoritesSearchQuery.data],
  );

  const messageHits = useMemo(() => searchHits(messageSearch.data), [messageSearch.data]);
  const favoriteIds = useFavoriteIds();
  const serverMessageHits = useMemo(
    () =>
      canSearchQuery
        ? mapServerMessageHits(messageHits, {
            conversationId,
            projectId,
            favoriteIds,
            kind: isFavorites ? 'note' : 'message',
          })
        : [],
    [canSearchQuery, messageHits, conversationId, projectId, favoriteIds, isFavorites],
  );

  const favoritesServerMode = isFavorites && canSearchQuery;
  const shown = useMemo(
    () =>
      isFavorites
        ? buildFavoritesSearchHits({
            serverMode: favoritesServerMode,
            messages,
            localCards,
            serverNoteHits: messageSearchEnabled ? serverMessageHits : [],
            serverFavoriteCards: favoritesServerEnabled ? serverFavoriteCards : [],
            filter,
            needle,
            labels,
          })
        : serverMessageHits,
    [
      isFavorites,
      favoritesServerMode,
      messages,
      localCards,
      messageSearchEnabled,
      serverMessageHits,
      favoritesServerEnabled,
      serverFavoriteCards,
      filter,
      needle,
      labels,
    ],
  );

  const correctedQuery = useMemo(
    () =>
      messageSearchEnabled && !messageSearch.isPlaceholderData && debounced === needle
        ? searchMeta(messageSearch.data).correctedQuery
        : null,
    [messageSearchEnabled, messageSearch.isPlaceholderData, messageSearch.data, debounced, needle],
  );
  const activeHint =
    messageSearchEnabled && !messageSearch.isPlaceholderData && debounced === needle
      ? searchHint(messageSearch.data)
      : null;
  const searchError =
    (!isFavorites && messageSearch.isError) ||
    (favoritesServerMode &&
      ((messageSearchEnabled && messageSearch.isError) ||
        (favoritesServerEnabled && favoritesSearchQuery.isError)));
  const activeError =
    (messageSearchEnabled && messageSearch.isError ? messageSearch.error : null) ??
    (favoritesServerEnabled && favoritesSearchQuery.isError ? favoritesSearchQuery.error : null) ??
    (!isFavorites && messageSearch.isError ? messageSearch.error : null);
  const errorInfo = useMemo(() => resolveChatSearchError(activeError), [activeError]);
  const isFetchingResults =
    (!isFavorites && (messageSearch.isFetching || debounced !== needle)) ||
    (favoritesServerMode &&
      (debounced !== needle ||
        (messageSearchEnabled && messageSearch.isFetching) ||
        (favoritesServerEnabled && favoritesSearchQuery.isFetching)));

  const filtersActive = filter !== 'all' || labels.length > 0;
  const canLoadMoreMessages = Boolean(
    messageSearchEnabled &&
    debounced === needle &&
    messageSearch.hasNextPage &&
    !messageSearch.isError &&
    !messageSearch.isPlaceholderData,
  );
  const canLoadMoreFavorites = Boolean(
    favoritesServerEnabled &&
    debounced === needle &&
    favoritesSearchQuery.hasNextPage &&
    !favoritesSearchQuery.isError,
  );
  const canLoadMore = canLoadMoreMessages || canLoadMoreFavorites;
  const isFetchingNextPage = Boolean(
    (canLoadMoreMessages && messageSearch.isFetchingNextPage) ||
    (canLoadMoreFavorites && favoritesSearchQuery.isFetchingNextPage),
  );

  function jump(entry: { id: string; conversationId?: string; threadRootId: string | null }) {
    const targetConversationId = entry.conversationId ?? conversationId;
    if (projectId && onJumpConversation) {
      onJumpConversation(targetConversationId, entry.id, entry.threadRootId);
    } else {
      useJumpStore.getState().request(targetConversationId, entry.id, entry.threadRootId);
    }
    onAfterJump?.();
    if (isTouchOrMobile()) onClose();
  }

  return (
    <div className={cn('flex h-full min-h-0 flex-1 flex-col', className)}>
      <ChatSearchHeader
        headerClass={headerClass}
        overFiles={overFiles}
        isFavorites={isFavorites}
        projectId={projectId}
        q={q}
        filtersActive={filtersActive}
        filtersOpen={filtersOpen}
        inputRef={inputRef}
        onQueryChange={setQ}
        onToggleFilters={() => setFiltersOpen((v) => !v)}
        onBack={onBack}
        onClose={onClose}
      />

      {isFavorites ? (
        <ChatSearchFiltersDrawer
          open={filtersOpen}
          filter={filter}
          onFilterChange={setFilter}
          labels={labels}
          allLabels={allLabels}
          onToggleLabel={(emoji) =>
            setLabels((prev) =>
              prev.includes(emoji) ? prev.filter((label) => label !== emoji) : [...prev, emoji],
            )
          }
        />
      ) : null}

      <ChatSearchResultsBody
        isFavorites={isFavorites}
        q={q}
        needle={needle}
        filtersActive={filtersActive}
        localCardsEmpty={localCards.length === 0}
        searchError={searchError}
        errorInfo={errorInfo}
        isFetchingResults={isFetchingResults}
        emptyHintText={resolveChatSearchEmptyHint(activeHint)}
        correctedQuery={correctedQuery}
        shown={shown}
        canLoadMore={canLoadMore}
        isFetchingNextPage={isFetchingNextPage}
        onLoadMore={() => {
          if (canLoadMoreMessages) void messageSearch.fetchNextPage();
          if (canLoadMoreFavorites) void favoritesSearchQuery.fetchNextPage();
        }}
        onJump={jump}
      />
    </div>
  );
}
