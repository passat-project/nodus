import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import {
  automationViaSchema,
  Permission,
  projectParticipantChangeSchema,
  projectParticipantsReasonSchema,
  type AuthUser,
  type AutomationVia,
  type ListProjectsQuery,
  type ProjectDetail,
  type ProjectHistoryEntry,
  type ProjectHistoryKind,
  type ProjectHistoryMember,
  type ProjectListItem,
  type ProjectParticipantChange,
  type ProjectPortfolioCount,
  type ProjectStatus,
  type ProjectVisibility,
} from '@nodus/contracts';

import { decodeCursor, encodeCursor } from '../../core/pagination/cursor.util.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import {
  PROJECT_WORKFLOW_BRIDGE,
  type ProjectWorkflowBridge,
} from '../workflows/ports/project-workflow-bridge.port.js';
import { ProjectDtoMapper } from './project-dto.mapper.js';
import { ProjectHistoryRepository, PROJECT_EVENT_KINDS } from './project-history.repository.js';
import { ProjectParticipantsRepository } from './project-participants.repository.js';
import { ProjectTypesRepository } from './project-types.repository.js';
import { ProjectsRepository, type ProjectListCursor } from './projects.repository.js';

const historyCursorSchema = z.object({ seq: z.string().regex(/^\d+$/) });
const activityCursorSchema = z.object({ at: z.iso.datetime(), id: z.uuid() });
const offsetCursorSchema = z.object({ offset: z.number().int().min(0).max(100_000) });

/**
 * Журнал и карточка проектов (чтение, #52): вынесено из ProjectsService
 * (лимит ответственности файла). Журнал — видимый срез (открытые +
 * секретные участия; view_secret видит всё) с фильтрами и keyset-курсором.
 */
@Injectable()
export class ProjectsQueryService {
  constructor(
    private readonly repo: ProjectsRepository,
    private readonly participantsRepo: ProjectParticipantsRepository,
    private readonly historyRepo: ProjectHistoryRepository,
    private readonly mapper: ProjectDtoMapper,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Optional() private readonly typesRepo?: ProjectTypesRepository,
    @Optional()
    @Inject(PROJECT_WORKFLOW_BRIDGE)
    private readonly workflowBridge?: ProjectWorkflowBridge,
  ) {}

  async list(
    user: AuthUser,
    query: ListProjectsQuery,
  ): Promise<{ items: ProjectListItem[]; nextCursor: string | null }> {
    const myProjectIds = await this.repo.participantProjectIds(user.id);
    const roleSource =
      query.role === undefined
        ? null
        : query.role === 'participant'
          ? ['task', 'member']
          : [query.role];
    const sortBy = query.sortBy ?? 'activity';
    const sortDir =
      query.sortDir ?? (sortBy === 'activity' || sortBy === 'createdAt' ? 'desc' : 'asc');
    const useKeyset = sortBy === 'activity' && sortDir === 'desc';

    // При сортировке по статусу маршрута берём упорядоченный список id стадий
    // через порт workflows (I3 — без SQL-JOIN к чужим таблицам).
    let orderedStageIds: string[] | undefined;
    if (sortBy === 'stage' && this.typesRepo && this.workflowBridge) {
      const liveTypes = await this.typesRepo.list(false);
      const catalog = await this.workflowBridge.stagesCatalog(
        liveTypes.map((type) => ({ id: type.id, name: type.name, workflowId: type.workflowId })),
      );
      orderedStageIds = catalog.map((stage) => stage.id);
    }

    const filter = {
      participantOf: query.scope === 'mine' || query.role !== undefined ? user.id : null,
      roleSource,
      myProjectIds,
      seeAll: user.permissions.includes(Permission.PROJECT_VIEW_SECRET),
      search: query.search,
      visibility: query.visibility,
      status: query.status,
      typeId: query.typeId,
      stageId: query.stageId,
      stageIds: query.stageIds,
      archived: query.status === 'archived' ? ('all' as const) : (query.archived ?? 'exclude'),
      sortBy,
      sortDir,
      orderedStageIds,
      portfolioId: query.portfolioId,
      clientId: query.clientId,
      memberId: query.memberId,
    };

    const cursor: ProjectListCursor | null = query.cursor
      ? useKeyset
        ? { kind: 'activity', ...decodeCursor(query.cursor, activityCursorSchema) }
        : { kind: 'offset', ...decodeCursor(query.cursor, offsetCursorSchema) }
      : null;
    const rows = await this.repo.findPage(filter, cursor, query.limit);
    const page = rows.slice(0, query.limit);
    const participants = await this.participantsRepo.rowsOfProjects(page.map((row) => row.id));
    const items = await this.mapper.toListItems(
      page.map((row) => ({
        row,
        participants: participants.filter((p) => p.projectId === row.id),
        viewer: user,
      })),
    );
    const last = page[page.length - 1];
    let nextCursor: string | null = null;
    if (rows.length > query.limit && last) {
      if (useKeyset) {
        nextCursor = encodeCursor({ at: last.updatedAt.toISOString(), id: last.id });
      } else {
        const currentOffset = cursor?.kind === 'offset' ? cursor.offset : 0;
        nextCursor = encodeCursor({ offset: currentOffset + page.length });
      }
    }
    return { items, nextCursor };
  }

