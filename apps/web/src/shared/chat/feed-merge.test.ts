import { describe, expect, it } from 'vitest';
import type { ChatMessage, Paginated } from '@nodus/contracts';

import { confirmedIds, mergeHistoryPage, type HistoryPage } from './feed-merge.js';

/**
 * Мердж серверной страницы в кэш ленты (#243 + #307): темпы выживают,
 * отсутствующие-в-окне не возвращаются призраками, догруженная история
 * (маркер oldestLoadedSeq) переживает рефеч с границей и маркером.
 */

const CONV = 'conv-1';

const m = (
  id: string,
  seq: number,
  clientMessageId: string = id,
  text = `текст ${id}`,
): ChatMessage => ({
  id,
  conversationId: CONV,
  seq,
  clientMessageId,
  author: { id: 'u1', displayName: 'Автор', avatarUrl: null },
  text,
  replyToId: null,
  reply: null,
  threadRootId: null,
  threadRepliesCount: 0,
  reactions: [],
  attachments: [],
  editedAt: null,
  deletedAt: null,
  pinned: false,
  forwardedFrom: null,
  readAt: null,
  readBy: [],
  urgent: false,
  mentionedUserIds: [],
  linkPreview: null,
  createdAt: '2026-10-07T10:00:00Z',
});

const page = (items: ChatMessage[], nextCursor: string | null = null): Paginated<ChatMessage> => ({
  items,
  nextCursor,
});

describe('mergeHistoryPage — канон #243 (без истории)', () => {
  it('темпы (seq=0) переносятся в хвост серверской страницы', () => {
    const prev: HistoryPage = page([m('a', 5), m('t1', 0, 't1'), m('t2', 0, 't2')]);
    const server = page([m('a', 5)]);
    const merged = mergeHistoryPage(prev, server);
    expect(merged.items.map((x) => x.id)).toEqual(['a', 't1', 't2']);
  });

  it('темп, подтверждённый серверской страницей (clientMessageId), НЕ дублируется', () => {
    const prev: HistoryPage = page([m('a', 5), m('t1', 0, 't1')]);
    const server = page([m('a', 5), m('server-1', 6, 't1')]);
    const merged = mergeHistoryPage(prev, server);
    expect(merged.items.map((x) => x.id)).toEqual(['a', 'server-1']);
  });

  it('подтверждённая запись, отсутствующая в ответе (удалена/за окном), НЕ возвращается призраком', () => {
    // e2e-регрессия #243: удаление хвоста. Маркера истории нет — «старое
    // отсутствующее» = удалено, канон прежний.
    const prev: HistoryPage = page([m('a', 5), m('b', 6, 'b')]);
    const server = page([m('a', 5)]);
    expect(mergeHistoryPage(prev, server).items.map((x) => x.id)).toEqual(['a']);
  });

  it('старые записи, отсутствующие в странице, НЕ возвращаются — и с окном новее', () => {
    const prev: HistoryPage = page([m('gone', 3, 'gone'), m('a', 5)]);
    const server = page([m('a', 5)]);
    expect(mergeHistoryPage(prev, server).items.map((x) => x.id)).toEqual(['a']);
  });

  it('пустой prev → страница как есть (копия не нужна)', () => {
    const server = page([m('a', 5)]);
    expect(mergeHistoryPage(undefined, server)).toBe(server);
    expect(mergeHistoryPage(page([]), server)).toBe(server);
  });

  it('nextCursor серверской страницы сохраняется', () => {
    const prev: HistoryPage = page([m('t1', 0, 't1')]);
    const server = page([m('a', 5)], 'cur');
    expect(mergeHistoryPage(prev, server).nextCursor).toBe('cur');
  });
});

