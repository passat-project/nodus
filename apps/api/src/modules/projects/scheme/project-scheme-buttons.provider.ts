import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  projectSchemeOf,
  type ProjectSchemeCard,
  type StepInputDescriptor,
  type TransitionFormInput,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../../core/ports/org-structure.port.js';
import type {
  ProjectSchemeButtonsPort,
  SchemeButtonTrigger,
} from '../../../core/ports/project-scheme-buttons.port.js';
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
import { TASK_REF_READER, type TaskRefReader } from '../../tasks/ports/task-ref-reader.port.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectParticipantsRepository } from '../project-participants.repository.js';
import { ProjectsRepository, type ProjectRow } from '../projects.repository.js';
import { ProjectRoleResolverService } from '../roles/project-role-resolver.service.js';
import { buildDescriptorForSchemeCard } from './project-scheme-buttons-desc.helpers.js';
import {
  executePerPickSchemeCard,
  executeSingleSchemeCard,
} from './project-scheme-buttons-exec.helpers.js';
import {
  assembleSchemeButtonContext,
  resolveButtonTriggerLocation,
  SCHEME_EDGE_STEP_PREFIX,
  triggerSourceMeta,
  type SchemeButtonContext,
} from './project-scheme-buttons.helpers.js';
import {
  extractOptionLabelsFromDefinitions,
  resolveBuiltInProjectRoleUserId,
} from './project-scheme-engine.helpers.js';
import { ProjectSchemeEngineService } from './project-scheme-engine.service.js';
import { isSchemeCardActive } from './scheme-graph.helpers.js';

/**
 * Реализация порта `PROJECT_SCHEME_BUTTONS` (#38 п.4, п.8):
 * - формирует `StepInputDescriptor[]` для связей `mode='by_button'` (`scheme_areas`, `employees`, `departments`, `field`, `single`);
 * - исполняет подтверждённые пользователем связи в той же транзакции нажатия кнопки.
 */
@Injectable()
export class ProjectSchemeButtonsProvider implements ProjectSchemeButtonsPort {
  constructor(
    private readonly projects: ProjectsRepository,
    private readonly nodes: ProjectNodesRepository,
    private readonly participants: ProjectParticipantsRepository,
    private readonly roleResolver: ProjectRoleResolverService,
    private readonly engine: ProjectSchemeEngineService,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(TASK_ORIGIN_READER) private readonly taskOrigins: TaskOriginReader,
    @Optional() @Inject(TASK_REF_READER) private readonly taskRefs?: TaskRefReader,
    @Optional() @Inject(ORG_STRUCTURE_READER) private readonly org?: OrgStructureReader,
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
    @Optional() private readonly featureFlags?: FeatureFlagService,
  ) {}

  /** Собирает дескрипторы окна подтверждения (`StepInputDescriptor[]`) для всех связей «по кнопке». */
  async inputsForButton(
    tx: TransactionClient,
    trigger: SchemeButtonTrigger,
    actor: { id: string; permissions: readonly string[] },
  ): Promise<StepInputDescriptor[]> {
    const ctx = await this.loadTriggerContext(tx, trigger);
    if (!ctx || ctx.matchingEdges.length === 0) return [];
    const { sourceRecord } = triggerSourceMeta(trigger);

    const descDeps = {
      participants: this.participants,
      roleResolver: this.roleResolver,
      profiles: this.profiles,
      taskRefs: this.taskRefs,
      org: this.org,
      resolveDefaultAssigneeRef: this.resolveDefaultAssigneeRef.bind(this),
    };
    const descriptors: StepInputDescriptor[] = [];
    for (const edge of ctx.matchingEdges) {
      if (edge.target.kind !== 'card') continue;
      const targetCardId = edge.target.cardId;
      const card = ctx.scheme.cards.find((c) => c.id === targetCardId);
      if (
        !card ||
        card.createdBy !== 'scheme' ||
        !isSchemeCardActive(
          ctx.scheme,
          card,
          ctx.projectValues,
          ctx.nodesByTreeNodeId,
          ctx.fieldIdByNumber,
        )
      ) {
        continue;
      }

      const stepId = `${SCHEME_EDGE_STEP_PREFIX}${edge.id}`;
      const descriptor = await buildDescriptorForSchemeCard(
        descDeps,
        tx,
        ctx,
        edge,
        card,
        stepId,
        sourceRecord.id,
        actor,
      );
      if (descriptor) descriptors.push(descriptor);
    }
    return descriptors;
  }

