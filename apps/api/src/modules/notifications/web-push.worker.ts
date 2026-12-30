import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../core/redis/bullmq-helpers.js';
import { isWebPushExcludedKind } from '@nodus/contracts';
import { createRedisClient } from '../../core/redis/redis-connection.js';
import {
  CHAT_MEMBERSHIP_READER,
  type ChatMembershipReader,
} from '../chat/membership-reader.port.js';
import { NotificationsRepository } from './notifications.repository.js';
import { isMemberEffectivelyMuted } from './priority-resolver.js';
import { WEB_PUSH_QUEUE, WEB_PUSH_QUEUE_PREFIX, type WebPushJobData } from './web-push.queue.js';
import { WebPushService } from './web-push.service.js';

/**
 * In-process BullMQ-воркер доставки Web Push (#1283, #1624, ADR-0064):
 * - читает актуальную строку уведомления из БД (пропускает прочитанные/удалённые/`low`/исключённые в `WEB_PUSH_EXCLUDED_KINDS`);
 * - для чатовых уведомлений перепроверяет `memberState` (`muted`, `lastReadSeq`/`lastReadAt`),
 *   закрывая гонку outbox `chat.message_read` после grace period;
 * - запускается только при активном `WEB_PUSH_ENABLED=true` и включённых воркерах (I11).
 */
@Injectable()
export class WebPushWorker implements OnModuleInit, OnModuleDestroy {
  private connection: Redis | null = null;
  private worker?: Worker<WebPushJobData>;

  constructor(
    private readonly repo: NotificationsRepository,
    private readonly webPush: WebPushService,
    private readonly logger: PinoLogger,
    @Optional()
    @Inject(CHAT_MEMBERSHIP_READER)
    private readonly chatMembership?: ChatMembershipReader,
  ) {
    this.logger.setContext(WebPushWorker.name);
  }

  onModuleInit(): void {
    if (isWorkersDisabled() || !this.webPush.isConfigured()) return;
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    this.connection = createRedisClient(
      url,
      'api:bull:notification-web-push:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<WebPushJobData>(
      WEB_PUSH_QUEUE,
      async (job) => {
        await this.process(job.data.notificationId, job.data.attempt);
      },
      { connection: this.connection, concurrency: 5, prefix: WEB_PUSH_QUEUE_PREFIX },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.warn(
        { notificationId: job?.data.notificationId, err: error },
        'Фоновая доставка Web Push не удалась',
      );
    });
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка воркера доставки Web Push');
    });
  }

  /** Обрабатывает одну задачу доставки; публичный для unit-тестов без Redis. */
  async process(notificationId: string, attempt: number): Promise<'skipped' | 'processed'> {
    const row = await this.repo.findRaw(notificationId);
    if (!row || row.read_at || row.priority === 'low' || isWebPushExcludedKind(row.kind)) {
      return 'skipped';
    }
    // Точечная перепроверка состояния участника беседы после grace period (#1624):
    // сравниваем `source_seq`/`created_at` строго с курсором СВОЕЙ области
    // (`thread_reads` при `thread_root_id != null`, иначе `last_feed_read_seq/at`).
    if (row.conversation_id && typeof this.chatMembership?.memberState === 'function') {
      const member = await this.chatMembership.memberState(
        row.conversation_id,
        row.user_id,
        row.thread_root_id,
      );
      if (!member) return 'skipped';
      // Заглушённая (`muted`/`mutedUntil`) пропускает `@упоминание` и прямой `reply` (`high` вне direct, #2021).
      const breaksMute =
        row.priority === 'urgent' ||
        row.kind === 'chat.mention' ||
        (row.priority === 'high' && row.kind !== 'chat.direct_message');
      if (isMemberEffectivelyMuted(member) && !breaksMute) {
        return 'skipped';
      }
      const areaReadSeq =
        row.thread_root_id !== null
          ? (member.lastReadSeq ?? 0)
          : (member.lastFeedReadSeq ?? member.lastReadSeq ?? 0);
      const areaReadAt =
        row.thread_root_id !== null
          ? (member.lastReadAt ?? null)
          : member.lastFeedReadAt !== undefined
            ? member.lastFeedReadAt
            : (member.lastReadAt ?? null);
      // Для `chat.reaction` НЕ сравниваем `areaReadSeq >= source_seq`: реакции часто ставят
      // на старые уже прочитанные сообщения; гашение ведётся через `read_at` при `chat.reactions_read`
      // и удаление при `chat.reaction_removed` (#1845).
      if (
        row.kind !== 'chat.reaction' &&
        row.source_seq != null &&
        areaReadSeq >= Number(row.source_seq)
      ) {
        // Новое @упоминание, добавленное правкой в уже прочитанное ранее сообщение,
        // считается прочитанным только если курсор области обновился после `created_at` (#1624).
        if (row.kind === 'chat.mention') {
          const readAtMs = areaReadAt ? Date.parse(areaReadAt) : Number.NaN;
          if (!Number.isNaN(readAtMs) && readAtMs >= row.created_at.getTime()) {
            return 'skipped';
          }
        } else {
          return 'skipped';
        }
      }
    }
    await this.webPush.sendForNotification(row, attempt);
    return 'processed';
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.connection?.disconnect();
  }
}
