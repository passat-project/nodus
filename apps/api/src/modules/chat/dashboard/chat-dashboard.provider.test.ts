import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import { ChatDashboardProvider } from './chat-dashboard.provider.js';

const viewer: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'user@nodus.local',
  displayName: 'Сотрудник',
  permissions: [],
};

const CHANNEL_ID = '00000000-0000-4000-8000-00000000c001';

/** Фабрика BI-провайдера чата с моками Prisma, флагов и профилей. */
function makeProvider(options?: {
  enabled?: boolean;
  channels?: unknown[];
  foundChannel?: unknown;
  messages?: unknown[];
}) {
  const prisma = {
    conversation: {
      findMany: vi.fn().mockResolvedValue(options?.channels ?? []),
      findFirst: vi.fn().mockResolvedValue(options?.foundChannel ?? null),
    },
    message: {
      findMany: vi.fn().mockResolvedValue(options?.messages ?? []),
    },
  } as unknown as PrismaService;
  const flags = {
    isEnabled: vi.fn().mockResolvedValue(options?.enabled ?? true),
  } as unknown as FeatureFlagService;
  const profiles = {
    findRefs: vi.fn().mockResolvedValue([{ id: 'u1', displayName: 'Редактор', avatarUrl: null }]),
  } as unknown as UserProfileReader;
  return { provider: new ChatDashboardProvider(prisma, flags, profiles), prisma };
}

/** Юнит-тесты BI-провайдера `chat` (#1201): только открытые каналы компании, лента и защита приватных бесед (I8). */
describe('ChatDashboardProvider (#1201)', () => {
  it('возвращает module_disabled и пустой список каналов при выключенном флаге chat', async () => {
    const { provider } = makeProvider({ enabled: false });
    expect(await provider.listOpenChannels(viewer)).toEqual([]);
    const res = await provider.execute({ kind: 'news_feed', channelId: null, limit: 5 }, viewer);
    expect(res.status).toBe('module_disabled');
  });

  it('listOpenChannels фильтрует строго открытые общекорпоративные каналы (projectId=null, visibility=open)', async () => {
    const { provider, prisma } = makeProvider({
      channels: [
        { id: CHANNEL_ID, title: 'Новости компании', _count: { members: 168 } },
        { id: 'c-empty-title', title: null, _count: { members: 2 } },
      ],
    });
    const list = await provider.listOpenChannels(viewer);
    expect(list).toEqual([{ id: CHANNEL_ID, title: 'Новости компании', memberCount: 168 }]);
    expect(prisma.conversation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { type: 'project_channel', projectId: null, visibility: 'open' },
      }),
    );
  });

  it('возвращает channel_unavailable, если указанный канал приватный/проектный или не существует (I8)', async () => {
    const { provider, prisma } = makeProvider({ foundChannel: null });
    const res = await provider.execute(
      { kind: 'news_feed', channelId: CHANNEL_ID, limit: 5 },
      viewer,
    );
    expect(res.status).toBe('channel_unavailable');
    expect(prisma.conversation.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: CHANNEL_ID, type: 'project_channel', projectId: null, visibility: 'open' },
      }),
    );
  });

  it('отдаёт последние текстовые посты с гидратированными авторами и счётчиком вложений', async () => {
    const { provider } = makeProvider({
      foundChannel: { id: CHANNEL_ID, title: 'Новости компании' },
      messages: [
        {
          id: 'm-1',
          seq: BigInt(42),
          text: 'Доброе утро, коллеги!',
          textFormat: 'plain',
          authorId: 'u1',
          createdAt: new Date('2026-12-02T08:00:00.000Z'),
          _count: { attachments: 2 },
        },
        {
          id: 'm-2',
          seq: BigInt(41),
          text: '**Срочный** ++отчёт++ {c:red}готов{/c}',
          textFormat: 'markdown',
          authorId: 'u1',
          createdAt: new Date('2026-12-02T07:55:00.000Z'),
          _count: { attachments: 0 },
        },
      ],
    });

    const res = await provider.execute(
      { kind: 'news_feed', channelId: CHANNEL_ID, limit: 5 },
      viewer,
    );
    expect(res.status).toBe('ok');
    expect(res.data).toMatchObject({
      kind: 'news_feed',
      channelId: CHANNEL_ID,
      channelTitle: 'Новости компании',
      items: [
        {
          id: 'm-1',
          seq: 42,
          text: 'Доброе утро, коллеги!',
          author: { id: 'u1', displayName: 'Редактор' },
          attachmentCount: 2,
        },
        {
          id: 'm-2',
          seq: 41,
          text: 'Срочный отчёт готов',
          author: { id: 'u1', displayName: 'Редактор' },
          attachmentCount: 0,
        },
      ],
    });
  });
});
