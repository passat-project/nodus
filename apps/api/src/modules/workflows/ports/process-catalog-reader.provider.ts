import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import {
  ErrorCode,
  normalizeTypeConfig,
  typeAccessFor,
  type ProcessCategory,
  type ProcessType,
  type ProcessTypeIcon,
  type ProcessTypeRef,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import { STANDARD_PROCESS_TYPE } from '../catalog/system-catalog.js';
import { TaskTemplatesRepository } from '../templates/task-templates.repository.js';
import {
  canUseTaskTypeForSchemeEditor,
  filterAllowedTaskTemplatesForEditor,
} from '../templates/template-access.helper.js';
import { processTypeDto } from '../types/process-type.mapper.js';
import { ProcessTypesRepository } from '../types/process-types.repository.js';
import { typeSubjectOf } from '../types/type-subject.js';
import { parseReadOnlyFields, WorkflowRepository } from '../workflow/workflow.repository.js';
import { computeStageBulkTransitionMap } from './stage-bulk-transitions.helper.js';
import { StageCatalogCache } from './stage-catalog-cache.js';
import {
  checkTypeVisibleFor,
  computeTaskVisibilityScope,
  listNonPublicTaskTypeIds,
  listRestrictedTaskTypeIds,
  mapTaskTypeIdsByStageIds,
} from './process-catalog-visibility.helper.js';
import type {
  CatalogStage,
  CatalogStageFlag,
  CatalogStageWithType,
  ProcessCatalogReader,
  TaskTypeVisibilityScope,
} from './process-catalog-reader.port.js';

/**
 * Реализация read-порта «Процессов» для модулей-владельцев (ADR-0012,
 * ADR-0024): гидратация типов и стадий, разрешение типа в маршрут с
 * проверкой категории/архива/доступа, каталог стадий. Наружу отдаются
 * только контракты и формы порта — таблицы «Процессов» не утекают.
 *
 * #432: доступ к типу — часть разрешения (Р6): одна функция `typeAccessFor`
 * с вебом и моками, роли смотрящего — из порта ролей (прямые ∪ подразделения).
 */
@Injectable()
export class ProcessCatalogReaderProvider implements ProcessCatalogReader {
  private readonly stageCache: StageCatalogCache;

  constructor(
    private readonly types: ProcessTypesRepository,
    private readonly workflows: WorkflowRepository,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly membership: RoleMembershipReader,
    @Optional() private readonly templates?: TaskTemplatesRepository,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_READER))
    private readonly registries?: RegistryReader,
    @Optional()
    @Inject(forwardRef(() => CUSTOM_FIELD_REGISTRY))
    private readonly customFields?: CustomFieldRegistry,
  ) {
    this.stageCache = new StageCatalogCache(types, workflows);
  }

  async resolveType(
    typeId: string | undefined,
    opts: { category: ProcessCategory; requireCreatable?: boolean; actorId?: string },
  ): Promise<ProcessType> {
    const type = typeId
      ? await this.types.findLiveById(typeId)
      : await this.types.findByCode(STANDARD_PROCESS_TYPE.code);
    // Чужая категория — как отсутствие: задача не может идти по маршруту
    // письма (и наоборот); оракул существования не раскрываем.
    if (!type || type.archivedAt || type.category !== opts.category) {
      throw new DomainException(ErrorCode.NOT_FOUND, 'Process type not found');
    }
    const workflowId = await this.types.workflowIdOf(type.id);
    const { creation, startBranches } = await this.workflows.creationAndBranchesOf(workflowId);
    if (!opts.actorId) {
      if (opts.requireCreatable && !type.creatable) {
        throw new DomainException(ErrorCode.CONFLICT, 'Process type is not available for creation');
      }
      return processTypeDto(type, workflowId, { creation, startBranches });
    }
    const subject = await typeSubjectOf(this.membership, opts.actorId);
    const viewer = typeAccessFor(
      { config: normalizeTypeConfig(type.config), creatable: type.creatable },
      subject,
    );
    if (!viewer.canView) {
      throw new DomainException(ErrorCode.PROCESS_TYPE_FORBIDDEN, 'Process type is not available', {
        typeId: type.id,
        reason: 'view',
      });
    }
    if (opts.requireCreatable && !viewer.canCreate) {
      throw new DomainException(ErrorCode.PROCESS_TYPE_FORBIDDEN, 'Process type is not available', {
        typeId: type.id,
        reason: 'not_creatable',
      });
    }
    return processTypeDto(type, workflowId, { creation, startBranches, subject });
  }

  async typeById(id: string): Promise<ProcessType | null> {
    const type = await this.types.findById(id);
    if (!type) return null;
    const workflowId = await this.types.workflowIdOf(type.id).catch(() => '');
    const { creation, startBranches } = workflowId
      ? await this.workflows.creationAndBranchesOf(workflowId)
      : { creation: null, startBranches: [] };
    return processTypeDto(type, workflowId, { creation, startBranches });
  }

  /** Категория типа процесса в той же транзакции (без обращения к пулу мимо `tx`). */
  async typeCategoryById(id: string, tx?: TransactionClient): Promise<ProcessCategory | null> {
    const [row] = await this.types.findByIds([id], tx);
    return (row?.category as ProcessCategory | undefined) ?? null;
  }

  async resolveTypeByCode(
    code: string,
    opts: { category: ProcessCategory },
  ): Promise<ProcessType | null> {
    const type = await this.types.findByCode(code);
    if (!type || type.archivedAt || type.category !== opts.category) return null;
    const workflowId = await this.types.workflowIdOf(type.id);
    const { creation, startBranches } = await this.workflows.creationAndBranchesOf(workflowId);
    return processTypeDto(type, workflowId, { creation, startBranches });
  }

  async typeRefs(ids: readonly string[], opts: { live?: boolean } = {}): Promise<ProcessTypeRef[]> {
    if (ids.length === 0) return [];
    const rows = await this.types.findByIds(ids);
    return rows
      .filter((t) => !opts.live || t.archivedAt === null)
      .map((t) => ({
        id: t.id,
        code: t.code,
        name: t.name,
        category: t.category as ProcessCategory,
        icon: t.icon as ProcessTypeIcon,
        color: t.color as ProcessType['color'],
      }));
  }

  async liveStages(workflowId: string, tx?: TransactionClient): Promise<CatalogStage[]> {
    const stages = await this.workflows.findStages(workflowId, tx);
    return stages.map((s) => ({ ...s, readOnlyFields: parseReadOnlyFields(s.readOnlyFields) }));
  }

  async stagesByIds(ids: readonly string[], tx?: TransactionClient): Promise<CatalogStage[]> {
    if (ids.length === 0) return [];
    const stages = await this.workflows.stagesByIds(ids, tx);
    return stages.map((s) => ({ ...s, readOnlyFields: parseReadOnlyFields(s.readOnlyFields) }));
  }

  async findLiveStage(stageId: string, tx?: TransactionClient): Promise<CatalogStage | null> {
    const stage = await this.workflows.findStageById(stageId, tx);
    return stage && stage.archivedAt === null
      ? { ...stage, readOnlyFields: parseReadOnlyFields(stage.readOnlyFields) }
      : null;
  }

  async lockWorkflowAndStage(
    tx: TransactionClient,
    workflowId: string,
    preferredStageId: string,
    fallbackToInitial = false,
  ): Promise<CatalogStage | null> {
    await this.workflows.lockForShare(tx, workflowId);
    const stages = await this.workflows.findStages(workflowId, tx);
    const live = stages.find((s) => s.id === preferredStageId);
    if (live) return { ...live, readOnlyFields: parseReadOnlyFields(live.readOnlyFields) };
    if (!fallbackToInitial) return null;
    const initial = stages.find((s) => s.isInitial) ?? stages[0];
    return initial
      ? { ...initial, readOnlyFields: parseReadOnlyFields(initial.readOnlyFields) }
      : null;
  }

  async stagesCatalog(opts: {
    typeId?: string;
    category: ProcessCategory;
    viewerId?: string;
  }): Promise<CatalogStageWithType[]> {
    if (opts.typeId) {
      const type = await this.resolveType(opts.typeId, {
        category: opts.category,
        ...(opts.viewerId ? { actorId: opts.viewerId } : {}),
      });
      if (typeof this.workflows.load === 'function') {
        const loaded = await this.workflows.load(type.workflowId);
        const bulkMap = computeStageBulkTransitionMap(loaded.stages, loaded.transitions);
        return loaded.stages.map((s) => ({
          ...s,
          archivedAt: null,
          readOnlyFields: s.readOnlyFields ?? [],
          ...(bulkMap.get(s.id) ?? {}),
          typeId: type.id,
          typeName: type.name,
        }));
      }
      const stages = await this.workflows.findStages(type.workflowId);
      return stages.map((s) => ({
        ...s,
        readOnlyFields: parseReadOnlyFields(s.readOnlyFields),
        typeId: type.id,
        typeName: type.name,
      }));
    }
    const [types, cachedAll] = await Promise.all([
      this.visibleTypes(opts.category, opts.viewerId),
      this.stageCache.getAllStagesCatalog(opts.category),
    ]);
    const allowedIds = new Set(types.map((t) => t.id));
    return cachedAll.filter((stage) => allowedIds.has(stage.typeId));
  }

  /** Живые типы категории, видимые смотрящему (без `viewerId` — все). */
  private async visibleTypes(category: ProcessCategory, viewerId?: string) {
    const rows = await this.types.list('exclude', category);
    if (!viewerId) return rows;
    const subject = await typeSubjectOf(this.membership, viewerId);
    return rows.filter(
      (row) =>
        typeAccessFor(
          { config: normalizeTypeConfig(row.config), creatable: row.creatable },
          subject,
        ).canView,
    );
  }

  /** Сброс кэшей флагов и каталога стадий (вызывается при публикации/изменении маршрутов). */
  invalidateStageFlagsCache(): void {
    this.stageCache.invalidate();
  }

  liveStageFlags(category: ProcessCategory): Promise<CatalogStageFlag[]> {
    return this.stageCache.getLiveStageFlags(category);
  }

  /** Срез видимости задач по типам (#437, ADR-0042 п.11). */
  taskVisibilityScope(userId: string): Promise<TaskTypeVisibilityScope> {
    return computeTaskVisibilityScope(this.types, this.membership, userId);
  }

  /** Все типы задач (включая архивные) с ограниченной видимостью (#437). */
  restrictedTaskTypeIds(): Promise<string[]> {
    return listRestrictedTaskTypeIds(this.types);
  }

  /** Типы задач, не открытые всем сотрудникам (`restricted` или `access.view`, #469). */
  nonPublicTaskTypeIds(): Promise<string[]> {
    return listNonPublicTaskTypeIds(this.types);
  }

  /** Виден ли тип процесса пользователю по `config.access.view` (#432/#437). */
  isTypeVisibleFor(typeId: string, userId: string): Promise<boolean> {
    return checkTypeVisibleFor(this.types, this.membership, typeId, userId);
  }

  /** Архивные типы задач (`archivedAt != null`), видимые пользователю по `config.access.view` (W3-29). */
  async archivedVisibleTaskTypeIds(userId: string): Promise<string[]> {
    const archived = await this.types.list('only', 'task');
    if (archived.length === 0) return [];
    const subject = await typeSubjectOf(this.membership, userId);
    return archived
      .filter(
        (row) =>
          typeAccessFor(
            { config: normalizeTypeConfig(row.config), creatable: row.creatable },
            subject,
          ).canView,
      )
      .map((row) => row.id);
  }

  /** Сопоставление id стадий задач со всеми id типов процессов их маршрута (1:N, включая архивные, #469). */
  taskTypeIdsByStageIds(stageIds: readonly string[]): Promise<Map<string, string[]>> {
    return mapTaskTypeIdsByStageIds(this.types, this.workflows, stageIds);
  }

  /** Проверяет доступ редактора (без `workflow.manage`) к шаблону задачи в `create_tasks`. */
  async canUseTaskTemplate(
    templateId: string,
    actor: { id: string; permissions: readonly string[] },
    tx?: TransactionClient,
  ): Promise<boolean> {
    if (!this.templates) return false;
    const tpl = await this.templates.findById(templateId, tx);
    if (!tpl || tpl.archivedAt) return false;
    const allowed = await filterAllowedTaskTemplatesForEditor(
      {
        types: this.types,
        membership: this.membership,
        registries: this.registries,
        customFields: this.customFields,
      },
      [tpl],
      actor,
      tx,
    );
    return allowed.length === 1;
  }

  /** Проверяет право редактора без `workflow.manage` использовать тип задачи в карточке схемы проекта (#38). */
  canUseTaskTypeInScheme(
    typeId: string,
    actor: { id: string; permissions: readonly string[] },
    requireCreate: boolean,
  ): Promise<boolean> {
    return canUseTaskTypeForSchemeEditor(
      { types: this.types, membership: this.membership },
      typeId,
      actor,
      requireCreate,
    );
  }

  /** Идентификаторы живых переходов и действий маршрута (для проверки связей схемы проекта, #38). */
  async workflowButtonsOf(
    workflowId: string,
    tx?: TransactionClient,
  ): Promise<{ transitionIds: string[]; actionIds: string[] }> {
    const loaded = await this.workflows.load(workflowId, tx);
    return {
      transitionIds: loaded.transitions.map((t) => t.id),
      actionIds: loaded.actions.map((a) => a.id),
    };
  }
}
