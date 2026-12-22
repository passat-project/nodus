import { vi, type Mock } from 'vitest';

import { DEFAULT_CONVERSATION_PERMISSIONS } from '../permissions.js';
import { ConversationMembersService } from './conversation-members.service.js';
import { ConversationsService } from './conversations.service.js';

/** Общие константы тестов состава и прав беседы (#186, #195). */
export const CONV = '00000000-0000-4000-8000-000000000001';
export const OWNER = '00000000-0000-4000-8000-000000000011';
export const ADMIN = '00000000-0000-4000-8000-000000000012';
export const MEMBER = '00000000-0000-4000-8000-000000000013';
export const PEER = '00000000-0000-4000-8000-000000000014';
export const PEER2 = '00000000-0000-4000-8000-000000000015';
export const TX = 'tx-handle';
export const JOINED = new Date('2026-09-01T09:00:00Z');

/** Создаёт мок строки участия для указанного пользователя и роли. */
export function membershipOf(userId: string, role: string) {
  return {
    conversationId: CONV,
    userId,
    role,
    lastReadSeq: 0n,
    lastReadAt: null,
    lastFeedReadSeq: 0n,
    lastFeedReadAt: null,
    joinedAt: JOINED,
    pinned: false,
    muted: false,
    snoozed: false,
    hidden: false,
  };
}

/** Создаёт мок репозиториев беседы для юнит-тестов. */
function makeRepo() {
  return {
    findMembership: vi.fn(),
    findTypeAndPermissions: vi.fn(
      async (): Promise<{
        id: string;
        type: string;
        projectId: string | null;
        systemKey?: string | null;
        permissions: typeof DEFAULT_CONVERSATION_PERMISSIONS;
      }> => ({
        id: CONV,
        type: 'group',
        projectId: null,
        permissions: DEFAULT_CONVERSATION_PERMISSIONS,
      }),
    ),
    findListItem: vi.fn(),
    listMembers: vi.fn(async () => [
      membershipOf(OWNER, 'owner'),
      membershipOf(ADMIN, 'admin'),
      membershipOf(MEMBER, 'member'),
    ]),
    listMembersPage: vi.fn(
      async (): Promise<Array<{ userId: string; role: string; joinedAt: Date }>> => [],
    ),
    countMembers: vi.fn(async () => 3),
    lockConversation: vi.fn(),
    addMembers: vi.fn(async (_cid: string, ids: string[]) => ids),
    updateMemberRole: vi.fn(async () => true),
    removeMember: vi.fn(async () => true),
    updateTitle: vi.fn(async () => true),
    updateAvatar: vi.fn(async () => true),
  };
}

/** Создаёт мок порта справочника пользователей. */
function makeProfileReader() {
  return {
    findRefs: vi.fn(async (ids: string[]) =>
      ids.map((id) => ({ id, displayName: `Имя ${id}`, avatarUrl: null })),
    ),
    searchByDisplayName: vi.fn(
      async (): Promise<Array<{ id: string; displayName: string; avatarUrl: string | null }>> => [],
    ),
    findMentionMatches: vi.fn(async () => []),
    filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
  };
}

/** Тип мока репозиториев беседы для переиспользования в тестах. */
export interface TestConversationRepo {
  findMembership: Mock;
  findTypeAndPermissions: Mock<
    () => Promise<{
      id: string;
      type: string;
      projectId: string | null;
      systemKey?: string | null;
      permissions: typeof DEFAULT_CONVERSATION_PERMISSIONS;
    }>
  >;
  findListItem: Mock;
  listMembers: Mock;
  listMembersPage: Mock<() => Promise<Array<{ userId: string; role: string; joinedAt: Date }>>>;
  countMembers: Mock;
  lockConversation: Mock;
  addMembers: Mock;
  updateMemberRole: Mock;
  removeMember: Mock;
  updateTitle: Mock;
  updateAvatar: Mock;
}

/** Тип мока порта справочника пользователей для переиспользования в тестах. */
export interface TestProfileReader {
  findRefs: Mock;
  searchByDisplayName: Mock<
    () => Promise<Array<{ id: string; displayName: string; avatarUrl: string | null }>>
  >;
  findMentionMatches: Mock;
  filterActiveUserIds: Mock;
}

/** Тип результата фабрики `makeServices`. */
export interface TestMemberServices {
  repo: TestConversationRepo;
  eventBus: { emit: Mock };
  avatars: { process: Mock };
  conversations: ConversationsService;
  members: ConversationMembersService;
  userProfiles: TestProfileReader;
}

/** Собирает тестируемые сервисы `ConversationsService` и `ConversationMembersService` с моками. */
export function makeServices(): TestMemberServices {
  const repo = makeRepo();
  repo.findListItem.mockResolvedValue({ id: CONV });
  const items = {
    toItem: vi.fn(async (row: { id: string }) => ({ id: row.id })),
    toItems: vi.fn(),
  };
  const txRunner = { run: vi.fn((cb: (tx: string) => unknown) => cb(TX)) };
  const eventBus = { emit: vi.fn() };
  const avatars = { process: vi.fn(async () => ({ fileId: 'file-1' })) };
  const userProfiles = makeProfileReader();
  const conversations = new ConversationsService(
    repo as never,
    repo as never,
    repo as never,
    repo as never,
    items as never,
    txRunner as never,
    eventBus as never,
    avatars as never,
    userProfiles as never,
    { isDecider: vi.fn(async () => false) } as never,
    { searchIds: vi.fn(async () => []) } as never,
  );
  const members = new ConversationMembersService(
    repo as never,
    repo as never,
    repo as never,
    items as never,
    txRunner as never,
    eventBus as never,
    userProfiles as never,
  );
  return { repo, eventBus, avatars, conversations, members, userProfiles };
}
