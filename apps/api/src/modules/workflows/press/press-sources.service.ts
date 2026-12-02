import { Inject, Injectable, Logger } from '@nestjs/common';
import type { PressConfig, PressSource } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  WORKFLOW_PRESS_HOSTS,
  type PressCategory,
  type PressRecord,
  type WorkflowPressHost,
  type WorkflowPressHosts,
} from '../../../core/ports/workflow-press-host.port.js';

/**
 * Источники «кто жмёт» (#434, #463) → снимок участников раунда. Источник —
 * тот же закрытый union, что у условий маршрута; резолвим один раз на старте
 * и сохраняем в press_entries: смена оргструктуры/состава посреди сбора не
 * переписывает список (ADR-0025, снимок на старте).
 *
 * Категорию записи движок не знает: роли, атрибуты и видимость разворачивает
 * хост `WorkflowPressHost`; общие источники («Сотрудники», «Все сотрудники»)
 * и профили — движок и core-порт.
 */
@Injectable()
export class PressSourcesService {
  private readonly logger = new Logger(PressSourcesService.name);

  constructor(
    @Inject(WORKFLOW_PRESS_HOSTS) private readonly hosts: WorkflowPressHosts,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
  ) {}

  /** Участники раунда в порядке источников; дубликаты — по первому вхождению. */
  async resolve(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    config: PressConfig,
  ): Promise<{ userId: string; order: number }[]> {
    const host = this.hosts.get(category);
    const record = await host.record(tx, recordId);
    if (!record) throw DomainException.notFound('Press record not found');
    const ordered: string[] = [];
    for (const source of config.sources) {
      const ids = await this.sourceIds(tx, host, record, source);
      for (const id of ids) if (!ordered.includes(id)) ordered.push(id);
    }
    const visible = await host.visibleOnly(tx, record, ordered);
    // Автор не участвует «по умолчанию», но явное добавление соисполнителем
    // сильнее настройки: иначе постановщик, которого сознательно включили
    // в сбор, молча исчезал (#965).
    const filtered =
      config.excludeAuthor && !record.creatorIncludedExplicitly
        ? visible.filter((id) => id !== record.creatorId)
        : visible;
    return filtered.map((userId, order) => ({ userId, order }));
  }

  /** Источник категории или общий источник движка (null от хоста). */
  private async sourceIds(
    tx: TransactionClient,
    host: WorkflowPressHost,
    record: PressRecord,
    source: PressSource,
  ): Promise<string[]> {
    const ids = await host.sourcePeople(tx, record, source);
    if (ids !== null) return ids;
    switch (source.kind) {
      case 'employees':
        return this.activeInOrder(source.userIds, tx);
      case 'all_employees':
        // «Все сотрудники» — весь штат; видимость режет хост: конфиденциальная
        // задача — только её роли, секретный проект — только участники
        // проекта, открытый проект — весь штат (Б4, 16.11.2026).
        return this.users.listActiveIds(tx);
      default:
        this.logger.warn(`Источник сбора «${source.kind}» не развёрнут хостом`);
        return [];
    }
  }

  /** Действующие из списка с сохранением порядка источника (порядок «по
   *  очереди» задаёт настройщик, а не порядок строк в БД). */
  private async activeInOrder(ids: readonly string[], tx: TransactionClient): Promise<string[]> {
    const active = new Set(await this.users.filterActiveUserIds([...ids], tx));
    return ids.filter((id) => active.has(id));
  }
}

/** «Все сотрудники» — broadcast-раунд: без персональных уведомлений и блоков. */
export function isBroadcastPress(config: Pick<PressConfig, 'sources'>): boolean {
  return config.sources.some((source) => source.kind === 'all_employees');
}
