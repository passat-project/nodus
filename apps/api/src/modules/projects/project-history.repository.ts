import { Injectable } from '@nestjs/common';
import {
  automationViaSchema,
  projectParticipantChangeSchema,
  projectParticipantsReasonSchema,
  type AutomationVia,
  type ProjectHistoryEntry,
  type ProjectHistoryKind,
  type ProjectParticipantChange,
  type ProjectVisibility,
} from '@nodus/contracts';

import { PrismaService } from '../../core/database/prisma.service.js';

const PROJECT_EVENT_KINDS: Record<string, ProjectHistoryKind> = {
  'project.created': 'created',
  'project.updated': 'updated',
  'project.participants_changed': 'participants_changed',
  'project.node_action_executed': 'node_action',
  'project.stage_changed': 'stage_changed',
  'project.action_pressed': 'action_pressed',
  'project.scheme_updated': 'scheme_updated',
  'project.composition_created': 'composition_created',
  'project.scheme_triggered': 'scheme_triggered',
};

/** Строка журнала событий агрегата проекта (outbox, I9). */
export interface ProjectEventRow {
  id: string;
  type: string;
  actorId: string | null;
  payload: unknown;
  createdAt: Date;
  seq: bigint;
}

/**
 * Чтение истории проекта из журнала событий (I9): лента вкладки «История»
 * не заводит своей таблицы — источник истины уже пишется outbox'ом в той же
 * транзакции, что и изменение. Ключ курсора — монотонный `seq` (события
 * одного проекта упорядочены глобальной последовательностью).
 */
@Injectable()
export class ProjectHistoryRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Страница событий агрегата (новые первыми), keyset по `seq`.
   *  `minSeq` — нижняя граница видимой ленты (#748): события секретной эпохи
   *  до раскрытия не покидают сервер. */
  async findPage(
    projectId: string,
    after: bigint | null,
    limit: number,
    minSeq: bigint | null = null,
  ): Promise<ProjectEventRow[]> {
    const rows = await this.prisma.event.findMany({
      where: {
        aggregateType: 'project',
        aggregateId: projectId,
        type: { in: Object.keys(PROJECT_EVENT_KINDS) },
        seq: {
          ...(after === null ? {} : { lt: after }),
          ...(minSeq === null ? {} : { gte: minSeq }),
        },
      },
      select: { id: true, type: true, actorId: true, payload: true, createdAt: true, seq: true },
      orderBy: { seq: 'desc' },
      take: limit + 1,
    });
    return rows;
  }

  /**
   * Момент последнего раскрытия проекта — seq события `project.updated`,
   * в котором сменилась видимость (#748). Журнал append-only (I9), поэтому
   * граница секретной эпохи восстанавливается без отдельного маркера и для
   * старых записей; текущее состояние `open` означает, что последняя смена
   * видимости и была раскрытием.
   */
  async findLastVisibilityChangeSeq(projectId: string): Promise<bigint | null> {
    const row = await this.prisma.event.findFirst({
      where: {
        aggregateType: 'project',
        aggregateId: projectId,
        type: 'project.updated',
        payload: { path: ['fields'], array_contains: ['visibility'] },
      },
      select: { seq: true },
      orderBy: { seq: 'desc' },
    });
    return row?.seq ?? null;
  }
}

export { PROJECT_EVENT_KINDS };

/** Люди из payload события состава (`project.participants_changed`). */
export function changedUsersOf(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return [];
  const value = (payload as { changedUserIds?: unknown }).changedUserIds;
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}

/** Семантика действий состава (#699); пусто — запись старого формата. */
export function membershipChangesOf(payload: unknown): ProjectParticipantChange[] {
  if (!payload || typeof payload !== 'object') return [];
  const parsed = projectParticipantChangeSchema
    .array()
    .safeParse((payload as { changes?: unknown }).changes);
  return parsed.success ? parsed.data : [];
}

/** Видимая причина изменения состава; null — старая запись. */
export function reasonOf(payload: unknown): ProjectHistoryEntry['reason'] {
  if (!payload || typeof payload !== 'object') return null;
  const parsed = projectParticipantsReasonSchema.safeParse(
    (payload as { reason?: unknown }).reason,
  );
  return parsed.success ? parsed.data : null;
}

/** Направление смены видимости у системной строки очистки состава. */
export function visibilityOf(payload: unknown): ProjectVisibility | null {
  if (!payload || typeof payload !== 'object') return null;
  const value = (payload as { visibility?: unknown }).visibility;
  return value === 'open' || value === 'secret' ? value : null;
}

/** Метка автоматического запуска (`payload.via`) для отображения в истории (#856). */
export function viaOf(payload: Record<string, unknown>): AutomationVia | null {
  const parsed = automationViaSchema.safeParse(payload.via);
  return parsed.success ? parsed.data : null;
}

/** Безопасное чтение списка кодов обойдённых проверок из payload события. */
export function stringArrayOf(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items = raw.filter((item): item is string => typeof item === 'string');
  return items.length > 0 ? items : undefined;
}
