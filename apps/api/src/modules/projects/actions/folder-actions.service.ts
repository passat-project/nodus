import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  PROJECT_EVENTS,
  Permission,
  customFieldIdOfKey,
  type AuthUser,
  type CustomFieldValue,
  type ExecuteFolderActionBody,
  type ExecuteFolderActionResponse,
  type FolderAvailableActionsResponse,
  type ProjectRole,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  PROJECT_SCHEME_BUTTONS,
  type ProjectSchemeButtonsPort,
} from '../../../core/ports/project-scheme-buttons.port.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import {
  FOLDER_WORKFLOW_BRIDGE,
  type FolderWorkflowBridge,
} from '../../workflows/ports/folder-workflow-bridge.port.js';
import { FolderIndicatorHydratorService } from '../indicators/folder-indicator-hydrator.service.js';
import { FolderIndicatorRecalcService } from '../indicators/folder-indicator-recalc.service.js';
import { projectAudience } from '../project-audience.js';
import { NodeKindsRepository } from '../project-node-kinds.repository.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectParticipantsRepository } from '../project-participants.repository.js';
import { nodeToDto } from '../project-structure.mapper.js';
import { ProjectValuesWriter } from '../project-values.writer.js';
import { ProjectsRepository } from '../projects.repository.js';
import { ProjectsService } from '../projects.service.js';
import {
  buildNodeActionExecutedPayload,
  pickAllowedFolderActionPatch,
} from './folder-action-dto.helpers.js';
import {
  collectAvailableFolderActions,
  evaluateFolderActionConditions,
  evaluateFolderActionValidators,
  validateFolderActionFormInput,
} from './folder-action-exec.helpers.js';
import {
  asJsonRecord,
  assertFolderActionGatePassed,
  assertFolderActionProjectActive,
  checkFolderActionDeciders,
  collectProjectRoles,
} from './folder-action-helpers.js';

/**
 * Сервис действий типа папки без смены статуса (#865, ADR-0042, §11):
 * - `available`: ленивый список действий, доступных пользователю на конкретной
 *   папке (решающие, условия показа, валидаторы, окно и `stepInputs`).
 * - `execute`: транзакционное выполнение с `lockNode`, перепроверкой прав,
 *   валидаторов и окна под замком, записью разрешённых полей, запуском шагов
 *   каталога (`StepRunner`), синхронным пересчётом показателей папки и записью
 *   события `project.node_action_executed` в историю проекта + WS.
 */
