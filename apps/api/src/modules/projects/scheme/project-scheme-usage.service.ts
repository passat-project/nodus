import { Injectable } from '@nestjs/common';
import {
  Permission,
  projectFolderTreeOf,
  projectSchemeOf,
  type ProjectSchemeUsageResponse,
} from '@nodus/contracts';

import type { ProjectActor } from '../ports/project-reader.port.js';
import { ProjectParticipantsRepository } from '../project-participants.repository.js';
import { ProjectTypesRepository } from '../project-types.repository.js';
import { ProjectsRepository } from '../projects.repository.js';

/**
 * Поиск ссылок на тип папки и тип задачи в деревьях папок и схемах проектов (#38 п.20):
 * используется в окнах архивации/удаления типа папки (`GET /projects/node-kinds/:id/usage`)
 * и типа задачи (`GET /workflows/types/:id/usage`).
 *
 * Видимость одна (I8): секретные проекты включаются в ответ только если пользователь
 * состоит в них или обладает правом `project.view_secret`.
 */
@Injectable()
export class ProjectSchemeUsageService {
  constructor(
    private readonly types: ProjectTypesRepository,
    private readonly projects: ProjectsRepository,
    private readonly participants: ProjectParticipantsRepository,
  ) {}

  /** Типы проектов и видимые активные проекты, ссылающиеся на тип папки `kindId`. */
  async nodeKindUsage(actor: ProjectActor, kindId: string): Promise<ProjectSchemeUsageResponse> {
    const allTypes = await this.types.list(false);
    const projectTypes = allTypes
      .filter((t) => treeOrSchemeUsesKind(t.folderTree ?? null, t.scheme ?? {}, kindId))
      .map((t) => ({ id: t.id, name: t.name }));

    const projects = await this.visibleActiveProjectsMatching(
      actor,
      allTypes.map((t) => t.id),
      (p) => treeOrSchemeUsesKind(p.folderTreeJson, p.schemeJson, kindId),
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

    const projects = await this.visibleActiveProjectsMatching(
      actor,
      allTypes.map((t) => t.id),
      (p) => schemeUsesTaskType(p.schemeJson, taskTypeId),
    );
    return { projectTypes, projects };
  }

  /** Загружает неархивные проекты с учётом видимости секретных проектов (I8) и фильтрует предикатом. */
  private async visibleActiveProjectsMatching(
    actor: ProjectActor,
    typeIds: readonly string[],
    predicate: (p: { folderTreeJson: unknown; schemeJson: unknown }) => boolean,
  ): Promise<{ id: string; name: string }[]> {
    if (typeIds.length === 0) return [];
    const canViewSecret = actor.permissions.includes(Permission.PROJECT_VIEW_SECRET);
    const rows = await this.projects.listByTypes(typeIds);
    const matched: { id: string; name: string }[] = [];
    for (const row of rows) {
      const full = await this.projects.findById(row.id);
      if (!full || full.archivedAt !== null) continue;
      if (
        full.visibility === 'secret' &&
        !canViewSecret &&
        !(await this.participants.hasRow(full.id, actor.id))
      ) {
        continue;
      }
      if (predicate(full)) {
        matched.push({ id: full.id, name: full.name });
      }
    }
    return matched.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }
}

/** Проверяет, ссылается ли дерево папок или область схемы на тип папки `kindId`. */
function treeOrSchemeUsesKind(
  folderTreeJson: unknown,
  schemeJson: unknown,
  kindId: string,
): boolean {
  const tree = projectFolderTreeOf(folderTreeJson);
  if (tree?.some((node) => node.kindId === kindId)) return true;
  if (!tree) return false;
  const kindTreeNodeIds = new Set(tree.filter((n) => n.kindId === kindId).map((n) => n.id));
  if (kindTreeNodeIds.size === 0) return false;
  const scheme = projectSchemeOf(schemeJson);
  return scheme.areas.some((area) => kindTreeNodeIds.has(area.treeNodeId));
}

/** Проверяет, ссылается ли хотя бы одна карточка схемы на тип задачи `taskTypeId`. */
function schemeUsesTaskType(schemeJson: unknown, taskTypeId: string): boolean {
  const scheme = projectSchemeOf(schemeJson);
  return scheme.cards.some((card) => card.typeId === taskTypeId);
}
