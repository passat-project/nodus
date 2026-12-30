import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS } from '@nodus/contracts';

import { LetterChatService } from '../letter-chat/letter-chat.service.js';
import { TaskChatService } from '../task-chat/task-chat.service.js';
import { ConversationItemMapper } from './conversation-item.mapper.js';
import { ConversationMembersRepository } from './conversation-members.repository.js';
import {
  LIST_SELECT_AS_READER,
  UNREAD_BUCKETS_LATERAL,
  type ConversationListRow,
} from './conversations-list.select.js';
import { ConversationsService } from './conversations.service.js';

const USER = '00000000-0000-4000-8000-000000000001';
const OBSERVER = '00000000-0000-4000-8000-000000000002';
const CONV = '00000000-0000-4000-8000-000000000010';
const PROJ_OLD = '00000000-0000-4000-8000-000000000021';
const PROJ_SECRET = '00000000-0000-4000-8000-000000000099';

function sqlText(q: { strings: readonly string[] }): string {
  return q.strings.join('?');
}

describe('Регрессии бэкенд-багов и безопасности (#1510, #1511)', () => {
  it('LIST_SELECT_AS_READER проецирует cm.last_feed_read_seq, а UNREAD_BUCKETS_LATERAL разделяет корни и треды Канала', () => {
    const readerSql = sqlText(LIST_SELECT_AS_READER(USER, CONV));
    expect(readerSql).toContain('AS last_feed_read_seq');
    const lateralSql = sqlText(UNREAD_BUCKETS_LATERAL(USER));
    expect(lateralSql).toContain('cm.last_feed_read_seq');
    expect(lateralSql).toContain('tp.last_read_seq');
    expect(lateralSql).not.toContain('cm.snoozed');
  });

  it('ConversationMembersRepository.clearSnoozedForUser снимает snoozed только у указанного участника (#1960)', async () => {
    const executeRaw = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    const repo = new ConversationMembersRepository({ $executeRaw: executeRaw } as never);
    await expect(repo.clearSnoozedForUser(CONV, USER)).resolves.toBe(true);
    const sql = sqlText(executeRaw.mock.calls[0]![0] as { strings: readonly string[] });
    expect(sql).toContain('SET snoozed = false');
    expect(sql).toContain('user_id');
    expect(sql).toContain('AND snoozed');
    await expect(repo.clearSnoozedForUser(CONV, USER)).resolves.toBe(false);
  });

  it('ConversationsService.setFollowing пишет following и эмитит USER_STATE_CHANGED в одной транзакции', async () => {
    const txToken = { txId: 'single-tx' };
    const setFollowing = vi.fn().mockResolvedValue(true);
    const emit = vi.fn().mockResolvedValue(undefined);
    const findMembership = vi.fn().mockResolvedValue({ role: 'member' });
    const findTypeAndPermissions = vi
      .fn()
      .mockResolvedValue({ type: 'project_node', permissions: {} });
    const service = new ConversationsService(
      { findMembership, findTypeAndPermissions } as never,
      {} as never,
      { setFollowing } as never,
      {} as never,
      {} as never,
      { run: vi.fn((fn: (tx: unknown) => unknown) => fn(txToken)) } as never,
      { emit } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const res = await service.setFollowing(USER, CONV, false);
    expect(res).toEqual({ following: false });
    expect(findMembership).toHaveBeenCalledWith(CONV, USER, txToken);
    expect(findTypeAndPermissions).toHaveBeenCalledWith(CONV, txToken);
    expect(setFollowing).toHaveBeenCalledWith(CONV, USER, false, txToken);
    expect(emit).toHaveBeenCalledWith(
      txToken,
      CHAT_EVENTS.USER_STATE_CHANGED,
      { userId: USER, conversationId: CONV },
      { actorId: USER, aggregateType: 'conversation', aggregateId: CONV },
    );
  });

  it('ConversationItemMapper фильтрует секретные проекты через ProjectReader.refsFor и fail-closed без него', async () => {
    const row = {
      id: CONV,
      type: 'letter',
      title: null,
      avatar_file_id: null,
      role: 'member',
      permissions: {},
      draft_text: null,
      draft_revision: null,
      draft_updated_at: null,
      visibility: null,
      description: null,
      project_id: PROJ_SECRET,
      node_id: null,
      task_id: null,
      letter_id: 'l-1',
      last_activity_at: null,
      unread_count: 0,
      unread_urgent: 0,
      unread_important: 0,
      unread_normal: 0,
      unread_quiet: 0,
      following: true,
      entity_closed: false,
      my_last_read_seq: 0,
      pinned: false,
      muted: false,
      snoozed: false,
      hidden: false,
      lm_id: null,
    } as unknown as ConversationListRow;

    const makeMapper = (projectReader?: { refsFor: ReturnType<typeof vi.fn> }) =>
      new ConversationItemMapper(
        { toDtos: vi.fn().mockResolvedValue([]) } as never,
        { fileContentUrl: vi.fn() } as never,
        { findRefs: vi.fn().mockResolvedValue([]) } as never,
        { refs: vi.fn().mockResolvedValue([]) } as never,
        { refs: vi.fn().mockResolvedValue([]) } as never,
        {
          refs: vi
            .fn()
            .mockResolvedValue([{ id: PROJ_SECRET, name: 'Секрет', code: 'SEC', color: 'pink' }]),
        } as never,
        projectReader as never,
      );

    // С ProjectReader: refsFor вернул [] — секретный проект скрыт.
    const withReader = makeMapper({ refsFor: vi.fn().mockResolvedValue([]) });
    const [item1] = await withReader.toItems([row], {
      viewerId: USER,
      viewerPermissions: [],
      members: [],
    });
    expect(item1?.project).toBeNull();

    // Без ProjectReader: fail-closed для letter/task — секретный проект также не раскрывается.
    const withoutReader = makeMapper(undefined);
    const [item2] = await withoutReader.toItems([row], { viewerId: USER, members: [] });
    expect(item2?.project).toBeNull();
  });

  it('TaskChatService и LetterChatService фильтруют аудиторию PROJECT_ACTIVITY пересечением с ростером проекта', async () => {
    const emitTask = vi.fn().mockResolvedValue(undefined);
    const projects = {
      roster: vi.fn(async (pid: string) =>
        pid === PROJ_SECRET
          ? { managerId: USER, memberIds: [] }
          : { managerId: USER, memberIds: [OBSERVER] },
      ),
    };
    const taskService = new TaskChatService(
      {
        find: vi.fn().mockResolvedValue(CONV),
        syncEntityState: vi.fn().mockResolvedValue({ changed: true, previousProjectId: PROJ_OLD }),
        members: vi.fn().mockResolvedValue([USER, OBSERVER]),
      } as never,
      { run: vi.fn((fn: (tx: unknown) => unknown) => fn('tx')) } as never,
      { emit: emitTask } as never,
      {
        projectIdAndClosed: vi.fn().mockResolvedValue({ projectId: PROJ_SECRET, closed: false }),
      } as never,
      projects as never,
    );
    await taskService.syncEntityState('t-1', USER);
    // Для секретного проекта OBSERVER не получает PROJECT_ACTIVITY!
    expect(emitTask).toHaveBeenCalledWith(
      'tx',
      CHAT_EVENTS.PROJECT_ACTIVITY,
      { projectId: PROJ_SECRET, conversationId: CONV, audience: [USER] },
      { actorId: USER, aggregateType: 'project', aggregateId: PROJ_SECRET },
    );

    const emitLetter = vi.fn().mockResolvedValue(undefined);
    const letterService = new LetterChatService(
      {
        find: vi.fn().mockResolvedValue(CONV),
        syncEntityState: vi.fn().mockResolvedValue({ changed: true, previousProjectId: PROJ_OLD }),
        members: vi.fn().mockResolvedValue([USER, OBSERVER]),
      } as never,
      { run: vi.fn((fn: (tx: unknown) => unknown) => fn('tx')) } as never,
      { emit: emitLetter } as never,
      {
        projectIdAndClosed: vi.fn().mockResolvedValue({ projectId: PROJ_SECRET, closed: false }),
      } as never,
      projects as never,
    );
    await letterService.syncEntityState('l-1', USER);
    expect(emitLetter).toHaveBeenCalledWith(
      'tx',
      CHAT_EVENTS.PROJECT_ACTIVITY,
      { projectId: PROJ_SECRET, conversationId: CONV, audience: [USER] },
      { actorId: USER, aggregateType: 'project', aggregateId: PROJ_SECRET },
    );
  });
});
