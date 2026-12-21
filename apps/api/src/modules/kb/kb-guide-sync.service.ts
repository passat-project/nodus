import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { KB_EVENTS } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { EventBus } from '../../core/events/event-bus.js';
import { isWorkersDisabled } from '../../core/redis/bullmq-helpers.js';
import { computeKbContentSha } from './kb-content.utils.js';
import {
  loadGuideBundle,
  resolveGuideDirectory,
  type LoadedGuideBundle,
} from './kb-guide-loader.js';
import { KbGuideSyncRepository } from './kb-guide-sync.repository.js';

/** Сводка результатов синхронизации системного руководства. */
export interface KbGuideSyncSummary {
  skipped: boolean;
  reason?: string;
  created: number;
  updated: number;
  archived: number;
  unchanged: number;
}

/**
 * Автосинхронизация системного «Руководства по Nodus» из `docs/guide/` при старте API (#1209).
 *
 * Работает идемпотентно под `pg_advisory_xact_lock`:
 * - неизменённые статьи не трогаются (0 записей, 0 лишних ревизий и переиндексаций);
 * - новые, обновлённые и удалённые из манифеста статьи публикуют штатные события `kb.page.*`
 *   в outbox в той же транзакции → Поиск 2.0 и векторная база `search_chunks` обновляются сами.
 */
@Injectable()
export class KbGuideSyncService implements OnApplicationBootstrap {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly repository: KbGuideSyncRepository,
    private readonly eventBus: EventBus,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(KbGuideSyncService.name);
  }

  /** Запускает синхронизацию при старте API (пропускается в тестах и CLI с выключенными воркерами). */
  async onApplicationBootstrap(): Promise<void> {
    if (process.env.NODE_ENV === 'test' || isWorkersDisabled()) return;
    try {
      const summary = await this.syncFromDisk();
      if (summary.skipped) {
        this.logger.debug({ reason: summary.reason }, 'KB system guide sync skipped');
        return;
      }
      if (summary.created > 0 || summary.updated > 0 || summary.archived > 0) {
        this.logger.info(summary, 'KB system guide synced from docs/guide');
      }
    } catch (error) {
      // Сбой автосинка не должен ронять старт API на свежей/мигрирующей БД.
      this.logger.warn({ err: error }, 'KB system guide sync failed on startup');
    }
  }

  /** Читает `docs/guide/` с диска и синхронизирует его с системной БЗ в БД. */
  async syncFromDisk(overrideDir?: string): Promise<KbGuideSyncSummary> {
    const dir = resolveGuideDirectory(overrideDir);
    if (!dir) {
      return {
        skipped: true,
        reason: 'guide_dir_not_found',
        created: 0,
        updated: 0,
        archived: 0,
        unchanged: 0,
      };
    }
    const bundle = loadGuideBundle(dir);
    return this.syncBundle(bundle);
  }

  /** Выполняет идемпотентную синхронизацию уже загруженного пакета руководства в транзакции. */
  async syncBundle(bundle: LoadedGuideBundle): Promise<KbGuideSyncSummary> {
    const now = new Date();
    return this.txRunner.run(async (tx) => {
      await this.repository.lockSync(tx);
      const actorId = await this.repository.findSystemAuthorId(tx);
      if (!actorId) {
        return {
          skipped: true,
          reason: 'no_active_users',
          created: 0,
          updated: 0,
          archived: 0,
          unchanged: 0,
        };
      }

      await this.repository.upsertSystemSpace(tx, bundle.space, actorId);
      const existingRows = await this.repository.findSpacePages(tx, bundle.space.id);
      const existingById = new Map(existingRows.map((row) => [row.id, row]));
      const manifestIds = new Set(bundle.nodes.map((node) => node.id));

      const createdPageIds: string[] = [];
      const updatedPageIds: string[] = [];
      const archivedPageIds: string[] = [];
      let created = 0;
      let updated = 0;
      let archived = 0;
      let unchanged = 0;

      for (const node of bundle.nodes) {
        const contentSha = computeKbContentSha(node.title, node.contentMarkdown);
        const existing = existingById.get(node.id);

        if (!existing) {
          await this.repository.createPage(tx, {
            id: node.id,
            spaceId: bundle.space.id,
            parentId: node.parentId,
            kind: node.kind,
            title: node.title,
            contentMarkdown: node.contentMarkdown,
            contentSha,
            sortOrder: node.sortOrder,
            isPinned: node.isPinned,
            actorId,
            now,
          });
          created += 1;
          if (node.kind === 'page') createdPageIds.push(node.id);
          continue;
        }

        const contentChanged = existing.contentSha !== contentSha || existing.title !== node.title;
        const metaChanged =
          existing.parentId !== node.parentId ||
          existing.sortOrder !== node.sortOrder ||
          existing.isPinned !== node.isPinned ||
          existing.status !== 'published';

        if (!contentChanged && !metaChanged) {
          unchanged += 1;
          continue;
        }

        const nextVersion = contentChanged ? existing.version + 1 : existing.version;
        await this.repository.updatePage(tx, {
          id: node.id,
          parentId: node.parentId,
          title: node.title,
          contentMarkdown: node.contentMarkdown,
          contentSha,
          sortOrder: node.sortOrder,
          isPinned: node.isPinned,
          nextVersion,
          recordRevision: contentChanged,
          actorId,
          now,
        });
        updated += 1;
        if (node.kind === 'page') updatedPageIds.push(node.id);
      }

      for (const existing of existingRows) {
        if (manifestIds.has(existing.id) || existing.status === 'archived') continue;
        await this.repository.archivePage(tx, existing.id, actorId, now);
        archived += 1;
        if (existing.kind === 'page') archivedPageIds.push(existing.id);
      }

      // Системное «Руководство по Nodus» общедоступно для чтения всем сотрудникам (realtimeBroadcast).
      for (const pageId of createdPageIds) {
        await this.eventBus.emit(
          tx,
          KB_EVENTS.PAGE_CREATED,
          { pageId, spaceId: bundle.space.id, affectedPageIds: [pageId], realtimeBroadcast: true },
          { actorId, aggregateType: 'kb_page', aggregateId: pageId },
        );
      }
      for (const pageId of updatedPageIds) {
        await this.eventBus.emit(
          tx,
          KB_EVENTS.PAGE_UPDATED,
          { pageId, spaceId: bundle.space.id, affectedPageIds: [pageId], realtimeBroadcast: true },
          { actorId, aggregateType: 'kb_page', aggregateId: pageId },
        );
      }
      for (const pageId of archivedPageIds) {
        await this.eventBus.emit(
          tx,
          KB_EVENTS.PAGE_ARCHIVED,
          { pageId, spaceId: bundle.space.id, affectedPageIds: [pageId], realtimeBroadcast: true },
          { actorId, aggregateType: 'kb_page', aggregateId: pageId },
        );
      }

      return { skipped: false, created, updated, archived, unchanged };
    });
  }
}
