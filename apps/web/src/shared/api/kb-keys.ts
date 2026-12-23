import type { KbSpaceKind } from '@nodus/contracts';

/**
 * Фабрика ключей TanStack Query для модуля «База знаний» (#1208, #1709).
 * Размещена в `shared/api`, чтобы WS-инвалидация (`shared/socket`) не нарушала
 * границы слоёв (`features → shared`).
 */
export const kbKeys = {
  all: ['kb'] as const,
  spaces: () => [...kbKeys.all, 'spaces'] as const,
  /** Префикс только списков баз знаний (без `detail`, `tree` и `search`, #1709). */
  spacesLists: () => [...kbKeys.spaces(), 'list'] as const,
  spacesList: (params: { kind?: KbSpaceKind; includeArchived?: boolean } = {}) =>
    [...kbKeys.spacesLists(), params] as const,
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
