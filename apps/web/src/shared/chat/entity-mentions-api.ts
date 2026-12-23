import { useEffect, useMemo, useState } from 'react';
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import {
  ENTITY_MENTION_KINDS,
  SEARCH_LIMITS,
  matchesWithLayout,
  type EntityMentionKind,
  type LetterDetail,
  type MentionSuggestionsResponse,
  type ProjectDetail,
  type ProjectNodePreview,
  type SearchLetterHit,
  type SearchProjectHit,
  type SearchProjectNodeHit,
  type SearchResponse,
  type SearchTaskHit,
  type TaskDetail,
} from '@nodus/contracts';

import { api } from '../api-client.js';
import { lettersKeys } from '../api/letters-keys.js';
import { projectNodePreviewKeys } from '../api/project-node-preview.js';
import { projectsKeys } from '../api/projects-list.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { cachedConversation } from './chat-queries.js';
import { rememberEntityLabel } from './link-previews.js';

/** Подмножество `SearchHit`, поддерживаемое для упоминаний сущностей (`task | letter | project | project_node`). */
export type EntityMentionHit =
  SearchTaskHit | SearchLetterHit | SearchProjectHit | SearchProjectNodeHit;

/** Группа кандидатов одного вида в каноническом порядке `Задачи → Письма → Проекты → Папки`. */
export interface EntityMentionGroup {
  kind: EntityMentionKind;
  items: EntityMentionHit[];
}

/** Ключи TanStack Query для подсказок и поиска упоминаний сущностей (#1395). */
export const entityMentionsKeys = {
  all: ['chat', 'entity-mentions'] as const,
  suggestions: (projectId?: string, onlyProject = false) =>
    [
      ...entityMentionsKeys.all,
      'suggestions',
      projectId ?? 'global',
      onlyProject ? 'strict' : 'boost',
    ] as const,
  search: (
    q: string,
    types: readonly EntityMentionKind[],
    projectId: string | undefined,
    filterByProject: boolean,
  ) =>
    [
      ...entityMentionsKeys.all,
      'search',
      q,
      types.join(','),
      projectId ?? 'global',
      filterByProject ? 'strict' : 'boost',
    ] as const,
};

/** Локальная проверка совпадения для короткого запроса с поддержкой смены раскладки,
 *  чтобы не бить в `GET /search` с `q.min(2)` и не получать `400` (Р5 #1395, #1807). */
function matchesSingleChar(hit: EntityMentionHit, needle: string): boolean {
  if (matchesWithLayout(hit.title, needle)) return true;
  if (hit.matchedAttr && matchesWithLayout(hit.matchedAttr.value, needle)) return true;
  switch (hit.type) {
    case 'task':
      return (
        matchesWithLayout(String(hit.meta.number ?? ''), needle) ||
        (hit.meta.projectName ? matchesWithLayout(hit.meta.projectName, needle) : false)
      );
    case 'letter':
      return (
        (hit.meta.regNumber ? matchesWithLayout(hit.meta.regNumber, needle) : false) ||
        (hit.meta.counterpartyName ? matchesWithLayout(hit.meta.counterpartyName, needle) : false)
      );
    case 'project':
      return hit.meta.code ? matchesWithLayout(hit.meta.code, needle) : false;
    case 'project_node':
      return (
        (hit.meta.code ? matchesWithLayout(hit.meta.code, needle) : false) ||
        (hit.meta.projectName ? matchesWithLayout(hit.meta.projectName, needle) : false)
      );
  }
}

/** Проверяет, что элемент `SearchHit` относится к 4 видам упоминаемых сущностей. */
function isEntityMentionHit(hit: SearchResponse['items'][number]): hit is EntityMentionHit {
  return (
    hit.type === 'task' ||
    hit.type === 'letter' ||
    hit.type === 'project' ||
    hit.type === 'project_node'
  );
}

/** Формирует человекочитаемую подпись сущности для вставки в чип `NodusEntityLink`. */
export function entityMentionChipLabel(hit: EntityMentionHit): string {
  switch (hit.type) {
    case 'letter':
      return hit.meta.regNumber && !hit.title.startsWith(hit.meta.regNumber)
        ? `${hit.meta.regNumber} ${hit.title}`
        : hit.title;
    case 'project_node':
      return hit.meta.code && !hit.title.startsWith(hit.meta.code)
        ? `${hit.meta.code} ${hit.title}`
        : hit.title;
    case 'task':
    case 'project':
      return hit.title;
  }
}

/**
 * Единый хук поиска и подсказок сущностей для поповера `++`/`@@` и большого окна
 * «Скрепка → Ссылка» (#1395, Р5):
 * - при `query.trim().length < SEARCH_LIMITS.queryMin` (`< 2`) использует `GET /search/mention-suggestions`
 *   (при 1 символе фильтрует выдачу локально — ноль 400 Bad Request);
 * - при `>= 2` символов (с дебаунсом 180 мс) бьёт в `GET /search` с `boostProjectId` или `projectId`.
 */