  async detail(user: AuthUser, id: string): Promise<ProjectDetail> {
    const row = await this.assertVisible(user, id);
    return this.detailOf(user, row);
  }

  /**
   * Счётчики папок журнала (#559): активные/завершённые/архивные проекты
   * видимого среза по портфелям. Права — те же, что у журнала: секретные
   * проекты не-участника не считаются (иначе папка выдала бы их число).
   * `scope` повторяет переключатель «Все / Мои» журнала — цифры колонки не
   * врут, когда список сужен до моего участия.
   * Строка «Без портфеля» (`portfolioId: null`) есть всегда.
   */
  async portfolioCounts(
    user: AuthUser,
    scope: 'all' | 'mine' = 'all',
  ): Promise<ProjectPortfolioCount[]> {
    const myProjectIds = await this.repo.participantProjectIds(user.id);
    const rows = await this.repo.portfolioCounts({
      participantOf: scope === 'mine' ? user.id : null,
      roleSource: null,
      myProjectIds,
      seeAll: user.permissions.includes(Permission.PROJECT_VIEW_SECRET),
    });
    const empty = (portfolioId: string | null): ProjectPortfolioCount => ({
      portfolioId,
      active: 0,
      completed: 0,
      archived: 0,
    });
    const byPortfolio = new Map<string | null, ProjectPortfolioCount>();
    for (const row of rows) {
      const entry = byPortfolio.get(row.portfolioId) ?? empty(row.portfolioId);
      if (row.status === 'active' || row.status === 'completed' || row.status === 'archived') {
        entry[row.status] = row.count;
      }
      byPortfolio.set(row.portfolioId, entry);
    }
    if (!byPortfolio.has(null)) byPortfolio.set(null, empty(null));
    return [...byPortfolio.values()];
  }

  /** Карточка по уже проверенной строке (create/update возвращают detail). */
  async detailOf(user: AuthUser, row: { id: string }): Promise<ProjectDetail> {
    const fresh = await this.repo.findById(row.id);
    if (!fresh) throw DomainException.notFound('Project not found');
    const participants = await this.participantsRepo.rowsOfProject(row.id);
    return this.mapper.toDetail({ row: fresh, participants, viewer: user });
  }

  /**
   * История проекта (вкладка «История»): страница outbox-событий агрегата
   * (I9), новые первыми. Видимость — как у карточки: секретный проект 404
   * для неучастника, чтобы лента не была оракулом существования.
   * Секретная эпоха (вариант Б #748): у открытого проекта не-участник видит
   * ленту только с момента последнего раскрытия; участие и
   * `project.view_secret` — полную.
   */
  async history(
    user: AuthUser,
    id: string,
    cursor: string | null,
    limit: number,
  ): Promise<{ items: ProjectHistoryEntry[]; nextCursor: string | null }> {
    const row = await this.assertVisible(user, id);
    const after = cursor ? BigInt(decodeCursor(cursor, historyCursorSchema).seq) : null;
    const minSeq = await this.historyFloor(user, id, row);
    const rows = await this.historyRepo.findPage(id, after, limit, minSeq);
    const page = rows.slice(0, limit);
    const userIds = new Set<string>();
    for (const row of page) {
      if (row.actorId) userIds.add(row.actorId);
      for (const userId of changedUsersOf(row.payload)) userIds.add(userId);
      for (const change of membershipChangesOf(row.payload)) userIds.add(change.userId);
    }
    const refs = new Map((await this.profiles.findRefs([...userIds])).map((ref) => [ref.id, ref]));
    const items: ProjectHistoryEntry[] = page.map((row) => {
      const payload = (row.payload ?? {}) as Record<string, unknown>;
      const status = typeof payload.status === 'string' ? (payload.status as ProjectStatus) : null;
      const baseKind = PROJECT_EVENT_KINDS[row.type] ?? 'updated';
      let kind: ProjectHistoryKind = baseKind;
      if (baseKind === 'updated') {
        if (payload.archived === true) kind = 'archived';
        else if (payload.archived === false) kind = 'unarchived';
        else if (status !== null) kind = 'status_changed';
      }
      const via = viaOf(payload);
      return {
        id: row.id,
        kind,
        actor: row.actorId ? (refs.get(row.actorId) ?? null) : null,
        createdAt: row.createdAt.toISOString(),
        fields: Array.isArray(payload.fields)
          ? payload.fields.filter((field): field is string => typeof field === 'string')
          : [],
        status,
        users: changedUsersOf(row.payload).flatMap((userId) => refs.get(userId) ?? []),
        members: membershipChangesOf(row.payload).flatMap((change): ProjectHistoryMember[] => {
          const user = refs.get(change.userId);
          return user ? [{ user, action: change.action, from: change.from, to: change.to }] : [];
        }),
        reason: reasonOf(row.payload),
        visibility: visibilityOf(row.payload),
        automatic: payload.automatic === true || via !== null,
        name: typeof payload.name === 'string' ? payload.name : null,
        ...(via ? { via } : {}),
        ...(kind === 'node_action'
          ? {
              nodeId: typeof payload.nodeId === 'string' ? payload.nodeId : null,
              nodeName: typeof payload.nodeName === 'string' ? payload.nodeName : null,
              actionName: typeof payload.actionName === 'string' ? payload.actionName : null,
              comment: typeof payload.comment === 'string' ? payload.comment : null,
              adminBypass: payload.adminBypass === true,
            }
          : {}),
        ...(kind === 'stage_changed'
          ? {
              fromStageName:
                typeof payload.fromStageName === 'string' ? payload.fromStageName : null,
              toStageName: typeof payload.toStageName === 'string' ? payload.toStageName : null,
              transitionName:
                typeof payload.transitionName === 'string' ? payload.transitionName : null,
              comment: typeof payload.comment === 'string' ? payload.comment : null,
              overrideReason:
                typeof payload.overrideReason === 'string' ? payload.overrideReason : null,
              overriddenGates: stringArrayOf(payload.overriddenGates),
              adminBypass: payload.adminBypass === true,
            }
          : {}),
        ...(kind === 'action_pressed'
          ? {
              actionName: typeof payload.actionName === 'string' ? payload.actionName : null,
              comment: typeof payload.comment === 'string' ? payload.comment : null,
              overrideReason:
                typeof payload.overrideReason === 'string' ? payload.overrideReason : null,
              overriddenGates: stringArrayOf(payload.overriddenGates),
              adminBypass: payload.adminBypass === true,
            }
          : {}),
      };
    });
    const last = page[page.length - 1];
    return {
      items,
      nextCursor: rows.length > limit && last ? encodeCursor({ seq: last.seq.toString() }) : null,
    };
  }

