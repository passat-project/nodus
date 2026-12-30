import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS, DIRECTORY_EVENTS } from '@nodus/contracts';

import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { SystemMessageService } from '../system/system-message.service.js';
import {
  CompanyChatHandlerRunner,
  CompanyUserActivatedChatHandler,
  CompanyUserCreatedChatHandler,
  CompanyUserDeactivatedChatHandler,
  CompanyUserDeletedChatHandler,
} from './company-chats.handlers.js';
import { CompanyChatsRepository } from './company-chats.repository.js';
import { CompanyChatsService } from './company-chats.service.js';

const USER_ID = '00000000-0000-4000-8000-000000000001';
const ADMIN_ID = '00000000-0000-4000-8000-000000000002';
const GEN_ID = '00000000-0000-4000-8000-000000000101';
const NEWS_ID = '00000000-0000-4000-8000-000000000102';

function makeServiceDeps() {
  const repo = {
    findExisting: vi.fn(),
    findOrCreateAll: vi.fn(),
    lockAll: vi.fn(async () => undefined),
    hasOwner: vi.fn(async () => true),
    addMissingMembersAtHead: vi.fn(),
    removeMember: vi.fn(),
  } as unknown as CompanyChatsRepository;
  const tx = {} as never;
  const txRunner = {
    run: vi.fn(async (fn: (client: never) => Promise<unknown>) => fn(tx)),
  } as unknown as TransactionRunner;
  const eventBus = { emit: vi.fn(async () => undefined) } as unknown as EventBus;
  const systemMessages = {
    post: vi.fn(async () => undefined),
    postInTx: vi.fn(async () => true),
  } as unknown as SystemMessageService;
  const userProfiles = {
    filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
    listActiveIds: vi.fn(async () => [ADMIN_ID, USER_ID]),
    findFirstActiveAdminId: vi.fn(async () => ADMIN_ID),
    findExportProfiles: vi.fn(async () => [
      {
        id: USER_ID,
        displayName: 'Гринюк (Ермакович) Анна',
        positionName: 'Инженер',
        departmentName: 'Отдел №1',
      },
    ]),
  } as unknown as UserProfileReader;
  const service = new CompanyChatsService(repo, txRunner, eventBus, systemMessages, userProfiles);
  return { repo, eventBus, systemMessages, userProfiles, service };
}

