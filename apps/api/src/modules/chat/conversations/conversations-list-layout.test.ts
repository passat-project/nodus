import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListConversationsQuery } from '@nodus/contracts';

import { encodeCursor } from '../../../core/pagination/cursor.util.js';
import { DEFAULT_CONVERSATION_PERMISSIONS } from '../permissions.js';
import { ConversationsService } from './conversations.service.js';
import type { ConversationListRow } from './conversations-list.select.js';

const TX = 'tx-handle';

function makeListRow(overrides: Partial<ConversationListRow> = {}): ConversationListRow {
  return {
    id: 'conv-1',
    type: 'group',
    title: 'nod',
    description: null,
    visibility: 'closed',
    permissions: DEFAULT_CONVERSATION_PERMISSIONS,
    avatar_file_id: null,
    task_id: null,
    project_id: null,
    letter_id: null,
    node_id: null,
    entity_closed: false,
    last_message_at: new Date('2026-09-24T10:00:00Z'),
    last_activity_at: new Date('2026-09-24T10:00:00Z'),
    role: 'owner',
    pinned: false,
    muted: false,
    snoozed: false,
    hidden: false,
    following: true,
    draft_text: null,
    draft_revision: null,
    draft_updated_at: null,
    unread_count: 0,
    unread_urgent: 0,
    unread_important: 0,
    unread_normal: 0,
    unread_quiet: 0,
    my_last_read_seq: 0n,
    lm_id: null,
    lm_seq: null,
    lm_author_id: null,
    lm_client_message_id: null,
    lm_text: null,
    lm_urgent: null,
    lm_reply_to_id: null,
    lm_reply_snapshot: null,
    lm_thread_root_id: null,
    lm_fwd_conversation_id: null,
    lm_fwd_message_id: null,
    lm_fwd_author_id: null,
    lm_fwd_thread_root_id: null,
    lm_edited_at: null,
    lm_deleted_at: null,
    lm_created_at: null,
    ...overrides,
  };
}

describe('ConversationsService.list — автосмена раскладки (#1807)', () => {
  const repo = {
    listForUser: vi.fn(),
    findListItem: vi.fn(),
    findListItemAsReader: vi.fn(),
    findTaskId: vi.fn(),
    findMembership: vi.fn(),
    findOrCreateDirect: vi.fn(),
    createGroup: vi.fn(),
    updateMemberSettings: vi.fn(),
    listMembers: vi.fn(),
    putDraft: vi.fn(),
  };
  const taskChat = {
    isDecider: vi.fn(async () => false),
    searchIds: vi.fn(async () => [] as string[]),
  };
  const letterChat = { searchIds: vi.fn(async () => [] as string[]) };
  const items = { toItem: vi.fn(), toItems: vi.fn() };
  const txRunner = { run: vi.fn((cb: (tx: string) => unknown) => cb(TX)) };
  const eventBus = { emit: vi.fn() };
  const avatars = { process: vi.fn() };
  const userProfiles = {
    findRefs: vi.fn(),
    filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
    searchByDisplayName: vi.fn(),
    findMentionMatches: vi.fn(),
  };

  let service: ConversationsService;

  beforeEach(() => {
    vi.clearAllMocks();
    items.toItems.mockImplementation(async (rows: { id: string }[]) =>
      rows.map((row: { id: string }) => ({ id: row.id })),
    );
    repo.listMembers.mockResolvedValue([]);
    userProfiles.findRefs.mockResolvedValue([]);
    userProfiles.searchByDisplayName.mockResolvedValue([]);
    service = new ConversationsService(
      repo as never,
      repo as never,
      repo as never,
      repo as never,
      items as never,
      txRunner as never,
      eventBus as never,
      avatars as never,
      userProfiles as never,
      taskChat as never,
      letterChat as never,
    );
  });

  it('обычный успешный поиск → ровно 1 вызов без fallback-повтора', async () => {
    repo.listForUser.mockResolvedValue([makeListRow({ id: 'c1' })]);

    const page = await service.list('me-1', { limit: 20, search: 'nod' } as ListConversationsQuery);

    expect(page.items).toEqual([{ id: 'c1' }]);
    expect(repo.listForUser).toHaveBeenCalledTimes(1);
    expect(userProfiles.searchByDisplayName).toHaveBeenCalledTimes(1);
    expect(taskChat.searchIds).toHaveBeenCalledTimes(1);
    expect(letterChat.searchIds).toHaveBeenCalledTimes(1);
  });

  it('пустая выдача по исходной раскладке → fallback переключённой раскладкой находит беседу', async () => {
    repo.listForUser
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([makeListRow({ id: 'c-nod' })]);

    const page = await service.list('me-1', { limit: 20, search: 'тщв' } as ListConversationsQuery);

    expect(page.items).toEqual([{ id: 'c-nod' }]);
    expect(userProfiles.searchByDisplayName).toHaveBeenNthCalledWith(1, 'тщв', 100);
    expect(userProfiles.searchByDisplayName).toHaveBeenNthCalledWith(2, 'nod', 100);
    expect(repo.listForUser).toHaveBeenNthCalledWith(
      2,
      'me-1',
      expect.objectContaining({ searchTitle: 'nod' }),
    );
  });

  it('2-я страница (cursor): при наличии бесед по исходному запросу fallback блокируется через probe (limit=1)', async () => {
    const cursor = encodeCursor({
      at: '2026-09-24T10:00:00.000Z',
      id: '11111111-1111-4111-8111-111111111111',
    });
    repo.listForUser
      .mockResolvedValueOnce([]) // 2-я страница по исходному запросу — конец списка
      .mockResolvedValueOnce([makeListRow({ id: 'c-first' })]); // probe с limit=1, cursor=undefined находит исходную беседу

    const page = await service.list('me-1', {
      limit: 20,
      cursor,
      search: 'тщв',
    } as ListConversationsQuery);

    expect(page.items).toEqual([]);
    expect(repo.listForUser).toHaveBeenCalledTimes(2);
    expect(repo.listForUser).toHaveBeenNthCalledWith(
      2,
      'me-1',
      expect.objectContaining({ limit: 1, cursor: undefined, searchTitle: 'тщв' }),
    );
  });
});
