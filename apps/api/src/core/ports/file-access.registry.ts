import { Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../database/prisma.service.js';
import type { TransactionClient } from '../database/transaction-runner.js';
import type { FileAccessContributor } from './file-access.port.js';

/**
 * Реестр контрибьюторов прав файлов (#55, F1): заменяет multi-токен
 * `FILE_ACCESS_CONTRIBUTORS`, который нельзя было расширить вторым
 * потребителем без правки каждого модуля (в Nest нет Angular-multi).
 *
 * Контрибьютор объявляет статический маркер `static readonly
 * fileAccessContext` (`chat`, `letter`) — DiscoveryService находит его среди
 * провайдеров приложения (тот же приём, что `eventType` у обработчиков и
 * `workflowCategory` у адаптеров). files не импортирует модули-потребители:
 * он спрашивает реестр, а те лишь регистрируют провайдер у себя.
 */
@Injectable()
export class FileAccessRegistry implements OnModuleInit {
  private items: FileAccessContributor[] = [];

  constructor(
    private readonly discovery: DiscoveryService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  onModuleInit(): void {
    this.items = this.discovery
      .getProviders()
      .map((wrapper) => wrapper.instance as unknown)
      .filter(isContributor);
  }

  /** Контрибьюторы контекстов (порядок обхода провайдеров Nest). */
  contributors(): readonly FileAccessContributor[] {
    return this.items;
  }

  /**
   * Резолвит `derived_from` → корневой `fileId` для дочерних производных файлов (#1709):
   * исключает обход вето приватности через миниатюры/постеры.
   */
  private async resolveRootIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    for (const id of fileIds) map.set(id, id);
    const db = tx ?? this.prisma;
    if (!db || fileIds.length === 0 || typeof db.$queryRaw !== 'function') return map;
    const rows = await db.$queryRaw<Array<{ id: string; derivedFrom: string | null }>>(Prisma.sql`
      SELECT id, derived_from AS "derivedFrom"
      FROM file_objects
      WHERE id = ANY(${fileIds}::uuid[])
        AND derived_from IS NOT NULL
    `);
    for (const row of rows) {
      if (row.derivedFrom) map.set(row.id, row.derivedFrom);
    }
    return map;
  }

  /**
   * Системная проверка приватности для фонового OCR (#1246, ADR-0050, #1709):
   * разворачивает `derived_from` до корневого `fileId` и возвращает `true`, если
   * хотя бы один контекст-владелец запрещает хранение текста файла at rest.
   */
  async isTextDenied(fileId: string, tx?: TransactionClient): Promise<boolean> {
    const roots = await this.resolveRootIds([fileId], tx);
    const rootId = roots.get(fileId) ?? fileId;
    for (const contributor of this.items) {
      if (typeof contributor.isTextDenied !== 'function') continue;
      if (await contributor.isTextDenied(rootId, tx)) return true;
    }
    return false;
  }

  /**
   * Возвращает подмножество `fileIds`, для которых хотя бы один контекст запрещает
   * хранение и индексацию текста at rest (ADR-0050, #1264, #1709 — включая дериваты).
   */
  async filterTextDenied(fileIds: readonly string[], tx?: TransactionClient): Promise<Set<string>> {
    const unique = [...new Set(fileIds)];
    const denied = new Set<string>();
    if (unique.length === 0) return denied;
    const rootByFile = await this.resolveRootIds(unique, tx);
    const uniqueRoots = [...new Set(rootByFile.values())];
    const deniedRoots = new Set<string>();
    for (const contributor of this.items) {
      if (typeof contributor.textDeniedFileIds === 'function') {
        const remaining = uniqueRoots.filter((id) => !deniedRoots.has(id));
        if (remaining.length === 0) break;
        const part = await contributor.textDeniedFileIds(remaining, tx);
        for (const id of part) deniedRoots.add(id);
        continue;
      }
      if (typeof contributor.isTextDenied !== 'function') continue;
      for (const rootId of uniqueRoots) {
        if (deniedRoots.has(rootId)) continue;
        if (await contributor.isTextDenied(rootId, tx)) deniedRoots.add(rootId);
      }
    }
    for (const id of unique) {
      const rootId = rootByFile.get(id) ?? id;
      if (deniedRoots.has(rootId)) denied.add(id);
    }
    return denied;
  }
}

/** Провайдер похож на контрибьютора: маркер контекста + метод проверки. */
function isContributor(instance: unknown): instance is FileAccessContributor {
  if (instance === null || typeof instance !== 'object') return false;
  const candidate = instance as { fileAccessContext?: unknown; check?: unknown };
  return typeof candidate.fileAccessContext === 'string' && typeof candidate.check === 'function';
}
