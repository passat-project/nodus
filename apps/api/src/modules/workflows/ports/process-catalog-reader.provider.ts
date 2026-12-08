import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import {
  ErrorCode,
  hasUnrestrictedTaskTypeAccess,
  isTypeVisible,
  normalizeTypeConfig,
  taskVisibilityOf,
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
  ) {}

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
    const creation = await this.workflows.creationOf(workflowId);
    if (!opts.actorId) {
      if (opts.requireCreatable && !type.creatable) {
        throw new DomainException(ErrorCode.CONFLICT, 'Process type is not available for creation');
      }
      return processTypeDto(type, workflowId, { creation });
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
    return processTypeDto(type, workflowId, { creation, subject });
  }

  async typeById(id: string): Promise<ProcessType | null> {
    const type = await this.types.findById(id);
    if (!type) return null;
    const workflowId = await this.types.workflowIdOf(type.id).catch(() => '');
    const creation = workflowId ? await this.workflows.creationOf(workflowId) : null;
    return processTypeDto(type, workflowId, { creation });
  }

  async resolveTypeByCode(
    code: string,
    opts: { category: ProcessCategory },
  ): Promise<ProcessType | null> {
    const type = await this.types.findByCode(code);
    if (!type || type.archivedAt || type.category !== opts.category) return null;
    const workflowId = await this.types.workflowIdOf(type.id);
    const creation = await this.workflows.creationOf(workflowId);
    return processTypeDto(type, workflowId, { creation });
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

  async liveStages(workflowId: string): Promise<CatalogStage[]> {
    const stages = await this.workflows.findStages(workflowId);
    return stages.map((s) => ({ ...s, readOnlyFields: parseReadOnlyFields(s.readOnlyFields) }));
  }

  async stagesByIds(ids: readonly string[]): Promise<CatalogStage[]> {
    if (ids.length === 0) return [];
    const stages = await this.workflows.stagesByIds(ids);
    return stages.map((s) => ({ ...s, readOnlyFields: parseReadOnlyFields(s.readOnlyFields) }));
  }

  async findLiveStage(stageId: string): Promise<CatalogStage | null> {
    const stage = await this.workflows.findStageById(stageId);
    return stage && stage.archivedAt === null
      ? { ...stage, readOnlyFields: parseReadOnlyFields(stage.readOnlyFields) }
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
      const stages = await this.workflows.findStages(type.workflowId);
      return stages.map((s) => ({
        ...s,
        readOnlyFields: parseReadOnlyFields(s.readOnlyFields),
        typeId: type.id,
        typeName: type.name,
      }));
    }
    const types = await this.visibleTypes(opts.category, opts.viewerId);
    const workflowMap = await this.types.workflowMap();
    const result: CatalogStageWithType[] = [];
    for (const type of types) {
      const workflowId = workflowMap.get(type.id);
      if (!workflowId) continue;
      const stages = await this.workflows.findStages(workflowId);
      result.push(
        ...stages.map((s) => ({
          ...s,
          readOnlyFields: parseReadOnlyFields(s.readOnlyFields),
          typeId: type.id,
          typeName: type.name,
        })),
      );
    }
    return result;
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

  async liveStageFlags(category: ProcessCategory): Promise<CatalogStageFlag[]> {
    // Только живые типы категории: архивные маршруты предикатам не поставляют
    // стадий (как живой индекс вычисления #635).
    const types = await this.types.list('exclude', category);
    const workflowMap = await this.types.workflowMap();
    const workflowIds = [
      ...new Set(
        types.flatMap((type) => (workflowMap.has(type.id) ? [workflowMap.get(type.id)!] : [])),
      ),
    ];
    if (workflowIds.length === 0) return [];
    const stages = await this.workflows.findStagesOfWorkflows(workflowIds);
    return stages.map((s) => ({
      id: s.id,
      workflowId: s.workflowId,
      code: s.code ?? null,
      sortOrder: s.sortOrder,
      systemState: s.systemState,
      outcome: s.outcome,
      resultIssued: s.resultIssued,
    }));
  }

  /** Срез видимости задач по типам (#437, ADR-0042 п.11): читаем все типы
   *  категории `task` (включая архивные — архивация типа не должна раскрывать
   *  старые приватные задачи посторонним). */
  async taskVisibilityScope(userId: string): Promise<TaskTypeVisibilityScope> {
    const types = await this.types.list('include', 'task');
    const restricted = types.filter(
      (row) => taskVisibilityOf(normalizeTypeConfig(row.config).access).mode === 'restricted',
    );
    if (restricted.length === 0) {
      return { restrictedTypeIds: [], allowedRestrictedTypeIds: [] };
    }
    const subject = await typeSubjectOf(this.membership, userId);
    const restrictedTypeIds: string[] = [];
    const allowedRestrictedTypeIds: string[] = [];
    for (const row of restricted) {
      const config = normalizeTypeConfig(row.config);
      if (hasUnrestrictedTaskTypeAccess({ config }, subject)) {
        allowedRestrictedTypeIds.push(row.id);
      } else {
        restrictedTypeIds.push(row.id);
      }
    }
    return { restrictedTypeIds, allowedRestrictedTypeIds };
  }

  /** Все типы задач (включая архивные) с ограниченной видимостью (#437). */
  async restrictedTaskTypeIds(): Promise<string[]> {
    const types = await this.types.list('include', 'task');
    return types
      .filter(
        (row) => taskVisibilityOf(normalizeTypeConfig(row.config).access).mode === 'restricted',
      )
      .map((row) => row.id);
  }

  /** Типы задач, не открытые всем сотрудникам (`taskVisibility: 'restricted'` или непустой `access.view`, #469). */
  async nonPublicTaskTypeIds(): Promise<string[]> {
    const types = await this.types.list('include', 'task');
    return types
      .filter((row) => {
        const access = normalizeTypeConfig(row.config).access;
        return taskVisibilityOf(access).mode === 'restricted' || access.view !== null;
      })
      .map((row) => row.id);
  }

  /** Виден ли тип процесса пользователю по `config.access.view` (#432/#437). */
  async isTypeVisibleFor(typeId: string, userId: string): Promise<boolean> {
    const row = await this.types.findById(typeId);
    if (!row || row.archivedAt) return false;
    const subject = await typeSubjectOf(this.membership, userId);
    return isTypeVisible(
      { config: normalizeTypeConfig(row.config), creatable: row.creatable },
      subject,
    );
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
