import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../../../generated/prisma/client.js';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import { ConversationMembersRepository } from './conversation-members.repository.js';
import { UNREAD_BUCKETS_LATERAL } from './conversations-list.select.js';

function sqlText(query: Prisma.Sql): string {
  return query.sql.replace(/\s+/g, ' ').trim();
}

describe('Режимы тишины беседы и пробитие mute @упоминаниями (#2021)', () => {
  const CONV = '00000000-0000-4000-8000-0000000000c1';
  const USER = '00000000-0000-4000-8000-0000000000u1'.replace('u', 'a');

  it('updateMemberSettings нормализует muted=true, mutedUntil, muteMode=sound_only и полное включение', async () => {
    const $executeRaw = vi.fn(async () => 1);
    const repo = new ConversationMembersRepository({ $executeRaw } as unknown as PrismaService);

    await repo.updateMemberSettings(CONV, USER, { muted: true });
    expect(sqlText(($executeRaw.mock.calls[0] as unknown as [Prisma.Sql])[0])).toMatch(
      /muted = true, muted_until = NULL, mute_mode = 'all'/,
    );

    const until = '2026-12-29T22:00:00.000Z';
    await repo.updateMemberSettings(CONV, USER, { mutedUntil: until });
    expect(sqlText(($executeRaw.mock.calls[1] as unknown as [Prisma.Sql])[0])).toMatch(
      /muted = false, muted_until = .+::timestamptz, mute_mode = 'all'/,
    );

    await repo.updateMemberSettings(CONV, USER, { muteMode: 'sound_only' });
    expect(sqlText(($executeRaw.mock.calls[2] as unknown as [Prisma.Sql])[0])).toMatch(
      /muted = false, muted_until = NULL, mute_mode = 'sound_only'/,
    );

    await repo.updateMemberSettings(CONV, USER, { muted: false });
    expect(sqlText(($executeRaw.mock.calls[3] as unknown as [Prisma.Sql])[0])).toMatch(
      /muted = false, muted_until = NULL, mute_mode = 'all'/,
    );
  });

  it('UNREAD_BUCKETS_LATERAL использует 3 индексируемые ветки UNION ALL с short-circuit, пробитие mute и проверку conversation_id у reply', () => {
    const sql = sqlText(UNREAD_BUCKETS_LATERAL(USER));
    expect(sql).toContain('cm.muted_until IS NOT NULL AND cm.muted_until > now()');
    expect(sql).toContain("c.type = 'direct' AND NOT");
    expect(sql).toContain('UNION ALL');
    expect(sql).toContain('c.last_seq > cm.last_feed_read_seq');
    expect(sql).toContain('c.last_edit_notified_at IS NOT NULL');
    expect(sql).toContain('FROM thread_participants tp');
    expect(sql).toContain('rm.conversation_id = c.id');
  });
});
