import { Injectable, type OnModuleInit } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';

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

  constructor(private readonly discovery: DiscoveryService) {}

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
   * Системная проверка приватности для фонового OCR (#1246, ADR-0050):
   * возвращает `true`, если хотя бы один контекст-владелец запрещает хранение
   * текста файла at rest (например, конфиденциальное или удалённое письмо/задача).
   */
  async isTextDenied(fileId: string, tx?: TransactionClient): Promise<boolean> {
    for (const contributor of this.items) {
      if (typeof contributor.isTextDenied !== 'function') continue;
      if (await contributor.isTextDenied(fileId, tx)) return true;
    }
    return false;
  }

  /**
   * Возвращает подмножество `fileIds`, для которых хотя бы один контекст запрещает
   * хранение и индексацию текста at rest (ADR-0050, #1264 — защита от пересланных копий).
   */
  async filterTextDenied(fileIds: readonly string[], tx?: TransactionClient): Promise<Set<string>> {
    const unique = [...new Set(fileIds)];
    const denied = new Set<string>();
    for (const fileId of unique) {
      if (await this.isTextDenied(fileId, tx)) denied.add(fileId);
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