describe('CompanyChatsService', () => {
  it('пропускает неактивного (invited) сотрудника при handleUserJoined', async () => {
    const { repo, systemMessages, userProfiles, service } = makeServiceDeps();
    vi.mocked(userProfiles.filterActiveUserIds).mockResolvedValueOnce([]);

    await service.handleUserJoined(USER_ID, ADMIN_ID, 'ev-1');

    expect(repo.findOrCreateAll).not.toHaveBeenCalled();
    expect(systemMessages.postInTx).not.toHaveBeenCalled();
  });

  it('не выдаёт роль owner рядовому сотруднику при отсутствии администратора портала', async () => {
    const { repo, userProfiles, service } = makeServiceDeps();
    vi.mocked(userProfiles.findFirstActiveAdminId!).mockResolvedValueOnce(null);
    vi.mocked(repo.findOrCreateAll).mockResolvedValueOnce([
      {
        id: GEN_ID,
        systemKey: 'company_general',
        type: 'group',
        title: 'Общий чат',
        createdBy: USER_ID,
        created: true,
      },
    ]);
    vi.mocked(repo.hasOwner).mockResolvedValueOnce(false);
    vi.mocked(repo.addMissingMembersAtHead).mockResolvedValueOnce([USER_ID]);

    await service.handleUserJoined(USER_ID, null, 'ev-no-admin');

    expect(repo.addMissingMembersAtHead).toHaveBeenCalledWith(
      expect.anything(),
      GEN_ID,
      [
        { userId: USER_ID, role: 'member' },
        { userId: ADMIN_ID, role: 'member' },
      ],
      true,
    );
  });

  it('создаёт отсутствующие чаты, зачисляет активных и шлёт тихое приветствие только в Общий чат', async () => {
    const { repo, eventBus, systemMessages, service } = makeServiceDeps();
    vi.mocked(repo.findOrCreateAll).mockResolvedValueOnce([
      {
        id: GEN_ID,
        systemKey: 'company_general',
        type: 'group',
        title: 'Общий чат',
        createdBy: USER_ID,
        created: true,
      },
      {
        id: NEWS_ID,
        systemKey: 'company_news',
        type: 'project_channel',
        title: 'Новости компании',
        createdBy: USER_ID,
        created: false,
      },
    ]);
    vi.mocked(repo.hasOwner).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    vi.mocked(repo.addMissingMembersAtHead)
      .mockResolvedValueOnce([USER_ID, ADMIN_ID])
      .mockResolvedValueOnce([USER_ID]);

    await service.handleUserJoined(USER_ID, ADMIN_ID, 'ev-join-1');

    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CHAT_EVENTS.CONVERSATION_CREATED,
      expect.objectContaining({ conversationId: GEN_ID, memberIds: [USER_ID, ADMIN_ID] }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CHAT_EVENTS.MEMBER_ADDED,
      expect.objectContaining({ conversationId: NEWS_ID, userIds: [USER_ID] }),
      expect.anything(),
    );
    expect(systemMessages.postInTx).toHaveBeenCalledTimes(1);
    expect(systemMessages.postInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        conversationId: GEN_ID,
        suffix: 'company_member_joined',
        block: expect.objectContaining({
          kind: 'system',
          event: 'company_member_joined',
          userName: 'Гринюк (Ермакович) Анна',
        }),
      }),
    );
  });

  it('удаляет сотрудника при handleUserLeft без системного сообщения', async () => {
    const { repo, eventBus, systemMessages, service } = makeServiceDeps();
    vi.mocked(repo.findExisting).mockResolvedValueOnce([
      {
        id: GEN_ID,
        systemKey: 'company_general',
        type: 'group',
        title: 'Общий чат',
        createdBy: ADMIN_ID,
        created: false,
      },
      {
        id: NEWS_ID,
        systemKey: 'company_news',
        type: 'project_channel',
        title: 'Новости компании',
        createdBy: ADMIN_ID,
        created: false,
      },
    ]);
    vi.mocked(repo.removeMember).mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await service.handleUserLeft(USER_ID, ADMIN_ID);

    expect(eventBus.emit).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CHAT_EVENTS.MEMBER_REMOVED,
      { conversationId: GEN_ID, userId: USER_ID, actorId: ADMIN_ID },
      expect.anything(),
    );
    expect(systemMessages.postInTx).not.toHaveBeenCalled();
  });
});

describe('CompanyChatHandlerRunner и обработчики событий', () => {
  it('уважает фича-флаг chat, валидирует userId и проксирует вызовы в сервис', async () => {
    const service = {
      handleUserJoined: vi.fn(async () => undefined),
      handleUserLeft: vi.fn(async () => undefined),
    } as unknown as CompanyChatsService;
    const featureFlags = {
      isEnabled: vi.fn(async () => false),
    } as unknown as FeatureFlagService;
    const runner = new CompanyChatHandlerRunner(service, featureFlags);

    await runner.run('joined', {
      id: 'e1',
      type: DIRECTORY_EVENTS.USER_CREATED,
      actorId: ADMIN_ID,
      aggregateId: USER_ID,
      aggregateType: 'user',
      createdAt: new Date().toISOString(),
      payload: { userId: USER_ID },
    });
    expect(service.handleUserJoined).not.toHaveBeenCalled();

    vi.mocked(featureFlags.isEnabled).mockResolvedValue(true);
    await new CompanyUserCreatedChatHandler(runner).handle({
      id: 'e2',
      type: DIRECTORY_EVENTS.USER_CREATED,
      actorId: ADMIN_ID,
      aggregateId: USER_ID,
      aggregateType: 'user',
      createdAt: new Date().toISOString(),
      payload: { userId: USER_ID },
    });
    await new CompanyUserActivatedChatHandler(runner).handle({
      id: 'e3',
      type: DIRECTORY_EVENTS.USER_ACTIVATED,
      actorId: ADMIN_ID,
      aggregateId: USER_ID,
      aggregateType: 'user',
      createdAt: new Date().toISOString(),
      payload: {},
    });
    await new CompanyUserDeactivatedChatHandler(runner).handle({
      id: 'e4',
      type: DIRECTORY_EVENTS.USER_DEACTIVATED,
      actorId: ADMIN_ID,
      aggregateId: USER_ID,
      aggregateType: 'user',
      createdAt: new Date().toISOString(),
      payload: { userId: USER_ID },
    });
    await new CompanyUserDeletedChatHandler(runner).handle({
      id: 'e5',
      type: DIRECTORY_EVENTS.USER_DELETED,
      actorId: ADMIN_ID,
      aggregateId: USER_ID,
      aggregateType: 'user',
      createdAt: new Date().toISOString(),
      payload: { userId: USER_ID },
    });

    expect(service.handleUserJoined).toHaveBeenCalledTimes(1);
    expect(service.handleUserLeft).toHaveBeenCalledTimes(2);
  });
});

