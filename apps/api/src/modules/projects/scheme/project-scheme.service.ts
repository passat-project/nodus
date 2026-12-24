import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  Permission,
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
import { NodeKindsRepository } from '../project-node-kinds.repository.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectParticipantsRepository } from '../project-participants.repository.js';
import { ProjectTypesRepository } from '../project-types.repository.js';
import { ProjectsRepository } from '../projects.repository.js';
import { ProjectsService } from '../projects.service.js';
import { ProjectRoleResolverService } from '../roles/project-role-resolver.service.js';
import {
  assertFolderTreeClearAllowed,
  loadProjectSchemeProgress,
  persistSchemeAndEmitUpdate,
  saveSchemeWorkflowAndReadCurrent,
} from './project-scheme-instance-ops.helpers.js';
import { buildStartWorksPreview } from './project-scheme-preview.helpers.js';
import {
  assertLockedProjectVisible,
  assertNoRestrictedAutoMilestonesAdded,
  assertProjectSchemeEditable,
  canUserEditProjectScheme,
  validateInstanceFolderTreeOrThrow,
} from './scheme-instance.helpers.js';
import {
  assertInstanceSchemePassedUnchanged,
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

    const canEdit = canUserEditProjectScheme(user, project);
    const maskOverride = !user.permissions.includes(Permission.WORKFLOW_MANAGE);
    const workflow = await this.workflowBridge.getProjectInstanceWorkflow?.(
      project.workflowId,
      maskOverride,
    );
    if (!workflow) throw DomainException.notFound('Project workflow not found');

    const scheme = projectSchemeOf(project.schemeJson);
    const folderTree = projectFolderTreeOf(project.folderTreeJson);
    const { passedStageIds, completedCardIds, firedCardIds, firedEdgeIds } =
      await this.loadSchemeProgress(project, scheme);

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
    assertProjectSchemeEditable(user, visible);

    await this.txRunner.run(async (tx) => {
      const locked = await this.projects.lockForUpdate(tx, projectId);
      const fresh = locked ? await this.projects.findById(projectId, tx) : null;
      if (!fresh) throw DomainException.notFound('Project not found');
      await assertLockedProjectVisible(user, fresh, this.participants, tx);
      assertProjectSchemeEditable(user, fresh);
      const type = await this.types.findById(fresh.typeId, tx);
      if (!type) throw DomainException.notFound('Project type not found');

      const previousScheme = projectSchemeOf(fresh.schemeJson);
      const { projectNodes, passedStageIds, firedCardIds, completedCardIds, firedEdgeIds } =
        await this.loadSchemeProgress(fresh, previousScheme, tx);
      assertInstanceSchemePassedUnchanged({
        previous: previousScheme,
        next: body.scheme,
        firedCardIds,
        completedCardIds,
        firedEdgeIds,
      });

      const previousFolderTree = projectFolderTreeOf(fresh.folderTreeJson);
      const nextFolderTree = body.folderTree !== undefined ? body.folderTree : previousFolderTree;
      if (body.folderTree !== undefined && body.folderTree !== null) {
        await validateInstanceFolderTreeOrThrow(
          { customFields: this.customFields, nodeKinds: this.nodeKinds },
          projectId,
          body.folderTree,
          projectNodes,
          tx,
          previousFolderTree,
        );
      } else {
        assertFolderTreeClearAllowed(projectId, body.folderTree, projectNodes);
      }

      const canManageProject =
        fresh.managerId === user.id || user.permissions.includes(Permission.PROJECT_MANAGE);
      const { effectiveScheme, workflowDoc } = await saveSchemeWorkflowAndReadCurrent({
        workflowBridge: this.workflowBridge,
        tx,
        projectId,
        workflowId: fresh.workflowId,
        currentStageId: fresh.stageId,
        passedStageIds,
        canManageProject,
        user,
        body,
      });
      assertNoRestrictedAutoMilestonesAdded({
        user,
        previousScheme,
        nextScheme: effectiveScheme,
        transitions: workflowDoc.transitions,
        stages: workflowDoc.stages,
        canExecuteOpenTransitions: canManageProject,
      });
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
          workflowDoc,
          scheme: effectiveScheme,
          actor: user,
          previousScheme,
        },
        tx,
      );

      await persistSchemeAndEmitUpdate({
        projects: this.projects,
        participants: this.participants,
        eventBus: this.eventBus,
        tx,
        userId: user.id,
        project: fresh,
        body,
        effectiveScheme,
      });
    });
    return this.getInstanceScheme(user, projectId);
  }

  /** Превью стартовых работ для страницы «Исполнители и сроки» (#38 п.16). */
  async previewStartWorks(
    user: AuthUser,
    body: PreviewStartWorksBody,
  ): Promise<PreviewStartWorksResponse> {
    if (!body.projectId && !user.permissions.includes(Permission.PROJECT_CREATE)) {
      throw DomainException.forbidden(
        'Permission project.create is required to preview start works for a new project',
      );
    }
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

  /** Загружает пройденные стадии, сработавшие и завершённые карточки и связи схемы. */
  private loadSchemeProgress(
    project: { id: string; workflowId: string; stageId: string },
    scheme: ProjectSchemeDocument,
    tx?: Prisma.TransactionClient,
  ) {
    return loadProjectSchemeProgress(
      {
        nodes: this.nodes,
        taskOrigins: this.taskOrigins,
        workflowBridge: this.workflowBridge,
        txRunner: this.txRunner,
      },
      project,
      scheme,
      tx,
    );
  }
}