describe('mergeHistoryPage — история #307 (маркер oldestLoadedSeq)', () => {
  it('догруженная история переживает рефеч: окно уехало вперёд, дыры нет', () => {
    // Загружено: окно 101..200 + история 51..100 (маркер 51). Пришло 10
    // новых: рефеч приносит окно 111..210. Ожидание: непрерывные 51..210 —
    // хвост старого окна (101..110) тоже становится историей и выживает,
    // иначе между историей и новым окном появилась бы дыра. Граница и
    // маркер — прежние (история в кэше по-прежнему до 51).
    const history = Array.from({ length: 50 }, (_, i) => m(`h${i}`, 51 + i));
    const window1 = Array.from({ length: 100 }, (_, i) => m(`w${i}`, 101 + i));
    const prev: HistoryPage = {
      items: [...history, ...window1],
      nextCursor: 'cursor-50',
      oldestLoadedSeq: 51,
    };
    const window2 = Array.from({ length: 100 }, (_, i) => m(`n${i}`, 111 + i));
    const server = page(window2, 'cursor-110');
    const merged = mergeHistoryPage(prev, server);
    expect(merged.items.map((x) => x.seq)).toEqual(Array.from({ length: 160 }, (_, i) => 51 + i));
    expect(merged.nextCursor).toBe('cursor-50');
    expect(merged.oldestLoadedSeq).toBe(51);
  });

  it('темпы живут в хвосте ПОВЕРХ истории после рефеча', () => {
    const prev: HistoryPage = {
      items: [m('h', 10), m('w', 20), m('t', 0, 't')],
      nextCursor: 'c',
      oldestLoadedSeq: 10,
    };
    const server = page([m('w', 20)], 'c2');
    const merged = mergeHistoryPage(prev, server);
    expect(merged.items.map((x) => x.id)).toEqual(['h', 'w', 't']);
    expect(merged.nextCursor).toBe('c');
  });

  it('история между маркером и окном, но ВЫШЕ маркера отсутствующая — не resurrect', () => {
    // Записи старше маркера в кэше быть не должны; если оказались (анома-
    // лия кэша) — мердж их не сохраняет: истина только [marker, окно).
    const prev: HistoryPage = {
      items: [m('ancient', 1), m('h', 10), m('w', 20)],
      nextCursor: 'c',
      oldestLoadedSeq: 10,
    };
    const server = page([m('w', 20)], 'c2');
    const merged = mergeHistoryPage(prev, server);
    expect(merged.items.map((x) => x.id)).toEqual(['h', 'w']);
  });
});

describe('mergeHistoryPage — тред: граница истории по ответам (#1089)', () => {
  const ROOT = 'root-1';

  it('догруженные ответы переживают рефеч: корень первым не съедает историю', () => {
    // Сервер ставит КОРЕНЬ первым, его seq (10) старше всех ответов. История
    // ответов 20..21 лежит НИЖЕ окна 100..103 и должна выжить после рефеча;
    // граница — самый старый ОТВЕТ снимка (100), а не seq корня.
    const prev: HistoryPage = {
      items: [m(ROOT, 10), m('h1', 20), m('h2', 21), m('w1', 100), m('w2', 101)],
      nextCursor: 'cursor-19',
      oldestLoadedSeq: 20,
    };
    const server = page([m(ROOT, 10), m('w1', 100), m('w2', 101), m('n1', 102)], 'cursor-99');

    const merged = mergeHistoryPage(prev, server, undefined, { threadRootId: ROOT });

    expect(merged.items.map((x) => x.id)).toEqual([ROOT, 'h1', 'h2', 'w1', 'w2', 'n1']);
    expect(merged.oldestLoadedSeq).toBe(20);
    // Курсор истории не откатывается к границе свежего окна.
    expect(merged.nextCursor).toBe('cursor-19');
  });

  it('без догруженной истории тред ведёт себя как лента', () => {
    const prev = page([m(ROOT, 10), m('w1', 100)]);
    const server = page([m(ROOT, 10), m('w1', 100), m('n1', 101)], 'cursor-99');

    const merged = mergeHistoryPage(prev, server, undefined, { threadRootId: ROOT });

    expect(merged.items.map((x) => x.id)).toEqual([ROOT, 'w1', 'n1']);
    expect(merged.oldestLoadedSeq).toBeUndefined();
    expect(merged.nextCursor).toBe('cursor-99');
  });
});

