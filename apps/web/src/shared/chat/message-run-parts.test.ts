import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { buildMessageRuns, type MessageRun } from './message-groups.js';
import { MAX_RUN_PART_ROWS, MIN_RUN_PART_ROWS, splitRun } from './message-run-parts.js';

/**
 * Части длинной серии (#1134): блоки окна ленты ограниченной высоты — лента,
 * где пишет один автор (бот, канал анонсов), не превращается в один блок на
 * всю историю.
 */

const msg = (seq: number): ChatMessage => ({
  id: `m${seq}`,
  conversationId: 'conv-1',
  seq,
  clientMessageId: `client-${seq}`,
  author: { id: 'b', displayName: 'Иван Петров', avatarUrl: null },
  text: `текст ${seq}`,
  replyToId: null,
  reply: null,
  deletedAt: null,
  pinned: false,
  forwardedFrom: null,
  threadRootId: null,
  threadRepliesCount: 0,
  reactions: [],
  attachments: [],
  editedAt: null,
  readAt: null,
  readBy: [],
  urgent: false,
  mentionedUserIds: [],
  linkPreview: null,
  createdAt: '2026-12-01T09:00:00Z',
});

/** Монолог одного автора: `length` сообщений подряд — одна серия. */
const mono = (length: number): MessageRun =>
  buildMessageRuns(
    Array.from({ length }, (_, i) => msg(i + 1)),
    'me',
  )[0]!;

const MAX = MAX_RUN_PART_ROWS;
const MIN = MIN_RUN_PART_ROWS;

describe('splitRun — части длинной серии (#1134)', () => {
  it('серия короче порога — одна часть, открывает и закрывает серию', () => {
    for (const length of [1, 5, MAX, MAX + MIN - 1]) {
      const run = mono(length);
      const parts = splitRun(run);
      expect(parts).toHaveLength(1);
      expect(parts[0]!.items.map((m) => m.id)).toEqual(run.items.map((m) => m.id));
      expect(parts[0]!.head).toBe(true);
      expect(parts[0]!.tail).toBe(true);
    }
  });

  it('длинная серия: полные части от начала, остаток — последней', () => {
    // 100 = 32 + 32 + 36: остаток 36 короче MAX + MIN — не режется дальше.
    expect(splitRun(mono(100)).map((part) => part.items.length)).toEqual([32, 32, 36]);
    expect(splitRun(mono(104)).map((part) => part.items.length)).toEqual([32, 32, 32, 8]);
    expect(splitRun(mono(MAX + MIN)).map((part) => part.items.length)).toEqual([MAX, MIN]);
  });

  it('для любой длины: части покрывают серию по порядку, без дыр и повторов', () => {
    for (let length = 1; length <= 600; length += 1) {
      const run = mono(length);
      const ids = splitRun(run).flatMap((part) => part.items.map((m) => m.id));
      expect(ids, `серия из ${length}`).toEqual(run.items.map((m) => m.id));
    }
  });

  it('для любой длины: каждая часть, кроме последней, — MAX строк; последняя — от MIN до MAX + MIN − 1', () => {
    for (let length = 1; length <= 600; length += 1) {
      const sizes = splitRun(mono(length)).map((part) => part.items.length);
      const last = sizes.pop()!;
      for (const size of sizes) expect(size, `серия из ${length}`).toBe(MAX);
      expect(last, `серия из ${length}`).toBeLessThan(MAX + MIN);
      // Отрезать часть короче MIN нельзя — только вся серия такая короткая.
      if (sizes.length > 0)
        expect(last, `серия из ${length}: ${[...sizes, last].join('+')}`).toBeGreaterThanOrEqual(
          MIN,
        );
    }
  });

  it('края серии: имя — у первой части, хвостик — у последней; средние — без того и другого', () => {
    const run = mono(100);
    const parts = splitRun(run);
    expect(parts.map((part) => [part.head, part.tail])).toEqual([
      [true, false],
      [false, false],
      [false, true],
    ]);
    // Часть — та же серия: автор, mine, свои первый/последний.
    expect(parts[1]!.authorId).toBe(run.authorId);
    expect(parts[1]!.mine).toBe(run.mine);
    expect(parts[1]!.first.id).toBe('m33');
    expect(parts[1]!.last.id).toBe('m64');
  });

  it('сообщение в конец серии меняет только последнюю часть — ключи остальных стабильны', () => {
    // 99 → 100: последняя часть дорастает (35 → 36), ключи всех частей те же.
    const grown = [mono(99), mono(100)].map((run) => splitRun(run).map((part) => part.first.id));
    expect(grown[1]).toEqual(grown[0]);

    // 103 → 104: последняя часть достигла MAX + MIN и отрезала новую;
    // прежние части (их ключи и содержимое) не двинулись.
    const before = splitRun(mono(103));
    const after = splitRun(mono(104));
    expect(after.map((part) => part.first.id)).toEqual([
      ...before.map((part) => part.first.id),
      'm97',
    ]);
    expect(after.slice(0, -2).map((part) => part.items.map((m) => m.id))).toEqual(
      before.slice(0, -1).map((part) => part.items.map((m) => m.id)),
    );
    expect(after.at(-2)!.items.at(-1)!.id).toBe('m96');
  });
});
