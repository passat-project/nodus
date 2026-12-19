import { describe, expect, it, vi } from 'vitest';

import { FavoriteCardMapper } from './favorite-card.mapper.js';

/**
 * Unit-тесты резолва имён собеседников в `FavoriteCardMapper` (#1678).
 */
describe('FavoriteCardMapper.resolveDirectNames (#1678)', () => {
  const ME = '01950000-0000-7000-8000-000000000001';
  const PEER_A = '01950000-0000-7000-8000-000000000002';
  const PEER_B = '01950000-0000-7000-8000-000000000003';

  function createMapper(listMembers: ReturnType<typeof vi.fn>, findRefs: ReturnType<typeof vi.fn>) {
    return new FavoriteCardMapper(
      {} as never,
      { listMembers } as never,
      {} as never,
      { findRefs } as never,
    );
  }

  it('возвращает пустую карту без запросов к БД для пустого списка', async () => {
    const listMembers = vi.fn();
    const findRefs = vi.fn();
    const mapper = createMapper(listMembers, findRefs);

    const names = await mapper.resolveDirectNames([], ME);

    expect(names.size).toBe(0);
    expect(listMembers).not.toHaveBeenCalled();
    expect(findRefs).not.toHaveBeenCalled();
  });

  it('возвращает имена собеседников, пропускает чат с самим собой и дедуплицирует id', async () => {
    const listMembers = vi.fn().mockResolvedValue([
      { conversationId: 'dm-1', userId: ME },
      { conversationId: 'dm-1', userId: PEER_A },
      { conversationId: 'dm-2', userId: ME },
      { conversationId: 'dm-2', userId: PEER_B },
      { conversationId: 'notes', userId: ME },
    ]);
    const findRefs = vi.fn().mockResolvedValue([
      { id: PEER_A, displayName: 'Смирнова Анна Петровна', avatarUrl: null },
      { id: PEER_B, displayName: 'Ковалёв Дмитрий', avatarUrl: null },
    ]);
    const mapper = createMapper(listMembers, findRefs);

    const names = await mapper.resolveDirectNames(['dm-1', 'dm-1', 'dm-2', 'notes'], ME);

    expect(listMembers).toHaveBeenCalledWith(['dm-1', 'dm-2', 'notes']);
    expect(findRefs).toHaveBeenCalledWith([PEER_A, PEER_B]);
    expect(Object.fromEntries(names)).toEqual({
      'dm-1': 'Смирнова Анна Петровна',
      'dm-2': 'Ковалёв Дмитрий',
    });
  });

  it('не запрашивает профили, если есть только чат с самим собой', async () => {
    const listMembers = vi.fn().mockResolvedValue([{ conversationId: 'notes', userId: ME }]);
    const findRefs = vi.fn();
    const mapper = createMapper(listMembers, findRefs);

    const names = await mapper.resolveDirectNames(['notes'], ME);

    expect(names.size).toBe(0);
    expect(findRefs).not.toHaveBeenCalled();
  });
});