  /**
   * Нижняя граница ленты (#748, вариант Б): открытый проект — не-участник
   * без `project.view_secret` видит историю с последнего раскрытия; граница
   * читается из журнала событий (append-only, I9), существующие записи не
   * переписываются. Участие и надзор — полная лента (null).
   */
  private async historyFloor(
    user: AuthUser,
    id: string,
    row: { visibility: string },
  ): Promise<bigint | null> {
    if (row.visibility !== 'open' || user.permissions.includes(Permission.PROJECT_VIEW_SECRET)) {
      return null;
    }
    if (await this.participantsRepo.hasRow(id, user.id)) return null;
    return this.historyRepo.findLastVisibilityChangeSeq(id);
  }

  /** Видимость карточки: секретный — участие или view_secret (404 без оракула). */
  private async assertVisible(user: AuthUser, id: string) {
    const row = await this.repo.findById(id);
    if (!row) throw DomainException.notFound('Project not found');
    if (row.visibility === 'secret') {
      const mine = await this.participantsRepo.hasRow(id, user.id);
      if (!mine && !user.permissions.includes(Permission.PROJECT_VIEW_SECRET)) {
        throw DomainException.notFound('Project not found');
      }
    }
    return row;
  }
}

/** Люди из payload события состава (`project.participants_changed`). */
function changedUsersOf(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return [];
  const value = (payload as { changedUserIds?: unknown }).changedUserIds;
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}

/** Семантика действий состава (#699); пусто — запись старого формата. */
function membershipChangesOf(payload: unknown): ProjectParticipantChange[] {
  if (!payload || typeof payload !== 'object') return [];
  const parsed = projectParticipantChangeSchema
    .array()
    .safeParse((payload as { changes?: unknown }).changes);
  return parsed.success ? parsed.data : [];
}

/** Видимая причина изменения состава; null — старая запись. */
function reasonOf(payload: unknown): ProjectHistoryEntry['reason'] {
  if (!payload || typeof payload !== 'object') return null;
  const parsed = projectParticipantsReasonSchema.safeParse(
    (payload as { reason?: unknown }).reason,
  );
  return parsed.success ? parsed.data : null;
}

/** Направление смены видимости у системной строки очистки состава. */
function visibilityOf(payload: unknown): ProjectVisibility | null {
  if (!payload || typeof payload !== 'object') return null;
  const value = (payload as { visibility?: unknown }).visibility;
  return value === 'open' || value === 'secret' ? value : null;
}

/** Метка автоматического запуска (`payload.via`) для отображения в истории (#856). */
function viaOf(payload: Record<string, unknown>): AutomationVia | null {
  const parsed = automationViaSchema.safeParse(payload.via);
  return parsed.success ? parsed.data : null;
}

/** Безопасное чтение списка кодов обойдённых проверок из payload события. */
function stringArrayOf(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items = raw.filter((item): item is string => typeof item === 'string');
  return items.length > 0 ? items : undefined;
}
