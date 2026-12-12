import { describe, expect, it, vi } from 'vitest';
import {
  FILE_EVENTS,
  NOTIFICATION_EVENTS,
  type DomainEvent,
  type FileStorageNoticePayload,
} from '@nodus/contracts';

import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { NotificationsRepository } from '../notifications.repository.js';
import { FileStorageNoticeHandler } from './file-storage-notice.handler.js';

/** Собирает обработчик уведомлений о квоте хранилища с моками (#1238). */
function makeHandler(flagEnabled = true) {
  const repo = {
    createFromEvent: vi.fn().mockResolvedValue([
      {
        id: 'notif-1',
        user_id: 'user-target',
        priority: 'medium',
        kind: 'file.storage_notice',
        source_id: 'user-target',
        preview: 'Пожалуйста, почистите видео',
        seq: 42n,
      },
    ]),
  } as unknown as NotificationsRepository;
  const txRunner = {
    run: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn({ tx: true })),
  } as unknown as TransactionRunner;
  const eventBus = { emit: vi.fn().mockResolvedValue(undefined) } as unknown as EventBus;
  const featureFlags = {
    isEnabled: vi.fn().mockResolvedValue(flagEnabled),
  } as unknown as FeatureFlagService;
  const handler = new FileStorageNoticeHandler(repo, txRunner, eventBus, featureFlags);
  return { handler, repo, eventBus, featureFlags };
}

function makeEvent(
  payload: Partial<FileStorageNoticePayload>,
): DomainEvent<FileStorageNoticePayload> {
  return {
    id: 'evt-1',
    type: FILE_EVENTS.STORAGE_NOTICE,
    actorId: 'admin-1',
    payload: payload as FileStorageNoticePayload,
  } as DomainEvent<FileStorageNoticePayload>;
}

describe('FileStorageNoticeHandler (#1238)', () => {
  it('ничего не создаёт при выключенном флаге notifications или пустом targetUserId', async () => {
    const disabled = makeHandler(false);
    await disabled.handler.handle(makeEvent({ targetUserId: 'user-target' }));
    expect(disabled.repo.createFromEvent).not.toHaveBeenCalled();

    const enabled = makeHandler(true);
    await enabled.handler.handle(makeEvent({ targetUserId: '' }));
    expect(enabled.repo.createFromEvent).not.toHaveBeenCalled();
  });

  it('создаёт уведомление с текстом заметки (или дефолтным текстом) и эмитит dispatch_requested', async () => {
    const { handler, repo, eventBus } = makeHandler(true);
    await handler.handle(
      makeEvent({ targetUserId: 'user-target', note: '  Пожалуйста, почистите видео  ' }),
    );

    expect(repo.createFromEvent).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          user_id: 'user-target',
          kind: 'file.storage_notice',
          preview: 'Пожалуйста, почистите видео',
        }),
      ]),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      NOTIFICATION_EVENTS.DISPATCH_REQUESTED,
      expect.objectContaining({
        seq: 42,
        snapshot: expect.objectContaining({ notificationId: 'notif-1', sourceType: 'storage' }),
      }),
      expect.objectContaining({ aggregateId: 'notif-1', actorId: 'admin-1' }),
    );
  });
});
