import { MENTION_ALL_ID } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  addMentionWatchers,
  everMentionedFromMatches,
  resolveMentionNonMembers,
  resolveMentionTargets,
} from './mentions.js';

/** @упоминания (#176): резолвер токенов `@[текст](user:id)` — парсер живёт
 *  в contracts (свои тесты там), здесь правила фильтрации: активные
 *  участники беседы ∩ ≠ автор, порядок по появлению в тексте. */

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const UUID_C = '33333333-3333-4333-8333-333333333333';
const AUTHOR = '44444444-4444-4444-8444-444444444444';

function deps(members: string[], active: string[]) {
  return {
    userProfiles: {
      filterActiveUserIds: vi.fn(async (ids: string[]) => ids.filter((id) => active.includes(id))),
      findRefs: vi.fn(async (ids: string[]) =>
        ids.map((id) => ({ id, displayName: `Пользователь ${id.slice(0, 4)}`, avatarUrl: null })),
      ),
    },
    conversations: {
      listMembers: vi.fn(async () =>
        members.concat(AUTHOR).map((userId) => ({ userId, role: 'member', joinedAt: new Date() })),
      ),
      // Поиск по searchUserIds — фильтр конкретных участников.
      listMembersPage: vi.fn(async (_cid: string, opts: { searchUserIds?: string[] }) => {
        const pool = opts.searchUserIds ?? members.concat(AUTHOR);
        return pool
          .filter((id) => members.includes(id) || id === AUTHOR)
          .map((userId) => ({ userId, role: 'member', joinedAt: new Date() }));
      }),
    },
  };
}

describe('resolveMentionTargets', () => {
  it('токены → активные участники, порядок по появлению в тексте', async () => {
    const d = deps([UUID_A, UUID_B], [UUID_A, UUID_B]);
    const ids = await resolveMentionTargets(
      d.userProfiles,
      d.conversations,
      'cid',
      `@[Б](user:${UUID_B}) и @[А](user:${UUID_A})`,
      AUTHOR,
    );
    expect(ids).toEqual([UUID_B, UUID_A]);
  });

  it('не-участник беседы не упоминается (канон Slack «не в беседе»)', async () => {
    const d = deps([UUID_A], [UUID_A, UUID_C]);
    const ids = await resolveMentionTargets(
      d.userProfiles,
      d.conversations,
      'cid',
      `@[А](user:${UUID_A}) @[Директор](user:${UUID_C})`,
      AUTHOR,
    );
    expect(ids).toEqual([UUID_A]);
  });

  it('деактивированный участник не упоминается (чип остаётся, пинга нет)', async () => {
    const d = deps([UUID_A, UUID_B], [UUID_B]);
    const ids = await resolveMentionTargets(
      d.userProfiles,
      d.conversations,
      'cid',
      `@[Уволен](user:${UUID_A}) @[Б](user:${UUID_B})`,
      AUTHOR,
    );
    expect(ids).toEqual([UUID_B]);
  });

  it('автора собственное упоминание не пингует (дедуп по id)', async () => {
    const d = deps([AUTHOR, UUID_A], [AUTHOR, UUID_A]);
    const ids = await resolveMentionTargets(
      d.userProfiles,
      d.conversations,
      'cid',
      `@[я сам](user:${AUTHOR}) @[А](user:${UUID_A}) @[снова я](user:${AUTHOR})`,
      AUTHOR,
    );
    expect(ids).toEqual([UUID_A]);
  });

  it('голый @текст и email не упоминаются — только явные токены', async () => {
    const d = deps([UUID_A], [UUID_A]);
    const ids = await resolveMentionTargets(
      d.userProfiles,
      d.conversations,
      'cid',
      'напиши @Анна и a@b.by, склонения без чипа не считаются',
      AUTHOR,
    );
    expect(ids).toEqual([]);
    expect(d.conversations.listMembersPage).not.toHaveBeenCalled();
  });

  it('нет участников — справочник не читается', async () => {
    const d = deps([], []);
    const ids = await resolveMentionTargets(
      d.userProfiles,
      d.conversations,
      'cid',
      `@[А](user:${UUID_A})`,
      AUTHOR,
    );
    expect(ids).toEqual([]);
    expect(d.userProfiles.filterActiveUserIds).not.toHaveBeenCalled();
  });
});

