import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_NOTIFICATION_CATEGORIES } from '@nodus/contracts';
import type { Prisma } from '../../generated/prisma/client.js';

import type { PrismaService } from '../../core/database/prisma.service.js';
import { NotificationsRepository } from './notifications.repository.js';

/** Текст SQL без лишних пробелов (Prisma.Sql.sql — шаблон с `?`/`$n`). */
function sqlText(query: Prisma.Sql): string {
  return query.sql.replace(/\s+/g, ' ').trim();
}

function makeRepo(prisma: Partial<Record<'$queryRaw' | '$executeRaw', unknown>>) {
  return new NotificationsRepository(
    prisma as unknown as PrismaService,
    { messageAliveGuard: vi.fn() } as never,
    { findRefs: vi.fn(async () => []) } as never,
  );
}

describe('NotificationsRepository.upsertSettings', () => {
  it('частичный патч — один INSERT … ON CONFLICT DO UPDATE с COALESCE, без чтения перед записью', async () => {
    const $queryRaw = vi.fn(async () => [
      {
        dnd_enabled: true,
        dnd_start: '23:00',
        dnd_end: '07:00',
        sound_enabled: true,
        sound_preset: 'nodus',
      },
    ]);
    const repo = makeRepo({ $queryRaw });

    const result = await repo.upsertSettings('00000000-0000-4000-8000-000000000001', {
      dndEnabled: true,
    });

    expect($queryRaw).toHaveBeenCalledTimes(1); // нет read-modify-write
    const query = ($queryRaw.mock.calls[0] as unknown as [Prisma.Sql])[0];
    const text = sqlText(query);
    expect(text).toMatch(/INSERT INTO notification_settings/);
    expect(text).toMatch(/ON CONFLICT \(user_id\) DO UPDATE SET/);
    expect(text).toMatch(/dnd_start = COALESCE\(.+::text, notification_settings\.dnd_start\)/);
    expect(text).toMatch(/RETURNING dnd_enabled, dnd_start, dnd_end/);
    // поля вне патча уходят NULL-ами → COALESCE берёт текущее значение строки
    expect(query.values).toEqual(expect.arrayContaining([true, null]));
    // ответ — итоговая строка из БД, а не локальная склейка
    expect(result).toEqual({
      dndEnabled: true,
      dndStart: '23:00',
      dndEnd: '07:00',
      pauseUntil: null,
      categories: DEFAULT_NOTIFICATION_CATEGORIES,
      soundEnabled: true,
      soundPreset: 'nodus',
    });
  });

  it('поддерживает обновление pauseUntil и частичный merge categories в одном SQL (#2021)', async () => {
    const pause = new Date('2026-12-29T18:00:00.000Z');
    const $queryRaw = vi.fn(async () => [
      {
        dnd_enabled: true,
        dnd_start: '22:00',
        dnd_end: '08:00',
        pause_until: pause,
        categories: { direct: { bell: true, push: false } },
        sound_enabled: true,
        sound_preset: 'nodus',
      },
    ]);
    const repo = makeRepo({ $queryRaw });

    const result = await repo.upsertSettings('00000000-0000-4000-8000-000000000001', {
      pauseUntil: pause.toISOString(),
      categories: { direct: { bell: true, push: false } },
    });

    expect($queryRaw).toHaveBeenCalledTimes(1);
    const text = sqlText(($queryRaw.mock.calls[0] as unknown as [Prisma.Sql])[0]);
    expect(text).toMatch(/jsonb_build_object/);
    expect(result.pauseUntil).toBe(pause.toISOString());
    expect(result.categories.direct).toEqual({ bell: true, push: false });
    expect(result.categories.tasks).toEqual({ bell: true, push: true });
  });
});

describe('NotificationsRepository.stopRepeats (#770)', () => {
  const USER = '00000000-0000-4000-8000-000000000001';
  const CONV = '00000000-0000-4000-8000-0000000000c1';

  it('прочтение по беседе ограничено watermark-ом source_seq <= upToSeq', async () => {
    const $executeRaw = vi.fn(async () => 2);
    const repo = makeRepo({ $executeRaw });

    await repo.stopRepeats(USER, { conversationId: CONV, upToSeq: 41 });

    const query = ($executeRaw.mock.calls[0] as unknown as [Prisma.Sql])[0];
    const text = sqlText(query);
    expect(text).toMatch(/source_id = .+::uuid AND source_seq <= .+::bigint/);
    expect(query.values).toEqual(expect.arrayContaining([CONV, 41n]));
    expect(text).toMatch(/priority = 'urgent'/);
    expect(text).toMatch(/repeats_stopped_at IS NULL/);
  });

  it('реакция по сообщению и ответ автора — без границы seq (весь скоуп)', async () => {
    const $executeRaw = vi.fn(async () => 1);
    const repo = makeRepo({ $executeRaw });

    await repo.stopRepeats(USER, { messageId: '00000000-0000-4000-8000-0000000000ff' });
    await repo.stopRepeats(USER, { conversationId: CONV });

    const byMessage = sqlText(($executeRaw.mock.calls[0] as unknown as [Prisma.Sql])[0]);
    const byConversation = sqlText(($executeRaw.mock.calls[1] as unknown as [Prisma.Sql])[0]);
    expect(byMessage).toMatch(/message_id = .+::uuid/);
    expect(byConversation).toMatch(/source_id = .+::uuid/);
    expect(byConversation).not.toMatch(/source_seq/);
  });
});