describe('mergeHistoryPage — гонка рефеча с подтверждением (#1087)', () => {
  const msg = (id: string, seq: number) =>
    ({ id, seq, clientMessageId: `c-${id}`, author: { id: 'me' } }) as unknown as ChatMessage;

  it('своё сообщение, подтверждённое во время рефеча, не пропадает', () => {
    const before = confirmedIds({ items: [msg('a', 10)], nextCursor: null });
    const prev = { items: [msg('a', 10), msg('mine', 12)], nextCursor: null };

    const merged = mergeHistoryPage(
      prev,
      { items: [msg('a', 10), msg('other', 11)], nextCursor: null },
      before,
    );

    expect(merged.items.map((m) => m.id)).toEqual(['a', 'other', 'mine']);
  });

  it('бывшее в кэше до запроса и пропавшее из снимка уходит (удаление хвоста)', () => {
    const prev = { items: [msg('a', 10), msg('tail', 12)], nextCursor: null };

    const merged = mergeHistoryPage(
      prev,
      { items: [msg('a', 10)], nextCursor: null },
      confirmedIds(prev),
    );

    expect(merged.items.map((m) => m.id)).toEqual(['a']);
  });
});

describe('mergeHistoryPage — защита от разрыва seq при рефече (#1711)', () => {
  it('при разрыве между старым окном и новым снимком сбрасывает историю вместо склейки с дырой', () => {
    const prev: HistoryPage = {
      items: [m('h1', 10), m('h2', 11), m('old', 20)],
      nextCursor: 'cursor-9',
      oldestLoadedSeq: 10,
    };
    const server = page([m('new1', 150), m('new2', 151)], 'cursor-149');
    const merged = mergeHistoryPage(prev, server);
    expect(merged.items.map((x) => x.seq)).toEqual([150, 151]);
    expect(merged.nextCursor).toBe('cursor-149');
    expect(merged.oldestLoadedSeq).toBeUndefined();
  });

  it('при пустом снимке сервера не воскрешает старую историю', () => {
    const prev: HistoryPage = {
      items: [m('h1', 10), m('w1', 20)],
      nextCursor: 'cursor-9',
      oldestLoadedSeq: 10,
    };
    const server = page([], null);
    const merged = mergeHistoryPage(prev, server);
    expect(merged.items).toEqual([]);
    expect(merged.oldestLoadedSeq).toBeUndefined();
  });

  it('не склеивает историю с дырой, если в prev попало только свежеотправленное сообщение из хвоста нового снимка (#1711)', () => {
    // В ленте была история 1..150 + только что отправленное сообщение 301;
    // сервер вернул окно 202..301 с nextCursor — граница 202 с историей 1..150 не состыкована.
    const prev: HistoryPage = {
      items: [m('h1', 1), m('h150', 150), m('mine', 301)],
      nextCursor: 'cursor-0',
      oldestLoadedSeq: 1,
    };
    const server = page([m('s202', 202), m('mine', 301)], 'cursor-201');
    const merged = mergeHistoryPage(prev, server);
    expect(merged.items.map((x) => x.seq)).toEqual([202, 301]);
    expect(merged.nextCursor).toBe('cursor-201');
    expect(merged.oldestLoadedSeq).toBeUndefined();

    // Тот же сценарий в треде: совпадение в хвосте (301) не должно маскировать дыру перед 202.
    const rootId = 'root-1';
    const prevThread: HistoryPage = {
      items: [m(rootId, 10), m('r20', 20), m('r50', 50), m('mine', 301)],
      nextCursor: 'cursor-19',
      oldestLoadedSeq: 20,
    };
    const serverThread = page([m(rootId, 10), m('r202', 202), m('mine', 301)], 'cursor-201');
    const mergedThread = mergeHistoryPage(prevThread, serverThread, undefined, {
      threadRootId: rootId,
    });
    expect(mergedThread.items.map((x) => x.seq)).toEqual([10, 202, 301]);
    expect(mergedThread.nextCursor).toBe('cursor-201');
    expect(mergedThread.oldestLoadedSeq).toBeUndefined();
  });
});