describe('addMentionWatchers', () => {
  it('упомянутые становятся наблюдателями, автор — нет', async () => {
    const upsert = vi.fn(async () => undefined);
    await addMentionWatchers(
      { upsert } as never,
      'tx' as never,
      'root',
      [UUID_A, AUTHOR, UUID_B],
      AUTHOR,
    );
    expect(upsert).toHaveBeenCalledTimes(2);
    expect(upsert).toHaveBeenCalledWith('root', UUID_A, 'mentioned', 'tx', undefined);
    expect(upsert).toHaveBeenCalledWith('root', UUID_B, 'mentioned', 'tx', undefined);
  });

  it('при наличии upsertMany добавляет упомянутых одним батч-запросом без дублей и автора (#1753)', async () => {
    const upsert = vi.fn(async () => undefined);
    const upsertMany = vi.fn(async () => undefined);
    await addMentionWatchers(
      { upsert, upsertMany } as never,
      'tx' as never,
      'root',
      [UUID_A, AUTHOR, UUID_B, UUID_A],
      AUTHOR,
      10n,
    );
    expect(upsert).not.toHaveBeenCalled();
    expect(upsertMany).toHaveBeenCalledWith('root', [UUID_A, UUID_B], 'mentioned', 'tx', 9n);
  });

  it('при передаче messageSeq ставит стартовый watermark seq - 1 (#1677)', async () => {
    const upsert = vi.fn(async () => undefined);
    await addMentionWatchers({ upsert } as never, 'tx' as never, 'root', [UUID_A], AUTHOR, 10n);
    expect(upsert).toHaveBeenCalledWith('root', UUID_A, 'mentioned', 'tx', 9n);
  });

  it('при передаче initialLastReadSeqOverride использует его вместо seq - 1 (#1677)', async () => {
    const upsert = vi.fn(async () => undefined);
    await addMentionWatchers({ upsert } as never, 'tx' as never, 'root', [UUID_A], AUTHOR, 5n, 25n);
    expect(upsert).toHaveBeenCalledWith('root', UUID_A, 'mentioned', 'tx', 25n);
  });

  it('«Все» (#224): разворачивается во всех активных участников кроме автора', async () => {
    const d = deps([UUID_A, UUID_B], [UUID_A, UUID_B]);
    const ids = await resolveMentionTargets(
      d.userProfiles,
      d.conversations,
      'cid',
      '@[Все](user:all) — планёрка',
      AUTHOR,
    );
    expect(ids.sort()).toEqual([UUID_A, UUID_B]);
  });

  it('«Все» поглощает индивидуальные токены того же сообщения (#224)', async () => {
    const d = deps([UUID_A, UUID_B], [UUID_A, UUID_B]);
    const ids = await resolveMentionTargets(
      d.userProfiles,
      d.conversations,
      'cid',
      `@[Б](user:${UUID_B}) @[Все](user:all)`,
      AUTHOR,
    );
    expect(ids.sort()).toEqual([UUID_A, UUID_B]);
  });

  it('«Все» без активных участников — пусто; автор исключается', async () => {
    const d = deps([UUID_A], []);
    const empty = await resolveMentionTargets(
      d.userProfiles,
      d.conversations,
      'cid',
      '@[Все](user:all)',
      AUTHOR,
    );
    expect(empty).toEqual([]);
  });

  it('«Все» в беседе > 200 участников читает полный состав через listMembers (#1753)', async () => {
    const members = Array.from(
      { length: 250 },
      (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    );
    const active = [...members, AUTHOR];
    const listMembers = vi.fn(async () =>
      active.map((userId) => ({ userId, role: 'member', joinedAt: new Date() })),
    );
    const listMembersPage = vi.fn(async () => []);
    const filterActiveUserIds = vi.fn(async (ids: string[]) => ids);

    const ids = await resolveMentionTargets(
      { filterActiveUserIds },
      { listMembersPage, listMembers },
      'cid',
      '@[Все](user:all) — важное объявление',
      AUTHOR,
    );

    expect(listMembers).toHaveBeenCalledWith(['cid'], undefined);
    expect(listMembersPage).not.toHaveBeenCalled();
    expect(ids).toHaveLength(250);
    expect(ids).not.toContain(AUTHOR);
  });
});

describe('everMentionedFromMatches (#440)', () => {
  it('не-участники не попадают, @Все сохраняется сентинелом без разворота', () => {
    const result = everMentionedFromMatches(
      `@[А](user:${UUID_A}) @[Неучастник](user:${UUID_C}) @[Автор](user:${AUTHOR}) @[Все](user:all)`,
      AUTHOR,
      [UUID_A],
    );
    expect(result).toEqual([MENTION_ALL_ID, UUID_A]);
  });

  it('если упомянут только не-участник и автор — возвращает пустой массив', () => {
    const result = everMentionedFromMatches(
      `@[Неучастник](user:${UUID_C}) @[Автор](user:${AUTHOR})`,
      AUTHOR,
      [],
    );
    expect(result).toEqual([]);
  });
});

describe('resolveMentionNonMembers (#440)', () => {
  it('возвращает активных не-участников, исключает участников, автора, @Все и деактивированных', async () => {
    // UUID_A — участник (активный); UUID_B — не-участник (деактивированный);
    // UUID_C — не-участник (активный); AUTHOR — автор; @Все — сентинел.
    const d = deps([UUID_A], [UUID_A, UUID_C, AUTHOR]);
    const refs = await resolveMentionNonMembers(
      d.userProfiles,
      d.conversations,
      'cid',
      `@[А](user:${UUID_A}) @[Уволен](user:${UUID_B}) @[Неучастник](user:${UUID_C}) @[Повтор](user:${UUID_C}) @[Автор](user:${AUTHOR}) @[Все](user:all)`,
      AUTHOR,
    );
    expect(refs).toEqual([
      { id: UUID_C, displayName: `Пользователь ${UUID_C.slice(0, 4)}`, avatarUrl: null },
    ]);
  });

  it('не читает участников и профили при упоминании только @Все и автора', async () => {
    const d = deps([UUID_A], [UUID_A]);
    const refs = await resolveMentionNonMembers(
      d.userProfiles,
      d.conversations,
      'cid',
      `@[Все](user:all) @[Автор](user:${AUTHOR})`,
      AUTHOR,
    );
    expect(refs).toEqual([]);
    expect(d.conversations.listMembersPage).not.toHaveBeenCalled();
    expect(d.userProfiles.filterActiveUserIds).not.toHaveBeenCalled();
    expect(d.userProfiles.findRefs).not.toHaveBeenCalled();
  });

  it('не запрашивает активность и профили, если все упомянутые — уже участники беседы', async () => {
    const d = deps([UUID_A, UUID_B], [UUID_A, UUID_B]);
    const refs = await resolveMentionNonMembers(
      d.userProfiles,
      d.conversations,
      'cid',
      `@[А](user:${UUID_A}) @[Б](user:${UUID_B})`,
      AUTHOR,
    );
    expect(refs).toEqual([]);
    expect(d.userProfiles.filterActiveUserIds).not.toHaveBeenCalled();
    expect(d.userProfiles.findRefs).not.toHaveBeenCalled();
  });
});
