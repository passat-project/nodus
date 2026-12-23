import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { encodeCursor } from '../../../core/pagination/cursor.util.js';
import { DEFAULT_CONVERSATION_PERMISSIONS } from '../permissions.js';
import { MAX_MEMBERS } from './conversation-members.service.js';
import {
  ADMIN,
  CONV,
  JOINED,
  makeServices,
  MEMBER,
  membershipOf,
  OWNER,
  PEER,
  PEER2,
  TX,
} from './conversation-members.test-helpers.js';

/**
 * Юнит-тесты состава каналов (с проектом и без), keyset-пагинации списка
 * участников и точного лимита 200 (вынесены из conversation-members.service.test.ts, I5).
 */

describe('канал: с проектом состав ведёт проект, без проекта — матрица прав (AUD-003)', () => {
  let s: ReturnType<typeof makeServices>;
  beforeEach(() => {
    s = makeServices();
    vi.clearAllMocks();
    s.repo.findMembership.mockResolvedValue(membershipOf(MEMBER, 'member'));
    s.userProfiles.filterActiveUserIds.mockResolvedValue([PEER]);
  });

  function asProjectChannel(projectId: string | null) {
    s.repo.findTypeAndPermissions.mockResolvedValue({
      id: CONV,
      type: 'project_channel',
      projectId,
      permissions: DEFAULT_CONVERSATION_PERMISSIONS,
    });
  }

  it('add в канал С проектом → VALIDATION_FAILED для любой роли, вставки нет', async () => {
    asProjectChannel('project-1');
    await expect(s.members.add(MEMBER, CONV, { userIds: [PEER] })).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
    expect(s.repo.addMembers).not.toHaveBeenCalled();
    expect(s.eventBus.emit).not.toHaveBeenCalled();
  });

  it('add в канал БЕЗ проекта — по матрице прав: участник добавляет (addMembers=member)', async () => {
    asProjectChannel(null);
    await s.members.add(MEMBER, CONV, { userIds: [PEER] });
    expect(s.repo.addMembers).toHaveBeenCalledWith(CONV, [PEER], TX);
    expect(s.eventBus.emit).toHaveBeenCalled();
  });

  it('ручное исключение из канала С проектом → VALIDATION_FAILED, удаления нет', async () => {
    asProjectChannel('project-1');
    s.repo.findMembership.mockImplementation(async (_cid: string, userId: string) =>
      userId === MEMBER ? membershipOf(MEMBER, 'admin') : membershipOf(PEER, 'member'),
    );
    await expect(s.members.remove(MEMBER, CONV, PEER)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
    expect(s.repo.removeMember).not.toHaveBeenCalled();
    expect(s.eventBus.emit).not.toHaveBeenCalled();
  });

  it('исключение из канала БЕЗ проекта — по матрице прав: admin снимает member', async () => {
    asProjectChannel(null);
    s.repo.findMembership.mockImplementation(async (_cid: string, userId: string) =>
      userId === MEMBER ? membershipOf(MEMBER, 'admin') : membershipOf(PEER, 'member'),
    );
    await s.members.remove(MEMBER, CONV, PEER);
    expect(s.repo.removeMember).toHaveBeenCalledWith(CONV, PEER, TX);
    expect(s.eventBus.emit).toHaveBeenCalled();
  });

  it('системный чат компании (systemKey !== null) блокирует add, remove и updateInfo (changeInfo) (#1590)', async () => {
    s.repo.findTypeAndPermissions.mockResolvedValue({
      id: CONV,
      type: 'project_channel',
      projectId: null,
      systemKey: 'company_news',
      permissions: DEFAULT_CONVERSATION_PERMISSIONS,
    });
    s.repo.findMembership.mockResolvedValue(membershipOf(MEMBER, 'owner'));

    await expect(s.members.add(MEMBER, CONV, { userIds: [PEER] })).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
    await expect(s.members.remove(MEMBER, CONV, PEER)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
    await expect(
      s.conversations.updateInfo(MEMBER, CONV, { title: 'Новое имя' }),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
  });
});

describe('участники: список (keyset-пагинация, поиск, видимость)', () => {
  let s: ReturnType<typeof makeServices>;
  beforeEach(() => {
    s = makeServices();
    vi.clearAllMocks();
    s.repo.findMembership.mockResolvedValue(membershipOf(MEMBER, 'member'));
  });

  it('страница с hasMore: обрезана до limit, nextCursor — последняя строка страницы с её рангом роли', async () => {
    s.repo.listMembersPage.mockResolvedValue([
      { userId: OWNER, role: 'owner', joinedAt: JOINED },
      { userId: ADMIN, role: 'admin', joinedAt: JOINED },
      { userId: MEMBER, role: 'member', joinedAt: JOINED },
    ]);
    const page = await s.members.list(MEMBER, CONV, { limit: 2 });
    expect(page.items.map((m) => m.user.id)).toEqual([OWNER, ADMIN]);
    expect(page.nextCursor).toBe(
      encodeCursor({ rank: 1, joinedAt: JOINED.toISOString(), userId: ADMIN }),
    );
  });

  it('конец списка (строк ≤ limit): nextCursor null', async () => {
    s.repo.listMembersPage.mockResolvedValue([{ userId: OWNER, role: 'owner', joinedAt: JOINED }]);
    const page = await s.members.list(MEMBER, CONV, { limit: 50 });
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
  });

  it('курсор запроса декодируется и уходит в репозиторий', async () => {
    const cursor = encodeCursor({ rank: 1, joinedAt: JOINED.toISOString(), userId: ADMIN });
    await s.members.list(MEMBER, CONV, { limit: 50, cursor });
    expect(s.repo.listMembersPage).toHaveBeenCalledWith(
      CONV,
      expect.objectContaining({
        cursor: { rank: 1, joinedAt: JOINED.toISOString(), userId: ADMIN },
      }),
    );
  });

  it('битый курсор → VALIDATION_FAILED (нет молчаливого сброса на первую страницу)', async () => {
    await expect(
      s.members.list(MEMBER, CONV, { limit: 50, cursor: 'мусор' }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  });

  it('поиск: имена резолвит порт справочника, фильтр id уходит в SQL', async () => {
    s.userProfiles.searchByDisplayName.mockResolvedValue([
      { id: PEER, displayName: 'Имя', avatarUrl: null },
    ]);
    await s.members.list(MEMBER, CONV, { limit: 50, search: 'Имя' });
    expect(s.userProfiles.searchByDisplayName).toHaveBeenCalledWith('Имя', MAX_MEMBERS);
    expect(s.repo.listMembersPage).toHaveBeenCalledWith(
      CONV,
      expect.objectContaining({ searchUserIds: [PEER] }),
    );
  });

  it('пустой результат поиска → фильтр пустого массива (ANY(∅) — пустая страница, не весь список)', async () => {
    s.userProfiles.searchByDisplayName.mockResolvedValue([]);
    const page = await s.members.list(MEMBER, CONV, { limit: 50, search: 'Нет таких' });
    expect(s.repo.listMembersPage).toHaveBeenCalledWith(
      CONV,
      expect.objectContaining({ searchUserIds: [] }),
    );
    expect(page.items).toEqual([]);
  });

  it('не-члену список не виден — 404 (не палить существование)', async () => {
    s.repo.findMembership.mockResolvedValue(null);
    await expect(s.members.list(MEMBER, CONV, { limit: 50 })).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });

  it('поиск с автосменой раскладки (#1807): успешный запрос — 1 вызов; 0 результатов → fallback', async () => {
    // Обычный успешный поиск — без повтора.
    s.userProfiles.searchByDisplayName.mockResolvedValueOnce([
      { id: PEER, displayName: 'Иванов', avatarUrl: null },
    ]);
    s.repo.listMembersPage.mockResolvedValueOnce([
      { userId: PEER, role: 'member', joinedAt: JOINED },
    ]);
    const direct = await s.members.list(MEMBER, CONV, { limit: 50, search: 'Иванов' });
    expect(direct.items.map((m) => m.user.id)).toEqual([PEER]);
    expect(s.userProfiles.searchByDisplayName).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    s.repo.findMembership.mockResolvedValue(membershipOf(MEMBER, 'member'));
    // Исходный запрос пуст → fallback по переключённой раскладке находит участника.
    s.userProfiles.searchByDisplayName
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: PEER2, displayName: 'Иванов', avatarUrl: null }]);
    s.repo.listMembersPage
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ userId: PEER2, role: 'member', joinedAt: JOINED }]);

    const fallback = await s.members.list(MEMBER, CONV, { limit: 50, search: 'Bdfyjd' });
    expect(fallback.items.map((m) => m.user.id)).toEqual([PEER2]);
    expect(s.userProfiles.searchByDisplayName).toHaveBeenNthCalledWith(1, 'Bdfyjd', MAX_MEMBERS);
    expect(s.userProfiles.searchByDisplayName).toHaveBeenNthCalledWith(2, 'Иванов', MAX_MEMBERS);
  });

  it('поиск участников с курсором (#1807): probe не пускает fallback при наличии записей по исходному запросу', async () => {
    const cursor = encodeCursor({ rank: 1, joinedAt: JOINED.toISOString(), userId: ADMIN });
    s.userProfiles.searchByDisplayName.mockResolvedValue([
      { id: PEER, displayName: 'Иванов', avatarUrl: null },
    ]);
    s.repo.listMembersPage
      .mockResolvedValueOnce([]) // конец 2-й страницы по исходному запросу
      .mockResolvedValueOnce([{ userId: PEER, role: 'member', joinedAt: JOINED }]); // probe limit=1

    const res = await s.members.list(MEMBER, CONV, { limit: 50, cursor, search: 'Bdfyjd' });
    expect(res.items).toEqual([]);
    expect(s.repo.listMembersPage).toHaveBeenCalledTimes(2);
    expect(s.repo.listMembersPage).toHaveBeenNthCalledWith(
      2,
      CONV,
      expect.objectContaining({ limit: 1, cursor: undefined }),
    );
  });
});