export function useEntityMentionSearch({
  query,
  types = ENTITY_MENTION_KINDS,
  projectId,
  filterByProject = false,
  maxPerGroup,
  enabled = true,
}: {
  query: string;
  types?: readonly EntityMentionKind[];
  projectId?: string;
  filterByProject?: boolean;
  maxPerGroup?: number;
  enabled?: boolean;
}) {
  const trimmed = query.trim();
  const [debounced, setDebounced] = useState(trimmed);

  useEffect(() => {
    if (trimmed.length < SEARCH_LIMITS.queryMin) {
      setDebounced(trimmed);
      return;
    }
    const timer = window.setTimeout(() => setDebounced(trimmed), 180);
    return () => window.clearTimeout(timer);
  }, [trimmed]);

  const useServerSearch = debounced.length >= SEARCH_LIMITS.queryMin;

  const strictSuggestions = Boolean(filterByProject && projectId);

  const suggestionsQuery = useQuery({
    queryKey: entityMentionsKeys.suggestions(projectId, strictSuggestions),
    queryFn: () => {
      const params = new URLSearchParams();
      if (projectId) params.set('projectId', projectId);
      if (strictSuggestions) params.set('onlyProject', 'true');
      const qs = params.toString();
      return api<MentionSuggestionsResponse>(`/search/mention-suggestions${qs ? `?${qs}` : ''}`);
    },
    enabled: enabled && !useServerSearch,
    staleTime: 30_000,
  });

  const searchQuery = useQuery({
    queryKey: entityMentionsKeys.search(debounced, types, projectId, filterByProject),
    queryFn: () => {
      const params = new URLSearchParams({
        q: debounced,
        types: types.join(','),
        limit: '20',
      });
      if (projectId) {
        if (filterByProject) params.set('projectId', projectId);
        else params.set('boostProjectId', projectId);
      }
      return api<SearchResponse>(`/search?${params.toString()}`);
    },
    enabled: enabled && useServerSearch,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });

  const groups = useMemo<EntityMentionGroup[]>(() => {
    const allowed = new Set<EntityMentionKind>(types);
    const byKind: Record<EntityMentionKind, EntityMentionHit[]> = {
      task: [],
      letter: [],
      project: [],
      project_node: [],
    };

    const hasServerItems = useServerSearch && searchQuery.data !== undefined;
    if (hasServerItems) {
      for (const hit of searchQuery.data.items) {
        if (!isEntityMentionHit(hit) || !allowed.has(hit.type)) continue;
        byKind[hit.type].push(hit);
      }
    } else if (suggestionsQuery.data?.groups) {
      const raw = suggestionsQuery.data.groups;
      for (const kind of ENTITY_MENTION_KINDS) {
        if (!allowed.has(kind)) continue;
        let list: EntityMentionHit[] = [...raw[kind]];
        // Фильтруем локально и на 1 символе, и во время 180-мс дебаунса перехода 1→2 символа,
        // чтобы список не сбрасывался обратно ко всем подсказкам до прихода ответа `/search`.
        if (trimmed.length >= 1) {
          list = list.filter((hit) => matchesSingleChar(hit, trimmed));
        }
        byKind[kind] = list;
      }
    }

    const out: EntityMentionGroup[] = [];
    for (const kind of ENTITY_MENTION_KINDS) {
      if (!allowed.has(kind)) continue;
      const items = maxPerGroup ? byKind[kind].slice(0, maxPerGroup) : byKind[kind];
      if (items.length > 0) {
        out.push({ kind, items });
      }
    }
    return out;
  }, [maxPerGroup, searchQuery.data, suggestionsQuery.data, trimmed, types, useServerSearch]);

  const flat = useMemo<EntityMentionHit[]>(() => groups.flatMap((g) => g.items), [groups]);

  const activeQuery = useServerSearch ? searchQuery : suggestionsQuery;
  return {
    groups,
    flat,
    isLoading:
      activeQuery.isLoading || (trimmed.length >= SEARCH_LIMITS.queryMin && trimmed !== debounced),
    isError: activeQuery.isError,
  };
}

/**
 * Предпрогревает кэш превью сущности и сохраняет её мгновенную подпись сразу при выборе
 * в `++`/`@@` или окне скрепки (#1395): к моменту отправки сообщения `LetterLinkPreview` /
 * `TaskLinkPreview` / `ProjectLinkPreview` / `ProjectNodeLinkPreview` рендерятся без мигания скелетона.
 */
export function warmEntityPreview(
  queryClient: QueryClient,
  kind: EntityMentionKind,
  id: string,
  label: string,
): void {
  const normalizedId = id.toLowerCase();
  rememberEntityLabel(kind, normalizedId, label);
  switch (kind) {
    case 'task':
      void queryClient.prefetchQuery({
        queryKey: tasksKeys.detail(normalizedId),
        queryFn: () => api<TaskDetail>(`/tasks/${normalizedId}`),
        staleTime: 60_000,
      });
      return;
    case 'letter':
      void queryClient.prefetchQuery({
        queryKey: lettersKeys.detail(normalizedId),
        queryFn: () => api<LetterDetail>(`/letters/${normalizedId}`),
        staleTime: 60_000,
      });
      return;
    case 'project':
      void queryClient.prefetchQuery({
        queryKey: projectsKeys.detail(normalizedId),
        queryFn: () => api<ProjectDetail>(`/projects/${normalizedId}`),
        staleTime: 60_000,
      });
      return;
    case 'project_node':
      void queryClient.prefetchQuery({
        queryKey: projectNodePreviewKeys.detail(normalizedId),
        queryFn: () => api<ProjectNodePreview>(`/projects/nodes/${normalizedId}`),
        staleTime: 60_000,
      });
      return;
  }
}

/** Определяет контекстный `projectId` для композера: явный проп, кэш беседы или кэш задачи (Р5 #1395). */
export function useResolvedComposerProjectId(
  explicitProjectId?: string,
  conversationId?: string,
): string | undefined {
  const queryClient = useQueryClient();
  if (explicitProjectId) return explicitProjectId;
  if (!conversationId) return undefined;
  const conv = cachedConversation(queryClient, conversationId);
  if (conv?.project?.id) return conv.project.id;
  if (conv?.task?.id) {
    const task = queryClient.getQueryData<TaskDetail>(tasksKeys.detail(conv.task.id));
    if (task?.project?.id) return task.project.id;
  }
  return undefined;
}
