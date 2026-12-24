import { Inject, Injectable, Optional } from '@nestjs/common';
import type { ProjectNodeChatRef } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectsRepository } from '../projects.repository.js';
import type {
  ProjectActor,
  ProjectChatReader,
  ProjectChatUserState,
} from './project-reader.port.js';
import { ProjectReaderProvider } from './project-reader.provider.js';

/** Признак завершённого/архивного проекта для автоскрытия в мессенджере (#456). */
function isProjectClosed(row: {
  archivedAt: Date | null;
  systemState: string;
  status: string;
}): boolean {
  return (
    row.archivedAt !== null ||
    row.systemState === 'closed' ||
    row.status === 'completed' ||
    row.status === 'archived'
  );
}

/**
 * Реализация `PROJECT_CHAT_READER` (#456): делегирует базовые методы в
 * `ProjectReaderProvider` и предоставляет данные пространства проекта для
 * вкладки «Проекты», ленивых чатов папок `project_node` и единой блокировки структуры.
 */
@Injectable()
export class ProjectChatReaderProvider implements ProjectChatReader {
  constructor(
    private readonly base: ProjectReaderProvider,
    private readonly prisma: PrismaService,
    private readonly projects: ProjectsRepository,
    private readonly nodes: ProjectNodesRepository,
    private readonly flags: FeatureFlagService,
    @Optional() @Inject(USER_PROFILE_READER) private readonly profiles?: UserProfileReader,
  ) {}

  private enabled(): Promise<boolean> {
    return this.flags.isEnabled('projects');
  }

  roster(
    projectId: string,
    tx?: TransactionClient,
  ): Promise<{ managerId: string; managerActive?: boolean; memberIds: string[] } | null> {
    return this.base.roster(projectId, tx);
  }

  canView(projectId: string, actor: ProjectActor): Promise<boolean> {
    return this.base.canView(projectId, actor);
  }

  canPost(projectId: string, actor: ProjectActor, tx?: TransactionClient): Promise<boolean> {
    return this.base.canPost(projectId, actor, tx);
  }

  /** Служебное название проекта для именования его собственного канала/чата. */
  async projectTitleForChat(projectId: string): Promise<string | null> {
    const [ref] = await this.base.refs([projectId]);
    return ref?.name ?? null;
  }

  async userProjectStates(userId: string): Promise<ProjectChatUserState[]> {
    if (!(await this.enabled())) return [];
    const ids = await this.projects.participantProjectIds(userId);
    if (ids.length === 0) return [];
    const [rows, refs, folderCounts, memberCounts] = await Promise.all([
      this.prisma.project.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          name: true,
          color: true,
          status: true,
          systemState: true,
          archivedAt: true,
          type: { select: { icon: true } },
        },
      }),
      this.base.refs(ids),
      this.prisma.projectNode.groupBy({
        by: ['projectId'],
        where: { projectId: { in: ids } },
        _count: { _all: true },
      }),
      // Считаем уникальных активных участников без прямого JOIN users (I3/I6, #1686).
      this.profiles?.listDeactivatedIds
        ? this.profiles.listDeactivatedIds().then((deactivatedIds) =>
            this.prisma.$queryRaw<{ project_id: string; cnt: number }[]>(Prisma.sql`
              SELECT project_id, COUNT(DISTINCT user_id)::int AS cnt
              FROM project_participants
              WHERE project_id = ANY(${ids}::uuid[])
                ${deactivatedIds.length > 0 ? Prisma.sql`AND user_id <> ALL(${deactivatedIds}::uuid[])` : Prisma.empty}
              GROUP BY project_id
            `),
          )
        : this.prisma.$queryRaw<{ project_id: string; cnt: number }[]>(Prisma.sql`
            SELECT project_id, COUNT(DISTINCT user_id)::int AS cnt
            FROM project_participants
            WHERE project_id = ANY(${ids}::uuid[])
            GROUP BY project_id
          `),
    ]);
    const refMap = new Map(refs.map((r) => [r.id, r]));
    const withFolders = new Set(
      folderCounts.filter((c) => c._count._all > 0).map((c) => c.projectId),
    );
    const membersCountByProject = new Map(memberCounts.map((row) => [row.project_id, row.cnt]));
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      code: refMap.get(row.id)?.code ?? null,
      color: row.color,
      icon: row.type.icon,
      closed: isProjectClosed(row),
      hasFolders: withFolders.has(row.id),
      membersCount: membersCountByProject.get(row.id) ?? 0,
    }));
  }

  async nodeInfo(
    projectId: string,
    nodeId: string,
    tx?: TransactionClient,
  ): Promise<ProjectNodeChatRef | null> {
    if (!(await this.enabled())) return null;
    const db = tx ?? this.prisma;
    const node = await db.projectNode.findFirst({
      where: { id: nodeId, projectId },
      select: {
        id: true,
        projectId: true,
        name: true,
        code: true,
        kind: { select: { name: true, icon: true, color: true } },
      },
    });
    if (!node) return null;
    return {
      id: node.id,
      projectId: node.projectId,
      name: node.name,
      code: node.code ?? null,
      kindIcon: (node.kind?.icon ?? null) as ProjectNodeChatRef['kindIcon'],
      kindColor: (node.kind?.color ?? null) as ProjectNodeChatRef['kindColor'],
      kindName: node.kind?.name ?? null,
    };
  }

  async nodeRefs(nodeIds: readonly string[]): Promise<ProjectNodeChatRef[]> {
    const unique = [...new Set(nodeIds)];
    if (unique.length === 0 || !(await this.enabled())) return [];
    const rows = await this.prisma.projectNode.findMany({
      where: { id: { in: unique } },
      select: {
        id: true,
        projectId: true,
        name: true,
        code: true,
        kind: { select: { name: true, icon: true, color: true } },
      },
    });
    return rows.map((node) => ({
      id: node.id,
      projectId: node.projectId,
      name: node.name,
      code: node.code ?? null,
      kindIcon: (node.kind?.icon ?? null) as ProjectNodeChatRef['kindIcon'],
      kindColor: (node.kind?.color ?? null) as ProjectNodeChatRef['kindColor'],
      kindName: node.kind?.name ?? null,
    }));
  }

  async projectStatus(
    projectId: string,
    tx?: TransactionClient,
  ): Promise<{ closed: boolean; archived: boolean } | null> {
    if (!(await this.enabled())) return null;
    const db = tx ?? this.prisma;
    const row = await db.project.findUnique({
      where: { id: projectId },
      select: { archivedAt: true, systemState: true, status: true },
    });
    if (!row) return null;
    return {
      closed: isProjectClosed(row),
      archived: row.archivedAt !== null || row.status === 'archived',
    };
  }

  async lockNodeStructureForChat(
    projectId: string,
    tx: TransactionClient,
  ): Promise<{ status: string; archived: boolean } | null> {
    if (!(await this.enabled())) return null;
    const row = await this.nodes.lockStructure(tx, projectId);
    if (!row) return null;
    return { status: row.status, archived: row.status === 'archived' };
  }
}
