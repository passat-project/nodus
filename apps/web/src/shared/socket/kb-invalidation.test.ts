import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { KB_EVENTS } from '@nodus/contracts';

import { kbKeys } from '../api/kb-keys.js';
import { pushKbKeys } from './kb-invalidation.js';
import {
  invalidateAfterReconnect,
  invalidateAfterRoleAccessChanged,
} from './socket-data-listeners.js';
import { DOMAIN_EVENTS } from './socket-domain-events.js';

/** Собирает все ключи, отправленные в `KeyBatcher`. */
function makeBatcher() {
  const pushed: { key: readonly unknown[]; tier: string }[] = [];
  return {
    pushed,
    push: vi.fn((key: readonly unknown[], tier: string) => {
      pushed.push({ key, tier });
    }),
  };
}

describe('pushKbKeys и догон кэша БЗ по WS (#1709)', () => {
  it('все 14 событий KB_EVENTS включены в список подписок DOMAIN_EVENTS', () => {
    for (const event of Object.values(KB_EVENTS)) {
      expect(DOMAIN_EVENTS).toContain(event);
    }
  });

  it('инвалидирует дерево, карточку статьи и ревизии при kb.page.* без сноса других баз', () => {
    const batcher = makeBatcher();
    const handled = pushKbKeys(batcher as never, KB_EVENTS.PAGE_UPDATED, {
      spaceId: 's-1',
      pageId: 'p-1',
    });
    expect(handled).toBe(true);
    // Широкий префикс `kbKeys.spaces()` НЕ используется, чтобы не трогать чужие открытые базы.
    expect(batcher.pushed).not.toContainEqual({ key: kbKeys.spaces(), tier: 'list' });
    expect(batcher.pushed).not.toContainEqual({ key: kbKeys.spacesLists(), tier: 'list' });
    expect(batcher.pushed).toContainEqual({ key: kbKeys.tree('s-1', false), tier: 'list' });
    expect(batcher.pushed).toContainEqual({ key: kbKeys.tree('s-1', true), tier: 'list' });
    expect(batcher.pushed).toContainEqual({ key: kbKeys.page('p-1'), tier: 'feed' });
    expect(batcher.pushed).toContainEqual({ key: kbKeys.revisions('p-1'), tier: 'list' });
  });

  it('при архивации и переносе папки дополнительно инвалидирует kbKeys.pages() и spacesLists', () => {
    const batcher = makeBatcher();
    pushKbKeys(batcher as never, KB_EVENTS.PAGE_ARCHIVED, { spaceId: 's-1', pageId: 'folder-1' });
    expect(batcher.pushed).toContainEqual({ key: kbKeys.spacesLists(), tier: 'list' });
    expect(batcher.pushed).toContainEqual({ key: kbKeys.pages(), tier: 'list' });

    const moveBatcher = makeBatcher();
    pushKbKeys(moveBatcher as never, KB_EVENTS.PAGE_MOVED, { spaceId: 's-1', pageId: 'folder-1' });
    expect(moveBatcher.pushed).toContainEqual({ key: kbKeys.pages(), tier: 'list' });

    const restoreBatcher = makeBatcher();
    pushKbKeys(restoreBatcher as never, KB_EVENTS.PAGE_RESTORED, {
      spaceId: 's-1',
      pageId: 'folder-1',
    });
    expect(restoreBatcher.pushed).toContainEqual({ key: kbKeys.pages(), tier: 'list' });

    // Переименование папки или откат ревизии с дочерними статьями (`affectsSubtree: true`)
    // обновляет кэш всех открытых статей (хлебные крошки без F5, #2039).
    const subtreeBatcher = makeBatcher();
    pushKbKeys(subtreeBatcher as never, KB_EVENTS.PAGE_UPDATED, {
      spaceId: 's-1',
      pageId: 'folder-1',
      affectsSubtree: true,
    });
    expect(subtreeBatcher.pushed).toContainEqual({ key: kbKeys.pages(), tier: 'list' });
  });

  it('инвалидирует доступ, дерево и страницы при смене прав/архивации пространства узким ключом spacesLists', () => {
    const batcher = makeBatcher();
    expect(
      pushKbKeys(batcher as never, KB_EVENTS.SPACE_ACCESS_CHANGED, {
        spaceId: 's-2',
        projectId: 'pr-1',
      }),
    ).toBe(true);
    expect(batcher.pushed).toContainEqual({ key: kbKeys.spacesLists(), tier: 'list' });
    expect(batcher.pushed).not.toContainEqual({ key: kbKeys.spaces(), tier: 'list' });
    expect(batcher.pushed).toContainEqual({ key: kbKeys.space('s-2'), tier: 'feed' });
    expect(batcher.pushed).toContainEqual({ key: kbKeys.tree('s-2', false), tier: 'list' });
    expect(batcher.pushed).toContainEqual({ key: kbKeys.pages(), tier: 'list' });
    expect(batcher.pushed).toContainEqual({ key: kbKeys.project('pr-1'), tier: 'list' });
  });

  it('инвалидирует проектную БЗ при SPACE_LINKED/SPACE_UNLINKED без лишней инвалидации spaces', () => {
    const batcher = makeBatcher();
    expect(pushKbKeys(batcher as never, KB_EVENTS.SPACE_LINKED, { projectId: 'pr-2' })).toBe(true);
    expect(batcher.pushed).toEqual([{ key: kbKeys.project('pr-2'), tier: 'feed' }]);
    expect(pushKbKeys(batcher as never, 'task.updated', {})).toBe(false);
  });

  it('инвалидирует kbKeys.all при реконнекте сокета и после смены прав роли', () => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries').mockResolvedValue(undefined);
    invalidateAfterReconnect(qc);
    expect(spy).toHaveBeenCalledWith({ queryKey: kbKeys.all });

    spy.mockClear();
    invalidateAfterRoleAccessChanged(qc);
    expect(spy).toHaveBeenCalledWith({ queryKey: kbKeys.all });
  });
});
