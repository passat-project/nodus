import { Inject, Injectable } from '@nestjs/common';
import {
  stripMentionTokens,
  stripRichTextToPlain,
  type AuthUser,
  type DashboardOpenChannel,
  type DashboardSourceKind,
  type NewsFeedItem,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { DashboardSourceProvider } from '../../../core/ports/dashboard-source.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';

/**
 * BI-провайдер модуля `chat` (#1201, ADR-0058): список открытых общих каналов
 * (`type = 'project_channel'`, `projectId = null`, `visibility = 'open'`) и
 * лента последних публикаций выбранного канала новостей. Приватные чаты,
 * закрытые группы и каналы проектов никогда не раскрываются (I8).
 */
@Injectable()
export class ChatDashboardProvider implements DashboardSourceProvider {
  readonly dashboardSourceKind: DashboardSourceKind = 'chat';

  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
  ) {}

  async isAvailable(): Promise<boolean> {
    return this.flags.isEnabled('chat');
  }

  /** Открытые общекорпоративные каналы мессенджера для выбора в виджете новостей (#1686). */
  async listOpenChannels(actor: AuthUser): Promise<DashboardOpenChannel[]> {
    void actor;
    if (!(await this.isAvailable())) return [];
    const deactivatedIds = this.profiles.listDeactivatedIds
      ? await this.profiles.listDeactivatedIds()
      : [];
    const channels = await this.prisma.conversation.findMany({
      where: {
        type: 'project_channel',
        projectId: null,
        visibility: 'open',
      },
      select: {
        id: true,
        title: true,
        _count: {
          select: {
            members:
              deactivatedIds.length > 0 ? { where: { userId: { notIn: deactivatedIds } } } : true,
          },
        },
      },
      orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { title: 'asc' }],
      take: 50,
    });
    return channels
      .filter((ch): ch is typeof ch & { title: string } => Boolean(ch.title))
      .map((ch) => ({
        id: ch.id,
        title: ch.title,
        memberCount: ch._count.members,
      }));
  }

  async execute(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    const generatedAt = new Date().toISOString();
    if (!(await this.isAvailable())) {
      return { status: 'module_disabled', generatedAt, data: null };
    }
    if (query.kind !== 'news_feed') {
      return { status: 'empty', generatedAt, data: null };
    }

    // Если канал не выбран — автоматически берём первый открытый канал компании.
    const channel = query.channelId
      ? await this.prisma.conversation.findFirst({
          where: {
            id: query.channelId,
            type: 'project_channel',
            projectId: null,
            visibility: 'open',
          },
          select: { id: true, title: true },
        })
      : await this.prisma.conversation.findFirst({
          where: {
            type: 'project_channel',
            projectId: null,
            visibility: 'open',
          },
          select: { id: true, title: true },
          orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { title: 'asc' }],
        });

    void actor; // открытый корпоративный канал доступен каждому сотруднику
    if (!channel) {
      return {
        status: 'channel_unavailable',
        generatedAt,
        data: { kind: 'news_feed', channelId: null, channelTitle: null, items: [] },
      };
    }

    const messages = await this.prisma.message.findMany({
      where: {
        conversationId: channel.id,
        deletedAt: null,
        obliterated: false,
        threadRootId: null,
        kind: 'text',
      },
      select: {
        id: true,
        seq: true,
        text: true,
        textFormat: true,
        authorId: true,
        createdAt: true,
        _count: { select: { attachments: true } },
      },
      orderBy: [{ seq: 'desc' }],
      take: query.limit,
    });

    if (messages.length === 0) {
      return {
        status: 'empty',
        generatedAt,
        data: {
          kind: 'news_feed',
          channelId: channel.id,
          channelTitle: channel.title ?? 'Новости',
          items: [],
        },
      };
    }

    const authorIds = [...new Set(messages.map((m) => m.authorId))];
    const refs = await this.profiles.findRefs(authorIds);
    const refMap = new Map(refs.map((r) => [r.id, r]));

    const items: NewsFeedItem[] = messages.map((m) => ({
      id: m.id,
      seq: Number(m.seq),
      // Виджет новостей на Главной показывает плоский текст — очищаем разметку (#720).
      text: m.textFormat === 'markdown' ? stripRichTextToPlain(m.text) : stripMentionTokens(m.text),
      author: refMap.get(m.authorId) ?? {
        id: m.authorId,
        displayName: 'Сотрудник',
        avatarUrl: null,
      },
      createdAt: m.createdAt.toISOString(),
      attachmentCount: m._count.attachments,
    }));

    return {
      status: 'ok',
      generatedAt,
      data: {
        kind: 'news_feed',
        channelId: channel.id,
        channelTitle: channel.title ?? 'Новости',
        items,
      },
    };
  }
}
