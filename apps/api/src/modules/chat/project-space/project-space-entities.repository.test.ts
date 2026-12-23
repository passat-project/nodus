import { describe, expect, it, vi } from 'vitest';
import { NO_PROJECT_SPACE_ID } from '@nodus/contracts';

import { ProjectSpaceEntitiesRepository } from './project-space-entities.repository.js';
import { queryUnreadSummaryForUser } from '../conversations/conversations-unread.helper.js';
import { ProjectSpaceRepository } from './project-space.repository.js';
import { noProjectPoolSql } from './project-space-no-project-feed.query.js';
import { ProjectSpaceController } from './project-space.controller.js';
import {
  aggregateVaultCounts,
  countForVaultType,
  ProjectVaultRepository,
} from './project-vault.repository.js';

const USER = '00000000-0000-4000-8000-000000000001';
const PROJ = '00000000-0000-4000-8000-000000000011';

describe('ProjectSpaceEntitiesRepository, ProjectVaultRepository & Controller (#1510)', () => {
  it('ProjectSpaceEntitiesRepository маппит агрегат, сводку, список бесед и ленту «Без проекта»', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([
        {
          unread_urgent: 1,
          unread_important: 2,
          unread_normal: 3,
          unread_quiet: 4,
          last_activity_at: new Date('2026-12-14T10:00:00Z'),
          has_open_or_unread: true,
          has_any: true,
          has_letters: true,
        },
      ])
      .mockResolvedValueOnce([
        {
          conversation_id: 'c-1',
          conversation_type: 'task',
          task_id: 't-1',
          letter_id: null,
          node_id: null,
          author_id: USER,
          text: 'Текст',
          kind: 'text',
          created_at: new Date('2026-12-14T10:00:00Z'),
          has_attachments: false,
        },
      ])
      .mockResolvedValueOnce([
        {
          tasks_urgent: 0,
          tasks_important: 2,
          tasks_normal: 1,
          tasks_quiet: 0,
          letters_urgent: 0,
          letters_important: 0,
          letters_normal: 3,
          letters_quiet: 0,
          has_letters: true,
          pinned: true,
          muted: false,
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 'c-2',
          kind: 'task',
          conversation_id: 'c-2',
          project_id: null,
          task_id: 't-2',
          letter_id: null,
          entity_closed: false,
          at: new Date('2026-12-14T11:00:00Z'),
          total_replies_count: 1,
          following: true,
          unread_urgent: 0,
          unread_important: 1,
          unread_normal: 0,
          unread_quiet: 0,
        },
      ]);

    const repo = new ProjectSpaceEntitiesRepository({ $queryRaw: queryRaw } as never);

    const agg = await repo.noProjectAggregate(USER, [PROJ]);
    expect(agg.unread).toEqual({ urgent: 1, important: 2, normal: 3, quiet: 4 });
    expect(agg.lastPreview?.conversationId).toBe('c-1');

    const summary = await repo.spaceSummary(USER, PROJ, []);
    expect(summary.tasksUnread.important).toBe(2);
    expect(summary.lettersUnread.normal).toBe(3);

    expect(
      await repo.listEntityConversations({
        userId: USER,
        projectId: null,
        memberProjectIds: [PROJ],
        kind: 'task',
        searchIds: [],
        includeClosed: false,
        unreadOnly: true,
        offset: 0,
        limit: 20,
      }),
    ).toEqual([]);

    await repo.listEntityConversations({
      userId: USER,
      projectId: PROJ,
      memberProjectIds: [],
      kind: 'letter',
      searchIds: ['l-1'],
      includeClosed: false,
      unreadOnly: true,
      offset: 0,
      limit: 20,
    });

    const feedRows = await repo.listNoProjectFeedCandidates({
      userId: USER,
      memberProjectIds: [],
      limit: 20,
      cursor: { at: '2026-12-14T12:00:00.000Z', id: PROJ },
    });
    expect(feedRows).toHaveLength(1);
    expect(feedRows[0]?.unread.important).toBe(1);
  });

  it('noProjectPoolSql сохраняет fail-closed при null и NULL-безопасен для внепроектных задач (3VL)', async () => {
    const sqlOf = (q: { strings: readonly string[] }) => q.strings.join('?');
    // При непустом списке скрытых секретных проектов внепроектные задачи (c.project_id IS NULL) не отбрасываются 3VL.
    const withHidden = sqlOf(noProjectPoolSql([PROJ], ['00000000-0000-4000-8000-000000000099']));
    expect(withHidden).toContain(
      "c.type <> 'task' OR c.project_id IS NULL OR NOT (c.project_id = ANY(",
    );

    // При null (ProjectReader недоступен) действует fail-closed во всех методах репозитория (без схлопывания через ?? []).
    const queryRaw = vi.fn().mockResolvedValue([]);
    const repo = new ProjectSpaceEntitiesRepository({ $queryRaw: queryRaw } as never);
    await repo.listEntityConversations({
      userId: USER,
      projectId: null,
      memberProjectIds: [PROJ],
      hiddenTaskProjectIds: null,
      kind: 'task',
      includeClosed: false,
      unreadOnly: false,
      offset: 0,
      limit: 20,
    });
    await repo.listNoProjectFeedCandidates({
      userId: USER,
      memberProjectIds: [PROJ],
      hiddenTaskProjectIds: null,
      limit: 20,
    });
    const listSql = sqlOf(queryRaw.mock.calls[0]![0] as { strings: readonly string[] });
    const feedSql = sqlOf(queryRaw.mock.calls[1]![0] as { strings: readonly string[] });
    expect(listSql).toContain("NOT (c.type = 'task' AND c.project_id IS NOT NULL)");
    expect(feedSql).toContain("NOT (c.type = 'task' AND c.project_id IS NOT NULL)");
  });

  it('ProjectVaultRepository вызывает SQL для непустых бесед, вложений всех типов и ссылок', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([
        {
          id: 'c-1',
          type: 'project_chat',
          task_id: null,
          letter_id: null,
          node_id: null,
          is_member: true,
          image_count: 1,
          video_count: 2,
          audio_count: 3,
          document_count: 4,
          link_count: 5,
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const repo = new ProjectVaultRepository({ $queryRaw: queryRaw } as never);

    expect(aggregateVaultCounts([])).toEqual({
      image: 0,
      video: 0,
      audio: 0,
      document: 0,
      link: 0,
    });
    const rows = await repo.findNonEmptyConversations(USER, PROJ);
    expect(aggregateVaultCounts(rows)).toEqual({
      image: 1,
      video: 2,
      audio: 3,
      document: 4,
      link: 5,
    });
    expect(countForVaultType(rows[0]!, 'link')).toBe(5);
    expect(countForVaultType(rows[0]!, 'video')).toBe(2);
    const cursor = { at: '2026-12-14T12:00:00.000Z', m: PROJ, o: 1 };
    await repo.listAttachments(['c-1'], 'image', 10, cursor);
    await repo.listAttachments(['c-1'], 'video', 10, null);
    await repo.listAttachments(['c-1'], 'audio', 10, null);
    await repo.listAttachments(['c-1'], 'document', 10, null);
    await repo.listLinks(['c-1'], 10, cursor);
    expect(queryRaw).toHaveBeenCalledTimes(6);
  });

  it('ProjectSpaceController делегирует новые маршруты в сервисы', async () => {
    const space = { feed: vi.fn().mockResolvedValue({ items: [], nextCursor: null }) };
    const entities = {
      spaceSummary: vi.fn().mockResolvedValue({}),
      listConversations: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
      noProjectFeed: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    };
    const vault = {
      list: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
      counts: vi.fn().mockResolvedValue({}),
    };
    const ctrl = new ProjectSpaceController(space as never, entities as never, vault as never);
    const actor = { id: USER, permissions: [] };

    await ctrl.spaceSummary(actor, PROJ);
    await ctrl.listConversations(actor, PROJ, {
      kind: 'task',
      limit: 20,
      includeClosed: false,
      unreadOnly: false,
    });
    await ctrl.feed(actor, NO_PROJECT_SPACE_ID, { limit: 20 });
    await ctrl.attachments(actor, PROJ, { type: 'link', limit: 20 });
    await ctrl.attachmentCounts(actor, PROJ);

    expect(entities.spaceSummary).toHaveBeenCalledWith(actor, PROJ);
    expect(entities.listConversations).toHaveBeenCalled();
    expect(entities.noProjectFeed).toHaveBeenCalled();
    expect(vault.list).toHaveBeenCalled();
    expect(vault.counts).toHaveBeenCalledWith(actor, PROJ);
  });

  it('агрегаты исключают unread_quiet закрытых задач и писем (без фантомной серой точки)', async () => {
    const sqlText = (call: unknown): string => {
      const q = call as { strings: readonly string[]; values: readonly unknown[] };
      const parts: string[] = [];
      for (let i = 0; i < q.strings.length; i += 1) {
        parts.push(q.strings[i] ?? '');
        const v = q.values[i];
        if (v && typeof v === 'object' && 'strings' in v) parts.push(sqlText(v));
      }
      return parts.join('');
    };
    const expectedGuard = "NOT (c.type IN ('task', 'letter') AND c.entity_closed = true)";
    const countGuard = (sql: string) => sql.split(expectedGuard).length - 1;

    const entitiesQuery = vi.fn().mockResolvedValue([]);
    const entitiesRepo = new ProjectSpaceEntitiesRepository({ $queryRaw: entitiesQuery } as never);
    await entitiesRepo.noProjectAggregate(USER, [PROJ]);
    await entitiesRepo.spaceSummary(USER, PROJ, []);
    expect(countGuard(sqlText(entitiesQuery.mock.calls[0]?.[0]))).toBe(1);
    expect(countGuard(sqlText(entitiesQuery.mock.calls[2]?.[0]))).toBe(2);

    const spaceQuery = vi.fn().mockResolvedValue([]);
    const spaceRepo = new ProjectSpaceRepository({ $queryRaw: spaceQuery } as never);
    await spaceRepo.projectListAggregates(USER, [PROJ]);
    expect(countGuard(sqlText(spaceQuery.mock.calls[0]?.[0]))).toBe(1);

    const summaryQuery = vi.fn().mockResolvedValue([]);
    await queryUnreadSummaryForUser({ $queryRaw: summaryQuery } as never, USER);
    expect(countGuard(sqlText(summaryQuery.mock.calls[0]?.[0]))).toBe(3);
  });
});
