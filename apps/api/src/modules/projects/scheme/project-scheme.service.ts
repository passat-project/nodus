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
  DICTIONARY_READER,
  type DictionaryReader,
} from '../../dictionaries/ports/dictionary-reader.port.js';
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
  mergeFiredEdgeIds,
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
    @Optional() @Inject(DICTIONARY_READER) private readonly dictionaries?: DictionaryReader,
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
    const progress = await this.loadSchemeProgress(project, scheme);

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
      ...progress,
    };
  }

  /** Сохранение схемы идущего проекта с обязательной причиной (#38 п.15, п.18, п.23). */
  async updateInstanceScheme(
    user: AuthUser,
    projectId: string,
    body: UpdateProjectInstanceSchemeBody,
  ): Promise<ProjectInstanceSchemeResponse> {
    const visible = await this.projectsService.assertVisible(user, projectId);
    this.assertEditable(user, visible);

    await this.txRunner.run(async (tx) => {
      const locked = await this.projects.lockForUpdate(tx, projectId);
      const fresh = locked ? await this.projects.findById(projectId, tx) : null;
      if (!fresh) throw DomainException.notFound('Project not found');
      if (
        fresh.visibility === 'secret' &&
        !user.permissions.includes(Permission.PROJECT_VIEW_SECRET) &&
        fresh.managerId !== user.id &&
        !(await this.participants.rowsOfProject(projectId, tx)).some((r) => r.userId === user.id)
      ) {
        throw DomainException.notFound('Project not found');
      }
      this.assertEditable(user, fresh);
      const type = await this.types.findById(fresh.typeId, tx);
      if (!type) throw DomainException.notFound('Project type not found');

      const previousScheme = projectSchemeOf(fresh.schemeJson);
      const { passedStageIds, firedCardIds, completedCardIds, firedEdgeIds } =
        await this.loadSchemeProgress(fresh, previousScheme, tx);
      assertInstanceSchemePassedUnchanged({
        previous: previousScheme,
        next: body.scheme,
        firedCardIds,
        completedCardIds,
        firedEdgeIds,
      });

      const nextFolderTree =
        body.folderTree !== undefined ? body.folderTree : projectFolderTreeOf(fresh.folderTreeJson);
      if (body.folderTree?.length) {
        await validateInstanceFolderTreeOrThrow(
          { customFields: this.customFields, nodeKinds: this.nodeKinds },
          projectId,
          body.folderTree,
          tx,
        );
      }

      let effectiveScheme: ProjectSchemeDocument = body.scheme;
      if (body.workflow && this.workflowBridge.saveProjectInstanceWorkflow) {
        const saved = await this.workflowBridge.saveProjectInstanceWorkflow(
          tx,
          fresh.workflowId,
          body.workflow,
          user,
          {
            projectId,
            baseVersion: body.baseVersion!,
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
      await validateProjectSchemeOrThrow(
        {
          customFields: this.customFields,
          nodeKinds: this.nodeKinds,
          catalog: this.catalog,
          dictionaries: this.dictionaries,
        },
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

  /** Превью стартовых работ для страницы «Исполнители и сроки» (#38 п.16). */
  async previewStartWorks(
    user: AuthUser,
    body: PreviewStartWorksBody,
  ): Promise<PreviewStartWorksResponse> {
    const project = body.projectId
      ? await this.projectsService.assertVisible(user, body.projectId)
      : null;
    const type = await this.types.findById(project?.typeId ?? body.typeId);
    if (!type) throw DomainException.notFound('Project type not found');
    const deps = {
      participants: this.participants,
      roleResolver: this.roleResolver,
      profiles: this.profiles,
      customFields: this.customFields,
      catalog: this.catalog,
    };
    return buildStartWorksPreview(deps, user, type, project, body);
  }

  /** Загружает пройденные стадии, сработавшие и завершённые карточки и связи схемы. */
  private async loadSchemeProgress(
    project: { id: string; workflowId: string; stageId: string },
    scheme: ProjectSchemeDocument,
    tx?: Prisma.TransactionClient,
  ) {
    const [projectNodes, projectTasks, rawFiredEdges, passedStageIds] = await Promise.all([
      this.nodes.listByProject(project.id, tx),
      this.taskOrigins.projectSchemeTasks?.(project.id, tx) ?? Promise.resolve([]),
      this.workflowBridge.firedSchemeEdgeIds?.(project.workflowId, tx) ?? Promise.resolve([]),
      tx
        ? (this.workflowBridge.passedStageIdsOfProject?.(tx, project.id, project.stageId) ??
          Promise.resolve([]))
        : this.txRunner.run(
            (innerTx) =>
              this.workflowBridge.passedStageIdsOfProject?.(innerTx, project.id, project.stageId) ??
              Promise.resolve([]),
          ),
    ]);
    const { firedCardIds, completedCardIds } = computeSchemeCardProgress(
      scheme,
      projectTasks,
      projectNodes,
    );
    return {
      passedStageIds,
      completedCardIds,
      firedCardIds,
      firedEdgeIds: mergeFiredEdgeIds(rawFiredEdges, projectTasks),
    };
  }

  /** Проверяет, что проект не в архиве и пользователь имеет право править его схему. */
  private assertEditable(
    user: AuthUser,
    project: { id: string; managerId: string; archivedAt: Date | null },
  ): void {
    if (project.archivedAt !== null) {
      throw new DomainException(
        ErrorCode.PROJECT_ARCHIVED,
        'Archived project scheme cannot be edited',
        { projectId: project.id },
      );
    }
    if (!this.canEditProjectScheme(user, project)) {
      throw DomainException.forbidden(
        'Only project manager or project setup administrator can edit project scheme',
      );
    }
  }

  /** Право редактировать схему: только `project.setup.manage` или руководитель неархивного проекта. */
  private canEditProjectScheme(
    user: AuthUser,
    project: { managerId: string; archivedAt: Date | null },
  ): boolean {
    return (
      project.archivedAt === null &&
      (user.permissions.includes(Permission.PROJECT_SETUP_MANAGE) || project.managerId === user.id)
    );
  }
}