describe('NotificationsRepository.archiveStaleLow', () => {
  it('батчами: цикл, пока батч полный; сумма архивированного', async () => {
    const $executeRaw = vi
      .fn()
      .mockResolvedValueOnce(1_000)
      .mockResolvedValueOnce(1_000)
      .mockResolvedValueOnce(17);
    const repo = makeRepo({ $executeRaw });

    const total = await repo.archiveStaleLow(7);

    expect(total).toBe(2_017);
    expect($executeRaw).toHaveBeenCalledTimes(3);
    const text = sqlText(($executeRaw.mock.calls[0] as [Prisma.Sql])[0]);
    expect(text).toMatch(/WITH batch AS \( SELECT id FROM notifications/);
    expect(text).toMatch(/LIMIT .+ FOR UPDATE SKIP LOCKED/);
    expect(text).toMatch(/UPDATE notifications SET read_at = now\(\) FROM batch/);
    // граница возраста одна на весь проход
    const cutoffs = $executeRaw.mock.calls.map((c) =>
      ((c as [Prisma.Sql])[0].values.find((v) => v instanceof Date) as Date).getTime(),
    );
    expect(new Set(cutoffs).size).toBe(1);
  });

  it('нечего архивировать — один запрос, ноль', async () => {
    const $executeRaw = vi.fn().mockResolvedValue(0);
    await expect(makeRepo({ $executeRaw }).archiveStaleLow(7)).resolves.toBe(0);
    expect($executeRaw).toHaveBeenCalledTimes(1);
  });
});

describe('NotificationsRepository: пакетные методы (#1278)', () => {
  const U1 = '00000000-0000-4000-8000-000000000011';
  const U2 = '00000000-0000-4000-8000-000000000012';
  const N1 = '00000000-0000-4000-8000-000000000021';
  const N2 = '00000000-0000-4000-8000-000000000022';

  it('readSettingsBatch дедупит userIds, пропускает пустой список и маппит строки', async () => {
    const $queryRaw = vi.fn(async () => [
      {
        user_id: U1,
        dnd_enabled: true,
        dnd_start: '22:00',
        dnd_end: '08:00',
        sound_enabled: false,
        sound_preset: 'knock',
      },
    ]);
    const repo = makeRepo({ $queryRaw });

    expect((await repo.readSettingsBatch([])).size).toBe(0);
    expect($queryRaw).not.toHaveBeenCalled();

    const map = await repo.readSettingsBatch([U1, U2, U1]);
    expect($queryRaw).toHaveBeenCalledTimes(1);
    const query = ($queryRaw.mock.calls[0] as unknown as [Prisma.Sql])[0];
    expect(query.values).toEqual([[U1, U2]]);
    expect(map.get(U1)).toEqual({
      dndEnabled: true,
      dndStart: '22:00',
      dndEnd: '08:00',
      pauseUntil: null,
      categories: DEFAULT_NOTIFICATION_CATEGORIES,
      soundEnabled: false,
      soundPreset: 'knock',
    });
    expect(map.has(U2)).toBe(false);
  });

  it('recordDeliveriesBatch пишет через UNNEST (3 bind-параметра) и пропускает пустой батч', async () => {
    const $executeRaw = vi.fn(async () => 2);
    const repo = makeRepo({ $executeRaw });

    await repo.recordDeliveriesBatch([]);
    expect($executeRaw).not.toHaveBeenCalled();

    await repo.recordDeliveriesBatch([
      { notificationId: N1, channel: 'ws', attempt: 0 },
      { notificationId: N2, channel: 'ws', attempt: 0 },
    ]);
    expect($executeRaw).toHaveBeenCalledTimes(1);
    const query = ($executeRaw.mock.calls[0] as unknown as [Prisma.Sql])[0];
    expect(sqlText(query)).toMatch(/FROM UNNEST/);
    expect(query.values).toEqual([
      [N1, N2],
      ['ws', 'ws'],
      [0, 0],
    ]);
  });
});

describe('NotificationsRepository: subject_title и умный поиск (#1626, #2021)', () => {
  it('поиск ?q= использует умный поиск по preview, urgent_text, subject_title, conversation_title и ФИО автора, а toDtos возвращает subjectTitle', async () => {
    const BORIS_ID = '00000000-0000-4000-8000-0000000000b1';
    const row = {
      id: '00000000-0000-4000-8000-000000000031',
      seq: 77n,
      user_id: '00000000-0000-4000-8000-000000000011',
      priority: 'high',
      kind: 'action.deadline',
      source_type: 'task',
      source_id: '00000000-0000-4000-8000-000000000041',
      source_seq: 0n,
      rule_id: null,
      actor_id: BORIS_ID,
      preview: 'Истёк срок · был до 14.12 18:00',
      subject_title: 'Разработать платформу NormaCore',
      urgent_text: null,
      conversation_id: null,
      conversation_title: null,
      message_id: null,
      thread_root_id: null,
      created_at: new Date('2026-12-16T10:00:00.000Z'),
      read_at: null,
      ack_at: null,
      repeats_stopped_at: null,
    };
    const $queryRaw = vi.fn(async () => [row]);
    const searchAllByDisplayName = vi.fn(async (q: string) =>
      q === 'бор' ? [{ id: BORIS_ID, displayName: 'Борис Ночной', avatarUrl: null }] : [],
    );
    const repo = new NotificationsRepository(
      { $queryRaw } as unknown as PrismaService,
      { messageAliveGuard: vi.fn() } as never,
      { findRefs: vi.fn(async () => []), searchAllByDisplayName } as never,
    );

    const page = await repo.list('00000000-0000-4000-8000-000000000011', {
      filter: 'attention',
      q: 'Бор NormaCore',
      limit: 50,
    });
    const query = ($queryRaw.mock.calls[0] as unknown as [Prisma.Sql])[0];
    const listSql = sqlText(query);
    expect(searchAllByDisplayName).toHaveBeenCalledWith('бор', 200);
    expect(listSql).toMatch(/replace\(lower\(COALESCE\(preview, ''\)\), 'ё', 'е'\) LIKE/);
    expect(listSql).toMatch(/replace\(lower\(COALESCE\(urgent_text, ''\)\), 'ё', 'е'\) LIKE/);
    expect(listSql).toMatch(/replace\(lower\(COALESCE\(subject_title, ''\)\), 'ё', 'е'\) LIKE/);
    expect(listSql).toMatch(
      /replace\(lower\(COALESCE\(conversation_title, ''\)\), 'ё', 'е'\) LIKE/,
    );
    expect(listSql).toMatch(/actor_id = ANY\(.+::uuid\[\]\)/);
    expect(query.values).toContainEqual([BORIS_ID]);
    expect(page.rows).toHaveLength(1);

    const dtos = await repo.toDtos(page.rows);
    expect(dtos[0]?.subjectTitle).toBe('Разработать платформу NormaCore');
  });
});

describe('NotificationsRepository.summary (#1967)', () => {
  const USER = '00000000-0000-4000-8000-000000000011';

  it('считает urgent/high/medium/low и mentions одним SQL-запросом с FILTER', async () => {
    const $queryRaw = vi.fn(async () => [
      { urgent: 5n, high: 33n, medium: 24n, low: 2n, mentions: 10n, tasks: 12n, task_chats: 4n },
    ]);
    const repo = makeRepo({ $queryRaw });

    const result = await repo.summary(USER);

    expect($queryRaw).toHaveBeenCalledTimes(1);
    const query = ($queryRaw.mock.calls[0] as unknown as [Prisma.Sql])[0];
    const text = sqlText(query);
    expect(text).toMatch(/FILTER \(WHERE priority = 'urgent'\) AS urgent/);
    expect(text).toMatch(/FILTER \(WHERE priority = 'high'\) AS high/);
    expect(text).toMatch(/FILTER \(WHERE priority = 'medium'\) AS medium/);
    expect(text).toMatch(/FILTER \(WHERE priority = 'low'\) AS low/);
    expect(text).toMatch(/FILTER \(WHERE kind = 'chat\.mention'\) AS mentions/);
    expect(text).toMatch(/FILTER \(WHERE kind = 'chat\.task_message'\) AS task_chats/);
    expect(text).toMatch(/read_at IS NULL/);
    expect(result).toEqual({
      urgent: 5,
      high: 33,
      medium: 24,
      low: 2,
      mentions: 10,
      tasks: 12,
      taskChats: 4,
    });
  });

  it('возвращает нули при пустом результате выборки', async () => {
    const $queryRaw = vi.fn(async () => []);
    const repo = makeRepo({ $queryRaw });

    await expect(repo.summary(USER)).resolves.toEqual({
      urgent: 0,
      high: 0,
      medium: 0,
      low: 0,
      mentions: 0,
      tasks: 0,
      taskChats: 0,
    });
  });

  it('markReadBySourceKinds помечает устаревшие kinds прочитанными и дедупит user_id (#2021)', async () => {
    const $queryRaw = vi.fn(async () => [{ user_id: USER }, { user_id: USER }]);
    const repo = makeRepo({ $queryRaw });

    const affected = await repo.markReadBySourceKinds(
      'task',
      '00000000-0000-4000-8000-000000000041',
      ['action.deadline', 'task.deadline_soon'],
    );
    expect(affected).toEqual([USER]);
    expect(
      await repo.markReadBySourceKinds('task', '00000000-0000-4000-8000-000000000041', []),
    ).toEqual([]);
  });
});