  /** Исполняет подтверждённые пользователем связи «по кнопке» в транзакции нажатия кнопки. */
  async executeForButton(
    tx: TransactionClient,
    trigger: SchemeButtonTrigger,
    actor: { id: string; permissions: readonly string[] },
    stepInputs?: TransitionFormInput['steps'],
  ): Promise<string[]> {
    const ctx = await this.loadTriggerContext(tx, trigger);
    if (!ctx || ctx.matchingEdges.length === 0) return [];

    const createdIds: string[] = [];
    const { sourceRecord, parentOrRelated } = triggerSourceMeta(trigger);
    const execDeps = {
      participants: this.participants,
      roleResolver: this.roleResolver,
      engine: this.engine,
      profiles: this.profiles,
      org: this.org,
      taskRefs: this.taskRefs,
      resolveDefaultAssigneeId: this.resolveDefaultAssigneeId.bind(this),
    };
    for (const edge of ctx.matchingEdges) {
      if (edge.target.kind !== 'card') continue;
      const targetCardId = edge.target.cardId;
      const card = ctx.scheme.cards.find((c) => c.id === targetCardId);
      if (!card || card.createdBy !== 'scheme') continue;
      if (
        !isSchemeCardActive(
          ctx.scheme,
          card,
          ctx.projectValues,
          ctx.nodesByTreeNodeId,
          ctx.fieldIdByNumber,
        )
      ) {
        continue;
      }
      const submission = stepInputs?.[`${SCHEME_EDGE_STEP_PREFIX}${edge.id}`];
      const runner =
        card.quantity.kind === 'single' ? executeSingleSchemeCard : executePerPickSchemeCard;
      createdIds.push(
        ...(await runner(
          execDeps,
          tx,
          ctx,
          edge,
          card,
          actor,
          sourceRecord,
          parentOrRelated,
          submission,
        )),
      );
    }
    return createdIds;
  }

  /** Загружает контекст проекта, папок, задач и подходящих `by_button`-связей (нейтрален при флаге off, I10). */
  private async loadTriggerContext(
    tx: TransactionClient,
    trigger: SchemeButtonTrigger,
  ): Promise<SchemeButtonContext | null> {
    if (this.featureFlags && !(await this.featureFlags.isEnabled('projects'))) return null;
    const { projectId, initialFolderId } = await resolveButtonTriggerLocation(
      tx,
      trigger,
      this.taskRefs,
    );
    if (!projectId) return null;
    const project = await this.projects.findById(projectId, tx);
    if (!project || project.archivedAt !== null) return null;
    const scheme = projectSchemeOf(project.schemeJson);
    const buttonEdges = scheme.edges.filter((e) => e.enabled !== false && e.mode === 'by_button');
    if (buttonEdges.length === 0) return null;

    const [allNodes, allTasks, defs] = await Promise.all([
      this.nodes.listByProject(project.id, tx),
      this.taskOrigins.projectSchemeTasks?.(project.id, tx) ?? Promise.resolve([]),
      this.customFields ? this.customFields.definitions({}, tx) : Promise.resolve([]),
    ]);
    return assembleSchemeButtonContext({
      project,
      scheme,
      buttonEdges,
      trigger,
      initialFolderId,
      allNodes,
      allTasks,
      fieldIdByNumber: new Map(defs.map((d) => [d.number, d.id] as const)),
      optionLabels: extractOptionLabelsFromDefinitions(defs),
    });
  }

  /** Вычисляет id исполнителя по умолчанию по настройке карточки (`project_type_role` / `project_role`). */
  private resolveDefaultAssigneeId(
    tx: TransactionClient,
    project: ProjectRow,
    card: ProjectSchemeCard,
  ) {
    if (card.assignee.kind === 'project_type_role') {
      return this.roleResolver.resolveRoleUserId(project.id, card.assignee.fieldId, tx);
    }
    if (card.assignee.kind === 'project_role') {
      return resolveBuiltInProjectRoleUserId({
        project,
        role: card.assignee.role,
        participants: this.participants,
        profiles: this.profiles,
        tx,
      });
    }
    return Promise.resolve(null);
  }

  /** Возвращает ссылку `{ id, name }` исполнителя по умолчанию для предзаполнения окна кнопки. */
  private async resolveDefaultAssigneeRef(
    tx: TransactionClient,
    project: ProjectRow,
    card: ProjectSchemeCard,
  ) {
    const uid = await this.resolveDefaultAssigneeId(tx, project, card);
    if (!uid) return null;
    const [ref] = await this.profiles.findRefs([uid], tx);
    return { id: uid, name: ref?.displayName ?? '' };
  }
}
