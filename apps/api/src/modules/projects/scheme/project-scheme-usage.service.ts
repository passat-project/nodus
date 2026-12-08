import { Injectable } from '@nestjs/common';
import {
  Permission,
  projectFolderTreeOf,
  projectSchemeOf,
  type ProjectSchemeUsageResponse,
} from '@nodus/contracts';

import type { ProjectActor } from '../ports/project-reader.port.js';
import { ProjectTypesRepository } from '../project-types.repository.js';
import { ProjectsRepository } from '../projects.repository.js';

/**
 * Поиск ссылок на тип папки и тип задачи в деревьях папок и схемах проектов (#38 п.20):
 * используется в окнах архивации/удаления типа папки (`GET /projects/node-kinds/:id/usage`)
 * и типа задачи (`GET /workflows/types/:id/usage`).
 *
 * Видимость одна (I8): секретные проекты включаются в ответ только если пользователь
 * состоит в них или обладает правом `project.view_secret`. Чтение выполняется батчем без N+1
 * и охватывает активные проекты всех типов (включая архивные типы).
 */
@Injectable()
export class ProjectSchemeUsageService {
  constructor(
    private readonly types: ProjectTypesRepository,
    private readonly projects: ProjectsRepository,
  ) {}

  /** Типы проектов и видимые активные проекты, ссылающиеся на тип папки `kindId`. */
  async nodeKindUsage(actor: ProjectActor, kindId: string): Promise<ProjectSchemeUsageResponse> {
    const allTypes = await this.types.list(false);
    const projectTypes = allTypes
      .filter((t) => folderTreeUsesKind(t.folderTree ?? null, kindId))
      .map((t) => ({ id: t.id, name: t.name }));

    const projects = await this.visibleActiveProjectsMatching(actor, (p) =>
      folderTreeUsesKind(p.folderTreeJson, kindId),
    );
    return { projectTypes, projects };
  }

  /** Типы проектов и видимые активные проекты, ссылающиеся на тип задачи `taskTypeId`. */
  async taskTypeUsage(
    actor: ProjectActor,
    taskTypeId: string,
  ): Promise<ProjectSchemeUsageResponse> {
    const allTypes = await this.types.list(false);
    const projectTypes = allTypes
      .filter((t) => schemeUsesTaskType(t.scheme ?? {}, taskTypeId))
      .map((t) => ({ id: t.id, name: t.name }));

    const projects = await this.visibleActiveProjectsMatching(actor, (p) =>
      schemeUsesTaskType(p.schemeJson, taskTypeId),
    );
    return { projectTypes, projects };
  }

  /** Загружает неархивные проекты батчем с учётом видимости секретных проектов (I8) и фильтрует предикатом. */
  private async visibleActiveProjectsMatching(
    actor: ProjectActor,
    predicate: (p: { folderTreeJson: unknown; schemeJson: unknown }) => boolean,
  ): Promise<{ id: string; name: string }[]> {
    const canViewSecret = actor.permissions.includes(Permission.PROJECT_VIEW_SECRET);
    const [rows, memberProjectIds] = await Promise.all([
      this.types.listActiveProjectSchemes(),
      canViewSecret ? Promise.resolve([]) : this.projects.participantProjectIds(actor.id),
    ]);
    const memberSet = new Set(memberProjectIds);
    const matched: { id: string; name: string }[] = [];
    for (const row of rows) {
      if (row.visibility === 'secret' && !canViewSecret && !memberSet.has(row.id)) continue;
      if (predicate(row)) matched.push({ id: row.id, name: row.name });
    }
    return matched.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }
}

/** Проверяет, ссылается ли дерево папок проекта на тип папки `kindId`. */
function folderTreeUsesKind(folderTreeJson: unknown, kindId: string): boolean {
  const tree = projectFolderTreeOf(folderTreeJson);
  return Boolean(tree?.some((node) => node.kindId === kindId));
}

/** Проверяет, ссылается ли хотя бы одна карточка схемы на тип задачи `taskTypeId`. */
function schemeUsesTaskType(schemeJson: unknown, taskTypeId: string): boolean {
  const scheme = projectSchemeOf(schemeJson);
  return scheme.cards.some((card) => card.typeId === taskTypeId);
}
