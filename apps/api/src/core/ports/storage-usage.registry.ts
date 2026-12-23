import { Injectable, type OnModuleInit } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import type { StorageSource } from '@nodus/contracts';

import type { TransactionClient } from '../database/transaction-runner.js';
import type {
  StorageCleanupCandidateBucket,
  StorageFileUsageRecord,
  StorageUsageContributor,
} from './storage-usage.port.js';

/**
 * Приоритет источников при множественных ссылках на один `fileId` (#1238):
 * чем меньше число, тем выше приоритет. Официальное письмо (`letter`) всегда
 * побеждает, чтобы пересланный в чат документ письма оставался под замком.
 */
const SOURCE_PRIORITY: Record<StorageSource, number> = {
  letter: 1,
  kb: 2,
  report: 3,
  project: 4,
  task: 5,
  letter_chat: 6,
  group_chat: 7,
  direct_chat: 8,
  sticker: 9,
  avatar: 10,
  export: 11,
  link_preview: 12,
  orphan: 99,
};

/** Сливает две записи принадлежности одного `fileId`: побеждает более приоритетный
 *  источник, а защитные флаги `locked`, `confidential` и `privacyDomains` объединяются по ИЛИ. */
export function mergeStorageUsage(
  current: StorageFileUsageRecord | undefined,
  incoming: StorageFileUsageRecord,
): StorageFileUsageRecord {
  if (!current) return incoming;
  const currentRank = SOURCE_PRIORITY[current.source] ?? 99;
  const incomingRank = SOURCE_PRIORITY[incoming.source] ?? 99;
  // Живая привязка приоритетнее записи «только из удалённого контекста» (корзина, #1709).
  let primary: StorageFileUsageRecord;
  if (current.deletedContextOnly && !incoming.deletedContextOnly) {
    primary = incoming;
  } else if (!current.deletedContextOnly && incoming.deletedContextOnly) {
    primary = current;
  } else {
    primary = incomingRank < currentRank ? incoming : current;
  }
  const mergedDomains = [
    ...new Set([...(current.privacyDomains ?? []), ...(incoming.privacyDomains ?? [])]),
  ].sort();
  return {
    ...primary,
    locked: current.locked || incoming.locked,
    confidential: current.confidential || incoming.confidential || mergedDomains.length > 0,
    ...(mergedDomains.length > 0 ? { privacyDomains: mergedDomains } : {}),
    ...(current.deletedContextOnly && incoming.deletedContextOnly
      ? { deletedContextOnly: true }
      : { deletedContextOnly: undefined }),
  };
}

/**
 * Реестр контрибьюторов принадлежности файлов (#1238, I3/I6):
 * по образцу `FileAccessRegistry` находит провайдеры со свойством
 * `storageUsageSource` через `DiscoveryService`, не импортируя модули-владельцы.
 */
@Injectable()
export class StorageUsageRegistry implements OnModuleInit {
  private items: StorageUsageContributor[] = [];

  constructor(private readonly discovery: DiscoveryService) {}

  onModuleInit(): void {
    this.items = this.discovery
      .getProviders()
      .map((wrapper) => wrapper.instance as unknown)
      .filter(isStorageUsageContributor);
  }

  /** Список зарегистрированных контрибьюторов (для диагностики и тестов). */
  contributors(): readonly StorageUsageContributor[] {
    return this.items;
  }

  /**
   * Must-be-fresh проверка набора `fileIds` по всем модулям (#1238):
   * используется перед отправкой в корзину, при удалении сообщений чата
   * (защита пересланных/привязанных к письмам файлов) и при точечной индексации.
   */
  async inspectFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, StorageFileUsageRecord>> {
    const unique = [...new Set(fileIds)];
    const merged = new Map<string, StorageFileUsageRecord>();
    if (unique.length === 0) return merged;

    for (const contributor of this.items) {
      const part = await contributor.inspectFileIds(unique, tx);
      for (const [fileId, record] of part) {
        merged.set(fileId, mergeStorageUsage(merged.get(fileId), record));
      }
    }
    return merged;
  }

  /** Полный сбор ссылок всех модулей для пересборки `file_usage_index`. */
  async collectAll(): Promise<Map<string, StorageFileUsageRecord>> {
    const merged = new Map<string, StorageFileUsageRecord>();
    for (const contributor of this.items) {
      const rows = await contributor.collectAll();
      for (const row of rows) {
        merged.set(row.fileId, mergeStorageUsage(merged.get(row.fileId), row));
      }
    }
    return merged;
  }

  /** Сбор кандидатов безопасной уборки от всех контрибьюторов. */
  async collectCleanupCandidates(): Promise<{
    unclaimedAndExports: string[];
    staleAvatarsAndPreviews: string[];
  }> {
    const unclaimed = new Set<string>();
    const stale = new Set<string>();
    for (const contributor of this.items) {
      if (typeof contributor.collectCleanupCandidates !== 'function') continue;
      const buckets: StorageCleanupCandidateBucket[] = await contributor.collectCleanupCandidates();
      for (const b of buckets) {
        const target = b.kind === 'unclaimed-and-exports' ? unclaimed : stale;
        for (const id of b.fileIds) target.add(id);
      }
    }
    return {
      unclaimedAndExports: [...unclaimed],
      staleAvatarsAndPreviews: [...stale],
    };
  }

  /** Запуск безопасной уборки во всех контрибьюторах, поддерживающих `kind`. */
  async runCleanup(
    kind: 'unclaimed-and-exports' | 'stale-avatars-and-previews',
  ): Promise<string[]> {
    const fileIds = new Set<string>();
    for (const contributor of this.items) {
      if (typeof contributor.runCleanup !== 'function') continue;
      const res = await contributor.runCleanup(kind);
      for (const id of res.fileIds) fileIds.add(id);
    }
    return [...fileIds];
  }
}

function isStorageUsageContributor(instance: unknown): instance is StorageUsageContributor {
  if (instance === null || typeof instance !== 'object') return false;
  const candidate = instance as {
    storageUsageSource?: unknown;
    inspectFileIds?: unknown;
    collectAll?: unknown;
  };
  return (
    typeof candidate.storageUsageSource === 'string' &&
    typeof candidate.inspectFileIds === 'function' &&
    typeof candidate.collectAll === 'function'
  );
}