describe('участники: лимит 200 точный (перечёт в tx под блокировкой строки, #195)', () => {
  let s: ReturnType<typeof makeServices>;
  beforeEach(() => {
    s = makeServices();
    vi.clearAllMocks();
    s.repo.findMembership.mockResolvedValue(membershipOf(MEMBER, 'member'));
    s.userProfiles.filterActiveUserIds.mockResolvedValue([PEER, PEER2]);
    s.repo.listMembers.mockResolvedValue([]);
  });

  it('199 + 2 → CHAT_MEMBERS_LIMIT_REACHED: строка блокируется, вставки и события нет', async () => {
    const active199 = Array.from({ length: MAX_MEMBERS - 1 }, (_, i) => `u-${i}`);
    s.repo.listMembers.mockResolvedValue(active199.map((userId) => membershipOf(userId, 'member')));
    s.userProfiles.filterActiveUserIds.mockImplementation(async (ids: string[]) =>
      ids.filter((id) => id === PEER || id === PEER2 || active199.includes(id)),
    );
    await expect(s.members.add(MEMBER, CONV, { userIds: [PEER, PEER2] })).rejects.toMatchObject({
      code: ErrorCode.CHAT_MEMBERS_LIMIT_REACHED,
    });
    expect(s.repo.lockConversation).toHaveBeenCalledWith(CONV, TX);
    expect(s.repo.addMembers).not.toHaveBeenCalled();
    expect(s.eventBus.emit).not.toHaveBeenCalled();
  });

  it('199 + 1 = 200 — граница проходит: вставка и событие в той же tx', async () => {
    const active199 = Array.from({ length: MAX_MEMBERS - 1 }, (_, i) => `u-${i}`);
    s.repo.listMembers.mockResolvedValue(active199.map((userId) => membershipOf(userId, 'member')));
    s.userProfiles.filterActiveUserIds.mockImplementation(async (ids: string[]) =>
      ids.filter((id) => id === PEER || active199.includes(id)),
    );
    await s.members.add(MEMBER, CONV, { userIds: [PEER] });
    expect(s.repo.addMembers).toHaveBeenCalledWith(CONV, [PEER], TX);
    expect(s.eventBus.emit).toHaveBeenCalledWith(
      TX,
      'chat.member_added',
      expect.objectContaining({ userIds: [PEER] }),
      expect.anything(),
    );
  });
});
