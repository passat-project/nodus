import type { KbSpaceKind } from '@nodus/contracts';

/**
 * Фабрика ключей TanStack Query для модуля «База знаний» (#1208).
 * Иерархическая структура обеспечивает точную и предсказуемую инвалидацию кэша.
 */
export const kbKeys = {
  all: ['kb'] as const,
  spaces: () => [...kbKeys.all, 'spaces'] as const,
  spacesList: (params: { kind?: KbSpaceKind; includeArchived?: boolean } = {}) =>
    [...kbKeys.spaces(), 'list', params] as const,
  space: (spaceId: string) => [...kbKeys.spaces(), 'detail', spaceId] as const,
  tree: (spaceId: string, includeArchived = false) =>
    [...kbKeys.spaces(), 'tree', spaceId, { includeArchived }] as const,
  spaceSearch: (spaceId: string, q: string) => [...kbKeys.spaces(), 'search', spaceId, q] as const,
  pages: () => [...kbKeys.all, 'pages'] as const,
  page: (pageId: string) => [...kbKeys.pages(), 'detail', pageId] as const,
  revisions: (pageId: string) => [...kbKeys.pages(), 'revisions', pageId] as const,
  revision: (pageId: string, version: number) =>
    [...kbKeys.pages(), 'revision', pageId, version] as const,
  project: (projectId: string) => [...kbKeys.all, 'project', projectId] as const,
};
