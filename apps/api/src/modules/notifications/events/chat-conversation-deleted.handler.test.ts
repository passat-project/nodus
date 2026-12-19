import { describe, expect, it, vi } from 'vitest';
import type { DomainEvent } from '@nodus/contracts';

import type { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { NotificationsService } from '../notifications.service.js';
import { ChatConversationDeletedNotifyHandler } from './chat-conversation-deleted.handler.js';

describe('ChatConversationDeletedNotifyHandler', () => {
  it('удаляет уведомления источника conversation, когда флаг notifications включён', async () => {
    const purgeBySource = vi.fn().mockResolvedValue(undefined);
    const isEnabled = vi.fn().mockResolvedValue(true);
    const handler = new ChatConversationDeletedNotifyHandler(
      { purgeBySource } as unknown as NotificationsService,
      { isEnabled } as unknown as FeatureFlagService,
    );

    await handler.handle({
      payload: { conversationId: 'conv-1' },
    } as DomainEvent<{ conversationId?: string }>);

    expect(purgeBySource).toHaveBeenCalledWith('conversation', 'conv-1');
  });

  it('ничего не делает при выключенном фичефлаге notifications', async () => {
    const purgeBySource = vi.fn().mockResolvedValue(undefined);
    const isEnabled = vi.fn().mockResolvedValue(false);
    const handler = new ChatConversationDeletedNotifyHandler(
      { purgeBySource } as unknown as NotificationsService,
      { isEnabled } as unknown as FeatureFlagService,
    );

    await handler.handle({
      payload: { conversationId: 'conv-1' },
    } as DomainEvent<{ conversationId?: string }>);

    expect(purgeBySource).not.toHaveBeenCalled();
  });

  it('игнорирует событие без строкового conversationId', async () => {
    const purgeBySource = vi.fn().mockResolvedValue(undefined);
    const isEnabled = vi.fn().mockResolvedValue(true);
    const handler = new ChatConversationDeletedNotifyHandler(
      { purgeBySource } as unknown as NotificationsService,
      { isEnabled } as unknown as FeatureFlagService,
    );

    await handler.handle({
      payload: {},
    } as DomainEvent<{ conversationId?: string }>);

    expect(purgeBySource).not.toHaveBeenCalled();
  });
});
