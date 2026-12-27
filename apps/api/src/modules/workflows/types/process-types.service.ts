import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import {
  ErrorCode,
  isDefaultProcessType,
  normalizeTypeConfig,
  Permission,
  WORKFLOW_EVENTS,
  type AuthUser,
  type CreateProcessTypeBody,
  type ProcessCategory,
  type ProcessType,
  type UpdateProcessTypeBody,
  type UpdateProcessTypeConfigBody,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { assertDefaultTabsForHost } from '../../../core/lists/card-default-tabs.helper.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import { assertLetterCatalogEditable } from '../catalog/letter-lock.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { WorkflowEntityRegistry } from '../workflow/engine/entity-adapter.registry.js';
import { WorkflowRepository } from '../workflow/workflow.repository.js';
import { maskCreationPresets, processTypeDto, type ProcessTypeRow } from './process-type.mapper.js';
import { ProcessTypesRepository } from './process-types.repository.js';
import { typeSubjectOf } from './type-subject.js';

/**
 * Библиотека типов процессов (#378, ADR-0024): список читают все вошедшие
 * (решение владельца), мутации — право `workflow.manage` (гвард контроллера).
 * Создание: тип + маршрут-основа (копия существующего или простой) одной
 * транзакцией; тип рождается скрытым (`creatable=false`). Категория
 * (`task | letter`) неизменяема: от неё зависят карточка и адаптер движка.
 * Свойства сохраняются сразу и ставят `customizedAt` — каталог «засев один
 * раз» больше не трогает тип и его маршрут.
 *
 * #432: DTO несёт конфигурацию типа (карточка и доступ), опубликованную
 * форму создания маршрута и права зрителя. Без `workflow.manage` список
 * отдаёт только видимые типы — невидимые не раскрываются даже названием.
 */
@Injectable()
export class ProcessTypesService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly repo: ProcessTypesRepository,
    private readonly workflows: WorkflowRepository,
    private readonly adapters: WorkflowEntityRegistry,
    private readonly eventBus: EventBus,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly membership: RoleMembershipReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
  ) {}

  async list(
    user: AuthUser,
    archived: 'exclude' | 'include' | 'only',
    category?: ProcessCategory,
  ): Promise<ProcessType[]> {
    const [rows, workflowMap, subject] = await Promise.all([
      this.repo.list(archived, category),
      this.repo.workflowMap(),
      this.subjectOf(user.id),
    ]);
    const workflowIds = [...workflowMap.values()];
    const [creations, startBranchesByWorkflow] = await Promise.all([
      this.repo.creationMap(workflowIds),
      this.repo.startBranchesMap(workflowIds),
    ]);
    const series = await this.seriesMap(rows.map((row) => row.config));
    const manage = user.permissions.includes(Permission.WORKFLOW_MANAGE);
    return rows
      .map((row) => {
        const workflowId = workflowMap.get(row.id) ?? '';
        const type = processTypeDto(row, workflowId, {
          creation: creations.get(workflowId),
          startBranches: startBranchesByWorkflow.get(workflowId),
          subject,
          numbering: series.get(seriesIdOf(row.config) ?? '') ?? null,
        });
        // Значения скрытых полей формы — только тому, кто настраивает процессы.
        return manage ? type : maskCreationPresets(type);
      })
      .filter((type) => manage || type.viewer.canView);
  }

  async create(user: AuthUser, body: CreateProcessTypeBody): Promise<ProcessType> {
    // Каталог писем под замком до #463/#464 (Р4): новый тип письма застыл бы
    // без ревизий каталога.
    if (body.category === 'letter') {
      assertLetterCatalogEditable({ category: 'letter', direction: body.direction ?? null });
    }
    // Категория без адаптера сущности пока не исполнима: тип создался бы,
    // а маршрут нельзя ни прочитать, ни опубликовать.
    if (!this.adapters.has(body.category)) {
      throw new DomainException(ErrorCode.CONFLICT, 'Process category is not available yet');
    }
    if (await this.repo.findLiveByName(body.name)) {
      throw new DomainException(ErrorCode.PROCESS_TYPE_NAME_TAKEN, 'Type name already taken');
    }
    const sortOrder = await this.repo.maxSortOrder();
    const created = await this.txRunner.run(async (tx) => {
      const type = await this.repo.createType(tx, {
        code: `custom-${randomBytes(4).toString('hex')}`,
        name: body.name,
        category: body.category,
        direction: body.direction ?? null,
        icon: body.icon,
        color: body.color,
        description: body.description ?? '',
        creatable: false,
        customizedAt: new Date(),
        catalogRevision: 2,
        sortOrder,
      });
      const { workflowId, baseConfig } = await this.copyBase(tx, user.id, type.id, type.name, body);
      // Копия типа несёт привязки атрибутов и настройки (`config`) основы: окна,
      // доступ, места создания и вкладки карточки не теряются (#432, Р8, BIZ-10).
      let effectiveConfig: unknown = type.config;
      if (body.base.kind === 'copy') {
        await this.repo.copyTypeBindings(tx, body.base.typeId, type.id);
        if (baseConfig !== null) {
          await this.repo.updateConfig(tx, type.id, baseConfig, { markCustomized: false });
          effectiveConfig = baseConfig;
        }
      }
      await this.repo.attachToDefaultScheme(tx, type.id, workflowId);
      // Модель связей (#857): свежий тип задачи (не копия) стартует
      // НИГДЕ не подключённым — в типы проектов его подключает настройщик
      // сам, пикером из справочника. Копия наследует места создания основы;
      // письма системные (ADR-0027) — их поток настройки не касаются.
      if (body.category === 'task' && body.base.kind === 'simple') {
        const config = normalizeTypeConfig(type.config);
        const excluded = await this.projects.liveProjectTypeIds(tx);
        const updatedConfig = {
          ...config,
          creation: { ...config.creation, excludedProjectTypeIds: excluded },
        };
        await this.repo.updateConfig(tx, type.id, updatedConfig, { markCustomized: false });
        effectiveConfig = updatedConfig;
      }
      await this.eventBus.emit(
        tx,
        WORKFLOW_EVENTS.TYPE_CREATED,
        { typeId: type.id, name: type.name, category: body.category },
        { actorId: user.id, aggregateType: 'process_type', aggregateId: type.id },
      );
      return { type: { ...type, config: effectiveConfig }, workflowId };
    });
    return this.dtoOf(user.id, created.type, created.workflowId);
  }

  private async copyBase(
    tx: Parameters<Parameters<TransactionRunner['run']>[0]>[0],
    actorId: string,
    targetTypeId: string,
    name: string,
    body: CreateProcessTypeBody,
  ): Promise<{ workflowId: string; baseConfig: ReturnType<typeof normalizeTypeConfig> | null }> {
    const kind = body.category;
    if (body.base.kind === 'simple') {
      const workflowId = await this.repo.createSimpleWorkflow(tx, {
        name,
        publishedById: actorId,
        kind,
      });
      return { workflowId, baseConfig: null };
    }
    // Основа — только живой тип ТОЙ ЖЕ категории (как в диалоге создания):
    // архивный — вне употребления, его маршрут сначала восстанавливают;
    // маршрут задачи не может стать основой письма (карточки разные).
    // Чтения внутри активной транзакции `tx`, чтобы не нарушать снимок данных и не ловить pool-starvation.
    const base = await this.repo.findById(body.base.typeId, tx);
    if (!base || base.archivedAt || base.category !== body.category) {
      throw DomainException.notFound('Base process type not found');
    }
    const workflowId = await this.repo.workflowIdOf(body.base.typeId, tx);
    const source = await this.workflows.load(workflowId, tx);
    // Копия типа работает как оригинал: форма создания и ссылки правил на свой тип едут вместе с маршрутом.
    const creation = await this.workflows.creationOf(workflowId, tx);
    const copiedWorkflowId = await this.repo.copyWorkflow(tx, source, {
      name,
      publishedById: actorId,
      kind,
      creation,
      sourceTypeId: body.base.typeId,
      targetTypeId,
    });
    return { workflowId: copiedWorkflowId, baseConfig: normalizeTypeConfig(base.config) };
  }

  async update(user: AuthUser, id: string, body: UpdateProcessTypeBody): Promise<ProcessType> {
    const type = await this.repo.findById(id);
    if (!type) throw DomainException.notFound('Process type not found');
    assertLetterCatalogEditable(type);
    // «Стандартный» — тип быстрых входов: выключить создание нельзя (О8),
    // иначе плюсики колонок, подзадачи и «В задачу» остались бы без типа.
    if (isDefaultProcessType(type) && body.creatable === false) {
      throw new DomainException(ErrorCode.PROCESS_TYPE_SYSTEM_LOCKED, 'Default type is locked', {
        reason: 'default_type',
      });
    }
    if (body.name !== undefined && body.name !== type.name) {
      if (await this.repo.findLiveByName(body.name, id)) {
        throw new DomainException(ErrorCode.PROCESS_TYPE_NAME_TAKEN, 'Type name already taken');
      }
    }
    const fields = Object.keys(body) as (keyof UpdateProcessTypeBody)[];
    const { description, ...rest } = body;
    await this.txRunner.run(async (tx) => {
      await this.repo.updateType(tx, id, {
        ...rest,
        // Контракт разрешает null (сброс), поле БД NOT NULL — пустая строка.
        ...(description !== undefined ? { description: description ?? '' } : {}),
        customizedAt: new Date(),
      });
      await this.eventBus.emit(
        tx,
        WORKFLOW_EVENTS.TYPE_UPDATED,
        { typeId: id, fields: fields as string[] },
        { actorId: user.id, aggregateType: 'process_type', aggregateId: id },
      );
    });
    return this.byId(user.id, id);
  }

  /**
   * «Настройки типа» (#432, Р11): разделы заменяются ЦЕЛИКОМ и сохраняются
   * сразу — публикации требует только форма создания (она часть маршрута).
   * «Стандартный»: доступ у него всегда «всем» (О8) — закрыть его значило бы
   * сломать быстрые входы, которыми пользуется весь штат.
   */
  async updateConfig(
    user: AuthUser,
    id: string,
    body: UpdateProcessTypeConfigBody,
  ): Promise<ProcessType> {
    const type = await this.repo.findById(id);
    if (!type) throw DomainException.notFound('Process type not found');
    // Каталог писем системный (#55): маршрут, доступ и нумерация — только
    // чтение до #463/#464. Исключения — «Где создаётся» (#665) и «Вкладки карточки»
    // (#637): обе настройки не меняют системный маршрут писем.
    const keys = Object.keys(body);
    const letterAllowedOnly = keys.every((key) => key === 'creation' || key === 'defaultTabs');
    if (!letterAllowedOnly) assertLetterCatalogEditable(type);
    if (body.defaultTabs !== undefined) {
      assertDefaultTabsForHost(body.defaultTabs, type.category as 'task' | 'letter');
    }
    const access = body.access;
    if (isDefaultProcessType(type) && access && (access.view !== null || access.create !== null)) {
      throw new DomainException(ErrorCode.PROCESS_TYPE_SYSTEM_LOCKED, 'Default type is locked', {
        reason: 'default_type',
      });
    }
    const config = { ...normalizeTypeConfig(type.config), ...body };
    await this.txRunner.run(async (tx) => {
      // «Где создаётся» и «Вкладки карточки» — не правка маршрута (#665, #637):
      // системный каталог продолжит получать ревизии.
      await this.repo.updateConfig(tx, id, config, { markCustomized: !letterAllowedOnly });
      await this.eventBus.emit(
        tx,
        WORKFLOW_EVENTS.TYPE_UPDATED,
        { typeId: id, fields: Object.keys(body).map((section) => `config.${section}`) },
        { actorId: user.id, aggregateType: 'process_type', aggregateId: id },
      );
    });
    return this.byId(user.id, id);
  }

  /** Схемы типов проектов и видимых проектов, ссылающиеся на тип задачи (#38 п.20). */
  async schemeUsage(user: AuthUser, id: string) {
    if (!this.projects.taskTypeSchemeUsage) return { projectTypes: [], projects: [] };
    return this.projects.taskTypeSchemeUsage(user, id);
  }

  async setArchived(user: AuthUser, id: string, archived: boolean): Promise<ProcessType> {
    const type = await this.repo.findById(id);
    if (!type) throw DomainException.notFound('Process type not found');
    assertLetterCatalogEditable(type);
    if (type.isSystem && archived) {
      throw new DomainException(
        ErrorCode.PROCESS_TYPE_SYSTEM_LOCKED,
        'System process type cannot be archived',
      );
    }
    await this.txRunner.run(async (tx) => {
      await this.repo.updateType(tx, id, {
        archivedAt: archived ? new Date() : null,
        customizedAt: new Date(),
      });
      await this.eventBus.emit(
        tx,
        archived ? WORKFLOW_EVENTS.TYPE_ARCHIVED : WORKFLOW_EVENTS.TYPE_UPDATED,
        archived ? { typeId: id } : { typeId: id, fields: ['archivedAt'] },
        { actorId: user.id, aggregateType: 'process_type', aggregateId: id },
      );
    });
    return this.byId(user.id, id);
  }

  /** DTO типа по id — ответ мутаций (веб кладёт его в кэш как есть). */
  private async byId(userId: string, id: string): Promise<ProcessType> {
    const type = await this.repo.findById(id);
    if (!type) throw DomainException.notFound('Process type not found');
    const workflowId = await this.repo.workflowIdOf(id).catch(() => '');
    return this.dtoOf(userId, type, workflowId);
  }

  private async dtoOf(
    userId: string,
    type: ProcessTypeRow,
    workflowId: string,
  ): Promise<ProcessType> {
    const seriesId = seriesIdOf(type.config);
    const [wfData, subject, series] = await Promise.all([
      workflowId
        ? this.workflows.creationAndBranchesOf(workflowId)
        : Promise.resolve({ creation: null, startBranches: [] }),
      this.subjectOf(userId),
      seriesId ? this.repo.seriesRefs([seriesId]) : Promise.resolve([]),
    ]);
    return processTypeDto(type, workflowId, {
      creation: wfData.creation,
      startBranches: wfData.startBranches,
      subject,
      numbering: series[0] ?? null,
    });
  }

  /** Серии нумерации страницы типов одним запросом (#55). */
  private async seriesMap(
    configs: readonly unknown[],
  ): Promise<Map<string, { id: string; prefix: string }>> {
    const ids = configs.map(seriesIdOf).filter((id): id is string => Boolean(id));
    const rows = await this.repo.seriesRefs(ids);
    return new Map(rows.map((row) => [row.id, row]));
  }

  private subjectOf(userId: string) {
    return typeSubjectOf(this.membership, userId);
  }
}

/** Id серии нумерации из `process_types.config` (#55), терпимо к битым. */
function seriesIdOf(config: unknown): string | null {
  return normalizeTypeConfig(config).numbering?.seriesId ?? null;
}