describe('CompanyChatsRepository', () => {
  it('выполняет findExisting, findOrCreateAll (вкл. adopt news), lockAll, hasOwner, addMissingMembersAtHead и removeMember', async () => {
    const repo = new CompanyChatsRepository();
    const tx = {
      $queryRaw: vi.fn(),
      $executeRaw: vi.fn(async () => 1),
    };

    // findExisting
    tx.$queryRaw.mockResolvedValueOnce([
      {
        id: GEN_ID,
        system_key: 'company_general',
        type: 'group',
        title: null,
        created_by: ADMIN_ID,
      },
    ]);
    const existing = await repo.findExisting(tx as never);
    expect(existing[0]?.id).toBe(GEN_ID);

    // findOrCreateAll: company_news adopted, company_general inserted
    tx.$queryRaw
      .mockResolvedValueOnce([]) // findBySystemKey(news) -> null
      .mockResolvedValueOnce([
        {
          id: NEWS_ID,
          system_key: 'company_news',
          type: 'project_channel',
          title: 'Новости компании',
          created_by: ADMIN_ID,
        },
      ]) // adoptExistingNewsChannel -> row
      .mockResolvedValueOnce([]) // findBySystemKey(general) -> null
      .mockResolvedValueOnce([
        {
          id: GEN_ID,
          system_key: 'company_general',
          type: 'group',
          title: 'Общий чат',
          created_by: ADMIN_ID,
        },
      ]); // INSERT RETURNING
    const all = await repo.findOrCreateAll(tx as never, ADMIN_ID);
    expect(all.map((c) => c.id)).toEqual([GEN_ID, NEWS_ID]);

    // lockAll & hasOwner
    tx.$queryRaw.mockResolvedValueOnce([]);
    await repo.lockAll(tx as never, [GEN_ID, NEWS_ID]);
    await repo.lockAll(tx as never, []);
    tx.$queryRaw.mockResolvedValueOnce([{ exists: true }]);
    expect(await repo.hasOwner(tx as never, GEN_ID)).toBe(true);

    // addMissingMembersAtHead
    expect(await repo.addMissingMembersAtHead(tx as never, GEN_ID, [])).toEqual([]);
    tx.$queryRaw.mockResolvedValueOnce([{ user_id: USER_ID }]);
    expect(
      await repo.addMissingMembersAtHead(tx as never, GEN_ID, [
        { userId: USER_ID, role: 'member' },
      ]),
    ).toEqual([USER_ID]);

    // removeMember (found & not found): дополнительно чистит unread_message_reactions (#1845)
    tx.$queryRaw.mockResolvedValueOnce([]);
    expect(await repo.removeMember(tx as never, GEN_ID, USER_ID)).toBe(false);
    tx.$queryRaw.mockResolvedValueOnce([{ user_id: USER_ID }]);
    expect(await repo.removeMember(tx as never, GEN_ID, USER_ID)).toBe(true);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(4);
  });
});
