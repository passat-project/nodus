import { describe, expect, it } from 'vitest';
import type { ConversationListItem } from '@nodus/contracts';

import { captureFrozenUnreadRow, withFrozenUnreadRow } from './unread-filter-freeze.js';

const row = (id: string, unreadCount = 1): ConversationListItem =>
  ({ id, unreadCount }) as ConversationListItem;

describe('unread-filter-freeze — заморозка активной строки «• Новые» (#2000)', () => {
  it('запоминает строку и её позицию; отсутствующую беседу не замораживает', () => {
    const items = [row('a'), row('b'), row('c')];
    expect(captureFrozenUnreadRow(items, 'b')).toEqual({
      conversationId: 'b',
      index: 1,
      row: items[1],
    });
    expect(captureFrozenUnreadRow(items, 'missing')).toBeNull();
  });

  it('оставляет строку на прежнем месте, если прочтение уже убрало её из списка', () => {
    const items = [row('a'), row('b'), row('c')];
    const frozen = captureFrozenUnreadRow(items, 'b')!;
    // Кэш unreadOnly после прочтения содержит только a и c.
    const after = [row('a'), row('c')];
    expect(withFrozenUnreadRow(after, frozen).map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });

  it('подставляет свежую строку (уже прочитанную), а не старый снимок', () => {
    const items = [row('a', 1), row('b', 3)];
    const frozen = captureFrozenUnreadRow(items, 'b')!;
    const latest = row('b', 0);
    const merged = withFrozenUnreadRow([items[0]!], frozen, latest);
    expect(merged[1]).toBe(latest);
    expect(merged[1]?.unreadCount).toBe(0);
  });

  it('не дублирует строку, если она ещё есть в кэше', () => {
    const items = [row('a'), row('b')];
    const frozen = captureFrozenUnreadRow(items, 'b')!;
    expect(withFrozenUnreadRow(items, frozen).map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('без заморозки возвращает исходный список; индекс клампится при усадке списка', () => {
    expect(withFrozenUnreadRow([row('a')], null).map((item) => item.id)).toEqual(['a']);
    const frozen = captureFrozenUnreadRow([row('a'), row('b'), row('c')], 'c')!;
    expect(withFrozenUnreadRow([], frozen).map((item) => item.id)).toEqual(['c']);
  });
});
