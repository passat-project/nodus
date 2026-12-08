import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  Permission,
  PROJECT_EVENTS,
  projectFolderTreeOf,
  projectSchemeOf,
  type AuthUser,
  type PreviewStartWorksBody,
  type PreviewStartWorksResponse,
  type ProjectInstanceSchemeResponse,
  type ProjectSchemeDocument,
  type UpdateProjectInstanceSchemeBody,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  TASK_ORIGIN_READER,
  type TaskOriginReader,
} from '../../tasks/ports/task-origin-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import {
  PROJECT_WORKFLOW_BRIDGE,
  type ProjectWorkflowBridge,
} from '../../workflows/ports/project-workflow-bridge.port.js';
import { projectAudience } from '../project-audience.js';
import { NodeKindsRepository } from '../project-node-kinds.repository.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectParticipantsRepository } from '../project-participants.repository.js';
import { ProjectTypesRepository } from '../project-types.repository.js';
import { ProjectsRepository } from '../projects.repository.js';
import { ProjectsService } from '../projects.service.js';
import { ProjectRoleResolverService } from '../roles/project-role-resolver.service.js';
import { buildStartWorksPreview } from './project-scheme-preview.helpers.js';
import { computeSchemeCardProgress } from './scheme-graph.helpers.js';
import { remapProjectSchemeIds } from './scheme-remap.js';
import {
  assertInstanceSchemePassedUnchanged,
  validateInstanceFolderTreeOrThrow,
  validateProjectSchemeOrThrow,
} from './scheme-validation.helpers.js';

/**
 * Сервис редактора схемы идущего проекта и превью стартовых работ (#38 п.14–16, п.18):
 * - `getInstanceScheme` — читает собственную копию маршрута, дерева папок и схемы проекта
 *   вместе со списком пройденных/сработавших элементов и флагом `canEdit`
 *   (править могут только обладатель `project.setup.manage` и руководитель проекта; помощники — нет);
 * - `updateInstanceScheme` — сохраняет будущие шаги схемы с обязательной причиной,
 *   проверкой пройденного, валидацией `checkProjectScheme`, аудитом и записью в историю проекта;
 * - `previewStartWorks` — предпросмотр стартовых работ для страницы «Исполнители и сроки».
 */