@Injectable()
export class FolderActionsService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly projects: ProjectsService,
    private readonly projectsRepo: ProjectsRepository,
    private readonly participants: ProjectParticipantsRepository,
    private readonly nodes: ProjectNodesRepository,
    private readonly kinds: NodeKindsRepository,
    private readonly writer: ProjectValuesWriter,
    private readonly indicatorRecalc: FolderIndicatorRecalcService,
    private readonly indicatorHydrator: FolderIndicatorHydratorService,
    @Inject(FOLDER_WORKFLOW_BRIDGE) private readonly workflowBridge: FolderWorkflowBridge,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roles: RoleMembershipReader,
    @Optional()
    @Inject(PROJECT_SCHEME_BUTTONS)
    private readonly schemeButtons?: ProjectSchemeButtonsPort,
  ) {}

  /** Доступные пользователю действия папки (`GET /projects/:projectId/nodes/:nodeId/actions`). */
  async available(
    user: AuthUser,
    projectId: string,
    nodeId: string,
  ): Promise<FolderAvailableActionsResponse> {
    await this.projects.assertVisible(user, projectId);
    const project = await this.projectsRepo.findById(projectId);
    if (!project || Boolean(project.archivedAt) || project.status === 'archived') {
      return { actions: [] };
    }
    const node = await this.nodes.findInProject(projectId, nodeId);
    if (!node) throw DomainException.notFound('Folder not found');
    const kind = await this.kinds.findById(node.kindId);
    if (!kind || (kind.actions?.length ?? 0) === 0) return { actions: [] };

    const [projectRoles, portalRoleList] = await Promise.all([
      this.resolveProjectRoles(projectId, user.id),
      this.roles.effectiveRoleIds(user.id),
    ]);
    // В секретном проекте действия папок доступны только его участникам (#856, read-only надзор не жмёт).
    if (project.visibility === 'secret' && projectRoles.size === 0) {
      return { actions: [] };
    }
    const portalRoleIds = new Set(portalRoleList);
    const customFields = asJsonRecord(node.customFields);
    const canOverrideGates = user.permissions.includes(Permission.TASK_OVERRIDE_GATE);

    const actions = await this.txRunner.run((tx) =>
      collectAvailableFolderActions({
        tx,
        projectId,
        nodeId,
        user,
        actions: kind.actions ?? [],
        projectRoles,
        portalRoleIds,
        customFields,
        canOverrideGates,
        workflowBridge: this.workflowBridge,
        schemeButtons: this.schemeButtons,
      }),
    );

    return { actions };
  }

  /** Выполнение действия папки (`POST /projects/:projectId/nodes/:nodeId/actions/:actionId/execute`). */
  async execute(
    user: AuthUser,
    projectId: string,
    nodeId: string,
    actionId: string,
    body: ExecuteFolderActionBody,
  ): Promise<ExecuteFolderActionResponse> {
    await this.projects.assertVisible(user, projectId);
    const [portalRoleIds, stageData] = await Promise.all([
      this.roles.effectiveRoleIds(user.id).then((ids) => new Set(ids)),
      this.indicatorRecalc.prefetchStageData?.() ?? Promise.resolve(undefined),
    ]);
    const canOverrideGates = user.permissions.includes(Permission.TASK_OVERRIDE_GATE);

    const { freshNode, kind, createdTaskIds, adminBypass } = await this.txRunner.runRetryable(
      async (tx) => {
        await this.writer.lockNode(tx, projectId, nodeId);
        // Перепроверяем видимость и архив под замком FOR UPDATE (TOCTOU open→secret / архив).
        const lockedProject = await this.projectsRepo.findById(projectId, tx);
        if (!lockedProject) throw DomainException.notFound('Project not found');
        const projectRoles = await this.resolveProjectRoles(projectId, user.id, tx);
        assertFolderActionProjectActive(lockedProject, projectRoles, user);
        const node = await this.nodes.findInProject(projectId, nodeId, tx);
        if (!node) throw DomainException.notFound('Folder not found');
        const nodeKind = await this.kinds.findById(node.kindId, tx);
        const action = nodeKind?.actions?.find((item) => item.id === actionId);
        if (!nodeKind || !action) throw DomainException.notFound('Folder action not found');

        const customFields = asJsonRecord(node.customFields);
        const decision = checkFolderActionDeciders(action.rules.deciders, {
          user,
          projectRoles,
          portalRoleIds,
          nodeCustomFields: customFields,
        });
        if (!decision.allowed) {
          throw new DomainException(
            ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED,
            'Folder action is not allowed',
            { actionId },
            403,
          );
        }
        // 1. Условия показа (`conditions`) проверяются ДО записи полей окна.
        const visible = await evaluateFolderActionConditions(
          this.workflowBridge,
          tx,
          nodeId,
          user,
          projectRoles,
          canOverrideGates,
          action.rules.conditions,
        );
        if (!visible) {
          throw new DomainException(
            ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED,
            'Folder action conditions are not met',
            { actionId },
            403,
          );
        }
        const submittedCf = asJsonRecord(body.form?.fields?.customFields);
        const comment = body.form?.comment?.trim() || null;
        await validateFolderActionFormInput({
          tx,
          projectId,
          nodeId,
          action,
          submittedCf,
          currentCustomFields: customFields,
          comment,
          steps: body.form?.steps,
          user,
          schemeButtons: this.schemeButtons,
        });

        // 2. Записываем разрешённые поля формы внутри транзакции ДО валидаторов,
        // чтобы валидаторы оценивали уже введённые пользователем значения (при отказе tx откатится).
        const userPatch = pickAllowedFolderActionPatch(action, submittedCf, customFieldIdOfKey);
        if (userPatch) {
          await this.writer.writeNodeUserPatch(
            tx,
            user,
            projectId,
            nodeId,
            userPatch as Record<string, CustomFieldValue | null>,
          );
        }

        // 3. Валидаторы (`validators`) оцениваются ПОСЛЕ записи полей окна в той же транзакции
        // с до-оконными ролями/правами обхода.
        const validatorEval = await evaluateFolderActionValidators(
          this.workflowBridge,
          tx,
          nodeId,
          user,
          projectRoles,
          canOverrideGates,
          action.rules.validators,
        );
        assertFolderActionGatePassed(actionId, validatorEval, body);
        const overrideReason =
          validatorEval.blockedBy.length > 0 && body.override ? body.reason?.trim() || null : null;

        const stepResult = await this.workflowBridge.runNodeActionSteps(
          tx,
          nodeId,
          user,
          { id: action.id, name: action.name },
          action.rules.steps,
          body.form?.steps,
        );
        const schemeTaskIds = this.schemeButtons
          ? await this.schemeButtons.executeForButton(
              tx,
              { kind: 'folder_action', projectId, nodeId, actionId: action.id },
              user,
              body.form?.steps,
            )
          : [];
        const createdTaskIds = [...stepResult.createdTaskIds, ...schemeTaskIds];

        await this.indicatorRecalc.recalcNode(tx, projectId, nodeId, user.id, {
          emitEvent: false,
          stageData,
        });
        await this.eventBus.emit(
          tx,
          PROJECT_EVENTS.NODE_ACTION_EXECUTED,
          buildNodeActionExecutedPayload({
            projectId,
            node,
            action,
            comment,
            overrideReason,
            blockedBy: validatorEval.blockedBy,
            override: body.override,
            createdTaskIds,
            adminBypass: decision.adminBypass,
            audience: await projectAudience(this.participants, lockedProject, tx),
          }),
          { actorId: user.id, aggregateType: 'project', aggregateId: projectId },
        );

        return {
          freshNode: (await this.nodes.findInProject(projectId, nodeId, tx)) ?? node,
          kind: nodeKind,
          createdTaskIds,
          adminBypass: decision.adminBypass,
        };
      },
    );

    const hydrated = await this.indicatorHydrator.hydrateMany(user, [freshNode], [kind]);
    return {
      node: nodeToDto(freshNode, null, undefined, hydrated.get(freshNode.id), kind.titleFormula),
      createdTaskIds,
      adminBypass,
    };
  }

  private async resolveProjectRoles(
    projectId: string,
    userId: string,
    tx?: TransactionClient,
  ): Promise<Set<ProjectRole>> {
    const [project, rows] = await Promise.all([
      this.projectsRepo.findById(projectId, tx),
      this.participants.rowsOfProject(projectId, tx),
    ]);
    return collectProjectRoles(project?.managerId, rows, userId);
  }
}