@Injectable()
export class ProjectSchemeService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly projectsService: ProjectsService,
    private readonly projects: ProjectsRepository,
    private readonly types: ProjectTypesRepository,
    private readonly nodes: ProjectNodesRepository,
    private readonly nodeKinds: NodeKindsRepository,
    private readonly participants: ProjectParticipantsRepository,
    private readonly roleResolver: ProjectRoleResolverService,
    private readonly eventBus: EventBus,
    @Inject(PROJECT_WORKFLOW_BRIDGE) private readonly workflowBridge: ProjectWorkflowBridge,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(TASK_ORIGIN_READER) private readonly taskOrigins: TaskOriginReader,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
  ) {}

  /** Чтение схемы идущего проекта (#38 п.15). Видит любой, кому виден проект. */
  async getInstanceScheme(
    user: AuthUser,
    projectId: string,
  ): Promise<ProjectInstanceSchemeResponse> {
    const project = await this.projectsService.assertVisible(user, projectId);
    const type = await this.types.findById(project.typeId);
    if (!type) throw DomainException.notFound('Project type not found');

    const canEdit = this.canEditProjectScheme(user, project);
    const maskOverride = !user.permissions.includes(Permission.WORKFLOW_MANAGE);
    const workflow = await this.workflowBridge.getProjectInstanceWorkflow?.(
      project.workflowId,
      maskOverride,
    );
    if (!workflow) throw DomainException.notFound('Project workflow not found');

    const scheme = projectSchemeOf(project.schemeJson);
    const folderTree = projectFolderTreeOf(project.folderTreeJson);
    const [projectNodes, projectTasks, firedEdgeIds, passedStageIds] = await Promise.all([
      this.nodes.listByProject(projectId),
      this.taskOrigins.projectSchemeTasks
        ? this.taskOrigins.projectSchemeTasks(projectId)
        : Promise.resolve([]),
      this.workflowBridge.firedSchemeEdgeIds
        ? this.workflowBridge.firedSchemeEdgeIds(project.workflowId)
        : Promise.resolve([]),
      this.txRunner.run((tx) =>
        this.workflowBridge.passedStageIdsOfProject
          ? this.workflowBridge.passedStageIdsOfProject(tx, projectId, project.stageId)
          : Promise.resolve([]),
      ),
    ]);

    const { firedCardIds, completedCardIds } = computeSchemeCardProgress(
      scheme,
      projectTasks,
      projectNodes,
    );

    return {
      projectId: project.id,
      projectName: project.name,
      typeId: type.id,
      typeName: type.name,
      currentStageId: project.stageId,
      workflow,
      folderTree,
      scheme,
      roles: type.roles ?? [],
      canEdit,
      passedStageIds,
      completedCardIds,
      firedCardIds,
      firedEdgeIds,
    };
  }

  /** Сохранение схемы идущего проекта с обязательной причиной (#38 п.15, п.18, п.23). */
  async updateInstanceScheme(
    user: AuthUser,
    projectId: string,
    body: UpdateProjectInstanceSchemeBody,
  ): Promise<ProjectInstanceSchemeResponse> {
    const visible = await this.projectsService.assertVisible(user, projectId);
    if (visible.archivedAt !== null) {
      throw new DomainException(
        ErrorCode.PROJECT_ARCHIVED,
        'Archived project scheme cannot be edited',
        { projectId },
      );
    }
    if (!this.canEditProjectScheme(user, visible)) {
      throw DomainException.forbidden(
        'Only project manager or project setup administrator can edit project scheme',
      );
    }

    await this.txRunner.run(async (tx) => {
      // Перепроверяем права, секретность и архив под `FOR UPDATE` (защита от TOCTOU).
      const locked = await this.projects.lockForUpdate(tx, projectId);
      if (!locked) throw DomainException.notFound('Project not found');
      const fresh = await this.projects.findById(projectId, tx);
      if (!fresh) throw DomainException.notFound('Project not found');
      if (fresh.archivedAt !== null) {
        throw new DomainException(
          ErrorCode.PROJECT_ARCHIVED,
          'Archived project scheme cannot be edited',
          { projectId },
        );
      }
      if (!this.canEditProjectScheme(user, fresh)) {
        throw DomainException.forbidden(
          'Only project manager or project setup administrator can edit project scheme',
        );
      }
      const type = await this.types.findById(fresh.typeId, tx);
      if (!type) throw DomainException.notFound('Project type not found');

      const [projectNodes, projectTasks, firedEdgeIds, passedStageIds] = await Promise.all([
        this.nodes.listByProject(projectId, tx),
        this.taskOrigins.projectSchemeTasks
          ? this.taskOrigins.projectSchemeTasks(projectId, tx)
          : Promise.resolve([]),
        this.workflowBridge.firedSchemeEdgeIds
          ? this.workflowBridge.firedSchemeEdgeIds(fresh.workflowId, tx)
          : Promise.resolve([]),
        this.workflowBridge.passedStageIdsOfProject
          ? this.workflowBridge.passedStageIdsOfProject(tx, projectId, fresh.stageId)
          : Promise.resolve([]),
      ]);

      const previousScheme = projectSchemeOf(fresh.schemeJson);
      const { firedCardIds, completedCardIds } = computeSchemeCardProgress(
        previousScheme,
        projectTasks,
        projectNodes,
      );

      // 1. Проверяем неизменяемость сработавших и полностью пройденных элементов схемы.
      assertInstanceSchemePassedUnchanged({
        previous: previousScheme,
        next: body.scheme,
        firedCardIds,
        completedCardIds,
        firedEdgeIds,
      });

      // 2. Проверяем дерево папок, если оно передано.
      const nextFolderTree =
        body.folderTree !== undefined ? body.folderTree : projectFolderTreeOf(fresh.folderTreeJson);
      if (body.folderTree && body.folderTree.length > 0) {
        await validateInstanceFolderTreeOrThrow(
          { customFields: this.customFields, nodeKinds: this.nodeKinds },
          projectId,
          body.folderTree,
          tx,
        );
      }

      // 3. Сохраняем экземплярный маршрут проекта (если передан) и перемапливаем новые id в `scheme`.
      let effectiveScheme: ProjectSchemeDocument = body.scheme;
      if (body.workflow && this.workflowBridge.saveProjectInstanceWorkflow) {
        const saved = await this.workflowBridge.saveProjectInstanceWorkflow(
          tx,
          fresh.workflowId,
          body.workflow,
          user,
          {
            baseVersion: body.baseVersion,
            passedStageIds,
            currentStageId: fresh.stageId,
          },
        );
        effectiveScheme = remapProjectSchemeIds(
          body.scheme,
          saved.stageIdMap,
          saved.transitionIdMap,
          saved.actionIdMap,
        );
      }

      const currentWorkflow = await this.workflowBridge.getProjectInstanceWorkflow?.(
        fresh.workflowId,
        false,
        tx,
      );
      if (!currentWorkflow) throw DomainException.notFound('Project workflow not found');

      // 4. Прогоняем полную валидацию схемы (#38 п.18).
      await validateProjectSchemeOrThrow(
        { customFields: this.customFields, nodeKinds: this.nodeKinds, catalog: this.catalog },
        {
          projectTypeId: type.id,
          folderTree: nextFolderTree,
          roles: type.roles ?? [],
          workflowDoc: currentWorkflow.document,
          scheme: effectiveScheme,
        },
        tx,
      );

      await this.projects.update(tx, projectId, {
        schemeJson: effectiveScheme as unknown as Prisma.InputJsonValue,
        ...(body.folderTree !== undefined
          ? {
              folderTreeJson:
                body.folderTree === null
                  ? Prisma.JsonNull
                  : (body.folderTree as unknown as Prisma.InputJsonValue),
            }
          : {}),
      });

      const audience = [
        ...new Set([...(await projectAudience(this.participants, fresh, tx)), user.id]),
      ];
      await this.eventBus.emit(
        tx,
        PROJECT_EVENTS.SCHEME_UPDATED,
        {
          projectId,
          reason: body.reason,
          cardsCount: effectiveScheme.cards.length,
          edgesCount: effectiveScheme.edges.length,
          audience,
        },
        { actorId: user.id, aggregateType: 'project', aggregateId: projectId },
      );
    });

    return this.getInstanceScheme(user, projectId);
  }

  /**
   * Превью стартовых работ для страницы «Исполнители и сроки» (#38 п.16):
   * вычисляет список задач, которые появятся сразу для выбранных папок состава,
   * их формульные названия, исполнителей по ролям и сроки.
   */
  async previewStartWorks(
    user: AuthUser,
    body: PreviewStartWorksBody,
  ): Promise<PreviewStartWorksResponse> {
    const project = body.projectId
      ? await this.projectsService.assertVisible(user, body.projectId)
      : null;
    const type = await this.types.findById(project?.typeId ?? body.typeId);
    if (!type) throw DomainException.notFound('Project type not found');
    return buildStartWorksPreview(
      {
        participants: this.participants,
        roleResolver: this.roleResolver,
        profiles: this.profiles,
        customFields: this.customFields,
        catalog: this.catalog,
      },
      user,
      type,
      project,
      body,
    );
  }

  /** Правят только обладатель `project.setup.manage` и руководитель проекта (помощники — нет, ADR-0065 п.9). */
  private canEditProjectScheme(
    user: AuthUser,
    project: { managerId: string; archivedAt: Date | null },
  ): boolean {
    if (project.archivedAt !== null) return false;
    return (
      user.permissions.includes(Permission.PROJECT_SETUP_MANAGE) || project.managerId === user.id
    );
  }
}
